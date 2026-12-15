package ai.factory.droidoffice.core

data class ActiveTeammate(val id: String, val name: String, val activity: String)

object ThreadTeam {
    private val whitespace = Regex("\\s+")
    fun active(lead: String, workers: Collection<WorkerInfo>): List<ActiveTeammate> = workers.asSequence()
        .filter { it.id != lead && it.lead == lead && it.kind == "agent" && !it.isCloud && !it.remote && it.lost == null && it.state.busy }
        .sortedWith(compareBy<WorkerInfo> { it.createdAt }.thenBy { it.id })
        .map { w ->
            val activity = when (w.state) {
                WorkerStatus.NeedsInput -> "Needs you"
                WorkerStatus.Starting -> "Starting"
                else -> (w.activity?.takeIf { it.isNotBlank() } ?: w.task?.name.orEmpty()).trim().ifEmpty { "Working" }.replace(whitespace, " ").take(96)
            }
            ActiveTeammate(w.id, w.name, activity)
        }.toList()

    fun visible(current: Boolean, blocked: Boolean, phase: ThreadLive.Phase?): Boolean =
        current && !blocked && phase?.kind != ThreadLive.PhaseKind.Blocked && (phase?.kind != ThreadLive.PhaseKind.Operation || phase.label == ThreadLive.BACKGROUND_LABEL)
}
