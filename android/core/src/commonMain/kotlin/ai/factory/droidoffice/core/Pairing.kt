package ai.factory.droidoffice.core
import kotlinx.serialization.Serializable
@Serializable data class PairingInvite(val name: String, val lanToken: String, val bases: List<String>, val version: Int = 1)
sealed interface InviteParse {
    data class Ok(val invite: PairingInvite) : InviteParse
    data class Invalid(val reason: String) : InviteParse
}
object Pairing {
    const val SCHEME = "droidoffice"
    const val HOST = "pair"
    private val TOKEN = Regex("^[A-Za-z0-9_\\-.~]{8,256}$")
    fun parse(raw: String): InviteParse {
        val candidate = extractLink(raw) ?: return InviteParse.Invalid("That doesn't look like an office link")
        if (candidate.startsWith("$SCHEME://", ignoreCase = true)) return parsePayload(candidate)
        val uri = parseUri(candidate) ?: return InviteParse.Invalid("That link is malformed")
        return when (uri.scheme?.lowercase()) {
            "http", "https" -> parseJoinUrl(candidate, uri)
            else -> InviteParse.Invalid("Unsupported link type")
        }
    }
    fun parseOrNull(raw: String): PairingInvite? = (parse(raw) as? InviteParse.Ok)?.invite
    private fun parsePayload(link: String): InviteParse {
        val rest = link.substring(SCHEME.length + 3)
        if (!rest.takeWhile { it != '?' && it != '/' && it != '#' }.equals(HOST, ignoreCase = true)) return InviteParse.Invalid("Not a pairing link")
        val query = queryParams(rest.substringAfter('?', "").substringBefore('#'))
        val version = query["v"]?.firstOrNull()?.toIntOrNull() ?: 1
        if (version > 1) return InviteParse.Invalid("This office is newer than the app: update the Droid Office companion")
        val token = query["t"]?.firstOrNull()?.trim().orEmpty()
        if (!TOKEN.matches(token)) return InviteParse.Invalid("The link has no pairing token")
        val bases = query["u"].orEmpty().mapNotNull(::normalizeBase).distinct()
        if (bases.isEmpty()) return InviteParse.Invalid("The link has no address to reach the office on")
        val name = query["name"]?.firstOrNull()?.trim()?.take(80).orEmpty().ifEmpty { hostLabel(bases.first()) }
        return InviteParse.Ok(PairingInvite(name = name, lanToken = token, bases = bases, version = version))
    }
    private fun parseJoinUrl(link: String, uri: UriParts): InviteParse {
        val base = normalizeBase(link) ?: return InviteParse.Invalid("That link has no host")
        val token = queryParams(uri.rawQuery)["t"]?.firstOrNull()?.trim().orEmpty()
        if (!TOKEN.matches(token)) return InviteParse.Invalid("That link has no join token (?t=)")
        return InviteParse.Ok(PairingInvite(name = hostLabel(base), lanToken = token, bases = listOf(base)))
    }
    fun normalizeBase(raw: String): String? {
        val uri = parseUri(raw.trim()) ?: return null
        val scheme = uri.scheme?.lowercase()?.takeIf { it == "http" || it == "https" } ?: return null
        val host = uri.host?.lowercase()?.takeIf { it.isNotBlank() } ?: return null
        val defaultPort = if (scheme == "http") 80 else 443
        return "$scheme://$host${if (uri.port == -1 || uri.port == defaultPort) "" else ":${uri.port}"}"
    }
    fun hostLabel(base: String): String = base.substringAfter("://")
    private fun extractLink(raw: String): String? {
        val text = raw.trim().ifEmpty { return null }; val lower = text.lowercase()
        val start = listOf("$SCHEME://", "https://", "http://").map { lower.indexOf(it) }.filter { it >= 0 }.minOrNull() ?: return null
        val payloadOnly = start == 0 && lower.startsWith("$SCHEME://") && '\n' !in text
        val end = if (payloadOnly) text.length else text.indexOfFirst(start) { it.isWhitespace() || it == '"' || it == '<' || it == '>' }
        return text.substring(start, end).trimEnd('.', ',', ')', ']', ';')
    }
    private inline fun String.indexOfFirst(from: Int, predicate: (Char) -> Boolean): Int {
        for (i in from until length) if (predicate(this[i])) return i
        return length
    }
    private fun queryParams(rawQuery: String?): Map<String, List<String>> {
        if (rawQuery.isNullOrEmpty()) return emptyMap()
        val out = linkedMapOf<String, MutableList<String>>()
        for (pair in rawQuery.split('&')) {
            if (pair.isEmpty()) continue
            val eq = pair.indexOf('=')
            val key = decode(if (eq < 0) pair else pair.substring(0, eq))
            out.getOrPut(key) { mutableListOf() }.add(if (eq < 0) "" else decode(pair.substring(eq + 1)))
        }
        return out
    }
    private fun decode(s: String): String = UrlDecoder.decodeOrNull(s) ?: s
}
