package ai.factory.droidoffice.core
object ThreadTurnLine {
    const val KEY = "turn:"
    fun key(a: ThreadRow.Activity): String = KEY + a.id
    fun duration(ms: Long): String {
        val s = maxOf(1L, ms / 1000)
        if (s < 60) return "${s}s"
        val m = s / 60
        return if (m < 60) "${m}m ${s % 60}s" else "${m / 60}h ${m % 60}m"
    }
    fun folds(a: ThreadRow.Activity, asking: Boolean): Boolean = a.turn != null && !a.live && !asking
    fun heads(a: ThreadRow.Activity, asking: Boolean): Boolean = !folds(a, asking) && a.turn?.first == true
    fun ticks(turn: ThreadTurnFold): Boolean = turn.current && turn.first
    fun label(turn: ThreadTurnFold, elapsedMs: Long?): String = if (!ticks(turn)) turn.label else if (elapsedMs != null) "Working for ${duration(elapsedMs)}" else "Working"
    fun spoken(turn: ThreadTurnFold): String = if (ticks(turn)) "Working" else turn.label
    fun pinned(a: ThreadRow.Activity): List<Pair<ThreadBlock.Tools, ThreadModelAction>> {
        val ids = a.turn?.pinned?.toSet().orEmpty().ifEmpty { return emptyList() }
        return a.blocks.filterIsInstance<ThreadBlock.Tools>().flatMap { b -> b.actions.filter { it.id in ids }.map { b to it } }
    }
    fun headed(rows: List<ThreadRow>): Boolean = rows.any { it is ThreadRow.Activity && it.turn?.let(::ticks) == true }
    fun running(rows: List<ThreadRow>): ThreadLive.Running? {
        val tail = rows.lastOrNull() as? ThreadRow.Activity ?: return null
        return tail.running?.takeIf { tail.live }?.let { ThreadLive.Running(it, tail.runningMore) }
    }
    fun showsLive(phase: ThreadLive.Phase, rows: List<ThreadRow>): Boolean = when (phase.kind) {
        ThreadLive.PhaseKind.Blocked -> false
        ThreadLive.PhaseKind.Reply, ThreadLive.PhaseKind.Thinking -> true
        ThreadLive.PhaseKind.Working -> !headed(rows)
        else -> phase.line
    }
}
