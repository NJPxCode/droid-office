package ai.factory.droidoffice.core
object DroidQueue {
    data class Row(val text: String, val cut: Boolean, val more: Int)
    enum class Group { Steering, Queued }
    data class Pending(val group: Group, val row: Row)
    data class PendingSnapshot(val items: List<Pending>, val moreSteering: Int, val moreQueued: Int, val reviewActive: Boolean) {
        val queued get() = items.filter { it.group == Group.Queued }
        val steering get() = items.filter { it.group == Group.Steering }
        val total get() = items.size + moreSteering + moreQueued
    }
    const val CLEAR = "\u0018"
    const val CLEAR_INPUT = "\u0015"
    private val BOX_BOTTOM = Regex("""^\s*╰─+╯\s*$""")
    private val BOX_TOP = Regex("""^\s*╭─+╮\s*$""")
    private val INPUT_ROW = Regex("""^\s*│\s?[>!]""")
    private val STEERING_HEADING = Regex("""^\s*Steering messages:\s*$""")
    private val HEADING = Regex("""^\s*Queued messages:\s*$""")
    private val HINT = Regex("""Ctrl\+X to clear queue""")
    private val REVIEW_HINT = Regex("""Enter send now(?:\s*·)?\s+Ctrl\+D delete|Esc/Ctrl\+R exit""")
    private val HINT_WRAP = Regex("""^\s*(?:Ctrl\+R to modify queue|Ctrl\+G to pull top|↑↓ scroll|Enter send now|Ctrl\+D delete)(?:\s*(?:·|\s{2,})\s*(?:Ctrl\+G to pull top|Ctrl\+X to clear queue|Enter send now|Ctrl\+D delete|Esc/Ctrl\+R exit))*\s*$""")
    private val BUSY_TURN = Regex("""Press ESC to stop|Ctrl\+Enter to queue""")
    private val MORE = Regex("""^(.*?)\s*\((\d+) more lines?\)$""")
    private val MORE_STEERING = Regex("""^\+(\d+) more steering items?$""")
    private val MORE_QUEUED = Regex("""^\+(\d+) more queued items?$""")
    private val WS = Regex("""\s+""")
    private const val REACH = 48
    private fun lines(screen: ScreenState) = screen.lines.map { row -> row.joinToString("") { it.text } }
    fun read(screen: ScreenState): List<Row>? = read(lines(screen))
    fun readPending(screen: ScreenState): PendingSnapshot? = readPending(lines(screen))
    private fun inputBox(rows: List<String>): IntRange? {
        val bottom = rows.indexOfLast { BOX_BOTTOM.matches(it) }
        if (bottom < 0) return null
        val top = (bottom - 1 downTo maxOf(0, bottom - 40)).firstOrNull { BOX_TOP.matches(rows[it]) } ?: return null
        return if ((top + 1 until bottom).any { INPUT_ROW.containsMatchIn(rows[it]) }) top..bottom else null
    }
    private fun isHint(row: String) = HINT.containsMatchIn(row) || REVIEW_HINT.containsMatchIn(row)
    private fun row(raw: String): Row? {
        var text = raw.trim().ifEmpty { return null }; var more = 0
        MORE.matchEntire(text)?.let { text = it.groupValues[1]; more = it.groupValues[2].toIntOrNull() ?: 0 }
        val cut = text.endsWith("…")
        if (cut) text = text.dropLast(1).trimEnd()
        return Row(text, cut, more)
    }
    fun read(rows: List<String>): List<Row>? {
        val box = inputBox(rows) ?: return null; val top = box.first; val bottom = box.last
        val heading = (top - 1 downTo maxOf(0, top - REACH)).firstOrNull { HEADING.matches(rows[it]) } ?: return emptyList()
        val hintEnd = (top - 1 downTo heading + 1).firstOrNull { isHint(rows[it]) }
            ?: return if ((heading + 1 until bottom).any { BUSY_TURN.containsMatchIn(rows[it]) }) null else emptyList()
        if ((hintEnd + 1 until bottom).none { BUSY_TURN.containsMatchIn(rows[it]) }) return emptyList()
        var hint = hintEnd
        while (hint > heading + 1 && (isHint(rows[hint - 1]) || HINT_WRAP.matches(rows[hint - 1]))) hint--
        return (heading + 1 until hint).mapNotNull { i -> rows[i].trim().takeUnless { MORE_QUEUED.matches(it) }?.let(::row) }
    }
    fun readPending(rows: List<String>): PendingSnapshot? {
        val box = inputBox(rows) ?: return null; val top = box.first; val bottom = box.last
        val none = PendingSnapshot(emptyList(), 0, 0, false)
        val hintEnd = (top - 1 downTo maxOf(0, top - REACH)).firstOrNull { isHint(rows[it]) } ?: -1
        if (hintEnd < 0) {
            val h = (top - 1 downTo maxOf(0, top - REACH)).firstOrNull { STEERING_HEADING.matches(rows[it]) || HEADING.matches(rows[it]) }
            return if (h != null && (h + 1 until bottom).any { BUSY_TURN.containsMatchIn(rows[it]) }) null else none
        }
        if ((hintEnd + 1 until bottom).none { BUSY_TURN.containsMatchIn(rows[it]) }) return none
        var hint = hintEnd
        while (hint > 0 && hint - 1 >= top - REACH && (isHint(rows[hint - 1]) || HINT_WRAP.matches(rows[hint - 1]))) hint--
        val start = (maxOf(0, top - REACH) until hint).firstOrNull { STEERING_HEADING.matches(rows[it]) || HEADING.matches(rows[it]) } ?: return none
        val items = ArrayList<Pending>()
        var group = if (STEERING_HEADING.matches(rows[start])) Group.Steering else Group.Queued
        var moreSteering = 0; var moreQueued = 0
        for (i in start until hint) {
            val raw = rows[i]
            when {
                STEERING_HEADING.matches(raw) -> group = Group.Steering
                HEADING.matches(raw) -> group = Group.Queued
                else -> {
                    val t = raw.trim()
                    MORE_STEERING.matchEntire(t)?.let { moreSteering = it.groupValues[1].toIntOrNull() ?: 0 }
                        ?: MORE_QUEUED.matchEntire(t)?.let { moreQueued = it.groupValues[1].toIntOrNull() ?: 0 }
                        ?: row(t)?.let { items += Pending(group, it) }
                }
            }
        }
        return PendingSnapshot(items, moreSteering, moreQueued, !HINT.containsMatchIn(rows[hintEnd]))
    }
    private fun words(s: String) = s.replace(WS, " ").trim()
    fun showsAs(row: Row, text: String): Boolean {
        val first = words(text.lineSequence().firstOrNull { it.isNotBlank() }.orEmpty())
        val shown = words(row.text)
        return if (shown.isEmpty()) first.isEmpty() else if (row.cut) first.startsWith(shown) else first == shown
    }
}
