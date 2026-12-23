package ai.factory.droidoffice.core
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.*
const val ORCHESTRATOR_ID = "orchestrator"
const val ORCHESTRATOR_NAME = "Orchestrator"
const val ORCHESTRATOR_COLOR = "#ee6018"
@Serializable data class OrchestratorSettings(val on: Boolean = true, val model: String? = null, val effort: String? = null)
@Serializable data class MissionTeamMember(val id: String = "", val name: String = "", val floor: String = "", val floorName: String = "", val status: String = "idle", val title: String? = null, val activity: String? = null) {
    val state: WorkerStatus get() = WorkerStatus.of(status)
}
@Serializable data class MissionAgent(val worker: WorkerInfo, val team: List<MissionTeamMember> = emptyList(), val lastUsedAt: Long? = null, val grokBot: Boolean = false)
@Serializable data class OrchestratorChoice(val model: String? = null, val effort: String? = null)
@Serializable data class OrchestratorState(val settings: OrchestratorSettings = OrchestratorSettings(), val agent: MissionAgent? = null, val blocked: String? = null, val team: List<MissionTeamMember> = emptyList(), val choice: OrchestratorChoice = OrchestratorChoice())
@Serializable data class MissionControlState(val orchestrator: OrchestratorState = OrchestratorState(), val bots: List<MissionAgent> = emptyList())
object MissionControl {
    const val EVERY_FLOOR = "Every floor"
    const val PITCH = "The building’s own agent. It plans work, hires workers on any floor, answers their questions, checks diffs, and reports back. Code changes happen in its workers, never in its own hands."
    const val MODEL_CHANGE = "A change takes over when its current turn ends, in the same conversation."
    const val READY = "Ready for a task anywhere in the building"
    const val OFFICE_DEFAULT = "Office default"
    enum class Session { Same, Resized, Ended, Replaced }
    data class Example(val tag: String, val prompt: String)
    val examples = listOf(
        Example("Merge train", "Run a merge train and get all the open PRs merged across my floors, in order."),
        Example("Model fan-out", "Fan out different models on multiple workers to search for creative new features or improvements to make to the codebase."),
        Example("Green build", "Get CI green on every floor, find the flakes, and fix them so it stays green."),
        Example("Triage", "Triage every open issue across my projects and put workers on the three that matter most."),
    )
    fun parse(e: JsonElement?): MissionControlState? {
        val o = e as? JsonObject ?: return null
        val orchestrator = (o["orchestrator"] as? JsonObject)?.let(::orchestratorState) ?: OrchestratorState(OrchestratorSettings(on = false))
        val bots = (o["bots"] as? JsonArray)?.mapNotNull { runCatching { OfficeJson.decodeFromJsonElement<MissionAgent>(it) }.getOrNull() }.orEmpty()
        return MissionControlState(orchestrator, bots)
    }
    private fun orchestratorState(o: JsonObject): OrchestratorState = runCatching { OfficeJson.decodeFromJsonElement<OrchestratorState>(o) }.getOrNull()
            ?: OrchestratorState(
                (o["settings"] as? JsonObject)?.let { runCatching { OfficeJson.decodeFromJsonElement<OrchestratorSettings>(it) }.getOrNull() } ?: OrchestratorSettings(on = false),
                blocked = (o["blocked"] as? JsonPrimitive)?.takeIf { it.isString }?.content,
            )
    fun isDeskWorker(w: WorkerInfo, state: MissionControlState?): Boolean = w.id != ORCHESTRATOR_ID && (state == null || !w.remote)
    fun reportsToBuildingAgent(w: WorkerInfo, state: MissionControlState?): Boolean {
        val lead = w.lead ?: return false
        if (state == null) return false
        return if (lead == ORCHESTRATOR_ID) state.orchestrator.settings.on else state.bots.any { it.worker.id == lead }
    }
    fun floorScope(floorId: String?, workerId: String): String? = if (workerId == ORCHESTRATOR_ID) "building" else floorId
    fun sessionChange(was: WorkerInfo?, now: WorkerInfo?): Session = when {
        was != null && now == null -> Session.Ended
        was != null && now != null && was.createdAt != now.createdAt -> Session.Replaced
        was != null && now != null && (was.cols != now.cols || was.rows != now.rows) -> Session.Resized
        else -> Session.Same
    }
    fun agentNeedsOwner(agent: MissionAgent?): Boolean {
        val w = agent?.worker ?: return false
        return !w.remote && (w.state == WorkerStatus.NeedsInput || (w.state == WorkerStatus.Done && !w.acked))
    }
    fun orchestratorNeedsOwner(state: MissionControlState?): Boolean = state != null && state.orchestrator.settings.on && agentNeedsOwner(state.orchestrator.agent)
    fun agent(state: MissionControlState?, id: String): MissionAgent? = when {
        state == null -> null
        id == ORCHESTRATOR_ID -> if (state.orchestrator.settings.on) state.orchestrator.agent else null
        else -> state.bots.firstOrNull { it.worker.id == id }
    }
    fun team(state: OrchestratorState?): List<MissionTeamMember> = if (state?.settings?.on != true) emptyList() else state.team.ifEmpty { state.agent?.team.orEmpty() }
    fun orchestrator(state: MissionControlState?): WorkerInfo? = agent(state, ORCHESTRATOR_ID)?.worker
    fun shown(state: MissionControlState?): Boolean = state != null
    fun teamLine(team: List<MissionTeamMember>): String? {
        if (team.isEmpty()) return null
        val floors = team.map { it.floor }.distinct().size
        val subagents = if (team.size == 1) "1 subagent" else "${team.size} subagents"
        return if (floors > 1) "$subagents on $floors floors" else subagents
    }
    fun caption(state: MissionControlState?): String {
        if (state == null) return EVERY_FLOOR
        val agents = listOfNotNull(state.orchestrator.agent.takeIf { state.orchestrator.settings.on }) + state.bots
        val team = team(state.orchestrator) + state.bots.flatMap { it.team }
        val attention = (if (orchestratorNeedsOwner(state)) 1 else 0) + team.count { it.state == WorkerStatus.NeedsInput }
        val working = agents.count { it.worker.state.busy } + team.count { it.state.busy && it.state != WorkerStatus.NeedsInput }
        return when { attention > 0 -> if (attention == 1) "1 needs you" else "$attention need you"; working > 0 -> "$working working"; else -> EVERY_FLOOR }
    }
    fun onAnotherFloor(member: MissionTeamMember, floorId: String?): Boolean = member.floor.isNotBlank() && member.floor != floorId
    fun arrived(member: MissionTeamMember, floorId: String?, workerIds: Set<String>): Boolean = floorId == member.floor && member.id in workerIds
    fun memberLine(m: MissionTeamMember): String = listOf(m.floorName.ifBlank { m.floor }, Workers.statusWord(m.state), m.title?.takeIf { it.isNotBlank() } ?: m.activity).filter { !it.isNullOrBlank() }.joinToString(" · ")
    fun arrangeTeam(team: List<MissionTeamMember>): List<MissionTeamMember> = team.withIndex().sortedWith(compareBy<IndexedValue<MissionTeamMember>> { teamRank(it.value.state) }.thenBy { it.index }).map { it.value }
    private fun teamRank(s: WorkerStatus) = when (s) { WorkerStatus.NeedsInput -> 0; WorkerStatus.Working, WorkerStatus.Starting -> 1; WorkerStatus.Done -> 2; WorkerStatus.Idle -> 3; else -> 4 }
    fun officeDefaultNote(choice: OrchestratorChoice, name: String?): String = when {
        choice.model == null -> if (name == null) "Uses Droid's own default model." else "Uses Droid's own default model: $name."
        else -> "Uses ${name ?: choice.model}."
    }
    fun orchestratorBlocked(state: OrchestratorState?): String? = if (state?.settings?.on != true) null else state.blocked?.takeIf { state.agent?.worker.let { w -> w == null || w.state.asleep } }
    fun orchestratorLine(state: OrchestratorState?): String {
        if (state?.settings?.on != true) return "Off. Turn it on in Settings → Orchestrator."
        orchestratorBlocked(state)?.let { return it }
        val w = state.agent?.worker
        if (w == null || (w.state == WorkerStatus.Idle && w.task == null && w.title.isNullOrBlank() && w.activity.isNullOrBlank())) return READY
        return Workers.detail(w) ?: Workers.title(w) ?: READY
    }
    fun botLine(bot: MissionAgent): String {
        val w = bot.worker
        if (w.state == WorkerStatus.Offline) return "Hasn’t reported since the office started"
        return w.activity?.takeIf { it.isNotBlank() } ?: w.title?.takeIf { it.isNotBlank() } ?: Workers.detail(w) ?: Workers.statusWord(w.state)
    }
}
