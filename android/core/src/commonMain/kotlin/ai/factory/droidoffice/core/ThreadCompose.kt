package ai.factory.droidoffice.core
object ThreadCompose {
    const val PASTE_CHIP_CHARS = 1000
    const val PASTE_CHIP_LINES = 15
    const val PROMPT_MAX = 20_000
    data class PastedText(val id: Int, val text: String, val lines: Int, val token: String)
    data class Edit(val value: String, val cursor: Int)
    data class Insert(val start: Int, val end: Int, val text: String)
    data class Recall(val index: Int, val text: String)
    private fun normalize(text: String) = text.replace("\r\n", "\n").replace('\r', '\n')
    private fun lineCount(text: String) = if (text.isEmpty()) 0 else text.split('\n').size
    private fun count(n: Int): String = n.toString().reversed().chunked(3).joinToString(",").reversed()
    fun isLargePaste(text: String): Boolean = normalize(text).let { it.length > PASTE_CHIP_CHARS || lineCount(it) > PASTE_CHIP_LINES }
    fun pastedText(id: Int, raw: String): PastedText {
        val text = normalize(raw); val lines = lineCount(text)
        val size = if (lines > 1) "${count(lines)} lines" else "${count(text.length)} chars"
        return PastedText(id, text, lines, "[Pasted text #$id · $size]")
    }
    fun size(paste: PastedText) = if (paste.lines > 1) "${count(paste.lines)} lines" else "${count(paste.text.length)} characters"
    fun livePastes(value: String, pastes: List<PastedText>): List<PastedText> = pastes.filter { it.token in value }
    fun recall(prompts: List<String>, index: Int, up: Boolean, text: String, caret: Int, draft: String): Recall? {
        if (prompts.isEmpty()) return null
        if (!(index >= 0 && caret == text.length)) {
            if (up && text.take(caret).contains('\n')) return null
            if (!up && (index < 0 || text.drop(caret).contains('\n'))) return null
        }
        if (!up && index <= 0) return Recall(-1, draft)
        val at = (if (up) index + 1 else index - 1).coerceIn(0, prompts.size - 1)
        return Recall(at, prompts[at])
    }
    fun expandPastes(value: String, pastes: List<PastedText>): String {
        val out = StringBuilder(); var from = 0
        for ((paste, at) in pastes.map { it to value.indexOf(it.token) }.filter { it.second >= 0 }.sortedBy { it.second }) {
            if (at < from) continue
            out.append(value, from, at).append(paste.text); from = at + paste.token.length
        }
        return out.append(value, from, value.length).toString()
    }
    fun replacePaste(value: String, paste: PastedText, replacement: String): Edit? {
        val at = value.indexOf(paste.token)
        return if (at < 0) null else Edit(value.substring(0, at) + replacement + value.substring(at + paste.token.length), at + replacement.length)
    }
    fun inserted(before: String, selStart: Int, selEnd: Int, after: String, cursor: Int): Insert? {
        if (after == before) return null
        val from = minOf(selStart, selEnd).coerceIn(0, before.length)
        val to = maxOf(selStart, selEnd).coerceIn(from, before.length)
        if (cursor in from..after.length && after.length - cursor == before.length - to && after.startsWith(before.substring(0, from)) && after.endsWith(before.substring(to))) return Insert(from, to, after.substring(from, cursor)).takeIf { it.text.isNotEmpty() }
        var start = 0; while (start < before.length && start < after.length && before[start] == after[start]) start++
        var tail = 0; while (tail < before.length - start && tail < after.length - start && before[before.length - 1 - tail] == after[after.length - 1 - tail]) tail++
        val text = after.substring(start, after.length - tail)
        return if (text.isEmpty()) null else Insert(start, before.length - tail, text)
    }
    fun quoteLines(selected: String): String = normalize(selected).replace('\u00a0', ' ').split('\n').map { it.trimEnd() }
        .dropWhile { it.isEmpty() }.dropLastWhile { it.isEmpty() }.joinToString("\n") { if (it.isEmpty()) ">" else "> $it" }
    fun insertQuote(value: String, start: Int, end: Int, selected: String): Edit? {
        val quote = quoteLines(selected).ifEmpty { return null }
        val from = minOf(start, end).coerceIn(0, value.length)
        val to = maxOf(start, end).coerceIn(from, value.length)
        val before = value.substring(0, from); val after = value.substring(to)
        val lead = if (before.isEmpty() || before.endsWith("\n\n")) "" else if (before.endsWith("\n")) "\n" else "\n\n"
        val trail = "\n".repeat(maxOf(0, 2 - after.takeWhile { it == '\n' }.length))
        return Edit(before + lead + quote + trail + after, before.length + lead.length + quote.length + 2)
    }
    fun tooLong(prompt: String): String? = if (prompt.length <= PROMPT_MAX) null
        else "This message is ${count(prompt.length)} characters, over the ${count(PROMPT_MAX)}-character limit. Remove some pasted text."
}
