package ai.factory.droidoffice.core
object ThreadTurns {
    data class Turn(val prompt: String, val replies: List<String>)
    enum class Copy(val label: String) {
        Reply("Last assistant response"), Prompt("Last user prompt"), Session("Current session ID"),
        Transcript("Full conversation transcript"), Turns("Select range"),
    }
    data class RewindFile(val path: String, val shortPath: String, val delete: Boolean)
    fun turns(entries: List<ThreadEntry>): List<Turn> {
        val out = mutableListOf<Pair<String, MutableList<String>>>()
        for (e in entries) {
            val text = e.text?.trim().takeIf { e.kind == ThreadKind.Text }.orEmpty().ifEmpty { continue }
            when (e.role) {
                ThreadRole.User -> out += text to mutableListOf()
                ThreadRole.Assistant -> { if (out.isEmpty()) out += "" to mutableListOf(); out.last().second += text }
                ThreadRole.System -> Unit
            }
        }
        return out.map { Turn(it.first, it.second) }
    }
    fun prompts(entries: List<ThreadEntry>, max: Int = 50): List<String> = entries.asReversed().asSequence()
        .filter { it.role == ThreadRole.User && it.kind == ThreadKind.Text }
        .mapNotNull { it.text?.trim()?.takeIf(String::isNotEmpty) }.distinct().take(max).toList()
    private fun turnText(t: Turn) = (listOfNotNull(t.prompt.takeIf { it.isNotEmpty() }?.let { "User: $it" }) + t.replies.map { "Droid: $it" }).joinToString("\n\n")
    fun copyText(entries: List<ThreadEntry>, choice: Copy, sessionId: String? = null, count: Int = 1): String? {
        if (choice == Copy.Session) return sessionId?.takeIf { it.isNotEmpty() }
        val ts = turns(entries)
        return when (choice) {
            Copy.Reply -> ts.lastOrNull { it.replies.isNotEmpty() }?.replies?.joinToString("\n\n")
            Copy.Prompt -> ts.lastOrNull { it.prompt.isNotEmpty() }?.prompt
            Copy.Turns -> ts.takeLast(count.coerceAtLeast(1)).takeIf { it.isNotEmpty() }?.joinToString("\n\n", transform = ::turnText)
            Copy.Transcript, Copy.Session -> ts.takeIf { it.isNotEmpty() }?.joinToString("\n\n", transform = ::turnText)
        }
    }
    fun rewindFiles(rows: List<ThreadRow>, rowId: String): List<RewindFile> {
        val at = rows.indexOfFirst { it.id == rowId }; if (at < 0) return emptyList()
        val files = LinkedHashMap<String, RewindFile>()
        rows.drop(at + 1).asSequence().filterIsInstance<ThreadRow.Activity>()
            .flatMap { it.blocks.filterIsInstance<ThreadBlock.Tools>() }.flatMap { it.actions }
            .filter { it.state != ActivityState.Failed }.flatMap { it.changes.orEmpty() }
            .forEach { c -> files[c.path] = RewindFile(c.path, c.shortPath, files[c.path]?.delete ?: (c.kind == FileChangeKind.Added)) }
        return files.values.toList()
    }
}
