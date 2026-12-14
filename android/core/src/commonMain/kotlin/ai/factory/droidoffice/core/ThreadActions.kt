package ai.factory.droidoffice.core
import kotlin.math.abs
object ThreadActions {
    const val PREVIEW_CHARS = 160
    private val WS = Regex("""\s+""")
    private val UNITS = listOf("y" to 31_536_000L, "mo" to 2_592_000L, "w" to 604_800L, "d" to 86_400L, "h" to 3_600L, "m" to 60L)
    fun ago(at: Long, now: Long): String {
        val secs = (at - now) / 1000
        for ((unit, size) in UNITS) if (abs(secs) >= size) return (secs / size).let { n -> if (n < 0) "${-n}$unit ago" else "in $n$unit" }
        return "now"
    }
    fun preview(text: String): String = text.replace(WS, " ").trim().let { if (it.length <= PREVIEW_CHARS) it else it.take(PREVIEW_CHARS) + "…" }
    fun endsReply(rows: List<ThreadRow>, i: Int): Boolean {
        val m = rows.getOrNull(i) as? ThreadRow.Message ?: return false
        if (m.role != ThreadRole.Assistant) return false
        return rows.subList(i + 1, rows.size).firstOrNull { it is ThreadRow.Message }?.let { (it as ThreadRow.Message).role == ThreadRole.User } ?: true
    }
}
object ThreadSearch {
    data class Match(val rowId: String, val start: Int)
    fun find(rows: List<ThreadRow>, text: (ThreadRow) -> String?, query: String): List<Match> {
        val q = query.trim().ifEmpty { return emptyList() }
        val out = ArrayList<Match>()
        for (r in rows) {
            val body = text(r) ?: continue
            var at = body.indexOf(q, ignoreCase = true)
            while (at >= 0) { out += Match(r.id, at); at = body.indexOf(q, at + q.length, ignoreCase = true) }
        }
        return out
    }
    fun step(active: Int, count: Int, step: Int): Int = if (count == 0) 0 else (active + step).mod(count)
}
