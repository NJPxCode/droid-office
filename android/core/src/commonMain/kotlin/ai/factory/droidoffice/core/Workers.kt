package ai.factory.droidoffice.core
data class WorkerRow(val worker: WorkerInfo, val depth: Int, val subagents: Int, val leadName: String?)
object Workers {
    fun priority(w: WorkerInfo): Int = when (w.state) {
        WorkerStatus.NeedsInput -> 0
        WorkerStatus.Done -> if (w.acked) 4 else 1
        WorkerStatus.Working -> 2
        WorkerStatus.Starting -> 3
        WorkerStatus.Idle -> 5
        WorkerStatus.Exited -> 6
        WorkerStatus.Offline -> 7
        WorkerStatus.Unknown -> 8
    }
    private val order = compareBy<WorkerInfo>(::priority)
        .thenBy { if (it.state == WorkerStatus.NeedsInput || it.state == WorkerStatus.Done) it.waitingSince ?: Long.MAX_VALUE else 0L }
        .thenBy { it.createdAt }.thenBy { it.id }
    fun arrange(all: Collection<WorkerInfo>): List<WorkerRow> {
        val byId = all.associateBy { it.id }
        val subsOf = all.filter { it.lead != null && it.lead in byId }.groupBy { it.lead!! }
        val roots = all.filter { it.lead == null || it.lead !in byId }
        val gp = roots.associate { r -> r.id to (listOf(r) + subsOf[r.id].orEmpty()).minOf(::priority) }
        return buildList {
            for (r in roots.sortedWith(compareBy<WorkerInfo> { gp[it.id] ?: 9 }.then(order))) {
                val subs = subsOf[r.id].orEmpty().sortedWith(order)
                add(WorkerRow(r, 0, subs.size, null))
                for (s in subs) add(WorkerRow(s, 1, 0, r.name))
            }
        }
    }
    fun statusWord(status: WorkerStatus, acked: Boolean = true): String = when (status) {
        WorkerStatus.NeedsInput -> "Needs you"; WorkerStatus.Working -> "Working"; WorkerStatus.Starting -> "Starting"
        WorkerStatus.Idle -> "Ready"; WorkerStatus.Done -> if (acked) "Done" else "Done · new"
        WorkerStatus.Exited, WorkerStatus.Offline -> "Asleep"; WorkerStatus.Unknown -> "Unknown"
    }
    fun workedMs(w: WorkerInfo, now: Long): Long = (w.workedMs ?: 0) + (w.workingSince?.let { (now - it).coerceAtLeast(0) } ?: 0)
    fun duration(ms: Long): String = (ms / 1000).let { s -> when { s < 60 -> "${s}s"; s < 3600 -> "${s / 60}m"; else -> "${s / 3600}h ${(s % 3600 / 60).toString().padStart(2, '0')}m" }
    }
    fun ago(at: Long, now: Long): String = ((now - at) / 1000).coerceAtLeast(0).let { s ->
        when { s < 10 -> "just now"; s < 60 -> "${s}s ago"; s < 3600 -> "${s / 60}m ago"; s < 86_400 -> "${s / 3600}h ago"; else -> "${s / 86_400}d ago" }
    }
    fun modelId(w: WorkerInfo): String? = w.activeModel ?: w.model
    fun effort(w: WorkerInfo): Effort? = Effort.of(w.activeEffort ?: w.effort)
    fun shortModel(id: String): String = id.removePrefix("custom:").substringAfterLast(':').substringAfterLast('/')
    fun detail(w: WorkerInfo): String? = (if (w.state == WorkerStatus.NeedsInput) w.activity ?: w.task?.summary else w.task?.summary ?: w.activity ?: w.prompt)?.takeIf { it.isNotBlank() }
    fun title(w: WorkerInfo): String? = w.task?.name?.takeIf { it.isNotBlank() } ?: w.title?.takeIf { it.isNotBlank() }
    fun headline(w: WorkerInfo): Pair<String?, String?> = headline(title(w), detail(w))
    fun headline(title: String?, detail: String?): Pair<String?, String?> {
        val t = title?.takeIf { it.isNotBlank() }; val d = detail?.takeIf { it.isNotBlank() }
        if (t == null || d == null) return t to d
        val cut = t.trimEnd().let { it.endsWith("…") || it.endsWith("...") }
        val head = t.trimEnd().removeSuffix("…").removeSuffix("...").trimEnd()
        return when {
            d.trim().equals(t.trim(), ignoreCase = true) -> t to null
            (cut || head.length >= 24) && head.isNotEmpty() && d.trimStart().startsWith(head, ignoreCase = true) -> d to null
            else -> t to d
        }
    }
    fun todos(w: WorkerInfo): TodoProgress? = w.todos?.takeIf { !w.isShell && it.total > 0 && it.done in 0..it.total }
    fun todoCount(p: TodoProgress): String = "${p.done}/${p.total}"
    fun todoLine(p: TodoProgress): String = p.current?.trim()?.takeIf { it.isNotEmpty() }?.let { "${todoCount(p)} · $it" } ?: "${todoCount(p)} done"
    fun todoFraction(p: TodoProgress): Float = if (p.total > 0) (p.done.toFloat() / p.total).coerceIn(0f, 1f) else 0f
    enum class PrState { Open, Merged, Opening }
    fun pr(w: WorkerInfo, pulls: List<GhPull>): Pair<PrState, PrRef>? {
        if (w.prOpening) return PrState.Opening to (w.pr ?: PrRef())
        val seen = pulls.filter { it.number == w.pr?.number || (w.worktree != null && w.worktree.branch == it.headRefName) }
            .map { Triple(it.number, it.state, it.url) }.toMutableList()
        w.pr?.let { p -> if (seen.none { it.first == p.number }) seen += Triple(p.number, "OPEN", p.url) }
        seen.firstOrNull { it.second == "OPEN" || it.second == "DRAFT" }?.let { return PrState.Open to PrRef(it.first, it.third) }
        seen.firstOrNull { it.second == "MERGED" }?.let { return PrState.Merged to PrRef(it.first, it.third) }
        return null
    }
    fun freeDesk(workers: Collection<WorkerInfo>, max: Int = 64): String {
        val taken = workers.mapTo(HashSet()) { it.deskId }
        return (1..max).map { "desk-$it" }.firstOrNull { it !in taken } ?: "desk-1"
    }
}
