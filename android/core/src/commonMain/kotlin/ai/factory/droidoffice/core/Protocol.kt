package ai.factory.droidoffice.core
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.*
val OfficeJson = Json { ignoreUnknownKeys = true; isLenient = true; coerceInputValues = true; explicitNulls = false; encodeDefaults = false }
enum class WorkerStatus(val wire: String) {
    Starting("starting"), Idle("idle"), Working("working"), NeedsInput("needs_input"),
    Done("done"), Exited("exited"), Offline("offline"), Unknown("");
    val asleep get() = this == Exited || this == Offline
    val busy get() = this == Starting || this == Working || this == NeedsInput
    companion object { fun of(wire: String?): WorkerStatus = entries.firstOrNull { it.wire == wire && it != Unknown } ?: Unknown }
}
enum class Effort(val wire: String, val label: String) {
    Low("low", "Low"), Medium("medium", "Medium"), High("high", "High"), XHigh("xhigh", "X-High"), Max("max", "Max");
    companion object { fun of(wire: String?): Effort? = entries.firstOrNull { it.wire == wire } }
}
@Serializable data class WorkerTask(val name: String = "", val summary: String = "", val generated: Boolean = false)
@Serializable data class TodoProgress(val done: Int = 0, val total: Int = 0, val current: String? = null)
@Serializable data class WorktreeRef(val path: String = "", val branch: String = "", val base: String = "", val from: String? = null, val made: String? = null)
@Serializable data class PrRef(val number: Int = 0, val url: String = "")
@Serializable data class WorkerRepo(val floor: String = "", val name: String = "", val repo: String? = null, val dir: String = "", val path: String = "", val branch: String = "", val base: String = "", val from: String? = null, val pr: PrRef? = null)
@Serializable data class CloudRef(val computerId: String = "", val computerName: String = "", val cwd: String? = null, val error: String? = null, val environmentId: String? = null, val environmentName: String? = null, val instance: Boolean = false, val menu: Menu? = null) {
    val where: String? get() = environmentName?.ifBlank { null } ?: computerName.ifBlank { null }
}
@Serializable data class SshRef(val computerId: String = "", val computerName: String = "", val provider: String? = null, val cwd: String? = null, val remoteUser: String? = null, val environmentId: String? = null, val environmentName: String? = null, val instance: Boolean = false) {
    val where: String? get() = environmentName?.ifBlank { null } ?: computerName.ifBlank { null }
}
@Serializable data class AskedQuestion(val question: String = "", val topic: String? = null, val options: List<String> = emptyList(), val multiSelect: Boolean = false)
@Serializable data class WorkerAsk(val kind: String = "", val questions: List<AskedQuestion> = emptyList(), val tool: String? = null, val command: String? = null, val file: String? = null, val risk: String? = null, val summary: String? = null, val sub: Boolean = false) {
    val isPermission: Boolean get() = kind == "permission" && !tool.isNullOrBlank()
}
@Serializable data class TeamBadge(val id: String = "", val role: String = "", val leadName: String = "")
@Serializable data class WorkerLimitPause(val tier: String = "standard", val reason: String = "limit_hit", val resetsAt: Long? = null, val restoreModel: String? = null, val autoContinue: Boolean = false)
@Serializable data class LimitAutoContinueState(val on: Boolean = false, val droidCoreFallback: String = "allow", val resumeOn: String = "either", val by: String? = null, val at: Long? = null)
@Serializable data class WorkerInfo(
    val id: String, val kind: String = "agent", val remote: Boolean = false, val model: String? = null,
    val effort: String? = null, val activeModel: String? = null, val activeEffort: String? = null, val contextPercent: Int? = null,
    val deskId: String = "", val name: String = "", val color: String = "#8c8c8c", val status: String = "idle",
    val acked: Boolean = true, val waitingSince: Long? = null, val createdBy: String = "", val createdAt: Long = 0,
    val prompt: String? = null, val worktree: WorktreeRef? = null, val repos: List<WorkerRepo> = emptyList(),
    val pr: PrRef? = null, val prOpening: Boolean = false, val title: String? = null, val sessionId: String? = null,
    val exitCode: Int? = null, val cols: Int = 80, val rows: Int = 24, val open: Boolean = false,
    val activity: String? = null, val ask: WorkerAsk? = null, val action: String? = null, val task: WorkerTask? = null,
    val todos: TodoProgress? = null, val lastInputAt: Long? = null, val lead: String? = null, val team: TeamBadge? = null,
    val workedMs: Long? = null, val workingSince: Long? = null, val limitPause: WorkerLimitPause? = null, val cloud: CloudRef? = null, val ssh: SshRef? = null,
    val lost: JsonObject? = null,
) {
    val state: WorkerStatus get() = WorkerStatus.of(status)
    val isShell: Boolean get() = kind == "shell"
    val isCloud: Boolean get() = kind == "cloud" || cloud != null
    val isSsh: Boolean get() = ssh != null
    val isSubagent: Boolean get() = lead != null || team?.role == "member"
}
@Serializable data class FloorInfo(
    val id: String, val name: String = "", val repo: String? = null, val dir: String = "", val branch: String? = null,
    val palette: Int = 0, val local: Boolean = false, val home: Boolean = false, val plain: Boolean = false,
    val workers: Int = 0, val busy: Int = 0, val waiting: Int = 0,
    val lastVisitedAt: Long? = null, val lastWorkerAt: Long? = null, val hires: Int? = null,
)
@Serializable data class ProjectInfo(val name: String = "", val dir: String = "", val branch: String? = null, val remote: String? = null, val forge: String = "github")
@Serializable data class GhPull(val number: Int = 0, val title: String = "", val state: String = "", val isDraft: Boolean = false, val url: String = "", val headRefName: String = "", val checks: String = "none")
@Serializable data class GhPulls(val items: List<GhPull> = emptyList(), val loading: Boolean = false, val error: String? = null)
@Serializable data class Arrival(val floor: String? = null, val via: String = "", val removed: Boolean = false)
@Serializable data class WorktreeState(val exists: Boolean = true, val dirty: Int = 0, val ahead: Int = 0, val unpushed: Int = 0, val error: String? = null)
@Serializable data class SetupPlan(val setup: String? = null, val copy: List<String> = emptyList(), val from: List<String> = emptyList(), val automatic: Boolean = false, val error: String? = null)
@Serializable data class WorktreeSetupState(
    val floor: String, val git: Boolean, val revision: String, val resolved: SetupPlan, val branch: String? = null,
    val warning: String? = null, val error: String? = null, val repo: SetupPlan? = null, val override: SetupPlan? = null,
    val suggestion: SetupPlan? = null, val task: String? = null,
) {
    val command get() = if (warning == "missing") suggestion?.setup ?: resolved.setup else resolved.setup
    val description get() = when (warning) {
        "failed" -> "Setup failed. The worker still started, but dependencies or local files may be missing. Check its terminal or change the plan."
        "invalid" -> error ?: repo?.error ?: "Check this floor’s worktree setup."
        "missing" -> when {
            resolved.setup != null -> "No setup saved. New worktrees already use this detected plan. Confirm it or ask a worker to test it."
            suggestion != null -> "No setup saved. New worktrees run no install command yet. Review this suggestion or ask a worker to test it."
            else -> "No install command detected. Ask a worker to check what this project needs."
        }
        else -> when {
            override?.automatic == true -> "Automatic setup confirmed. A committed .droid-office.json takes precedence."
            override != null -> "This floor overrides the repository. Reset to follow the repository again."
            else -> "From .droid-office.json on the floor branch."
        }
    }
    val preview get() = buildString {
        append("Copy: ${resolved.copy.joinToString("  ").ifEmpty { "Nothing" }}\n")
        append(if (warning == "missing" && resolved.setup == null && suggestion != null) "Suggested: " else "Run: ")
        append(command ?: "No command")
        if (warning == "missing" || override?.automatic == true) suggestion?.from?.takeIf { it.isNotEmpty() }?.let { append("\nDetected in: ${it.joinToString()}") }
    }
}
sealed interface SetupChange {
    data object Automatic : SetupChange
    data object Reset : SetupChange
    data class Custom(val command: String, val patterns: String) : SetupChange
}
data class Run(val text: String, val fg: Int = -1, val bg: Int = -1, val flags: Int = 0)
data class FloorView(val floor: String?, val project: ProjectInfo?, val workers: List<WorkerInfo>, val pulls: GhPulls)
@Serializable data class FloorRoster(val floor: String = "", val workers: List<WorkerInfo> = emptyList(), val pulls: List<GhPull> = emptyList())
sealed interface ServerMsg {
    data class Welcome(val connection: String, val arrival: Arrival, val floors: List<FloorInfo>, val version: String, val view: FloorView, val availability: Map<String, ModelAvailability> = emptyMap(), val subscriptions: SubscriptionState? = null, val enabledModels: Set<String>? = null, val hideNativeModels: Boolean = false, val workerAnswerMultiSelect: Boolean = false, val threadActions: Boolean = false, val factory: FactoryState? = null, val missionControl: MissionControlState? = null, val building: List<FloorRoster>? = null, val labelsOn: Boolean = false, val limitAutoContinue: LimitAutoContinueState? = null) : ServerMsg
    data class ActionResult(val requestId: String, val ok: Boolean, val error: String?, val workerId: String? = null) : ServerMsg
    data class WorkerLabels(val on: Boolean) : ServerMsg
    data class LimitAutoContinue(val state: LimitAutoContinueState) : ServerMsg
    data class EnabledModels(val ids: Set<String>?, val hideNative: Boolean = false) : ServerMsg
    data class Factory(val state: FactoryState) : ServerMsg
    data class Subscriptions(val availability: Map<String, ModelAvailability>, val state: SubscriptionState? = null) : ServerMsg
    data class FloorEnter(val arrival: Arrival, val view: FloorView) : ServerMsg
    data class MissionControl(val state: MissionControlState) : ServerMsg
    data class BuildingWorker(val floor: String, val worker: WorkerInfo) : ServerMsg
    data class BuildingRemove(val floor: String, val workerId: String) : ServerMsg
    data class BuildingPulls(val floor: String, val pulls: List<GhPull>) : ServerMsg
    data class Floors(val floors: List<FloorInfo>) : ServerMsg
    data class WorkerUpdate(val worker: WorkerInfo) : ServerMsg
    data class WorkerRemove(val workerId: String) : ServerMsg
    data class Worktree(val workerId: String, val inspectionId: String, val state: WorktreeState) : ServerMsg
    data class WorktreeSetup(val state: WorktreeSetupState) : ServerMsg
    data class Screen(val workerId: String, val cols: Int, val rows: Int, val lines: Map<Int, List<Run>>, val full: Boolean, val cursor: Pair<Int, Int>) : ServerMsg
    data class TermSnapshot(val workerId: String, val event: TermEvent.Snapshot) : ServerMsg
    data class TermData(val workerId: String, val event: TermEvent.Data) : ServerMsg
    data class TermGeometry(val workerId: String, val event: TermEvent.Resize) : ServerMsg
    data class Toast(val text: String, val level: String, val workerId: String?) : ServerMsg
    data class Pulls(val state: GhPulls) : ServerMsg
    data class Pong(val at: Long, val now: Long) : ServerMsg
    data class Whiteboard(val t: String, val obj: JsonObject) : ServerMsg
    data class Pinged(val result: WbPinged) : ServerMsg
    sealed interface ThreadMsg : ServerMsg { val workerId: String; val request: String; val before: Long?; val push: Boolean; val child: String? }
    data class ThreadSnapshot(
        override val workerId: String, override val request: String, override val before: Long?,
        val sessionId: String?, val entries: List<ThreadEntry>, val hasMore: Boolean, val error: String?,
        val presentation: ThreadPresentation? = null, override val push: Boolean = false,
        override val child: String? = null, val rev: String? = null, val unchanged: Boolean = false,
    ) : ThreadMsg
    data class ThreadDelta(
        override val workerId: String, override val request: String, override val before: Long?,
        override val push: Boolean = false, override val child: String? = null, val baseRev: String,
        val rev: String, val sessionId: String?, val hasMore: Boolean, val error: String? = null,
        val dropBeforeSeq: Long? = null, val removedIds: Set<String> = emptySet(),
        val addedEntries: List<ThreadEntry> = emptyList(), val presentationMode: String = "same",
        val presentationVersion: Int? = null, val keepRows: Int = 0,
        val rowsTail: List<ThreadDeltaCodec.RowDelta> = emptyList(), val presentation: ThreadPresentation? = null,
    ) : ThreadMsg
    data class ThreadLiveUpdate(val workerId: String, val sessionId: String?, val live: ThreadLive) : ServerMsg
    data class WorkerRewound(val workerId: String, val entryId: String, val ok: Boolean, val sessionId: String?, val text: String?, val error: String?, val note: String? = null) : ServerMsg
    data class Ignored(val t: String) : ServerMsg
}
object Protocol {
    fun decode(text: String): ServerMsg? {
        val obj = runCatching { OfficeJson.parseToJsonElement(text) as? JsonObject }.getOrNull() ?: return null
        val t = obj.str("t") ?: return null
        return runCatching { decode(t, obj) }.getOrElse { ServerMsg.Ignored(t) }
    }
    private fun decode(t: String, o: JsonObject): ServerMsg = when (t) {
        "welcome" -> ServerMsg.Welcome(
            connection = o.str("connection").orEmpty(), arrival = o.obj("arrival")?.let { OfficeJson.decodeFromJsonElement<Arrival>(it) } ?: Arrival(),
            floors = decodeList(o["floors"]), version = o.str("version").orEmpty(), view = floorView(o),
            availability = Availability.parse(o["subscriptions"]), subscriptions = Subscriptions.parse(o["subscriptions"]),
            enabledModels = stringsOrNull(o["enabledModels"]), hideNativeModels = o.bool("hideNativeModels") == true,
            workerAnswerMultiSelect = o.bool("workerAnswerMultiSelect") == true, threadActions = o.bool("threadActions") == true,
            factory = FactoryCloud.parse(o["factory"]), missionControl = MissionControl.parse(o["missionControl"]),
            building = building(o["building"]), labelsOn = o.obj("workerLabels")?.obj("settings")?.bool("on") == true,
            limitAutoContinue = decodeObj(o.obj("limitAutoContinue")),
        )
        "floor.enter" -> ServerMsg.FloorEnter(o.obj("arrival")?.let { OfficeJson.decodeFromJsonElement<Arrival>(it) } ?: Arrival(), floorView(o))
        "floors" -> ServerMsg.Floors(decodeList(o["floors"]))
        "worktreeSetup" -> ServerMsg.WorktreeSetup(OfficeJson.decodeFromJsonElement(o.getValue("state")))
        "workerLabels" -> ServerMsg.WorkerLabels(o.obj("state")?.obj("settings")?.bool("on") == true)
        "limitAutoContinue" -> decodeObj<LimitAutoContinueState>(o.obj("state"))?.let(ServerMsg::LimitAutoContinue) ?: ServerMsg.Ignored(t)
        "missionControl" -> MissionControl.parse(o["state"])?.let(ServerMsg::MissionControl) ?: ServerMsg.Ignored(t)
        "building.worker" -> o.str("floor")?.takeIf { it.isNotBlank() }?.let { ServerMsg.BuildingWorker(it, OfficeJson.decodeFromJsonElement(o.getValue("worker"))) } ?: ServerMsg.Ignored(t)
        "building.remove" -> {
            val floor = o.str("floor")?.takeIf { it.isNotBlank() } ?: return ServerMsg.Ignored(t)
            val id = o.str("workerId")?.takeIf { it.isNotBlank() } ?: return ServerMsg.Ignored(t)
            ServerMsg.BuildingRemove(floor, id)
        }
        "building.pulls" -> o.str("floor")?.takeIf { it.isNotBlank() }?.let { ServerMsg.BuildingPulls(it, decodeList(o["pulls"])) } ?: ServerMsg.Ignored(t)
        "models.enabled" -> ServerMsg.EnabledModels(stringsOrNull(o["ids"]), o.bool("hideNative") == true)
        "factory" -> FactoryCloud.parse(o["state"])?.let(ServerMsg::Factory) ?: ServerMsg.Ignored(t)
        "subscriptions" -> ServerMsg.Subscriptions(Availability.parse(o["state"]), Subscriptions.parse(o["state"]))
        "worker.update" -> ServerMsg.WorkerUpdate(OfficeJson.decodeFromJsonElement(o.getValue("worker")))
        "worker.remove" -> ServerMsg.WorkerRemove(o.str("workerId").orEmpty())
        "worker.worktree" -> ServerMsg.Worktree(o.str("workerId").orEmpty(), o.str("inspectionId").orEmpty(), o.obj("state")?.let { OfficeJson.decodeFromJsonElement<WorktreeState>(it) } ?: WorktreeState(error = "the office did not answer"))
        "screen" -> screen(o)
        "term.snapshot" -> ServerMsg.TermSnapshot(o.str("workerId").orEmpty(), TermEvent.Snapshot(o.str("data").orEmpty(), o.int("cols") ?: 80, o.int("rows") ?: 24, o.str("format"), o.str("graphics"), o.obj("continuation")))
        "term.data" -> ServerMsg.TermData(o.str("workerId").orEmpty(), TermEvent.Data(o.str("data").orEmpty()))
        "term.geometry" -> ServerMsg.TermGeometry(o.str("workerId").orEmpty(), TermEvent.Resize(TermSize(o.int("cols") ?: 80, o.int("rows") ?: 24)))
        "toast" -> ServerMsg.Toast(o.str("text").orEmpty(), o.str("level") ?: "info", o.str("workerId"))
        "gh.pulls" -> ServerMsg.Pulls(o.obj("state")?.let { OfficeJson.decodeFromJsonElement<GhPulls>(it) } ?: GhPulls())
        "pong" -> ServerMsg.Pong(o.long("at") ?: 0, o.long("now") ?: 0)
        "whiteboard", "whiteboard.rendered", "whiteboard.renderer" -> ServerMsg.Whiteboard(t, o)
        "whiteboard.pinged" -> WbPinged.of(o)?.let(ServerMsg::Pinged) ?: ServerMsg.Ignored(t)
        "thread.snapshot" -> threadSnapshot(o) ?: ServerMsg.Ignored(t)
        "thread.delta" -> ThreadDeltaCodec.decodePageDelta(o) ?: ServerMsg.Ignored(t)
        "thread.live" -> ThreadLive.of(o["live"])?.let { ServerMsg.ThreadLiveUpdate(o.str("workerId").orEmpty(), o.str("sessionId"), it) } ?: ServerMsg.Ignored(t)
        "worker.rewound" -> ServerMsg.WorkerRewound(o.str("workerId").orEmpty(), o.str("entryId").orEmpty(), o.bool("ok") == true, o.str("sessionId"), o.str("text"), o.str("error"), o.str("note"))
        "action.result" -> ServerMsg.ActionResult(o.str("requestId").orEmpty(), o.bool("ok") == true, o.str("error"), o.str("workerId"))
        else -> ServerMsg.Ignored(t)
    }
    private inline fun <reified T> decodeList(e: JsonElement?): List<T> = (e as? JsonArray)?.mapNotNull { runCatching { OfficeJson.decodeFromJsonElement<T>(it) }.getOrNull() }.orEmpty()
    private inline fun <reified T> decodeObj(e: JsonObject?): T? = e?.let { runCatching { OfficeJson.decodeFromJsonElement<T>(it) }.getOrNull() }
    private fun stringsOrNull(e: JsonElement?): Set<String>? = (e as? JsonArray)?.let(::strings)
    private fun strings(e: JsonElement?): Set<String> = (e as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.takeIf { v -> v.isString }?.contentOrNull }?.toSet().orEmpty()
    private fun building(e: JsonElement?): List<FloorRoster>? = (e as? JsonArray)?.mapNotNull { entry -> val o = entry as? JsonObject ?: return@mapNotNull null
        val floor = o.str("floor")?.takeIf { it.isNotBlank() } ?: return@mapNotNull null
        FloorRoster(floor, decodeList(o["workers"]), decodeList(o["pulls"]))
    }
    private fun floorView(o: JsonObject) = FloorView(o.str("floor"), decodeObj(o.obj("project")), decodeList(o["workers"]), decodeObj(o.obj("pulls")) ?: GhPulls())
    private fun screen(o: JsonObject): ServerMsg.Screen {
        val lines = HashMap<Int, List<Run>>()
        o.obj("lines")?.forEach { (k, v) -> k.toIntOrNull()?.let { lines[it] = (v as? JsonArray)?.mapNotNull(::run).orEmpty() } }
        val cursor = (o["cursor"] as? JsonArray)?.let { (it.getOrNull(0)?.int() ?: 0) to (it.getOrNull(1)?.int() ?: 0) } ?: (0 to 0)
        return ServerMsg.Screen(o.str("workerId").orEmpty(), o.int("cols") ?: 80, o.int("rows") ?: 24, lines, o.bool("full") ?: false, cursor)
    }
    private fun threadSnapshot(o: JsonObject): ServerMsg.ThreadSnapshot? {
        val workerId = o.str("workerId")?.takeIf { it.isNotEmpty() } ?: return null
        val request = o.str("request")?.takeIf { it.isNotEmpty() } ?: return null
        return ServerMsg.ThreadSnapshot(
            workerId = workerId, request = request,
            before = o.long("before") ?: (o["before"] as? JsonPrimitive)?.contentOrNull?.toDoubleOrNull()?.toLong(),
            sessionId = o.str("sessionId")?.takeIf { it.isNotEmpty() }, child = o.str("child")?.takeIf { it.isNotEmpty() },
            entries = (o["entries"] as? JsonArray)?.mapNotNull(ThreadEntry::of).orEmpty(),
            hasMore = o.bool("hasMore") ?: false, error = o.str("error")?.takeIf { it.isNotBlank() },
            presentation = ThreadPresentation.of(o["presentation"]), push = o.bool("push") == true,
            rev = o.str("rev")?.takeIf { it.isNotEmpty() }, unchanged = o.bool("unchanged") == true,
        )
    }
    fun run(e: JsonElement): Run? {
        val a = e as? JsonArray ?: return null
        val text = (a.getOrNull(0) as? JsonPrimitive)?.contentOrNull ?: return null
        return Run(text, a.getOrNull(1)?.int() ?: -1, a.getOrNull(2)?.int() ?: -1, a.getOrNull(3)?.int() ?: 0)
    }
    private fun JsonObject.str(k: String) = (this[k] as? JsonPrimitive)?.takeIf { it !is JsonNull && it.isString }?.content
    private fun JsonObject.obj(k: String) = this[k] as? JsonObject
    private fun JsonObject.int(k: String) = this[k]?.int()
    private fun JsonObject.long(k: String) = (this[k] as? JsonPrimitive)?.longOrNull
    private fun JsonObject.bool(k: String) = (this[k] as? JsonPrimitive)?.booleanOrNull
    private fun JsonElement.int(): Int? = (this as? JsonPrimitive)?.let { it.intOrNull ?: it.contentOrNull?.toDoubleOrNull()?.toInt() }
}
object ClientMsg {
    fun workerAnswer(workerId: String, menu: Menu, requestId: String, floor: String?, choice: Int? = null, choices: List<Int>? = null, text: String? = null): String {
        require(QuestionAnswers.valid(menu, choice, choices, text))
        return obj("worker.answer") {
            put("workerId", workerId)
            put("menu", OfficeJson.encodeToJsonElement(Menu.serializer(), menu).let { JsonObject(it.jsonObject + ("freeText" to JsonPrimitive(menu.freeText))) })
            put("requestId", requestId); floor?.let { put("requestFloor", it) }
            choice?.let { put("choice", it) }; choices?.let { put("choices", JsonArray(it.map(::JsonPrimitive))) }; text?.let { put("text", it) }
        }
    }
    fun worktreeSetupGet(floor: String) = obj("worktreeSetup.get") { put("requestFloor", floor) }
    fun worktreeSetupSet(state: WorktreeSetupState, requestId: String, change: SetupChange) = obj("worktreeSetup.set") {
        put("requestId", requestId); put("requestFloor", state.floor); put("revision", state.revision)
        when (change) {
            SetupChange.Automatic -> put("setup", "automatic")
            SetupChange.Reset -> put("setup", JsonNull)
            is SetupChange.Custom -> put("setup", buildJsonObject {
                put("setup", change.command.trim())
                put("copy", JsonArray(change.patterns.lines().map(String::trim).filter { it.isNotEmpty() && !it.startsWith("#") }.distinct().map(::JsonPrimitive)))
            })
        }
    }
    fun spawn(deskId: String, prompt: String?, worktree: Boolean, kind: String, model: String?, effort: String?, cloud: CloudHire? = null, repos: List<String> = emptyList(), ssh: Boolean = false, requestId: String? = null, setup: WorktreeSetupState? = null): String = obj("worker.spawn") {
        requestId?.let { put("requestId", it) }
        setup?.let { put("requestFloor", it.floor); put("setupRevision", it.revision) }
        val inCloud = cloud != null && kind == "agent"
        require(!ssh || inCloud) { "SSH spawn requires kind == \"agent\" and a Factory target" }
        put("deskId", deskId); if (!prompt.isNullOrBlank()) put("prompt", prompt)
        put("worktree", worktree && !inCloud)
        if (kind == "agent" && worktree && !inCloud && repos.isNotEmpty()) put("repos", JsonArray(repos.distinct().map(::JsonPrimitive)))
        put("kind", kind)
        if (kind == "agent" && model != null) put("model", model)
        if (kind == "agent" && effort != null) put("effort", effort)
        if (inCloud) put(if (ssh) "ssh" else "cloud", buildJsonObject {
            cloud.computerId?.let { put("computerId", it) }; cloud.environmentId?.let { put("environmentId", it) }; cloud.cwd?.let { put("cwd", it) }
        })
    }
    fun interrupt(workerId: String) = if (workerId == ORCHESTRATOR_ID) orchestratorInterrupt() else obj("worker.interrupt") { put("workerId", workerId) }
    fun prompt(workerId: String, prompt: String, images: List<String> = emptyList(), queue: Boolean = false): String =
        if (workerId == ORCHESTRATOR_ID) orchestratorPrompt(prompt, images, queue) else obj("worker.prompt") {
            put("workerId", workerId); put("prompt", prompt)
            if (images.isNotEmpty()) put("images", JsonArray(images.map(::JsonPrimitive)))
            if (queue) put("queue", true)
        }
    fun orchestratorPrompt(prompt: String, images: List<String> = emptyList(), queue: Boolean = false, requestId: String? = null) = obj("orchestrator.prompt") {
        put("prompt", prompt); if (images.isNotEmpty()) put("images", JsonArray(images.map(::JsonPrimitive))); if (queue) put("queue", true)
        requestId?.let { put("requestId", it) }
    }
    fun orchestratorInterrupt(requestId: String? = null) = obj("orchestrator.interrupt") { requestId?.let { put("requestId", it) } }
    fun orchestratorReset() = obj("orchestrator.reset") {}
    fun orchestratorSet(settings: OrchestratorSettings) = obj("orchestrator.set") {
        put("settings", buildJsonObject { put("on", settings.on); settings.model?.let { put("model", it) }; settings.effort?.let { put("effort", it) } })
    }
    fun termInput(workerId: String, data: String) = obj("term.input") { put("workerId", workerId); put("data", data) }
    fun termResize(workerId: String, cols: Int, rows: Int) = obj("term.resize") { put("workerId", workerId); put("cols", cols); put("rows", rows) }
    fun threadRead(workerId: String, request: String, before: Long? = null, child: String? = null, have: String? = null) = obj("thread.read") {
        put("workerId", workerId); put("request", request); before?.let { put("before", it) }
        child?.let { put("child", it) }; if (before == null) have?.let { put("have", it) }
    }
    fun threadWatch(workerId: String, on: Boolean, child: String? = null, have: String? = null) = obj("thread.watch") {
        put("workerId", workerId); put("on", on); child?.let { put("child", it) }; if (on) have?.let { put("have", it) }
    }
    fun queueAction(workerId: String, action: String, index: Int? = null, group: String? = null, text: String? = null, requestId: String? = null) = obj("worker.queue") {
        require(action == "promote" || action == "delete" || action == "clear")
        put("workerId", workerId); put("action", action); index?.let { put("index", it) }
        group?.let { put("group", it) }; text?.let { put("text", it) }; requestId?.let { put("requestId", it) }
    }
    fun rewind(workerId: String, entryId: String, restore: String, files: List<String> = emptyList()) = obj("worker.rewind") {
        require(restore == "conversation" || restore == "files" || restore == "choose")
        put("workerId", workerId); put("entryId", entryId); put("restore", restore)
        if (restore == "choose") put("files", JsonArray(files.map(::JsonPrimitive)))
    }
    fun closeSide(workerId: String) = obj("worker.side") { put("workerId", workerId); put("close", true) }
    fun attach(workerId: String) = obj("worker.attach") { put("workerId", workerId) }
    /** Watches a worker without its terminal stream, so its finished turns count as read. */
    fun watch(workerId: String, requestId: String? = null) = obj("worker.attach") { put("workerId", workerId); put("stream", false); if (requestId != null) put("requestId", requestId) }
    fun detach(workerId: String) = obj("worker.detach") { put("workerId", workerId) }
    fun resume(workerId: String) = obj("worker.resume") { put("workerId", workerId) }
    fun pr(workerId: String) = obj("worker.pr") { put("workerId", workerId) }
    fun worktree(workerId: String, inspectionId: String) = obj("worker.worktree") { put("workerId", workerId); put("inspectionId", inspectionId) }
    fun fork(workerId: String, prompt: String?, requestId: String, floor: String?) = obj("worker.fork") {
        put("workerId", workerId); prompt?.trim()?.takeIf { it.isNotEmpty() }?.let { put("prompt", it) }
        put("requestId", requestId); floor?.let { put("requestFloor", it) }
    }
    fun kill(workerId: String, cleanup: String?, deleteSession: Boolean = false, requestId: String? = null, floor: String? = null) = obj("worker.kill") {
        put("workerId", workerId); cleanup?.let { put("cleanup", it) }; if (deleteSession) put("deleteSession", true)
        requestId?.let { put("requestId", it) }; floor?.let { put("requestFloor", it) }
    }
    fun floorGo(floor: String) = obj("floor.go") { put("floor", floor) }
    fun floorReorder(floor: String, before: String?) = obj("floor.reorder") { put("floor", floor); put("before", before?.let(::JsonPrimitive) ?: JsonNull) }
    fun limitAutoContinueSet(on: Boolean, droidCoreFallback: String, resumeOn: String, requestId: String? = null) = obj("limitAutoContinue.set") {
        requestId?.let { put("requestId", it) }
        put("settings", buildJsonObject { put("on", on); put("droidCoreFallback", droidCoreFallback); put("resumeOn", resumeOn) })
    }
    fun ping(at: Long) = obj("ping") { put("at", at) }
    private inline fun obj(t: String, crossinline body: JsonObjectBuilder.() -> Unit): String = buildJsonObject { put("t", t); body() }.toString()
}
object Keys {
    const val ENTER = "\r"; const val ESC = "\u001b"; const val TAB = "\t"; const val SHIFT_TAB = "\u001b[Z"
    const val CTRL_C = "\u0003"; const val CTRL_D = "\u0004"; const val CTRL_X = "\u0018"; const val BACKSPACE = "\u007f"
    const val UP = "\u001b[A"; const val DOWN = "\u001b[B"; const val RIGHT = "\u001b[C"; const val LEFT = "\u001b[D"
    const val OPT_UP = "\u001b[1;3A"; const val OPT_DOWN = "\u001b[1;3B"
}
