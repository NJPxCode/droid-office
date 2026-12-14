package ai.factory.droidoffice.core
object ToolCards {
    enum class Glyph { Read, Search, Glob, List, Globe, Link, Terminal, Edit, Create, Delete, Patch, Help, Plan, Bot, Wrench, Spec, Image, File }
    data class Live(val startedAt: Long, val output: String? = null, val more: Int = 0, val waitingPermission: Boolean = false)
    data class OutLine(val text: String, val dim: Boolean)
    sealed interface DiffRow {
        data class Line(val line: ThreadDiffLine) : DiffRow
        data class Hidden(val key: String, val count: Int, val lines: List<ThreadDiffLine>, val startLine: Int?) : DiffRow
    }
    const val WAITING_FOR_OUTPUT = "Waiting for command output..."
    const val CONTEXT = 1
    private val ansi = Regex("""\u001B(?:\[[0-?]*[ -/]*[@-~]|][^\u0007\u001B]*(?:\u0007|\u001B\\)|[@-Z\\-_])""")
    private val backspace = Regex("""[^\n]\u0008""")
    fun glyph(category: String): Glyph = when (category) {
        "read" -> Glyph.Read; "list" -> Glyph.List; "search" -> Glyph.Search; "command", "script" -> Glyph.Terminal
        "edit" -> Glyph.Edit; "create" -> Glyph.Create; "web" -> Glyph.Link; "webSearch" -> Glyph.Globe
        "delegate" -> Glyph.Bot; "skill" -> Glyph.Wrench; "ask" -> Glyph.Help
        "plan", "taskStop", "loopCreate", "loopList", "loopPause", "loopResume", "loopCancel" -> Glyph.Plan
        else -> Glyph.File
    }
    fun glyph(action: ThreadModelAction): Glyph = when (action.icon) {
        "read" -> Glyph.Read; "search" -> Glyph.Search; "glob" -> Glyph.Glob; "list" -> Glyph.List
        "web" -> Glyph.Globe; "link" -> Glyph.Link; "terminal" -> Glyph.Terminal; "edit" -> Glyph.Edit
        "create" -> Glyph.Create; "delete" -> Glyph.Delete; "patch" -> Glyph.Patch; "ask" -> Glyph.Help
        "plan" -> Glyph.Plan; "bot" -> Glyph.Bot; "skill" -> Glyph.Wrench; "spec" -> Glyph.Spec
        "image" -> Glyph.Image; "memory", "tool" -> Glyph.File; else -> glyph(action.category)
    }
    fun changeGlyph(kind: FileChangeKind): Glyph = when (kind) { FileChangeKind.Added -> Glyph.Create; FileChangeKind.Deleted -> Glyph.Delete; FileChangeKind.Modified -> Glyph.Edit }
    fun words(action: ThreadModelAction): Pair<String, String?> = action.verb?.let { it to action.subject?.takeIf { s -> s.isNotBlank() } } ?: (action.title to (action.subject ?: action.detail)?.takeIf { it.isNotBlank() })
    fun endLabel(action: ThreadModelAction): String? = when (action.state) { ActivityState.Failed -> action.failedLabel ?: "Error"; ActivityState.Cancelled -> "interrupted"; else -> null }
    fun live(tools: List<ThreadLive.Tool>, id: String): Live? = tools.firstOrNull { it.id == id }?.let { Live(it.startedAt, it.output, it.more ?: 0, it.phase == "waiting_permission") }
    fun baseName(path: String): String = path.trimEnd('/').substringAfterLast('/').ifEmpty { path }
    fun changeLabel(kind: FileChangeKind, additions: Int, deletions: Int): String {
        val n = additions + deletions
        val verb = when (kind) { FileChangeKind.Added -> "Write"; FileChangeKind.Deleted -> "Delete"; FileChangeKind.Modified -> "Edit" }
        return if (n > 0) "$verb ${if (n == 1) "1 line" else "$n lines"}" else "$verb file"
    }
    fun changeError(kind: FileChangeKind): String = when (kind) { FileChangeKind.Added -> "Error writing file"; FileChangeKind.Deleted -> "Error deleting file"; FileChangeKind.Modified -> "Error editing file" }
    fun commandTitle(summary: String?): String = summary?.trim().orEmpty().let { if (it.isEmpty()) "Run command" else it.replaceFirstChar(Char::uppercaseChar) }
    fun commandCopy(command: String, output: String?): String = listOf(if (command.isNotBlank()) "$ ${command.trim()}" else "", output.orEmpty()).filter { it.isNotEmpty() }.joinToString("\n")
    fun outputLines(output: String): List<OutLine> {
        var clean = ansi.replace(output, "")
        while (true) { val next = backspace.replace(clean, ""); if (next.length == clean.length) break; clean = next }
        return clean.replace("\r\n", "\n").split('\n').map { it.substringAfterLast('\r') }.dropLastWhile { it.isBlank() }
            .map { OutLine(it, it.isBlank() || it.trimStart().startsWith("$")) }
    }
    private fun isChange(l: ThreadDiffLine) = l.kind == DiffLineKind.Add || l.kind == DiffLineKind.Del
    private fun blankContext(l: ThreadDiffLine) = l.kind == DiffLineKind.Ctx && l.text.isBlank()
    fun diffRows(lines: List<ThreadDiffLine>, context: Int = CONTEXT): List<DiffRow> {
        val hunks = ArrayList<MutableList<ThreadDiffLine>>()
        for (l in lines) {
            if (l.kind == DiffLineKind.Hunk) { hunks.add(ArrayList()); continue }
            if (hunks.isEmpty()) hunks.add(ArrayList())
            hunks.last() += l
        }
        val nonEmpty = hunks.filter { it.isNotEmpty() }
        val out = ArrayList<DiffRow>()
        var hidden = 0
        fun hide(chunk: List<ThreadDiffLine>, gap: Int = 0) {
            if (chunk.isEmpty() && gap <= 0) return
            val prev = out.lastOrNull()
            if (prev is DiffRow.Hidden) out[out.lastIndex] = prev.copy(count = prev.count + chunk.size + gap, lines = prev.lines + chunk)
            else out += DiffRow.Hidden("hidden:${hidden++}", chunk.size + gap, chunk, chunk.firstOrNull()?.newLine)
        }
        fun show(chunk: List<ThreadDiffLine>) = chunk.forEach { out += DiffRow.Line(it) }
        var lastNew: Int? = null
        nonEmpty.forEachIndexed { h, hunk -> var body: List<ThreadDiffLine> = hunk
            val trimmedHead = if (h == 0 && body.isNotEmpty() && blankContext(body.first())) listOf(body.first()) else emptyList()
            body = body.drop(trimmedHead.size)
            val trimmedTail = if (h == nonEmpty.lastIndex && body.isNotEmpty() && blankContext(body.last())) listOf(body.last()) else emptyList()
            body = body.dropLast(trimmedTail.size)
            val firstNew = hunk.firstOrNull { it.newLine != null }?.newLine
            val gap = when { firstNew == null -> 0; lastNew == null -> firstNew - 1; else -> firstNew - lastNew - 1 }.coerceAtLeast(0)
            hide(trimmedHead, gap)
            val buffer = ArrayList<ThreadDiffLine>(); var seen = false
            for (l in body) {
                if (!isChange(l)) { buffer += l; continue }
                if (seen) {
                    if (buffer.size <= context * 2) show(buffer)
                    else { show(buffer.take(context)); hide(buffer.subList(context, buffer.size - context)); show(buffer.takeLast(context)) }
                } else if (buffer.isNotEmpty()) { hide(buffer.dropLast(context)); show(buffer.takeLast(context)) }
                buffer.clear(); out += DiffRow.Line(l); seen = true
            }
            if (seen) { show(buffer.take(context)); hide(buffer.drop(context)) } else show(buffer)
            hide(trimmedTail)
            hunk.lastOrNull { it.newLine != null }?.newLine?.let { lastNew = it }
        }
        return out
    }
    fun planShown(steps: List<PlanStep>, expanded: Boolean): List<PlanStep> {
        if (steps.isEmpty() || expanded) return steps
        return steps.filter { it.active }.ifEmpty { listOf(steps.firstOrNull { !it.done && !it.active } ?: steps.first()) }
    }
    fun stepState(step: PlanStep): String = when { step.done -> "Completed"; step.active -> "In progress"; else -> "Pending" }
    fun splitSummary(label: String): Pair<String, String> = label.trim().let { t -> t.indexOf(' ').let { if (it < 0) t to "" else t.substring(0, it) to t.substring(it + 1) } }
}
