package ai.factory.droidoffice.core
import kotlinx.serialization.json.*
enum class ActivityState(val wire: String) {
    Working("working"), Complete("complete"), Incomplete("incomplete"), Failed("failed"), Cancelled("cancelled");
    companion object { fun of(wire: String?) = entries.firstOrNull { it.wire == wire } }
}
enum class NoticeTone(val wire: String) {
    Quiet("quiet"), Danger("danger"), Attachment("attachment");
    companion object { fun of(wire: String?) = entries.firstOrNull { it.wire == wire } }
}
enum class ThreadCardKind(val wire: String) {
    Change("change"), Command("command"), Delegate("delegate");
    companion object { fun of(wire: String?) = entries.firstOrNull { it.wire == wire } }
}
enum class DiffLineKind(val wire: String) {
    Hunk("hunk"), Ctx("ctx"), Add("add"), Del("del"), Note("note");
    companion object { fun of(wire: String?) = entries.firstOrNull { it.wire == wire } }
}
enum class FileChangeKind(val wire: String) {
    Added("added"), Modified("modified"), Deleted("deleted");
    companion object { fun of(wire: String?) = entries.firstOrNull { it.wire == wire } }
}
enum class TurnOutcome(val wire: String) {
    Completed("completed"), Cancelled("cancelled"), Failed("failed");
    companion object { fun of(wire: String?) = entries.firstOrNull { it.wire == wire } }
}
data class ThreadDiffLine(val kind: DiffLineKind, val text: String, val oldLine: Int? = null, val newLine: Int? = null)
data class ThreadFileChange(val path: String, val shortPath: String, val kind: FileChangeKind, val additions: Int, val deletions: Int, val generated: Boolean, val truncated: Boolean = false, val lines: List<ThreadDiffLine> = emptyList(), val open: Boolean? = null)
data class ThreadCommandMeta(val command: String, val summary: String? = null)
data class ThreadDelegationMeta(val agent: String, val role: String? = null, val summary: String, val workerId: String? = null, val workerName: String? = null, val branch: String? = null)
data class ThreadArgumentsRef(val label: String, val field: String? = null) {
    fun text(input: String?): String {
        val raw = input?.trim().orEmpty()
        val key = field ?: return raw
        val value = runCatching { Json.parseToJsonElement(raw) }.getOrNull() ?: return raw
        val picked = if (key == ".") value else (value as? JsonObject)?.get(key)
        return (picked as? JsonPrimitive)?.takeIf { it.isString }?.content?.trim() ?: raw
    }
}
data class ThreadModelAction(
    val id: String, val title: String, val detail: String? = null, val category: String, val state: ActivityState,
    val status: String, val causedBy: String? = null, val arguments: ThreadArgumentsRef? = null, val result: String,
    val open: Boolean = false, val card: ThreadCardKind? = null, val changes: List<ThreadFileChange>? = null,
    val command: ThreadCommandMeta? = null, val delegation: ThreadDelegationMeta? = null, val icon: String? = null,
    val verb: String? = null, val subject: String? = null, val failedLabel: String? = null,
)
sealed interface ThreadSegment {
    val id: String
    data class Explore(override val id: String, val blockIds: List<String>, val actionIds: List<String>, val action: String, val details: String, val providers: List<String> = emptyList(), val live: Boolean, val open: Boolean) : ThreadSegment
    data class Thought(val blockId: String) : ThreadSegment { override val id get() = blockId }
    data class Tool(val blockId: String, val actionId: String) : ThreadSegment { override val id get() = actionId }
    data class Repeat(override val id: String, val actionIds: List<String>, val summaries: List<String>, val times: Int, val live: Boolean, val open: Boolean) : ThreadSegment
    data class Tasks(override val id: String, val actionIds: List<String>, val label: String, val settled: Int, val failed: Int, val live: Boolean, val open: Boolean) : ThreadSegment
    data class Step(override val id: String, val actionIds: List<String>, val label: String, val count: Int, val failed: Int, val live: Boolean, val open: Boolean) : ThreadSegment
}
data class ThreadFailure(val id: String, val title: String, val preview: String)
data class ThreadToolGroup(val id: String, val blockIds: List<String>, val label: String, val state: ActivityState, val live: Boolean, val open: Boolean = false, val files: Int = 0, val additions: Int = 0, val deletions: Int = 0)
data class ThreadTurnFold(val id: String, val first: Boolean, val current: Boolean, val outcome: TurnOutcome? = null, val durationMs: Long? = null, val label: String, val pinned: List<String> = emptyList())
data class PlanStep(val done: Boolean, val active: Boolean, val text: String)
data class ActivePlan(val steps: List<PlanStep>, val done: Int, val total: Int, val current: String? = null, val allDone: Boolean, val stale: Boolean)
sealed interface ThreadBlock {
    val id: String; val live: Boolean; val open: Boolean
    data class Thought(override val id: String, val preview: String, override val live: Boolean, override val open: Boolean = false) : ThreadBlock
    data class Tools(override val id: String, val label: String, val state: ActivityState, override val live: Boolean, override val open: Boolean = false, val card: ThreadCardKind? = null, val actions: List<ThreadModelAction>) : ThreadBlock
}
sealed interface ThreadRow {
    val id: String; val from: Long; val to: Long; val sourceIds: List<String>
    data class Message(override val id: String, override val from: Long, override val to: Long, val role: ThreadRole, val startsTurn: Boolean) : ThreadRow { override val sourceIds get() = listOf(id) }
    data class Notice(override val id: String, override val from: Long, override val to: Long, val role: ThreadRole, val text: String, val tone: NoticeTone) : ThreadRow { override val sourceIds get() = listOf(id) }
    data class Activity(
        override val id: String, override val from: Long, override val to: Long, override val sourceIds: List<String>,
        val label: String, val state: ActivityState, val live: Boolean, val open: Boolean = false,
        val status: String? = null, val running: String? = null, val runningMore: Int = 0,
        val failed: List<ThreadFailure> = emptyList(), val blocks: List<ThreadBlock> = emptyList(),
        val groups: List<ThreadToolGroup> = emptyList(), val segments: List<ThreadSegment> = emptyList(),
        val stepSegments: List<ThreadSegment> = emptyList(), val turn: ThreadTurnFold? = null,
    ) : ThreadRow
}
data class ThreadPresentation(val version: Int, val rows: List<ThreadRow>) {
    companion object {
        const val VERSION = 1
        fun of(e: JsonElement?): ThreadPresentation? {
            val o = e as? JsonObject ?: return null
            val version = o.int("version") ?: 0
            return ThreadPresentation(version, if (version == VERSION) (o["rows"] as? JsonArray)?.mapNotNull(::row).orEmpty() else emptyList())
        }
        fun row(e: JsonElement): ThreadRow? {
            val o = e as? JsonObject ?: return null
            val id = o.nonEmpty("id") ?: return null
            val from = o.long("from") ?: return null
            val to = o.long("to") ?: return null
            return when (o.str("kind")) {
                "message" -> ThreadRow.Message(id, from, to, ThreadRole.of(o.str("role")) ?: return null, o.bool("startsTurn") ?: false)
                "notice" -> ThreadRow.Notice(id, from, to, ThreadRole.of(o.str("role")) ?: return null, o.str("text").orEmpty(), NoticeTone.of(o.str("tone")) ?: return null)
                "activity" -> ThreadRow.Activity(
                    id = id, from = from, to = to, sourceIds = o.strings("sourceIds"), label = o.str("label").orEmpty(),
                    state = ActivityState.of(o.str("state")) ?: return null, live = o.bool("live") ?: false, open = o.bool("open") ?: false,
                    status = o.str("status"), running = o.str("running"), runningMore = o.int("runningMore") ?: 0,
                    failed = (o["failed"] as? JsonArray)?.mapNotNull(::failure).orEmpty(),
                    blocks = (o["blocks"] as? JsonArray)?.mapNotNull(::block).orEmpty(),
                    groups = (o["groups"] as? JsonArray)?.mapNotNull(::group).orEmpty(),
                    segments = (o["segments"] as? JsonArray)?.mapNotNull(::segment).orEmpty(),
                    stepSegments = (o["stepSegments"] as? JsonArray)?.mapNotNull(::segment).orEmpty(),
                    turn = (o["turn"] as? JsonObject)?.let(::turnFold),
                )
                else -> null
            }
        }
        internal fun segment(e: JsonElement): ThreadSegment? {
            val o = e as? JsonObject ?: return null
            return when (o.str("kind")) {
                "explore" -> ThreadSegment.Explore(o.nonEmpty("id") ?: return null, o.strings("blockIds"), o.strings("actionIds"), o.str("action").orEmpty(), o.str("details").orEmpty(), o.strings("providers"), o.bool("live") ?: false, o.bool("open") ?: false)
                "thought" -> ThreadSegment.Thought(o.nonEmpty("blockId") ?: return null)
                "tool" -> ThreadSegment.Tool(o.nonEmpty("blockId") ?: return null, o.nonEmpty("actionId") ?: return null)
                "repeat" -> ThreadSegment.Repeat(o.nonEmpty("id") ?: return null, o.strings("actionIds"), o.strings("summaries"), o.int("times") ?: 0, o.bool("live") ?: false, o.bool("open") ?: false)
                "tasks" -> ThreadSegment.Tasks(o.nonEmpty("id") ?: return null, o.strings("actionIds"), o.str("label").orEmpty(), o.int("settled") ?: 0, o.int("failed") ?: 0, o.bool("live") ?: false, o.bool("open") ?: false)
                "step" -> ThreadSegment.Step(o.nonEmpty("id") ?: return null, o.strings("actionIds"), o.str("label").orEmpty(), o.int("count") ?: 0, o.int("failed") ?: 0, o.bool("live") ?: false, o.bool("open") ?: false)
                else -> null
            }
        }
        internal fun group(e: JsonElement): ThreadToolGroup? {
            val o = e as? JsonObject ?: return null
            return ThreadToolGroup(o.nonEmpty("id") ?: return null, o.strings("blockIds"), o.str("label").orEmpty(), ActivityState.of(o.str("state")) ?: return null, o.bool("live") ?: false, o.bool("open") ?: false, o.int("files") ?: 0, o.int("additions") ?: 0, o.int("deletions") ?: 0)
        }
        internal fun block(e: JsonElement): ThreadBlock? {
            val o = e as? JsonObject ?: return null
            val id = o.nonEmpty("id") ?: return null
            return when (o.str("kind")) {
                "thought" -> ThreadBlock.Thought(id, o.str("preview").orEmpty(), o.bool("live") ?: false, o.bool("open") ?: false)
                "tools" -> ThreadBlock.Tools(id, o.str("label").orEmpty(), ActivityState.of(o.str("state")) ?: return null, o.bool("live") ?: false, o.bool("open") ?: false, ThreadCardKind.of(o.str("card")), (o["actions"] as? JsonArray)?.mapNotNull(::action).orEmpty())
                else -> null
            }
        }
        internal fun action(e: JsonElement): ThreadModelAction? {
            val o = e as? JsonObject ?: return null
            return ThreadModelAction(
                id = o.nonEmpty("id") ?: return null, title = o.str("title").orEmpty(), detail = o.str("detail"),
                category = o.str("category") ?: "other", state = ActivityState.of(o.str("state")) ?: return null,
                status = o.str("status").orEmpty(), causedBy = o.str("causedBy"),
                arguments = (o["arguments"] as? JsonObject)?.let { a -> a.str("label")?.let { ThreadArgumentsRef(it, a.str("field")) } },
                result = o.str("result") ?: "Result", open = o.bool("open") ?: false, card = ThreadCardKind.of(o.str("card")),
                changes = (o["changes"] as? JsonArray)?.mapNotNull(::fileChange),
                command = (o["command"] as? JsonObject)?.let { c -> c.str("command")?.let { ThreadCommandMeta(it, c.str("summary")) } },
                delegation = (o["delegation"] as? JsonObject)?.let { d -> ThreadDelegationMeta(d.str("agent") ?: return@let null, d.str("role"), d.str("summary") ?: return@let null, d.str("workerId"), d.str("workerName"), d.str("branch")) },
                icon = o.str("icon"), verb = o.str("verb"), subject = o.str("subject"), failedLabel = o.str("failedLabel"),
            )
        }
        private fun fileChange(e: JsonElement): ThreadFileChange? {
            val o = e as? JsonObject ?: return null
            val path = o.str("path") ?: return null
            return ThreadFileChange(
                path = path, shortPath = o.str("shortPath") ?: path, kind = FileChangeKind.of(o.str("kind")) ?: return null,
                additions = o.int("additions") ?: 0, deletions = o.int("deletions") ?: 0, generated = o.bool("generated") ?: false,
                truncated = o.bool("truncated") ?: false, lines = (o["lines"] as? JsonArray)?.mapNotNull(::diffLine).orEmpty(), open = o.bool("open"),
            )
        }
        private fun diffLine(e: JsonElement): ThreadDiffLine? {
            val o = e as? JsonObject ?: return null
            return ThreadDiffLine(DiffLineKind.of(o.str("kind")) ?: return null, o.str("text") ?: return null, o.int("oldLine"), o.int("newLine"))
        }
        private fun turnFold(o: JsonObject): ThreadTurnFold? = ThreadTurnFold(o.nonEmpty("id") ?: return null, o.bool("first") ?: false, o.bool("current") ?: false, TurnOutcome.of(o.str("outcome")), o.long("durationMs"), o.str("label").orEmpty(), o.strings("pinned"))
        internal fun failure(e: JsonElement): ThreadFailure? {
            val o = e as? JsonObject ?: return null
            return ThreadFailure(o.str("id") ?: return null, o.str("title").orEmpty(), o.str("preview").orEmpty())
        }
        private fun JsonObject.str(k: String) = (this[k] as? JsonPrimitive)?.takeIf { it !is JsonNull && it.isString }?.content
        private fun JsonObject.nonEmpty(k: String) = str(k)?.takeIf { it.isNotEmpty() }
        private fun JsonObject.bool(k: String) = (this[k] as? JsonPrimitive)?.booleanOrNull
        private fun JsonObject.long(k: String) = (this[k] as? JsonPrimitive)?.let { it.longOrNull ?: it.contentOrNull?.toDoubleOrNull()?.toLong() }
        private fun JsonObject.int(k: String) = (this[k] as? JsonPrimitive)?.let { it.intOrNull ?: it.contentOrNull?.toDoubleOrNull()?.toInt() }
        private fun JsonObject.strings(k: String) = (this[k] as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content }.orEmpty()
    }
}
enum class ThreadSupport(val title: String?, val message: String?) {
    Supported(null, null),
    OlderOffice("Update Droid Office", "Update Droid Office on your computer to read this Thread here. Raw TTY still works."),
    NewerOffice("Update the app", "Update the app to read this Thread. Raw TTY still works.");
    companion object {
        fun of(p: ThreadPresentation?): ThreadSupport = when {
            p == null -> OlderOffice
            p.version == ThreadPresentation.VERSION -> Supported
            p.version > ThreadPresentation.VERSION -> NewerOffice
            else -> OlderOffice
        }
    }
}
