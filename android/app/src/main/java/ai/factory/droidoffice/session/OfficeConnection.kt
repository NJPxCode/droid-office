package ai.factory.droidoffice.session
import ai.factory.droidoffice.core.*
import ai.factory.droidoffice.data.*
import ai.factory.droidoffice.net.*
import kotlin.concurrent.Volatile
import kotlin.time.Clock
import kotlin.uuid.Uuid
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.*
import kotlinx.serialization.json.JsonObject
private fun nowMs() = Clock.System.now().toEpochMilliseconds()
enum class Phase { Idle, Connecting, Connected, Reconnecting, Offline, Unauthorized }
data class Link(val phase: Phase = Phase.Idle, val officeId: String? = null, val base: String? = null, val kind: RouteKind? = null, val attempt: Int = 0, val retryAt: Long? = null, val detail: String? = null)
data class OfficeData(
    val officeId: String? = null,
    val floors: List<FloorInfo> = emptyList(),
    val floorId: String? = null,
    val project: ProjectInfo? = null,
    val workers: Map<String, WorkerInfo> = emptyMap(),
    val pulls: List<GhPull> = emptyList(),
    val buildingWorkers: Map<String, Map<String, WorkerInfo>> = emptyMap(),
    val buildingPulls: Map<String, List<GhPull>> = emptyMap(),
    val hasBuildingRoster: Boolean = false,
    val version: String? = null,
    val synced: Boolean = false,
    val workerAnswerMultiSelect: Boolean = false,
    val labelsOn: Boolean = false,
    val threadActions: Boolean = false,
    val mission: MissionControlState? = null,
    val worktreeSetup: WorktreeSetupState? = null,
) {
    val floor: FloorInfo? get() = floors.firstOrNull { it.id == floorId }
    val workersByFloor: Map<String, Collection<WorkerInfo>>
        get() = if (hasBuildingRoster || buildingWorkers.isNotEmpty()) { buildMap { buildingWorkers.forEach { (f, map) -> put(f, map.values) }; floorId?.let { put(it, workers.values) } } } else { floorId?.let { mapOf(it to workers.values) }.orEmpty() }
    val pullsByFloor: Map<String, List<GhPull>>
        get() = buildMap { buildingPulls.forEach { (f, list) -> put(f, list) }; floorId?.let { put(it, pulls) } }
    fun workerFloorId(id: String): String? {
        if (id == ORCHESTRATOR_ID || mission?.bots?.any { it.worker.id == id } == true) return null
        if (workers.containsKey(id)) return floorId
        buildingWorkers.entries.firstOrNull { (_, map) -> map.containsKey(id) }?.key?.let { return it }
        MissionControl.team(mission?.orchestrator).firstOrNull { it.id == id }?.floor?.takeIf { it.isNotBlank() }?.let { return it }
        return mission?.bots?.asSequence()?.flatMap { it.team.asSequence() }?.firstOrNull { it.id == id }?.floor?.takeIf { it.isNotBlank() }
    }
    fun floorOfWorker(id: String): FloorInfo? { val fId = workerFloorId(id) ?: return null; return floors.firstOrNull { it.id == fId } }
    fun deskWorker(id: String): WorkerInfo? = workers[id] ?: buildingWorkers.values.firstNotNullOfOrNull { it[id] }
    fun worker(id: String): WorkerInfo? = deskWorker(id) ?: MissionControl.agent(mission, id)?.worker
    fun pullsForWorker(id: String): List<GhPull> { val fId = workerFloorId(id); return if (fId == null || fId == floorId) pulls else buildingPulls[fId].orEmpty() }
    val allDeskWorkers: List<WorkerInfo>
        get() {
            if (!hasBuildingRoster && buildingWorkers.isEmpty()) return workers.values.toList()
            val byFloor = workersByFloor
            val seen = HashSet<String>()
            val out = ArrayList<WorkerInfo>()
            val orderedFloors = floors.map { it.id } + byFloor.keys.filter { k -> floors.none { it.id == k } }.sorted()
            for (f in orderedFloors) { for (w in byFloor[f].orEmpty()) { if (MissionControl.isDeskWorker(w, mission) && seen.add(w.id)) out += w } }
            return out
        }
    val orchestrator: WorkerInfo? get() = MissionControl.orchestrator(mission)
    val askable: Collection<WorkerInfo> get() = orchestrator?.let { allDeskWorkers + it } ?: allDeskWorkers
    val totalWaitingCount: Int
        get() { val known = askable.count { !it.remote && it.state == WorkerStatus.NeedsInput }; if (hasBuildingRoster || buildingWorkers.isNotEmpty()) return known; return known + floors.filter { it.id != floorId }.sumOf { it.waiting } }
}
private data class Desire(val office: PairedOffice?, val wanted: Boolean, val online: Boolean, val networkKey: String?, val nonce: Int)
private sealed interface SocketEvent {
    data class Text(val text: String) : SocketEvent
    data class Closed(val reason: String, val code: Int) : SocketEvent
    data class Failed(val reason: String, val code: Int?) : SocketEvent
    data object Upgrade : SocketEvent
}
private data class SessionEnd(val welcomed: Boolean, val reason: String, val unpaired: Boolean = false, val upgrade: Boolean = false)
@OptIn(ExperimentalCoroutinesApi::class) class OfficeConnection(private val scope: CoroutineScope, private val api: OfficeApi, private val store: OfficeStore, private val network: OfficeNetwork, val deviceName: String, private val racer: RouteRacer = RouteRacer()) {
    private val _link = MutableStateFlow(Link())
    val link: StateFlow<Link> = _link.asStateFlow()
    private val _data = MutableStateFlow(OfficeData())
    val data: StateFlow<OfficeData> = _data.asStateFlow()
    private val _availability = MutableStateFlow<Map<String, ModelAvailability>>(emptyMap())
    private val _hiddenModels = MutableStateFlow<Set<String>>(emptySet())
    val hiddenModels = _hiddenModels.asStateFlow()
    private val _hideNativeModels = MutableStateFlow(false)
    val hideNativeModels = _hideNativeModels.asStateFlow()
    private val _subscriptions = MutableStateFlow<ai.factory.droidoffice.core.SubscriptionState?>(null)
    val subscriptions = _subscriptions.asStateFlow()
    private val _factory = MutableStateFlow<ai.factory.droidoffice.core.FactoryState?>(null)
    val factory = _factory.asStateFlow()
    private val _limitAutoContinue = MutableStateFlow<LimitAutoContinueState?>(null)
    val limitAutoContinue = _limitAutoContinue.asStateFlow()
    private val _catalogue = MutableStateFlow<ModelCatalogue?>(null)
    private val availabilityClock = _link.transformLatest { link -> emit(nowMs()); if (link.phase != Phase.Connected) return@transformLatest; while (true) { delay(30_000); emit(nowMs()) } }
    val availability: StateFlow<Map<String, ModelAvailability>> = combine(_availability, _factory, _catalogue, availabilityClock) { proxy, factoryState, catalogue, now -> ai.factory.droidoffice.core.FactoryLimits.mergeAvailability(proxy, factoryState, catalogue?.models.orEmpty().map { it.id to it.custom }, now) }.stateIn(scope, SharingStarted.WhileSubscribed(5_000), emptyMap())
    private val _screens = MutableStateFlow<Map<String, ScreenState>>(emptyMap())
    val screens: StateFlow<Map<String, ScreenState>> = _screens.asStateFlow()
    private val _toasts = MutableSharedFlow<ServerMsg.Toast>(extraBufferCapacity = 32)
    val toasts: SharedFlow<ServerMsg.Toast> = _toasts.asSharedFlow()
    private val _worktrees = MutableSharedFlow<ServerMsg.Worktree>(extraBufferCapacity = 8)
    val worktrees: SharedFlow<ServerMsg.Worktree> = _worktrees.asSharedFlow()
    private val _hired = MutableSharedFlow<WorkerInfo>(extraBufferCapacity = 4)
    val hired: SharedFlow<WorkerInfo> = _hired.asSharedFlow()
    private val _boards = MutableStateFlow<Map<String, WbFloor>>(emptyMap())
    val boards: StateFlow<Map<String, WbFloor>> = _boards.asStateFlow()
    private val _pinged = MutableSharedFlow<WbPinged>(extraBufferCapacity = 8)
    val pinged: SharedFlow<WbPinged> = _pinged.asSharedFlow()
    private val _threads = MutableSharedFlow<ServerMsg.ThreadMsg>(extraBufferCapacity = 16)
    val threads: SharedFlow<ServerMsg.ThreadMsg> = _threads.asSharedFlow()
    private val _threadLives = MutableSharedFlow<ServerMsg.ThreadLiveUpdate>(extraBufferCapacity = 32)
    val threadLives: SharedFlow<ServerMsg.ThreadLiveUpdate> = _threadLives.asSharedFlow()
    private val _workerRewounds = MutableSharedFlow<ServerMsg.WorkerRewound>(extraBufferCapacity = 8)
    val workerRewounds: SharedFlow<ServerMsg.WorkerRewound> = _workerRewounds.asSharedFlow()
    private val boardWatchers = HashSet<String>()
    private var whiteboard = newWhiteboard()
    private val holders = MutableStateFlow<Set<String>>(emptySet())
    private val nonce = MutableStateFlow(0)
    private val holds = MutableStateFlow<Map<String, TermViews>>(emptyMap())
    private val attached get() = holds.value.keys
    private val feeds = HashMap<String, TermFeed>()
    @Volatile private var socket: OfficeSocket? = null
    @Volatile private var current: OfficeEndpoint<OfficeAuth>? = null
    private var models: Triple<String, Long, ModelCatalogue>? = null
    private val slash = MutableStateFlow<Map<String, Triple<String, Long, List<DroidCommand>>>>(emptyMap())
    private val actionRequests = MutableStateFlow<Map<String, CompletableDeferred<ServerMsg.ActionResult?>>>(emptyMap())
    var answerEpoch: Long = 0
        private set
    val officeName: String = "📱 $deviceName".take(24).trim()
    private val leaving = mutableListOf<(from: String, to: String?) -> Unit>()
    /** Runs as the active office changes (`to` is null once none is left), while the old office's connection is still open. */
    fun beforeLeave(fn: (from: String, to: String?) -> Unit) { leaving += fn }
    init {
        scope.launch {
            val wanted = holders.map { it.isNotEmpty() }.distinctUntilChanged().transformLatest { held -> if (held) emit(true) else { delay(IDLE_GRACE_MS); emit(false) } }.distinctUntilChanged()
            var was: String? = null
            val office = store.snapshot.filter { it.loaded }.map { it.active }.distinctUntilChanged { a, b -> a?.id == b?.id && a?.bases == b?.bases && a?.auth == b?.auth }
                // Ahead of the switch below, which closes the old office's connection.
                .onEach { o -> val left = was; was = o?.id; if (left != null && left != o?.id) leaving.forEach { it(left, o?.id) } }
            val net = network.state.map { it.available to it.networkKey }.distinctUntilChanged()
            combine(office, wanted, net, nonce) { o, w, n, r -> Desire(o, w, n.first, n.second, r) }.collectLatest { run(it) }
        }
    }
    fun hold(tag: String) = holders.update { it + tag }
    fun release(tag: String) = holders.update { it - tag }
    fun retryNow() { nonce.value++ }
    val connected: Boolean get() = _link.value.phase == Phase.Connected && socket != null
    fun send(json: String): Boolean = socket?.takeIf { _link.value.phase == Phase.Connected }?.send(json) ?: false
    suspend fun answerConfirmed(requestId: String, json: String): ServerMsg.ActionResult? = actionConfirmed(requestId, json)
    private fun sendAction(requestId: String, json: String): Deferred<ServerMsg.ActionResult?>? {
        val receipt = CompletableDeferred<ServerMsg.ActionResult?>()
        actionRequests.update { it + (requestId to receipt) }
        if (send(json)) return receipt
        actionRequests.update { it - requestId }
        return null
    }
    private suspend fun awaitAction(requestId: String, receipt: Deferred<ServerMsg.ActionResult?>, timeoutMs: Long): ServerMsg.ActionResult? =
        try { withTimeoutOrNull(timeoutMs) { receipt.await() } } finally { actionRequests.update { it - requestId } }
    suspend fun actionConfirmed(requestId: String, json: String): ServerMsg.ActionResult? {
        val receipt = sendAction(requestId, json) ?: return null
        return awaitAction(requestId, receipt, 60_000)
    }
    suspend fun forkConfirmed(workerId: String, prompt: String?, floor: String?): ServerMsg.ActionResult? {
        val id = Uuid.random().toString()
        val receipt = sendAction(id, ClientMsg.fork(workerId, prompt, id, floor)) ?: return null
        return awaitAction(id, receipt, WORKTREE_HIRE_MS)
    }
    suspend fun sendWhenConnected(json: String, timeoutMs: Long = 12_000): Boolean { val tag = "send-${Uuid.random()}"; hold(tag); try { withTimeoutOrNull(timeoutMs) { link.first { it.phase == Phase.Connected } } ?: return false; return send(json) } finally { release(tag) } }
    fun workerView(workerId: String, view: Any, tty: Boolean?) {
        val previous = holds.getAndUpdate { all ->
            val old = all[workerId]
            if (old == null && tty == null) return@getAndUpdate all
            val next = (old ?: TermViews()).update(view, tty)
            when { next === old -> all; next == null -> all - workerId; else -> all + (workerId to next) }
        }[workerId]
        val next = holds.value[workerId]
        if (previous?.streaming == next?.streaming) return
        if (next?.streaming == true) feeds[workerId] = TermFeed() else feeds.remove(workerId)
        if (next == null) send(ClientMsg.detach(workerId)) else resnapshot(workerId)
    }
    fun feed(workerId: String): TermFeed? = feeds[workerId]
    fun resnapshot(workerId: String) = requestSnapshot(workerId, retry = true)
    private fun requestSnapshot(workerId: String, retry: Boolean) {
        val views = holds.value[workerId] ?: return
        // A floor change drops desk attachments. Keep the listener, attach on arrival.
        val data = _data.value
        val floor = data.workerFloorId(workerId)
        if (floor != null && floor != data.floorId) return
        val sent = send(views.attach(workerId))
        val feed = feeds[workerId] ?: return
        feed.requested(sent)
        if (sent && retry) feed.waitingListener?.let { retrySnapshot(workerId, feed, it) }
    }
    fun listenTerminal(workerId: String, listener: (TermEvent) -> Unit) {
        val feed = feeds[workerId] ?: return resnapshot(workerId)
        if (feed.listen(listener)) return
        if (feed.pendingRequest(listener) == null) resnapshot(workerId) else retrySnapshot(workerId, feed, listener)
    }
    private fun retrySnapshot(workerId: String, feed: TermFeed, listener: (TermEvent) -> Unit) {
        val pending = feed.pendingRequest(listener) ?: return
        scope.launch {
            delay(3_000)
            if (feeds[workerId] === feed && feed.pendingRequest(listener) === pending) requestSnapshot(workerId, retry = false)
        }
    }
    fun goFloor(floorId: String): Boolean { val sent = send(ClientMsg.floorGo(floorId)); if (sent) scope.launch { _data.value.officeId?.let { id -> store.update(id) { it.copy(lastFloor = floorId) } } }; return sent }
    fun reorderFloor(floorId: String, before: String?): Boolean = send(ClientMsg.floorReorder(floorId, before))
    suspend fun hireSetupWorker(plan: WorktreeSetupState, prompt: String, model: String?, effort: String?): String? {
        val data = _data.value
        if (plan.floor != data.floorId || plan.revision != data.worktreeSetup?.revision || !plan.git) return "The floor or setup changed. Review the plan before hiring."
        val id = Uuid.random().toString()
        val result = sendHire(id, ClientMsg.spawn("auto", prompt, true, "agent", model, effort, requestId = id, setup = plan), WORKTREE_HIRE_MS)?.await()
        return if (result?.ok == true) null else result?.error ?: "Hire not confirmed. Check the floor before trying again."
    }
    fun hire(prompt: String?, kind: String, model: String?, effort: String?, worktree: Boolean, deskId: String? = null, cloud: ai.factory.droidoffice.core.CloudHire? = null, repos: List<String> = emptyList(), ssh: Boolean = false): Boolean {
        val office = store.snapshot.value.active
        val desk = deskId ?: if (office?.auth == AuthMode.Lan) Workers.freeDesk(_data.value.workers.values) else "auto"
        val id = Uuid.random().toString()
        return sendHire(id, ClientMsg.spawn(desk, prompt, worktree, kind, model, effort, cloud, repos, ssh, requestId = id), if (cloud != null) 360_000 else WORKTREE_HIRE_MS) != null
    }
    private fun sendHire(id: String, json: String, timeoutMs: Long): Deferred<ServerMsg.ActionResult?>? {
        val receipt = sendAction(id, json) ?: return null
        val epoch = answerEpoch
        return scope.async {
            val result = awaitAction(id, receipt, timeoutMs)
            val workerId = result?.takeIf { it.ok }?.workerId
            if (workerId != null && epoch == answerEpoch) {
                // The roster and the confirmation can arrive in either order.
                val worker = withTimeoutOrNull(5_000) { _data.mapNotNull { it.deskWorker(workerId) }.first() }
                if (worker != null && epoch == answerEpoch) _hired.tryEmit(worker)
            }
            result
        }
    }
    val catalogue: StateFlow<ModelCatalogue?> = _catalogue.asStateFlow()
    suspend fun models(): ModelCatalogue? { val (base, auth) = current ?: return null; models?.let { (b, at, m) -> if (b == base && nowMs() - at < 60_000) return m }; return api.models(base, auth)?.also { models = Triple(base, nowMs(), it); _catalogue.value = it } }
    suspend fun slashCommands(workerId: String): List<DroidCommand>? {
        val (base, auth) = current ?: return null
        slash.value[workerId]?.let { (b, at, c) -> if (b == base && nowMs() - at < 60_000) return c }
        return api.slashCommands(base, auth, workerId = workerId)?.also { commands -> if (commands.isNotEmpty()) slash.update { it + (workerId to Triple(base, nowMs(), commands)) } }
    }
    suspend fun floorSlashCommands(floorId: String): List<DroidCommand>? {
        val (base, auth) = current ?: return null
        val key = "floor:$floorId"
        slash.value[key]?.let { (b, at, c) -> if (b == base && nowMs() - at < 60_000) return c }
        return api.slashCommands(base, auth, floorId = floorId)?.also { commands -> if (commands.isNotEmpty()) slash.update { it + (key to Triple(base, nowMs(), commands)) } }
    }
    /** Opens a voice call on [officeId]'s office, or null when the phone isn't connected to it. */
    fun voiceSocket(officeId: String, listener: OfficeSocketListener): OfficeSocket? {
        val endpoint = current?.forOffice(officeId, store.snapshot.value.active?.id) ?: return null
        return api.voiceSocket(endpoint.base, endpoint.auth, listener)
    }
    suspend fun appRelease(): Result<String> { val (base, auth) = current ?: return Result.failure(IllegalStateException("Connect to your office to check for app updates.")); return api.appRelease(base, auth) }
    suspend fun hostUpdate(officeId: String, action: HostUpdateAction? = null, version: String? = null): Result<HostUpdateState> { val target = targetForOffice(officeId, "Open its host update view again.").getOrElse { return Result.failure(it) }; return api.hostUpdate(target.base, target.auth, action, version) }
    suspend fun factoryOverage(officeId: String, preference: String): Result<Unit> { val target = targetForOffice(officeId, "Open Subscriptions again.").getOrElse { return Result.failure(it) }; return api.factoryOverage(target.base, target.auth, preference) }
    fun setLimitAutoContinue(on: Boolean, droidCoreFallback: String, resumeOn: String): Boolean = send(ClientMsg.limitAutoContinueSet(on, droidCoreFallback, resumeOn))
    private fun targetForOffice(officeId: String, reopenHint: String): Result<OfficeEndpoint<OfficeAuth>> {
        val endpoint = current ?: return Result.failure(IllegalStateException("Not connected to the office"))
        return endpoint.forOffice(officeId, store.snapshot.value.active?.id)?.let { Result.success(it) } ?: Result.failure(IllegalStateException("The active office changed. $reopenHint"))
    }
    suspend fun stageImage(name: String, type: String, bytes: ByteArray, workerId: String? = null): Result<String> {
        val (base, auth) = current ?: return Result.failure(IllegalStateException("Not connected to the office"))
        if (workerId == ORCHESTRATOR_ID) return api.stageImage(base, auth, null, name, type, bytes, worker = ORCHESTRATOR_ID)
        val snap = _data.value
        val floor = (if (workerId != null) snap.workerFloorId(workerId) ?: snap.floorId.takeIf { !snap.hasBuildingRoster } else snap.floorId) ?: return Result.failure(IllegalStateException("Not on a floor yet"))
        return api.stageImage(base, auth, floor, name, type, bytes)
    }
    fun unstageImage(id: String, workerId: String? = null) {
        val (base, auth) = current ?: return
        if (workerId == ORCHESTRATOR_ID) { scope.launch { api.unstageImage(base, auth, null, id, worker = ORCHESTRATOR_ID) }; return }
        val snap = _data.value
        val floor = (if (workerId != null) snap.workerFloorId(workerId) ?: snap.floorId.takeIf { !snap.hasBuildingRoster } else snap.floorId) ?: return
        scope.launch { api.unstageImage(base, auth, floor, id) }
    }
    fun watchBoard(tag: String) { boardWatchers += tag; whiteboard.watching = true }
    fun unwatchBoard(tag: String) { boardWatchers -= tag; whiteboard.watching = boardWatchers.isNotEmpty() }
    suspend fun applyBoard(floorId: String, ops: List<JsonObject>): WbResult { val done = CompletableDeferred<WbResult>(); whiteboard.apply(floorId, ops) { done.complete(it) }; return done.await() }
    fun applyBoardLater(floorId: String, ops: List<JsonObject>) = whiteboard.apply(floorId, ops)
    fun refreshBoard(floorId: String) = whiteboard.refresh(floorId)
    fun pingBoard(workerId: String, floorId: String, cardId: String?): Boolean = send(WbPinged.ping(workerId, floorId, cardId))
    suspend fun boardRenderStatus(floor: String, card: String): WbRenderStatus? { val (base, auth) = current ?: return null; return api.boardRenderStatus(base, auth, floor, card) }
    suspend fun threadImage(floor: String, worker: String, image: String): ByteArray? { val (base, auth) = current ?: return null; return api.threadImage(base, auth, floor, worker, image) }
    suspend fun threadFileImage(floor: String, worker: String, path: String): ByteArray? { val (base, auth) = current ?: return null; return api.threadFileImage(base, auth, floor, worker, path) }
    suspend fun webImage(url: String): ByteArray? { val (base, auth) = current ?: return null; return api.webImage(base, auth, url) }
    suspend fun threadFiles(floor: String?, worker: String?, query: String): ThreadFiles? { val (base, auth) = current ?: return null; return api.threadFiles(base, auth, floor, worker, query) }
    suspend fun threadFile(floor: String?, worker: String, path: String): Result<Pair<Int, String>> { val (base, auth) = current ?: return Result.failure(IllegalStateException("Not connected to the office")); return api.threadFile(base, auth, floor, worker, path) }
    suspend fun boardImage(floor: String, card: String, thumb: Boolean, tile: Int, version: Long): ByteArray? { val (base, auth) = current ?: return null; return api.boardImage(base, auth, floor, card, thumb, tile, version) }
    fun applyBoard(floorId: String, ops: List<JsonObject>, done: (WbResult) -> Unit) = whiteboard.apply(floorId, ops, done)
    fun cardFile(cap: String, path: String): WbFetched? { val (base, _) = current ?: return null; return api.cardFile(base, cap, path) }
    fun officeFile(path: String): WbFetched? { val (base, _) = current ?: return null; return api.publicFile(base, path) }
    fun boardFile(floor: String, card: String, hash: String): WbFetched? { val (base, auth) = current ?: return null; return api.boardFile(base, auth, floor, card, hash) }
    suspend fun boardBlob(floor: String, mime: String, bytes: ByteArray): Result<WbFileRef> { val (base, auth) = current ?: return Result.failure(IllegalStateException("Not connected to the office")); return api.boardBlob(base, auth, floor, mime, bytes) }
    private fun newWhiteboard() = WhiteboardSync(::send).also { s -> s.watching = boardWatchers.isNotEmpty(); s.onChange = { _boards.value = s.all() } }
    suspend fun forget(office: PairedOffice) {
        if (office.auth == AuthMode.Device) { val auth = store.credential(office); if (auth is OfficeAuth.Device) { val bases = (listOfNotNull(office.lastBase) + office.bases).filter(auth.origins::contains); val win = racer.race(bases) { api.hello(it, auth) }; if (win is RaceResult.Winner) api.unpair(win.base, auth) } }
        try { store.remove(office.id) } catch (e: CancellationException) { throw e } catch (_: Exception) { _toasts.emit(ServerMsg.Toast("Couldn't remove this office's saved data. Try forgetting it again.", "error", null)) }
    }
    private suspend fun run(d: Desire) {
        val office = d.office
        if (office == null) {
            _hiddenModels.value = emptySet()
            _hideNativeModels.value = false
            _subscriptions.value = null
            _factory.value = null
            _limitAutoContinue.value = null
            _availability.value = emptyMap()
            _link.value = Link()
            _data.value = OfficeData()
            _screens.value = emptyMap()
            return
        }
        if (_data.value.officeId != office.id) {
            _hiddenModels.value = emptySet()
            _hideNativeModels.value = false
            _subscriptions.value = null
            _factory.value = null
            _limitAutoContinue.value = null
            _availability.value = emptyMap()
            _data.value = OfficeData(officeId = office.id)
            _screens.value = emptyMap()
            holds.value = emptyMap()
            feeds.clear()
            models = null
            slash.value = emptyMap()
            _catalogue.value = null
            whiteboard.close()
            whiteboard = newWhiteboard()
            _boards.value = emptyMap()
        }
        if (!d.wanted) { _link.value = Link(Phase.Idle, office.id); return }
        if (!d.online) { _link.value = Link(Phase.Offline, office.id, detail = "The phone is offline. Workers keep going at the office."); return }
        val auth = store.credential(office)
        if (auth == null) { _link.value = Link(Phase.Unauthorized, office.id, detail = "This phone lost its key for the office"); awaitCancellation() }
        val bases = office.bases.filter(auth.origins::contains)
        val backoff = Backoff()
        while (currentCoroutineContext().isActive) {
            _link.value = _link.value.copy(phase = if (backoff.attempt == 0) Phase.Connecting else Phase.Reconnecting, officeId = office.id, attempt = backoff.attempt, retryAt = null)
            when (val race = racer.race(bases) { api.hello(it, auth) }) {
                is RaceResult.Unauthorized -> { _link.value = Link(Phase.Unauthorized, office.id, base = race.base, detail = if (office.auth == AuthMode.Lan) "The office restarted, so its old QR code no longer works" else "This phone was unpaired from the office"); awaitCancellation() }
                is RaceResult.AllFailed -> { val wait = backoff.next(); _link.value = Link(Phase.Reconnecting, office.id, attempt = backoff.attempt, retryAt = nowMs() + wait, detail = "Can't reach the office on ${bases.size} address${if (bases.size == 1) "" else "es"}"); delay(wait) }
                is RaceResult.Winner -> {
                    val probe: Probe.Ok = race.probe
                    store.update(office.id) { it.copy(lastBase = race.base, lastSeenAt = nowMs(), name = probe.officeName ?: it.name, version = probe.version ?: it.version) }
                    current = OfficeEndpoint(race.base, auth, office.id)
                    _link.value = Link(Phase.Connecting, office.id, base = race.base, kind = race.kind, attempt = backoff.attempt)
                    val end = try { session(office, race.base, race.kind, auth) } finally { current = null }
                    if (end.unpaired) { _link.value = Link(Phase.Unauthorized, office.id, base = race.base, detail = "This phone was unpaired from the office"); _data.update { it.copy(synced = false) }; awaitCancellation() }
                    if (end.upgrade) { backoff.reset(); continue }
                    if (end.welcomed) backoff.reset()
                    val wait = backoff.next()
                    _link.value = Link(Phase.Reconnecting, office.id, base = race.base, kind = race.kind, attempt = backoff.attempt, retryAt = nowMs() + wait, detail = end.reason)
                    delay(wait)
                }
            }
        }
    }
    private suspend fun session(office: PairedOffice, base: String, kind: RouteKind, auth: OfficeAuth): SessionEnd {
        val events = Channel<SocketEvent>(Channel.UNLIMITED)
        val floor = store.snapshot.value.offices.firstOrNull { it.id == office.id }?.lastFloor
        val ws = api.socket(base, auth, floor, officeName, object : OfficeSocketListener {
            override fun text(text: String) { events.trySend(SocketEvent.Text(text)) }
            override fun closed(code: Int, reason: String) { events.trySend(SocketEvent.Closed(reason.ifBlank { "Connection closed" }, code)) }
            override fun failed(code: Int?) { events.trySend(SocketEvent.Failed("Connection lost", code)) }
        })
        socket = ws
        var welcomed = false
        val better = Routes.better(office.bases.filter(auth.origins::contains), base)
        val upgrade = if (better.isEmpty()) null else scope.launch { while (isActive) { delay(UPGRADE_CHECK_MS); if (racer.race(better) { api.hello(it, auth) } is RaceResult.Winner) { events.trySend(SocketEvent.Upgrade); break } } }
        try {
            for (e in events) {
                when (e) {
                    is SocketEvent.Text -> {
                        // Await each decode so a delta can never overtake its checkpoint.
                        val msg = if (e.text.length < 16_384) Protocol.decode(e.text) else withContext(Dispatchers.Default) { Protocol.decode(e.text) }
                        if (msg == null) continue
                        if (msg is ServerMsg.Welcome) {
                            welcomed = true
                            _link.value = Link(Phase.Connected, office.id, base = base, kind = kind)
                        }
                        handle(office.id, msg)
                        if (msg is ServerMsg.Welcome || msg is ServerMsg.FloorEnter) {
                            for (id in holds.value.keys) if (msg is ServerMsg.Welcome || id in _data.value.workers) resnapshot(id)
                        }
                    }
                    is SocketEvent.Closed -> return SessionEnd(welcomed, e.reason, unpaired = e.code == CLOSE_UNPAIRED)
                    is SocketEvent.Failed -> return SessionEnd(welcomed, if (e.code == 401) "The office refused the connection" else e.reason, unpaired = e.code == 401 && auth is OfficeAuth.Device)
                    SocketEvent.Upgrade -> return SessionEnd(welcomed, "Moving to a better route", upgrade = true)
                }
            }
            return SessionEnd(welcomed, "Connection closed")
        } finally {
            upgrade?.cancel()
            socket = null
            answerEpoch++
            actionRequests.getAndUpdate { emptyMap() }.values.forEach { it.complete(null) }
            events.close()
            ws.cancel()
            whiteboard.status(false)
        }
    }
    private fun handle(officeId: String, msg: ServerMsg) {
        when (msg) {
            is ServerMsg.Welcome -> {
                val missionState = msg.missionControl
                val bWorkers = msg.building?.associate { r -> r.floor to r.workers.filter { w -> MissionControl.isDeskWorker(w, missionState) }.associateBy(WorkerInfo::id) }?.toMutableMap()
                val bPulls = msg.building?.associate { r -> r.floor to r.pulls }?.toMutableMap()
                val viewFloor = msg.view.floor
                if (bWorkers != null && viewFloor != null) { bWorkers[viewFloor] = msg.view.workers.filter { w -> MissionControl.isDeskWorker(w, missionState) }.associateBy(WorkerInfo::id) }
                if (bPulls != null && viewFloor != null) { bPulls[viewFloor] = msg.view.pulls.items }
                _data.update { it.copy(workerAnswerMultiSelect = msg.workerAnswerMultiSelect, labelsOn = msg.labelsOn, threadActions = msg.threadActions, buildingWorkers = bWorkers ?: emptyMap(), buildingPulls = bPulls ?: emptyMap(), hasBuildingRoster = msg.building != null) }
                if (missionState != null) mission(missionState, reconnecting = true) else _data.update { it.copy(mission = null) }
                whiteboard.status(true)
                whiteboard.welcome(msg.view.floor)
                _availability.value = msg.availability
                _hiddenModels.value = msg.hiddenModels
                _hideNativeModels.value = msg.hideNativeModels
                _subscriptions.value = msg.subscriptions
                _factory.value = msg.factory
                _limitAutoContinue.value = msg.limitAutoContinue
                enter(officeId, msg.view, msg.floors, msg.version, keepOffFloorScreens = false)
                msg.view.project?.name?.ifBlank { null }?.let { p -> scope.launch { store.update(officeId) { it.copy(project = p) } } }
            }
            is ServerMsg.FloorEnter -> { whiteboard.enter(msg.view.floor); enter(officeId, msg.view, null, null, keepOffFloorScreens = true); msg.view.floor?.let { f -> scope.launch { store.update(officeId) { it.copy(lastFloor = f, project = msg.view.project?.name?.ifBlank { null } ?: it.project) } } } }
            is ServerMsg.HiddenModels -> { _hiddenModels.value = msg.ids; _hideNativeModels.value = msg.hideNative }
            is ServerMsg.Factory -> _factory.value = msg.state
            is ServerMsg.LimitAutoContinue -> _limitAutoContinue.value = msg.state
            is ServerMsg.Floors -> _data.update { val valid = msg.floors.map(FloorInfo::id).toSet(); it.copy(floors = msg.floors, buildingWorkers = it.buildingWorkers.filterKeys(valid::contains), buildingPulls = it.buildingPulls.filterKeys(valid::contains)) }
            is ServerMsg.WorktreeSetup -> _data.update { if (msg.state.floor == it.floorId) it.copy(worktreeSetup = msg.state) else it }
            is ServerMsg.Subscriptions -> { _availability.value = msg.availability; _subscriptions.value = msg.state }
            is ServerMsg.WorkerLabels -> _data.update { it.copy(labelsOn = msg.on) }
            is ServerMsg.MissionControl -> mission(msg.state)
            is ServerMsg.BuildingWorker -> {
                val w = msg.worker
                if (w.id == ORCHESTRATOR_ID || !MissionControl.isDeskWorker(w, _data.value.mission)) return
                val activeFloor = _data.value.floorId
                _data.update { d -> val floorMap = d.buildingWorkers[msg.floor].orEmpty() + (w.id to w); d.copy(buildingWorkers = d.buildingWorkers + (msg.floor to floorMap), workers = if (msg.floor == d.floorId) d.workers + (w.id to w) else d.workers, hasBuildingRoster = true) }
                if (msg.floor != activeFloor && w.state != WorkerStatus.NeedsInput && w.id !in attached) { _screens.update { it - w.id } }
            }
            is ServerMsg.BuildingRemove -> {
                _data.update { d -> val nextFloorMap = d.buildingWorkers[msg.floor]?.minus(msg.workerId)
                    val nextBuilding = if (nextFloorMap == null) d.buildingWorkers else d.buildingWorkers + (msg.floor to nextFloorMap)
                    d.copy(buildingWorkers = nextBuilding, workers = if (msg.floor == d.floorId) d.workers - msg.workerId else d.workers)
                }
                _screens.update { it - msg.workerId }
                holds.update { it - msg.workerId }
                feeds.remove(msg.workerId)
            }
            is ServerMsg.BuildingPulls -> { _data.update { d -> d.copy(buildingPulls = d.buildingPulls + (msg.floor to msg.pulls), pulls = if (msg.floor == d.floorId) msg.pulls else d.pulls) } }
            is ServerMsg.WorkerUpdate -> {
                val w = msg.worker
                if (w.id == ORCHESTRATOR_ID) { _data.value.mission?.let { m -> val o = m.orchestrator; mission(m.copy(orchestrator = o.copy(agent = o.agent?.copy(worker = w) ?: MissionAgent(w)))) }; return }
                if (!MissionControl.isDeskWorker(w, _data.value.mission)) return
                _data.update { d -> val nextBuilding = if (d.hasBuildingRoster && d.floorId != null) { d.buildingWorkers + (d.floorId to (d.buildingWorkers[d.floorId].orEmpty() + (w.id to w))) } else d.buildingWorkers; d.copy(workers = d.workers + (w.id to w), buildingWorkers = nextBuilding) }
            }
            is ServerMsg.WorkerRemove -> {
                _data.update { d ->
                    val nextBuilding = if (d.floorId != null && d.buildingWorkers.containsKey(d.floorId)) { d.buildingWorkers + (d.floorId to (d.buildingWorkers[d.floorId].orEmpty() - msg.workerId)) } else d.buildingWorkers
                    d.copy(workers = d.workers - msg.workerId, buildingWorkers = nextBuilding)
                }
                _screens.update { it - msg.workerId }
                holds.update { it - msg.workerId }
                feeds.remove(msg.workerId)
            }
            is ServerMsg.Screen -> _screens.update { it + (msg.workerId to ScreenState.apply(it[msg.workerId], msg)) }
            is ServerMsg.TermSnapshot -> feeds[msg.workerId]?.push(msg.event)
            is ServerMsg.TermData -> feeds[msg.workerId]?.push(msg.event)
            is ServerMsg.TermGeometry -> feeds[msg.workerId]?.push(msg.event)
            is ServerMsg.Toast -> _toasts.tryEmit(msg)
            is ServerMsg.Pulls -> _data.update { d -> val nextPulls = if (d.hasBuildingRoster && d.floorId != null) d.buildingPulls + (d.floorId to msg.state.items) else d.buildingPulls; d.copy(pulls = msg.state.items, buildingPulls = nextPulls) }
            is ServerMsg.Worktree -> _worktrees.tryEmit(msg)
            is ServerMsg.Whiteboard -> whiteboard.handle(msg.t, msg.obj)
            is ServerMsg.Pinged -> _pinged.tryEmit(msg.result)
            is ServerMsg.ThreadMsg -> _threads.tryEmit(msg)
            is ServerMsg.ThreadLiveUpdate -> _threadLives.tryEmit(msg)
            is ServerMsg.WorkerRewound -> _workerRewounds.tryEmit(msg)
            is ServerMsg.ActionResult -> actionRequests.getAndUpdate { it - msg.requestId }[msg.requestId]?.complete(msg)
            is ServerMsg.Pong, is ServerMsg.Ignored -> Unit
        }
    }
    private fun mission(state: MissionControlState, reconnecting: Boolean = false) {
        val was = _data.value.orchestrator
        _data.update { d -> val filteredBuilding = d.buildingWorkers.mapValues { (_, map) -> map.filterValues { w -> MissionControl.isDeskWorker(w, state) } }; d.copy(mission = state, workers = d.workers.filterValues { w -> MissionControl.isDeskWorker(w, state) }, buildingWorkers = filteredBuilding) }
        val now = MissionControl.orchestrator(state)
        when (MissionControl.sessionChange(was, now)) {
            MissionControl.Session.Ended, MissionControl.Session.Replaced -> { _screens.update { it - ORCHESTRATOR_ID }; if (feeds.containsKey(ORCHESTRATOR_ID)) feeds[ORCHESTRATOR_ID] = TermFeed() }
            MissionControl.Session.Resized, MissionControl.Session.Same -> Unit
        }
        if (!reconnecting && now != null && was?.createdAt != now.createdAt) resnapshot(ORCHESTRATOR_ID)
    }
    private fun enter(officeId: String, view: FloorView, floors: List<FloorInfo>?, version: String?, keepOffFloorScreens: Boolean) {
        val currentData = _data.value
        val activeIds = view.workers.mapTo(HashSet(), WorkerInfo::id)
        _screens.update { screens -> if (!keepOffFloorScreens) emptyMap()
            else screens.filterKeys { id -> id == ORCHESTRATOR_ID || (id !in activeIds && currentData.deskWorker(id)?.state == WorkerStatus.NeedsInput) }
        }
        val mission = currentData.mission
        val floorWorkers = view.workers.filter { w -> MissionControl.isDeskWorker(w, mission) }.associateBy(WorkerInfo::id)
        _data.update { d -> val viewFloor = view.floor
            val nextBuildingWorkers = if (d.hasBuildingRoster && viewFloor != null) d.buildingWorkers + (viewFloor to floorWorkers) else d.buildingWorkers
            val nextBuildingPulls = if (d.hasBuildingRoster && viewFloor != null) d.buildingPulls + (viewFloor to view.pulls.items) else d.buildingPulls
            d.copy(officeId = officeId, floors = floors ?: d.floors, floorId = view.floor, project = view.project, worktreeSetup = null, workers = floorWorkers, pulls = view.pulls.items, buildingWorkers = nextBuildingWorkers, buildingPulls = nextBuildingPulls, version = version ?: d.version, synced = true)
        }
    }
    private companion object {
        const val IDLE_GRACE_MS = 20_000L
        const val WORKTREE_HIRE_MS = 90_000L
        const val UPGRADE_CHECK_MS = 30_000L
        const val CLOSE_UNPAIRED = 4401
    }
}
