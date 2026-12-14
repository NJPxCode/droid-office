package ai.factory.droidoffice.core
import kotlinx.serialization.Serializable
@Serializable enum class WorkerLinkView { Tty, Thread }
@Serializable sealed interface DeepLinkTarget {
    @Serializable data class Worker(val workerId: String, val floorId: String? = null, val view: WorkerLinkView = WorkerLinkView.Thread) : DeepLinkTarget
    @Serializable data class Floor(val floorId: String) : DeepLinkTarget
    @Serializable data class Card(val cardId: String, val floorId: String? = null) : DeepLinkTarget
    @Serializable data class Question(val workerId: String, val floorId: String? = null, val questionId: String? = null) : DeepLinkTarget
}
data class OfficeRouteCandidate(val id: String, val bases: List<String>, val lastBase: String? = null)
@Serializable data class DeepLink(val target: DeepLinkTarget, val officeBase: String? = null, val officeId: String? = null) {
    fun pairingPrompt(): String = when (val t = target) {
        is DeepLinkTarget.Worker -> "Pair with your office to open worker ${t.workerId}."
        is DeepLinkTarget.Floor -> "Pair with your office to open floor ${t.floorId}."
        is DeepLinkTarget.Card -> "Pair with your office to open Whiteboard card ${t.cardId}."
        is DeepLinkTarget.Question -> "Pair with your office to answer ${t.workerId}’s question."
    }
    fun resolveOfficeId(offices: List<OfficeRouteCandidate>, activeId: String?): String? {
        if (offices.isEmpty()) return null
        officeId?.let { wanted -> return offices.firstOrNull { it.id == wanted }?.id }
        officeBase?.let { base -> offices.firstOrNull { base in it.bases || it.lastBase == base }?.let { return it.id }
            val wantedHost = hostOf(base)
            if (wantedHost != null) offices.filter { o -> (o.bases + listOfNotNull(o.lastBase)).any { hostOf(it) == wantedHost } }.singleOrNull()?.let { return it.id }
            return if (offices.size == 1) offices[0].id else null
        }
        return offices.firstOrNull { it.id == activeId }?.id ?: offices.firstOrNull()?.id
    }
    private fun hostOf(base: String) = parseUri(base)?.host?.lowercase()?.takeIf { it.isNotBlank() }
}
object DeepLinks {
    const val SCHEME = "droidoffice"
    private val ID = Regex("^[A-Za-z0-9_\\-:.]{1,128}$")
    private val ASK_COMPOSITE = Regex("^ask:([A-Za-z0-9_-]{1,64}):([A-Za-z0-9_\\-:.]{1,64}):([0-9a-f]{12}|permission|terminal)$")
    private val SHORT_HOSTS = setOf("worker", "floor", "card", "question", "ask")
    fun parse(raw: String): DeepLink? = extractCandidates(raw).firstNotNullOfOrNull(::parseCandidate)
    private fun parseCandidate(candidate: String): DeepLink? {
        val uri = parseUri(candidate) ?: return null
        val params = queryParams(uri.rawQuery)
        if ("t" in params) return null
        val (segments, implicitBase) = when (uri.scheme?.lowercase()) {
            SCHEME -> {
                val host = uri.host?.lowercase()?.takeUnless { it == Pairing.HOST } ?: return null
                val parts = splitPath(uri.rawPath) ?: return null
                val segs = when { host == "open" -> parts; host in SHORT_HOSTS -> listOf(host) + parts; else -> return null }
                segs to null
            }
            "http", "https" -> {
                val base = Pairing.normalizeBase(candidate) ?: return null
                val parts = splitPath(uri.rawPath) ?: return null
                if (parts.firstOrNull()?.lowercase() != "open") return null
                parts.drop(1) to base
            }
            else -> return null
        }
        if (segments.size != 2) return null
        val rawId = segments[1].trim()
        val floorParam = validId(params["floor"]?.firstOrNull())
        val askParam = validId(params["ask"]?.firstOrNull())
        val officeBase = params["u"]?.firstOrNull()?.let(Pairing::normalizeBase) ?: implicitBase
        val officeId = validId(params["office"]?.firstOrNull())
        val target: DeepLinkTarget = when (segments[0].lowercase()) {
            "worker" -> DeepLinkTarget.Worker(validId(rawId) ?: return null, floorParam, if (params["view"]?.firstOrNull()?.lowercase() == "tty") WorkerLinkView.Tty else WorkerLinkView.Thread)
            "floor" -> DeepLinkTarget.Floor(validId(rawId) ?: return null)
            "card" -> DeepLinkTarget.Card(validId(rawId) ?: return null, floorParam)
            "question", "ask" -> ASK_COMPOSITE.matchEntire(rawId)?.destructured?.let { (askFloor, askWorker) -> DeepLinkTarget.Question(askWorker, floorParam ?: askFloor, askParam ?: rawId)
            } ?: DeepLinkTarget.Question(validId(rawId) ?: return null, floorParam, askParam)
            else -> return null
        }
        return DeepLink(target, officeBase, officeId)
    }
    fun resolveFloorId(floors: List<FloorInfo>, ref: String): String? {
        val want = ref.trim().ifEmpty { return null }
        return floors.firstOrNull { it.id == want }?.id
            ?: floors.firstOrNull { it.id.equals(want, true) }?.id
            ?: floors.filter { it.name.equals(want, true) }.singleOrNull()?.id
    }
    private fun validId(raw: String?) = raw?.trim()?.takeIf { ID.matches(it) }
    private fun splitPath(rawPath: String?): List<String>? {
        if (rawPath.isNullOrEmpty()) return emptyList()
        return rawPath.split('/').filter { it.isNotEmpty() }.map { UrlDecoder.decodeOrNull(it, plusIsSpace = false) ?: return null }
    }
    private fun extractCandidates(raw: String): List<String> {
        val text = raw.trim().ifEmpty { return emptyList() }
        val lower = text.lowercase()
        val starts = mutableSetOf<Int>()
        for (prefix in listOf("$SCHEME://", "https://", "http://")) {
            var from = 0
            while (from < lower.length) {
                val idx = lower.indexOf(prefix, from).takeIf { it >= 0 } ?: break
                starts += idx; from = idx + prefix.length
            }
        }
        return starts.sorted().mapNotNull { start -> var end = start
            while (end < text.length && !text[end].isWhitespace() && text[end] !in "\"'<>") end++
            text.substring(start, end).trimEnd('.', ',', ')', ']', ';').takeIf { it.isNotEmpty() }
        }
    }
    private fun queryParams(rawQuery: String?): Map<String, List<String>> {
        if (rawQuery.isNullOrEmpty()) return emptyMap()
        val out = linkedMapOf<String, MutableList<String>>()
        for (pair in rawQuery.split('&')) {
            if (pair.isEmpty()) continue
            val eq = pair.indexOf('=')
            val key = UrlDecoder.decodeOrNull(if (eq < 0) pair else pair.substring(0, eq)) ?: continue
            val value = if (eq < 0) "" else UrlDecoder.decodeOrNull(pair.substring(eq + 1)) ?: continue
            out.getOrPut(key) { mutableListOf() }.add(value)
        }
        return out
    }
}
