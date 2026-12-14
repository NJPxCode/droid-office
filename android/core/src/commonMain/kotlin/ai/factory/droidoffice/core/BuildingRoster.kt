package ai.factory.droidoffice.core
enum class RosterKind { Desk, Orchestrator, Bot }
data class BuildingWorkerRow(
    val worker: WorkerInfo, val kind: RosterKind = RosterKind.Desk, val floorId: String? = null,
    val floor: FloorInfo? = null, val pulls: List<GhPull> = emptyList(), val depth: Int = 0,
    val subagents: Int = 0, val leadName: String? = null, val crossFloorLead: Boolean = false,
    val blocked: String? = null, val teamCount: Int = 0, val botLastUsedAt: Long? = null, val grokBot: Boolean = false,
)
data class RosterSummary(val total: Int = 0, val waiting: Int = 0, val working: Int = 0, val done: Int = 0, val unackedDone: Int = 0, val ready: Int = 0, val asleep: Int = 0)
data class BuildingRosterView(val totalSummary: RosterSummary, val asks: List<PendingAsk>, val rows: List<BuildingWorkerRow>)
object BuildingRoster {
    const val MISSION_FLOOR = "__mission__"
    fun repoLabel(floor: FloorInfo?): String? {
        if (floor == null) return null
        if (floor.home) return "Home"
        floor.repo?.trim()?.takeIf { it.isNotEmpty() }?.let { return it }
        if (floor.plain) return "Folder"
        return floor.dir.trimEnd('/', '\\').substringAfterLast('/').substringAfterLast('\\').trim().takeIf { it.isNotEmpty() && !it.equals(floor.name.trim(), true) }
    }
    fun repoBesideFloor(floor: FloorInfo?): String? {
        val repo = repoLabel(floor) ?: return null
        val name = floor?.name?.trim().orEmpty()
        return repo.takeUnless { name.isNotEmpty() && (it.equals(name, true) || it.substringAfterLast('/').equals(name, true)) }
    }
    fun extraRepoLabels(worker: WorkerInfo): List<String> = worker.repos.mapNotNull { r -> r.repo?.trim()?.takeIf { it.isNotEmpty() } ?: r.name.trim().takeIf { it.isNotEmpty() } }.distinct()
    fun whereLabel(worker: WorkerInfo, floor: FloorInfo?): String? {
        if (worker.id == ORCHESTRATOR_ID || worker.remote) return "Mission Control"
        return listOfNotNull(floor?.name?.trim()?.takeIf { it.isNotEmpty() } ?: floor?.id?.takeIf { it.isNotBlank() }, repoBesideFloor(floor), worker.worktree?.branch?.trim()?.takeIf { it.isNotEmpty() }).joinToString(" · ").ifBlank { null }
    }
    fun build(floors: List<FloorInfo>, workersByFloor: Map<String, Collection<WorkerInfo>>, pullsByFloor: Map<String, List<GhPull>>, mission: MissionControlState?, screens: Map<String, ScreenState>): BuildingRosterView {
        val floorMap = floors.associateBy { it.id }
        val floorRank = floors.mapIndexed { i, f -> f.id to i }.toMap()
        val orderedFloorIds = floors.map { it.id } + workersByFloor.keys.filter { it !in floorRank }.sorted()
        val candidates = ArrayList<BuildingWorkerRow>()
        if (mission != null) {
            val orch = mission.orchestrator
            if (orch.settings.on) {
                val w = orch.agent?.worker ?: WorkerInfo(ORCHESTRATOR_ID, name = ORCHESTRATOR_NAME, color = ORCHESTRATOR_COLOR, status = "idle")
                candidates += BuildingWorkerRow(w, RosterKind.Orchestrator, MISSION_FLOOR, blocked = MissionControl.orchestratorBlocked(orch), teamCount = MissionControl.team(orch).size)
            }
            for (bot in mission.bots) candidates += BuildingWorkerRow(bot.worker, RosterKind.Bot, MISSION_FLOOR, teamCount = bot.team.size, botLastUsedAt = bot.lastUsedAt, grokBot = bot.grokBot)
        }
        val seen = HashSet<String>()
        for (fId in orderedFloorIds) {
            val fInfo = floorMap[fId]; val pulls = pullsByFloor[fId].orEmpty()
            for (w in workersByFloor[fId].orEmpty()) {
                if (!MissionControl.isDeskWorker(w, mission) || !seen.add(w.id)) continue
                val remoteBot = mission == null && w.remote
                candidates += BuildingWorkerRow(w, if (remoteBot) RosterKind.Bot else RosterKind.Desk, if (remoteBot) MISSION_FLOOR else fId, if (remoteBot) null else fInfo, pulls)
            }
        }
        val byId = candidates.associateBy { it.worker.id }
        val enriched = candidates.map { row -> val leadRow = row.worker.lead?.let(byId::get)
            val resolved = leadRow?.worker?.name?.ifBlank { null } ?: row.worker.team?.takeIf { it.role != "lead" }?.leadName?.ifBlank { null }
            row.copy(leadName = resolved, crossFloorLead = leadRow != null && leadRow.floorId != row.floorId)
        }
        val leads = enriched.mapNotNullTo(HashSet()) { it.worker.lead }
        val listed = enriched.filter { it.kind == RosterKind.Desk || it.teamCount > 0 || it.worker.id in leads }
        val asks = Asks.queue(enriched.filter { it.kind != RosterKind.Bot && !it.worker.remote && it.worker.state == WorkerStatus.NeedsInput }.map { it.worker }, screens)
        return BuildingRosterView(summarize(listed), asks, arrangeRows(listed, floorRank))
    }
    private fun summarize(rows: List<BuildingWorkerRow>): RosterSummary {
        var waiting = 0; var working = 0; var done = 0; var unackedDone = 0; var ready = 0; var asleep = 0
        for (r in rows) {
            val w = r.worker
            when (w.state) {
                WorkerStatus.NeedsInput -> if (r.kind != RosterKind.Bot && !w.remote) waiting++
                WorkerStatus.Working, WorkerStatus.Starting -> working++
                WorkerStatus.Done -> { done++; if (!w.acked && !w.isSubagent && r.kind != RosterKind.Bot && !w.remote) unackedDone++ }
                WorkerStatus.Idle -> ready++
                WorkerStatus.Exited, WorkerStatus.Offline -> asleep++
                WorkerStatus.Unknown -> Unit
            }
        }
        return RosterSummary(rows.size, waiting, working, done, unackedDone, ready, asleep)
    }
    private fun rowPriority(row: BuildingWorkerRow): Int = if (row.kind == RosterKind.Bot) when (row.worker.state) {
        WorkerStatus.Working, WorkerStatus.Starting -> 3; WorkerStatus.Done, WorkerStatus.Idle -> 5; else -> 7
    } else Workers.priority(row.worker)
    private fun arrangeRows(rows: List<BuildingWorkerRow>, floorRank: Map<String, Int>): List<BuildingWorkerRow> {
        if (rows.isEmpty()) return emptyList()
        val byId = rows.associateBy { it.worker.id }
        val subsOf = rows.mapNotNull { r -> r.worker.lead?.takeIf { it != r.worker.id && it in byId }?.let { it to r } }.groupBy({ it.first }, { it.second })
        val roots = rows.filter { r -> r.worker.lead.let { it == null || it == r.worker.id || it !in byId } }
        fun floorOrderOf(r: BuildingWorkerRow) = when (r.floorId) { MISSION_FLOOR -> -1; null -> Int.MAX_VALUE; else -> floorRank[r.floorId] ?: (Int.MAX_VALUE - 1) }
        val itemOrder = compareBy<BuildingWorkerRow>(::rowPriority)
            .thenBy { r -> if (r.worker.state == WorkerStatus.NeedsInput || r.worker.state == WorkerStatus.Done) r.worker.waitingSince ?: Long.MAX_VALUE else 0L }
            .thenBy(::floorOrderOf).thenBy { it.worker.createdAt }.thenBy { it.worker.id }
        fun collectSubtree(root: BuildingWorkerRow): List<BuildingWorkerRow> {
            val visited = HashSet<String>(); val tree = ArrayList<BuildingWorkerRow>()
            fun walk(n: BuildingWorkerRow) { if (visited.add(n.worker.id)) { tree += n; subsOf[n.worker.id]?.forEach(::walk) } }
            walk(root); return tree
        }
        val subtrees = roots.associate { it.worker.id to collectSubtree(it) }
        val groupPriority = subtrees.mapValues { (_, t) -> t.minOf(::rowPriority) }
        val groupWait = subtrees.mapValues { (_, t) ->
            t.filter { it.worker.state == WorkerStatus.NeedsInput || (it.worker.state == WorkerStatus.Done && !it.worker.acked) }.minOfOrNull { it.worker.waitingSince ?: Long.MAX_VALUE } ?: Long.MAX_VALUE
        }
        val sortedRoots = roots.sortedWith(compareBy<BuildingWorkerRow> { groupPriority[it.worker.id] ?: 9 }.thenBy { groupWait[it.worker.id] ?: Long.MAX_VALUE }.then(itemOrder))
        val out = ArrayList<BuildingWorkerRow>(rows.size); val emitted = HashSet<String>()
        fun emit(node: BuildingWorkerRow, depth: Int, parent: BuildingWorkerRow?) {
            if (!emitted.add(node.worker.id)) return
            val children = subsOf[node.worker.id].orEmpty().sortedWith(itemOrder)
            out += node.copy(
                depth = depth.coerceAtMost(2), subagents = children.size,
                leadName = if (parent != null) parent.worker.name.ifBlank { node.leadName } else node.leadName,
                crossFloorLead = if (parent != null) parent.floorId != node.floorId else node.crossFloorLead,
            )
            for (child in children) emit(child, depth + 1, node)
        }
        for (root in sortedRoots) emit(root, 0, null)
        rows.filter { it.worker.id !in emitted }.sortedWith(itemOrder).forEach { emit(it, 0, null) }
        return out
    }
}
