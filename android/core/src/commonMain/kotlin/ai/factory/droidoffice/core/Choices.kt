package ai.factory.droidoffice.core
import kotlinx.serialization.Serializable
import kotlin.math.abs
@Serializable data class Choice(val number: Int, val label: String, val description: String? = null, val selected: Boolean? = null)
@Serializable data class Menu(val question: String?, val choices: List<Choice>, val pointer: Int?, val freeText: Boolean = false, val multiSelect: Boolean = false, val review: List<String>? = null)
object Choices {
    private val OPTION = Regex("""^([>❯›▸▶→●◉]\s*)?([1-9])[.)]\s+(\S.*)$""")
    private val CHECKBOX = Regex("""^\[([ xX✓✔])]\s*(.*)$""")
    private val FREE_TEXT = Regex("""^([>❯›▸▶→●◉]\s*)?(\[[ xX✓✔]]\s*)?(or\s+)?type your own answer""", RegexOption.IGNORE_CASE)
    private val OTHER = Regex("""^other\b|type (your|an?) (own )?answer""", RegexOption.IGNORE_CASE)
    private val BORDERS = charArrayOf('│', '┃', '║', '|', ' ', '\u00A0')
    private val EDGE = charArrayOf('│', '┃', '║', '|')
    private val QUESTION_BOUNDARY = Regex("""Ask User|[→●○]|\[question]|^(?:[~/]|https?://)""", RegexOption.IGNORE_CASE)
    private val QUESTION_MARK = Regex("""\?(\s|$)""")
    private val REVIEW_FOOTER = Regex("""^(?:←/⇧Tab Edit answers\s*[•·]\s*Enter Submit\s*(?:[•·]\s*)?ESC stop agent|Enter submit(?:(?:\s*[•·]\s*|\s+)(?:(?:←/)?⇧Tab edit|← edit|Esc (?:stop Droid|stop agent|back)|Ctrl\+X skip))+)$""", RegexOption.IGNORE_CASE)
    private val REVIEW_SUBMIT = Regex("""^[❯›>]\s+Submit answers$""")
    private val TEXT_ROW = Regex("""Enter (Submit|Add) answer|back to options|\bEnter add\b|⇧Enter newline""", RegexOption.IGNORE_CASE)
    private val ACTION_ROW = Regex("""^([>❯›▸▶→●◉]\s*)?(Next|Submit)(\s.*)?$""", RegexOption.IGNORE_CASE)
    private const val MAX_TRAILING = 6
    private const val MAX_GAP = 2
    private const val QUESTION_REACH = 48
    private fun questionBoundary(line: String) = line.isBlank() || OPTION.matches(line) || QUESTION_BOUNDARY.containsMatchIn(line) || line.none(Char::isLetter)
    private fun indent(raw: String) = raw.trimStart(*EDGE).let { it.length - it.trimStart(' ', '\u00A0').length }
    fun read(screen: ScreenState): Menu? = read(screen.lines.map { row -> row.joinToString("") { it.text } })
    fun read(lines: List<String>): Menu? {
        val clean = lines.map { it.trim(*BORDERS) }
        val lastContent = clean.indexOfLast { it.isNotBlank() }.takeIf { it >= 0 } ?: return null
        val review = clean.indexOfLast { it == "Review your answers" }
        if (review >= 0) {
            val submit = clean.indexOfLast { REVIEW_SUBMIT.matches(it) }
            if (submit > review) {
                val summary = clean.subList(review + 1, submit).filter { it.isNotBlank() }
                val footer = clean.subList(submit + 1, lastContent + 1).filter { it.isNotBlank() }.joinToString(" ")
                if (summary.any { it.startsWith("→ ") && it.removePrefix("→ ").isNotBlank() } && REVIEW_FOOTER.matches(footer))
                    return Menu("Review your answers", listOf(Choice(1, "Submit answers")), 0, review = summary)
            }
        }
        val last = clean.indexOfLast(OPTION::matches).takeIf { it >= 0 } ?: return null
        if ((last + 1..lastContent).count { clean[it].isNotBlank() && indent(lines[it]) <= indent(lines[last]) } > MAX_TRAILING) return null
        val found = ArrayList<Pair<Int, MatchResult>>()
        val gapLimit = if (indent(lines[last]) > 0) 24 else MAX_GAP
        var expect = OPTION.matchEntire(clean[last])!!.groupValues[2].toInt(); var gap = 0; var i = last
        while (i >= 0 && expect >= 1) {
            val m = OPTION.matchEntire(clean[i])
            if (m != null && m.groupValues[2].toInt() == expect) { found += i to m; expect--; gap = 0 }
            else if (m != null || (clean[i].isNotBlank() && ++gap > gapLimit)) break
            i--
        }
        if (expect != 0 || found.size < 2) return null
        found.reverse()
        val choices = found.mapIndexed { k, (row, m) -> val end = if (k + 1 < found.size) found[k + 1].first else lines.size
            val optIndent = indent(lines[row]) + m.groupValues[1].length
            val desc = (row + 1 until end).asSequence().takeWhile { clean[it].isNotBlank() && !FREE_TEXT.containsMatchIn(clean[it]) && indent(lines[it]) > optIndent }.map { clean[it] }.joinToString(" ")
            val label = m.groupValues[3].trim()
            val cb = CHECKBOX.matchEntire(label)
            Choice(m.groupValues[2].toInt(), cb?.groupValues?.get(2) ?: label, desc.ifBlank { null }, cb?.groupValues?.get(1)?.let { it != " " })
        }
        val pointer = found.indices.filter { found[it].second.groupValues[1].isNotEmpty() }.singleOrNull()
        val top = found.first().first
        val question = (top - 1 downTo maxOf(0, top - QUESTION_REACH)).firstOrNull { QUESTION_MARK.containsMatchIn(clean[it]) && clean[it].any(Char::isLetter) }?.let { anchor ->
            var end = anchor; while (end + 1 < top && !questionBoundary(clean[end + 1])) end++
            var start = anchor; while (start > maxOf(0, top - QUESTION_REACH) && !questionBoundary(clean[start - 1])) start--
            clean.subList(start, end + 1).joinToString(" ")
        }
        val multiSelect = choices.any { it.selected != null }
        if (multiSelect && choices.any { it.selected == null }) return null
        val freeText = clean.drop(last + 1).any { FREE_TEXT.containsMatchIn(it) || TEXT_ROW.containsMatchIn(it) || (multiSelect && ACTION_ROW.matches(it)) }
        return Menu(question, choices, pointer, freeText, multiSelect)
    }
    fun keys(menu: Menu, choice: Choice): String {
        require(!menu.multiSelect) { "A checkbox menu requires the complete desired selection" }
        val at = menu.pointer ?: return choice.number.toString()
        val target = menu.choices.indexOf(choice).takeIf { it >= 0 } ?: return choice.number.toString()
        val delta = target - at
        return (if (delta < 0) Keys.UP else Keys.DOWN).repeat(abs(delta)) + Keys.ENTER
    }
    fun takesText(menu: Menu): Boolean = menu.freeText || menu.choices.any { OTHER.containsMatchIn(it.label) }
    fun textKeys(menu: Menu, text: String): String? {
        if (menu.multiSelect) return null
        val line = text.replace(Regex("""[\r\n]+"""), " ").trim().ifEmpty { return null }
        menu.choices.firstOrNull { OTHER.containsMatchIn(it.label) }?.let { return keys(menu, it) + line + Keys.ENTER }
        return if (menu.freeText) Keys.DOWN.repeat(menu.choices.size - (menu.pointer ?: 0)) + line + Keys.ENTER else null
    }
    fun toTextRow(menu: Menu): String? = if (menu.freeText && !menu.multiSelect) Keys.DOWN.repeat(menu.choices.size - (menu.pointer ?: 0)) else null
    fun onTextRow(lines: List<String>): Boolean = lines.filter { it.isNotBlank() }.takeLast(MAX_TRAILING).any { TEXT_ROW.containsMatchIn(it) }
    fun onTextRow(screen: ScreenState): Boolean = onTextRow(screen.lines.map { row -> row.joinToString("") { it.text } })
    fun same(a: Menu?, b: Menu?): Boolean = a != null && b != null && a.question == b.question && a.multiSelect == b.multiSelect && a.freeText == b.freeText && a.review == b.review &&
            a.choices.map { Triple(it.number, it.label, it.description) } == b.choices.map { Triple(it.number, it.label, it.description) }
}
