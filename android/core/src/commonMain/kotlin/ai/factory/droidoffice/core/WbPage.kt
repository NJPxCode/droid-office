package ai.factory.droidoffice.core
import kotlinx.serialization.json.*
import kotlin.math.floor
import kotlin.random.Random
sealed interface WbPageMsg {
    data object Ready : WbPageMsg
    data class Ops(val id: Long, val ops: List<JsonObject>, val what: String, val action: String? = null, val ping: String? = null) : WbPageMsg
    data class Comment(val anchor: JsonObject, val point: WbPoint) : WbPageMsg
    data class Sticky(val id: String) : WbPageMsg
    data class Thread(val id: String) : WbPageMsg
    data class Shortcut(val key: String) : WbPageMsg
}
sealed interface WbRoute {
    data object Asset : WbRoute
    data class Card(val cap: String, val path: String) : WbRoute
    data class File(val hash: String) : WbRoute
    data object Refused : WbRoute
    data object Network : WbRoute
}
data class WbByteRange(val start: Long, val end: Long) {
    val length: Long get() = end - start + 1
    fun contentRange(size: Long) = "bytes $start-$end/$size"
}
sealed interface WbRangeAnswer {
    data object Whole : WbRangeAnswer
    data class Part(val range: WbByteRange) : WbRangeAnswer
    data object Unsatisfiable : WbRangeAnswer
}
class WbFetched(val code: Int, val type: String?, val headers: Map<String, String>, val body: ByteArray)
class WbAnswer(val code: Int, val reason: String, val mime: String, val charset: String?, val headers: Map<String, String>, val body: ByteArray, val offset: Int, val length: Int)
object WbPage {
    const val HOST = "appassets.androidplatform.net"
    const val ORIGIN = "https://$HOST"
    const val PAGE = "$ORIGIN/assets/whiteboard/index.html"
    private const val ASSETS = "/assets/whiteboard/"
    const val FONT = "/fonts/geist.ttf"
    private val CAP = Regex("^[ks][A-Za-z0-9_-]{20,80}$")
    private val HASH = Regex("^[0-9a-f]{64}$")
    private val SECRET_ALPHABET = ('a'..'z') + ('A'..'Z') + ('0'..'9')
    private val KEEP = setOf("content-security-policy", "x-content-type-options", "referrer-policy", "permissions-policy", "access-control-allow-origin", "cache-control")
    val PAGE_OPS = setOf(
        "state.set", "state.merge", "state.del", "state.action", "sticky.add", "sticky.move", "sticky.reattach",
        "sticky.rm", "sticky.edit", "picture.add", "picture.move", "picture.reattach", "picture.rm", "comment.reattach", "marks.resolve",
    )
    fun newSecret(random: Random = Random.Default): String = (1..32).map { SECRET_ALPHABET[random.nextInt(SECRET_ALPHABET.size)] }.joinToString("")
    fun route(scheme: String?, host: String?, path: String?, secret: String): WbRoute {
        if (!scheme.equals("https", true) || !host.equals(HOST, true)) return WbRoute.Network
        val p = path ?: return WbRoute.Refused
        if ((p.startsWith(ASSETS) && !p.contains("..")) || p == FONT) return WbRoute.Asset
        if (p.startsWith("/card/")) {
            val rest = p.removePrefix("/card/")
            val slash = rest.indexOf('/')
            val cap = if (slash < 0) rest else rest.substring(0, slash)
            return if (CAP.matches(cap)) WbRoute.Card(cap, if (slash < 0) "" else rest.substring(slash + 1)) else WbRoute.Refused
        }
        if (p.startsWith("/file/")) {
            val parts = p.removePrefix("/file/").split('/')
            return if (parts.size == 2 && secret.isNotEmpty() && constantTimeEquals(parts[0], secret) && HASH.matches(parts[1])) WbRoute.File(parts[1]) else WbRoute.Refused
        }
        return WbRoute.Refused
    }
    fun range(header: String?, size: Long): WbRangeAnswer {
        val h = header?.trim()?.takeIf { it.startsWith("bytes=", true) } ?: return WbRangeAnswer.Whole
        val spec = h.substring(6).trim()
        val dash = spec.indexOf('-')
        if (spec.contains(',') || dash < 0) return WbRangeAnswer.Whole
        val first = spec.substring(0, dash).trim(); val last = spec.substring(dash + 1).trim()
        if (first.isEmpty()) {
            val suffix = last.toLongOrNull()?.takeIf { it > 0 } ?: return WbRangeAnswer.Whole
            return if (size == 0L) WbRangeAnswer.Unsatisfiable else WbRangeAnswer.Part(WbByteRange(maxOf(0, size - suffix), size - 1))
        }
        val start = first.toLongOrNull()?.takeIf { it >= 0 } ?: return WbRangeAnswer.Whole
        val end = if (last.isEmpty()) size - 1 else last.toLongOrNull()?.takeIf { it >= start } ?: return WbRangeAnswer.Whole
        return if (start >= size) WbRangeAnswer.Unsatisfiable else WbRangeAnswer.Part(WbByteRange(start, minOf(end, size - 1)))
    }
    fun answer(fetched: WbFetched?, range: String?): WbAnswer {
        if (fetched == null) return empty(502, "Bad Gateway")
        val type = fetched.type?.takeIf { it.isNotBlank() } ?: "application/octet-stream"
        val mime = type.substringBefore(';').trim().lowercase()
        val charset = type.split(';').drop(1).map { it.trim() }.firstOrNull { it.startsWith("charset=", true) }?.substringAfter('=')?.trim('"', ' ')
        val headers = fetched.headers.filterKeys { it.lowercase() in KEEP }.mapKeys { it.key.lowercase() } + ("x-content-type-options" to "nosniff")
        val code = fetched.code
        if (code !in 200..299) return WbAnswer(if (code in 300..399 || code !in 100..599) 502 else code, reason(code), mime, charset, headers, fetched.body, 0, fetched.body.size)
        val size = fetched.body.size.toLong()
        val whole = headers + ("accept-ranges" to "bytes")
        if (code != 200) return WbAnswer(code, reason(code), mime, charset, whole, fetched.body, 0, fetched.body.size)
        return when (val r = range(range, size)) {
            WbRangeAnswer.Whole -> WbAnswer(200, "OK", mime, charset, whole, fetched.body, 0, fetched.body.size)
            WbRangeAnswer.Unsatisfiable -> WbAnswer(416, reason(416), mime, charset, whole + ("content-range" to "bytes */$size"), ByteArray(0), 0, 0)
            is WbRangeAnswer.Part -> WbAnswer(206, reason(206), mime, charset, whole + ("content-range" to r.range.contentRange(size)), fetched.body, 0, (r.range.end + 1).toInt())
        }
    }
    fun empty(code: Int, reason: String) = WbAnswer(code, reason, "text/plain", "utf-8", mapOf("x-content-type-options" to "nosniff"), ByteArray(0), 0, 0)
    private fun reason(code: Int) = when (code) {
        200 -> "OK"; 206 -> "Partial Content"; 400 -> "Bad Request"; 403 -> "Forbidden"; 404 -> "Not Found"
        416 -> "Range Not Satisfiable"; in 300..399 -> "Bad Gateway"; in 500..599 -> "Server Error"; else -> "Error"
    }
    fun decode(json: String, cardId: String): WbPageMsg? {
        val o = runCatching { OfficeJson.parseToJsonElement(json) as? JsonObject }.getOrNull() ?: return null
        return when (o.text("t")) {
            "ready" -> WbPageMsg.Ready
            "ops" -> {
                val id = o.number("id")?.takeIf { it >= 0 && it == floor(it) }?.toLong() ?: return null
                val ops = (o["ops"] as? JsonArray).orEmpty().mapNotNull { it as? JsonObject }.filter { it.text("op") in PAGE_OPS && it.text("card") == cardId }
                WbPageMsg.Ops(id, ops, o.text("what")?.takeIf { it.isNotBlank() } ?: "Saving it", o.text("action")?.takeIf { it.isNotBlank() }, o.text("ping")?.takeIf { it.isNotBlank() })
            }
            "comment" -> {
                val anchor = o["anchor"] as? JsonObject ?: return null
                val point = anchor["point"] as? JsonObject ?: return null
                val x = point.number("x") ?: return null; val y = point.number("y") ?: return null
                if (anchor.text("kind") != "point" && anchor.text("kind") != "element") null else WbPageMsg.Comment(anchor, WbPoint(x, y))
            }
            "sticky" -> o.text("id")?.let(WbPageMsg::Sticky)
            "thread" -> o.text("id")?.let(WbPageMsg::Thread)
            "shortcut" -> o.text("key")?.takeIf { it == "m" || it == "f" }?.let(WbPageMsg::Shortcut)
            else -> null
        }
    }
    fun open(card: JsonObject, rev: Long, cap: String?, secret: String, mode: String, live: Boolean, changed: Set<String>, widthDp: Float) = call("open") {
        put("card", card); put("rev", rev); put("cap", cap?.let(::JsonPrimitive) ?: JsonNull); put("secret", secret)
        put("mode", mode); put("live", live); putJsonArray("changed") { changed.sorted().forEach { add(JsonPrimitive(it)) } }; put("widthDp", widthDp)
    }
    fun card(card: JsonObject, rev: Long, cap: String?, changed: Set<String>) = call("card") {
        put("card", card); put("rev", rev); put("cap", cap?.let(::JsonPrimitive) ?: JsonNull); putJsonArray("changed") { changed.sorted().forEach { add(JsonPrimitive(it)) } }
    }
    fun done(id: Long, ok: Boolean, rev: Long) = call("done") { put("id", id); put("ok", ok); put("rev", rev) }
    fun pick(kind: String, id: String) = call("pick") { put("kind", kind); put("id", id) }
    fun picture(file: WbFileRef, w: Int, h: Int) = call("picture") {
        putJsonObject("file") { put("hash", file.hash); put("size", file.size); put("mime", file.mime) }; put("w", w); put("h", h)
    }
    fun mode(mode: String) = call("mode") { put("mode", mode) }
    fun live(live: Boolean) = call("live") { put("live", live) }
    fun draft(point: WbPoint?) = call("draft") { put("point", point?.let { buildJsonObject { put("x", it.x); put("y", it.y) } } ?: JsonNull) }
    fun focus(id: String) = call("focus") { put("id", id) }
    fun width(widthDp: Float) = call("width") { put("widthDp", widthDp) }
    fun seek(seconds: Double) = call("seek") { put("seconds", seconds) }
    fun buttons(target: ButtonTarget) = call("buttons") {
        when (target) {
            is ButtonTarget.To -> put("to", target.name)
            is ButtonTarget.No -> { put("to", JsonNull); put("reason", target.reason) }
        }
    }
    private inline fun call(t: String, crossinline body: JsonObjectBuilder.() -> Unit) = "window.board&&board.receive(" + buildJsonObject { put("t", t); body() } + ")"
    private fun JsonObject.text(k: String) = (this[k] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
    private fun JsonObject.number(k: String) = (this[k] as? JsonPrimitive)?.takeIf { !it.isString }?.contentOrNull?.toDoubleOrNull()?.takeIf(Double::isFinite)
    private fun constantTimeEquals(a: String, b: String): Boolean {
        if (a.length != b.length) return false
        var diff = 0; for (i in a.indices) diff = diff or (a[i].code xor b[i].code)
        return diff == 0
    }
}
