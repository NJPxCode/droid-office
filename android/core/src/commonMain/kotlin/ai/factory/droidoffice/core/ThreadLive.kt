package ai.factory.droidoffice.core
import kotlinx.serialization.json.*
data class ThreadLive(
    val rev: Long, val at: Long, val status: Status, val working: String, val label: String? = null,
    val turnStartedAt: Long? = null, val phaseSince: Long? = null, val after: String? = null,
    val stream: Stream? = null, val tools: List<Tool> = emptyList(), val waiting: Waiting? = null,
    val settings: ThreadSessionSettings? = null, val rewind: Rewind? = null, val side: String? = null,
    val context: ContextUsage? = null, val contextPercent: Int? = null,
) {
    data class ContextUsage(val used: Long, val limit: Long)
    fun contextLabel(): String? = context?.let { "Context: ~${it.used} / ${it.limit} tokens" } ?: contextPercent?.let { "Context: $it%" }
    enum class Status(val wire: String) {
        Idle("idle"), Pondering("pondering"), Responding("responding"), Waiting("waiting"), Compacting("compacting");
        companion object { fun of(wire: String?) = entries.firstOrNull { it.wire == wire } }
    }
    data class Stream(val kind: String, val text: String, val since: Long)
    data class Tool(val id: String?, val name: String, val startedAt: Long, val phase: String, val session: String? = null, val output: String? = null, val more: Int? = null)
    data class Waiting(val kind: String, val toolId: String? = null)
    data class Rewind(val entryId: String, val since: Long)
    data class Phase(val kind: PhaseKind, val label: String, val more: Int = 0, val line: Boolean)
    enum class PhaseKind { Blocked, Operation, Reply, Tool, Thinking, Working }
    data class Running(val label: String, val more: Int = 0)
    fun phase(running: Running? = null): Phase? {
        val blocked = waiting?.kind ?: if (working == "waiting_for_tool_confirmation") "permission" else null
        if (blocked != null) return Phase(PhaseKind.Blocked, BLOCKED[blocked] ?: "Needs your input", line = false)
        if (working == "idle") return null
        if (working == "compacting_conversation") return Phase(PhaseKind.Operation, "Compacting conversation", line = true)
        label?.takeIf { RETRY.containsMatchIn(it) }?.let { return Phase(PhaseKind.Operation, it, line = true) }
        if (working == "awaiting_background_work") return Phase(PhaseKind.Operation, BACKGROUND_LABEL, line = true)
        if (stream?.kind == "text" && stream.text.isNotBlank()) return Phase(PhaseKind.Reply, "Writing reply", line = false)
        val unfiled = tools.filter { it.id == null && it.session == null }
        if (running != null) return Phase(PhaseKind.Tool, running.label, running.more + unfiled.size, line = true)
        unfiled.lastOrNull()?.let { return Phase(PhaseKind.Tool, "Running ${toolName(it.name)}", unfiled.size - 1, line = true) }
        val thought = stream?.kind == "thinking" && stream.text.isNotBlank()
        if (thought || working == "thinking") return Phase(PhaseKind.Thinking, "Thinking", line = !thought)
        return Phase(PhaseKind.Working, "Working", line = true)
    }
    companion object {
        internal const val BACKGROUND_LABEL = "Waiting for background work"
        private const val STREAM_CHARS = 40_000
        private val BLOCKED = mapOf("permission" to "Needs approval", "question" to "Waiting for your answer", "spec" to "Awaiting review")
        private val RETRY = Regex("retry|error|fail", RegexOption.IGNORE_CASE)
        private val CAMEL = Regex("([a-z0-9])([A-Z])")
        private val NON_WORD = Regex("[^a-zA-Z0-9]+")
        fun liveStatus(working: String, waiting: Boolean = false): Status = when {
            waiting || working == "waiting_for_tool_confirmation" -> Status.Waiting
            working == "streaming_assistant_message" -> Status.Responding
            working == "compacting_conversation" -> Status.Compacting
            working == "working" || working == "thinking" || working == "executing_tool" || working == "awaiting_background_work" -> Status.Pondering
            else -> Status.Idle
        }
        fun toolName(name: String): String = name.replace(CAMEL, "$1 $2").split(NON_WORD).filter { it.isNotEmpty() }
            .joinToString(" ") { it.replaceFirstChar(Char::uppercaseChar) }.ifEmpty { name }
        fun of(e: JsonElement?): ThreadLive? {
            val o = e as? JsonObject ?: return null
            val rev = o.long("rev") ?: return null; val at = o.long("at") ?: return null
            val status = Status.of(o.str("status")) ?: return null
            return ThreadLive(
                rev = rev, at = at, status = status, working = o.str("working") ?: "idle", label = o.str("label"),
                turnStartedAt = o.long("turnStartedAt"), phaseSince = o.long("phaseSince"), after = o.str("after"),
                stream = (o["stream"] as? JsonObject)?.let { s -> s.str("text")?.let { Stream(s.str("kind") ?: "text", it.take(STREAM_CHARS), s.long("since") ?: at) } },
                tools = (o["tools"] as? JsonArray)?.mapNotNull { t -> val obj = t as? JsonObject ?: return@mapNotNull null
                    val name = obj.str("name") ?: return@mapNotNull null
                    Tool(obj.str("id"), name, obj.long("startedAt") ?: at, obj.str("phase") ?: "running", obj.str("session"), obj.str("output")?.take(STREAM_CHARS), obj.long("more")?.toInt())
                }?.take(64).orEmpty(),
                waiting = (o["waiting"] as? JsonObject)?.let { Waiting(it.str("kind") ?: "other", it.str("toolId")) },
                settings = ThreadSessionSettings.of(o["settings"]),
                rewind = (o["rewind"] as? JsonObject)?.let { r -> r.str("entryId")?.let { Rewind(it, r.long("since") ?: at) } },
                side = (o["side"] as? JsonObject)?.str("text")?.take(STREAM_CHARS),
                context = (o["context"] as? JsonObject)?.let { c ->
                    val used = c.count("used") ?: return@let null
                    val limit = c.count("limit")?.takeIf { it > 0 } ?: return@let null
                    ContextUsage(used, limit)
                },
                contextPercent = o.count("contextPercent")?.takeIf { it <= 100 }?.toInt(),
            )
        }
    }
}
data class ThreadSessionSettings(val model: String? = null, val modelName: String? = null, val reasoningEffort: String? = null, val interactionMode: String? = null, val autonomyLevel: String? = null, val autonomyMode: String? = null) {
    companion object {
        fun of(e: JsonElement?): ThreadSessionSettings? = (e as? JsonObject)?.let {
            ThreadSessionSettings(it.str("model"), it.str("modelName"), it.str("reasoningEffort"), it.str("interactionMode"), it.str("autonomyLevel"), it.str("autonomyMode"))
        }
    }
}
class ThreadLiveState {
    var session: String? = null; private set
    var live: ThreadLive? = null; private set
    fun receive(sessionId: String?, next: ThreadLive): Boolean = receive(sessionId, next, sessionId)
    fun receive(sessionId: String?, next: ThreadLive, expectedSession: String?): Boolean {
        if (sessionId != expectedSession) return false
        val held = live
        if (held != null && sessionId == session && next.rev <= held.rev) return false
        session = sessionId; live = next; return true
    }
    fun clear() { session = null; live = null }
}
private fun JsonObject.long(k: String) = (this[k] as? JsonPrimitive)?.takeUnless { it is JsonNull }?.contentOrNull?.toDoubleOrNull()?.takeIf(Double::isFinite)?.toLong()
private fun JsonObject.str(k: String) = (this[k] as? JsonPrimitive)?.takeIf { it !is JsonNull && it.isString }?.content
private fun JsonObject.count(k: String) = (this[k] as? JsonPrimitive)?.takeUnless { it.isString }?.longOrNull?.takeIf { it in 0..9_007_199_254_740_991L }
