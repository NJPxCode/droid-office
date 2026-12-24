package ai.factory.droidoffice.ui.worker
import ai.factory.droidoffice.core.*
import ai.factory.droidoffice.net.nameOf
import ai.factory.droidoffice.session.OfficeConnection
import ai.factory.droidoffice.session.Phase
import ai.factory.droidoffice.ui.*
import ai.factory.droidoffice.ui.asks.QuestionWorkspaceDialog
import ai.factory.droidoffice.ui.components.*
import ai.factory.droidoffice.ui.home.*
import ai.factory.droidoffice.ui.mission.*
import ai.factory.droidoffice.ui.theme.*
import androidx.compose.animation.*
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.*
import androidx.compose.ui.*
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.layout.*
import androidx.compose.ui.platform.*
import androidx.compose.ui.semantics.*
import androidx.compose.ui.state.ToggleableState
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.*
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlin.time.Clock
import kotlinx.coroutines.*
@Composable internal fun OfficeConnection.workerScreenState(workerId: String): ScreenState? {
    val all = screens.collectAsStateWithLifecycle()
    return remember(all, workerId) { derivedStateOf { all.value[workerId] } }.value
}
internal fun workerNowMillis(): Long = Clock.System.now().toEpochMilliseconds()
internal fun initialWorkerTtyChoice(isShell: Boolean, isSsh: Boolean, draft: String?, initialView: WorkerLinkView?): Boolean? = when {
    isShell || isSsh -> true
    draft != null -> true
    initialView == WorkerLinkView.Tty -> true
    initialView == WorkerLinkView.Thread -> false
    else -> null
}
internal fun resolveWorkerTty(isShell: Boolean, isSsh: Boolean, isCloud: Boolean, ttyChoice: Boolean?): Boolean = isShell || isSsh || (!isCloud && (ttyChoice ?: false))
private val PhoneSizingSaver = Saver<PhoneSizing, List<Int>>(save = { listOf(it.original?.cols ?: 0, it.original?.rows ?: 0) + it.sentSizes.flatMap { size -> listOf(size.cols, size.rows) } }, restore = { PhoneSizing(if (it[0] > 0) TermSize(it[0], it[1]) else null, it.drop(2).chunked(2).map { size -> TermSize(size[0], size[1]) }) })
private class QueueReceipts(val queue: ThreadQueue, var onDisk: String?)
private val localThreadQueues = mutableMapOf<String, QueueReceipts>()
private val threadFeeds = ThreadFeeds()
internal val compactWorkerWindow: Boolean
    @Composable get() = LocalWindowInfo.current.containerDpSize.width < 600.dp
internal val PhoneStripHeight = 28.dp
internal val themedPhoneWorker: Boolean
    @Composable get() = Palette.artwork != null && compactWorkerWindow
@Composable fun WorkerScreen(workerId: String, onBack: () -> Unit, embedded: Boolean = false, draft: String? = null, onOpenWorker: ((String) -> Unit)? = null, floorHint: String? = null, initialView: WorkerLinkView? = null, openQuestion: Boolean = false, questionId: String? = null, launchId: Int = 0) {
    val graph = LocalGraph.current
    val connection = graph.connection
    val data by connection.data.collectAsStateWithLifecycle()
    val link by connection.link.collectAsStateWithLifecycle()
    val factory by connection.factory.collectAsStateWithLifecycle()
    val mission = workerId == ORCHESTRATOR_ID
    val bot = data.mission?.bots?.firstOrNull { it.worker.id == workerId } ?: data.deskWorker(workerId)?.takeIf { it.remote }?.let { MissionAgent(it) }
    if (bot != null) { BotScreen(bot, embedded, onBack, onOpenWorker); return }
    val store by graph.store.snapshot.collectAsStateWithLifecycle()
    val officeSynced = data.synced && (store.active?.id == null || data.officeId == store.active?.id)
    val orchestrator = data.mission?.orchestrator
    if (mission && (orchestrator?.settings?.on != true || orchestrator.agent == null)) { OrchestratorIdle(orchestrator, officeSynced, embedded, onBack, onOpenWorker); return }
    val worker = data.worker(workerId)
    val resolvedHintFloor = if (mission || floorHint == null || !officeSynced) null else DeepLinks.resolveFloorId(data.floors, floorHint)
    val targetFloor = if (mission) null else data.workerFloorId(workerId) ?: resolvedHintFloor
    val ownerFloor = if (mission) null else data.workerFloorId(workerId) ?: resolvedHintFloor?.takeIf { worker != null }
    val awaitingFloorSwitch = !mission && officeSynced && !data.hasBuildingRoster && resolvedHintFloor != null && data.floorId != resolvedHintFloor
    val effectiveFloor = ownerFloor ?: data.floorId
    LaunchedEffect(workerId, targetFloor, data.floorId, link.phase) {
        if (link.phase == Phase.Connected && targetFloor != null && data.floorId != targetFloor) connection.goFloor(targetFloor)
    }
    val floorScope = MissionControl.floorScope(effectiveFloor, workerId)
    val queueKey = "${data.officeId}/$floorScope/$workerId"
    val keepable = !data.officeId.isNullOrBlank() && !floorScope.isNullOrBlank()
    var receipts by remember(workerId) { mutableStateOf(localThreadQueues[queueKey]?.takeIf { keepable } ?: QueueReceipts(ThreadQueue(), null)) }
    var receiptsFor by remember(workerId) { mutableStateOf(queueKey.takeIf { keepable && localThreadQueues[it] != null }) }
    val queueState = receipts.queue
    val queueReady = keepable && receiptsFor == queueKey
    var queueRevision by remember(workerId) { mutableIntStateOf(0) }
    LaunchedEffect(queueKey, keepable) {
        if (!keepable || receiptsFor == queueKey) return@LaunchedEffect
        val next = localThreadQueues[queueKey] ?: when (val loaded = graph.store.loadReceipts(queueKey)) { is Receipts.Loaded.Found -> QueueReceipts(ThreadQueue(loaded.snapshot), loaded.snapshot); is Receipts.Loaded.Failed -> QueueReceipts(ThreadQueue(), null) }
        if (receiptsFor == null) Receipts.merge(next.queue, receipts.queue)
        localThreadQueues[queueKey] = next
        receipts = next
        receiptsFor = queueKey
        queueRevision++
    }
    LaunchedEffect(receipts, queueRevision, queueReady) {
        if (!queueReady) return@LaunchedEffect
        delay(250)
        val r = receipts
        val snapshot = r.queue.snapshot().takeIf { r.queue.pending.isNotEmpty() }
        if (snapshot == r.onDisk) return@LaunchedEffect
        r.onDisk = if (graph.store.saveReceipts(queueKey, snapshot) == Receipts.Saved.Kept) snapshot else null
    }
    var phoneChoice by rememberSaveable(workerId) { mutableStateOf<Boolean?>(null) }
    val phone = phoneChoice ?: (worker?.isCloud == false)
    val sizing = rememberSaveable(workerId, saver = PhoneSizingSaver) { PhoneSizing() }
    val changingConfiguration = workerConfigurationChange()
    val ptySize by rememberUpdatedState(worker?.let { TermSize(it.cols, it.rows) })
    val view = remember(workerId) { Any() }
    DisposableEffect(workerId) {
        graph.visibility.viewing.value = workerId
        graph.alerts.cancel(workerId)
        onDispose {
            if (!changingConfiguration()) { ptySize?.let { now -> sizing.restore(now) }?.let { connection.send(ClientMsg.termResize(workerId, it.cols, it.rows)) }; sizing.release() }
            connection.workerView(workerId, view, null)
            if (graph.visibility.viewing.value == workerId) graph.visibility.viewing.value = null
        }
    }
    Column(Modifier.fillMaxSize().tagged(Tags.Screen.WORKER).background(if (themedPhoneWorker) Palette.Pane else Palette.Screen).windowInsetsPadding(paneInsets(embedded)).windowInsetsPadding(WindowInsets.ime.union(WindowInsets.navigationBars).only(WindowInsetsSides.Bottom))) {
        if (worker == null) { Gone(officeSynced && !awaitingFloorSwitch, embedded, onBack); return@Column }
        var sendingHome by remember { mutableStateOf(false) }
        var orchestratorMenu by remember { mutableStateOf(false) }
        var factoryLimits by remember(workerId) { mutableStateOf(false) }
        val blocked = if (mission) MissionControl.orchestratorBlocked(orchestrator) else null
        val live = !worker.state.asleep
        val composing = live || mission
        val followTeamMember = rememberFollow(onOpenWorker)
        val screen = connection.workerScreenState(workerId)
        val scope = rememberCoroutineScope()
        val snackbarHost = LocalSnackbar.current
        val threadable = !worker.isShell && !worker.isSsh
        val cloud = worker.isCloud
        val initialTtyChoice = initialWorkerTtyChoice(worker.isShell, worker.isSsh, draft, initialView)
        var ttyChoice by rememberSaveable(workerId, initialView, openQuestion, launchId) { mutableStateOf<Boolean?>(initialTtyChoice) }
        val threadStates = rememberSaveableStateHolder()
        var directInput by rememberSaveable(workerId) { mutableStateOf(false) }
        var composerFocus by remember(workerId) { mutableIntStateOf(0) }
        var sent by remember(workerId) { mutableIntStateOf(0) }
        var quote by remember(workerId) { mutableStateOf<String?>(null) }
        var threadSearch by rememberSaveable(workerId) { mutableStateOf(false) }
        var queuePanel by remember(workerId) { mutableStateOf(ThreadQueue.Panel.EMPTY) }
        var composerFill by remember(workerId) { mutableStateOf<String?>(null) }
        var rewinding by remember(workerId) { mutableStateOf(false) }
        var rewindError by remember(workerId) { mutableStateOf<String?>(null) }
        var threadEntries by remember(workerId) { mutableStateOf<List<ThreadEntry>>(emptyList()) }
        var copying by remember(workerId) { mutableStateOf(false) }
        val liveState = remember(workerId, worker.createdAt, link.phase) { ThreadLiveState() }
        var threadLive by remember(liveState) { mutableStateOf<ThreadLive?>(null) }
        LaunchedEffect(liveState) { connection.threadLives.collect { msg -> val session = connection.data.value.worker(workerId)?.sessionId; if (msg.workerId == workerId && liveState.receive(msg.sessionId, msg.live, session)) threadLive = liveState.live } }
        val currentThreadLive = threadLive?.takeIf { liveState.session == worker.sessionId }
        LaunchedEffect(workerId) {
            connection.workerRewounds.collect { msg -> if (msg.workerId != workerId) return@collect
                rewinding = false
                if (msg.ok) {
                    rewindError = null
                    msg.text?.takeIf { it.isNotBlank() }?.let { composerFill = it }
                    msg.note?.let { note -> scope.launch { snackbarHost.showSnackbar(note) } }
                    sent++
                } else { rewindError = msg.error ?: "Failed to rewind conversation" }
            }
        }
        val questionScopeKey = "$workerId/${questionId.orEmpty()}/$launchId"
        var questionHandled by rememberSaveable(questionScopeKey) { mutableStateOf(false) }
        var openedQuestionMenu by remember(questionScopeKey) { mutableStateOf<Menu?>(null) }
        LaunchedEffect(worker.state) { if (openedQuestionMenu != null && worker.state != WorkerStatus.NeedsInput) openedQuestionMenu = null }
        LaunchedEffect(openQuestion, questionScopeKey, link.phase, officeSynced, worker.state, worker.ask, screen) {
            if (!openQuestion || questionHandled || link.phase != Phase.Connected || !officeSynced) return@LaunchedEffect
            if (worker.state != WorkerStatus.NeedsInput) { questionHandled = true; if (questionId?.startsWith("team:") == true) { if (threadable && !worker.isCloud) ttyChoice = false } else { snackbarHost.showSnackbar("${worker.name.ifBlank { worker.id }} isn’t waiting on a question anymore.") }; return@LaunchedEffect }
            if (questionId?.endsWith(":permission") == true && worker.ask?.kind != "permission") { questionHandled = true; snackbarHost.showSnackbar("That permission prompt was already handled."); return@LaunchedEffect }
            val menu = if (!worker.isShell) Asks.menu(worker, screen) else null
            if (menu != null) { questionHandled = true; openedQuestionMenu = menu; return@LaunchedEffect }
            if (worker.ask?.kind == "permission" || worker.isShell || worker.isCloud) {
                questionHandled = true
                if (!worker.isCloud) ttyChoice = true
                if (worker.ask?.kind == "permission") { snackbarHost.showSnackbar("Approve or decline ${worker.name.ifBlank { "this worker" }}’s permission prompt in Raw TTY.") }
                return@LaunchedEffect
            }
            if (screen == null) return@LaunchedEffect
            delay(1_500)
            questionHandled = true
            if (!worker.isCloud) ttyChoice = true
        }
        val tty = resolveWorkerTty(worker.isShell, worker.isSsh, cloud, ttyChoice)
        SideEffect { connection.workerView(workerId, view, tty) }
        val terminalNav = remember(workerId, worker.createdAt, tty) { TerminalNavigation() }
        val pickView: (Boolean) -> Unit = { ttyChoice = it; directInput = false }
        val viewSwitch: (@Composable () -> Unit)? = when {
            threadable && !cloud -> { -> Row(verticalAlignment = Alignment.CenterVertically) {
                    if (!tty) Box(
                        Modifier.size(width = if (compactWorkerWindow) 36.dp else if (themedPhoneWorker) 48.dp else 36.dp, height = if (compactWorkerWindow) PhoneStripHeight else 36.dp).clip(RoundedCornerShape(4.dp))
                            .clickable(role = Role.Button, onClickLabel = "Search session") { threadSearch = !threadSearch }.semantics { selected = threadSearch }.tagged(Tags.Worker.THREAD_SEARCH),
                        contentAlignment = Alignment.Center,
                    ) { Icon(OfficeIcons.Search, "Search session", Modifier.size(16.dp), tint = if (threadSearch) Palette.Accent else Palette.TextSecondary) }
                    if (tty) TerminalNavActions(terminalNav)
                    InlineViewToggle(tty, pickView)
                }
            }
            tty -> { -> TerminalNavActions(terminalNav) } else -> null
        }
        val inHeader = compactWorkerWindow && viewSwitch != null
        Header(worker, embedded, link.phase == Phase.Connected, onBack, onSendHome = { if (mission) orchestratorMenu = true else sendingHome = true }, mission = mission, blocked = blocked != null, showContext = store.settings.showContext, views = if (inHeader) viewSwitch else null)
        if (threadable && !cloud) Column(Modifier.fillMaxWidth().background(if (themedPhoneWorker) Color.Transparent else Palette.Bg)) {
            Actions(worker, lead = if (inHeader) null else viewSwitch, resumable = !mission, square = true)
            if (mission) TeamStrip(MissionControl.team(orchestrator), onOpen = { followTeamMember?.invoke(it) })
            if (!themedPhoneWorker) { if (!compactWorkerWindow) Box(Modifier.fillMaxWidth().height(4.dp)); Box(Modifier.fillMaxWidth().height(1.dp).background(Palette.Border)) }
        } else Actions(worker, lead = if (inHeader) null else viewSwitch, square = viewSwitch != null)
        if (tty && terminalNav.finding) TerminalFindBar(terminalNav)
        Offline(link.phase, thread = !tty, composing = composing && !(!tty && worker.state == WorkerStatus.NeedsInput))
        if (tty) NeedsYou(worker, screen, live && link.phase == Phase.Connected)
        var pane by remember(workerId, tty) { mutableStateOf(IntSize.Zero) }
        var measuredFit by remember(workerId, tty, terminalNav.finding) { mutableStateOf<PageMsg.Fit?>(null) }
        val phoneSize = measuredFit?.forPane(pane.width, pane.height, LocalDensity.current.density)
        var kittyFlags by remember(workerId, tty) { mutableIntStateOf(0) }
        val currentSize = TermSize(worker.cols, worker.rows)
        val canResize = live && link.phase == Phase.Connected && screen != null
        LaunchedEffect(phone, phoneSize, canResize, currentSize, tty, terminalNav.finding) {
            if (!canResize) { sizing.disconnected(); return@LaunchedEffect }
            if (!tty) return@LaunchedEffect
            if (phone) {
                if (sizing.takenOver(currentSize)) { sizing.release(); phoneChoice = false; return@LaunchedEffect }
                val target = phoneSize ?: return@LaunchedEffect
                delay(150)
                sizing.request(currentSize, target, finding = terminalNav.finding)?.let { size -> if (connection.send(ClientMsg.termResize(workerId, size.cols, size.rows))) sizing.sent(size) }
            } else { val restore = sizing.restore(currentSize); if (restore == null || connection.send(ClientMsg.termResize(workerId, restore.cols, restore.rows))) sizing.release() }
        }
        if (!tty) {
            val openSubagent: ((String) -> Unit)? = onOpenWorker?.let { open -> { targetId ->
                    val teamMember = MissionControl.team(orchestrator).firstOrNull { it.id == targetId } ?: data.deskWorker(targetId)?.let { target -> val targetFloor = data.workerFloorId(target.id)
                            if (targetFloor != null && targetFloor != data.floorId) { MissionTeamMember(id = target.id, name = target.name, floor = targetFloor, floorName = data.floorOfWorker(target.id)?.name.orEmpty(), status = target.status) } else null
                        }
                    if (teamMember != null && followTeamMember != null) followTeamMember(teamMember)
                    else open(targetId)
                }
            }
            Box(Modifier.weight(1f).fillMaxWidth()) {
                val quotable = composing && blocked == null && worker.state != WorkerStatus.NeedsInput
                ProvideFilePreview(worker) { QuoteSelections(quotable, onQuote = { quote = it }) { threadStates.SaveableStateProvider("thread/$workerId") {
                    Thread(
                        worker, screen, live && link.phase == Phase.Connected, link.phase == Phase.Connected,
                        Modifier.fillMaxSize(),
                        queued = queueState, queueRevision = queueRevision, queueReady = queueReady,
                        onQueueChanged = { queueRevision++ },
                        onTty = { ttyChoice = true },
                        followRequest = sent,
                        rawTty = !cloud,
                        onOpenWorker = openSubagent,
                        search = threadSearch,
                        onSearch = { threadSearch = it },
                        onQuote = { quote = it },
                        onQueuePanel = { queuePanel = it },
                        live = currentThreadLive,
                        onRewind = if (link.phase == Phase.Connected && !cloud && !worker.isShell && data.threadActions) { entryId, restore, files -> rewinding = true; rewindError = null; if (!connection.send(ClientMsg.rewind(workerId, entryId, restore, files))) { rewinding = false; rewindError = "Couldn't reach the office. Nothing was rewound." } } else null,
                        rewinding = rewinding,
                        rewindError = rewindError,
                        onRewindCancel = { rewindError = null },
                        feeds = threadFeeds,
                        onEntries = { threadEntries = it },
                    )
                } } }
            }
        } else Box(Modifier.weight(1f).fillMaxWidth().padding(horizontal = if (themedPhoneWorker) 4.dp else 10.dp)) {
            key(worker.createdAt) { Terminal(
                workerId, screen, if (phone) TermView.Phone else TermView.Desktop, live && link.phase == Phase.Connected,
                Modifier.fillMaxSize().onSizeChanged { pane = it },
                navigation = terminalNav,
                onFit = { if (!terminalNav.finding) measuredFit = it },
                directInput = directInput && !worker.isCloud && !terminalNav.finding,
                csiEnter = !worker.isShell && !worker.isCloud,
                onKittyFlags = { kittyFlags = it },
            ) }
            if (worker.state.asleep && !mission) Asleep(worker)
        }
        val cloudError = worker.cloud?.error?.ifBlank { null }
        if (cloud && cloudError != null && !live) CloudError(worker, cloudError)
        if (composing) {
            val lift = LocalSnackbarLift.current
            val density = LocalDensity.current
            DisposableEffect(lift) { onDispose { lift.value = null } }
            Column(Modifier.background(if (themedPhoneWorker) Color.Transparent else if (tty) Palette.Bg else ThreadPalette.Bg).onSizeChanged { lift.value = with(density) { it.height.toDp() } + 8.dp }) {
                if (!worker.isCloud && tty) { QuickKeyRow(workerId, worker.isShell, phone, directInput, link.phase == Phase.Connected, kittyFlags, onPhone = { phoneChoice = !phone }, onDirect = { directInput = !directInput; if (!directInput) composerFocus++ }) }
                val waiting = !tty && worker.state == WorkerStatus.NeedsInput
                if (waiting) ThreadWaiting(worker, onTty = if (cloud) null else { { ttyChoice = true } })
                val snackbar = LocalSnackbar.current
                val connected = link.phase == Phase.Connected
                if (cloud && cloudError != null) CloudError(worker, cloudError)
                if (blocked != null && !waiting) OrchestratorBlocked(blocked)
                val side = currentThreadLive?.side
                if (!tty && side != null) ThreadSideChat(side, onClose = if (connected && data.threadActions) { { if (!connection.send(ClientMsg.closeSide(workerId))) scope.launch { snackbar.showSnackbar("Couldn't reach the office. The side chat is still open.") } } } else null)
                Composer(
                    worker, draft, visible = blocked == null && !waiting && (!directInput || !tty || worker.isCloud), focusRequest = composerFocus, thread = !tty, onArtwork = themedPhoneWorker,
                    quote = quote, onQuoted = { quote = null },
                    fill = composerFill, onFilled = { composerFill = null },
                    prompts = remember(threadEntries) { ThreadTurns.prompts(threadEntries) },
                    queueState = queueState, onQueued = { queueRevision++ },
                    queuePanel = queuePanel,
                    onQueueAction = if (connected && !cloud && !worker.isShell && data.threadActions) { action, item -> val kind = if (action == "edit") "delete" else action
                        val reqId = "q-${workerNowMillis()}-${item.index}"
                        val payload = ClientMsg.queueAction(workerId, kind, index = item.index + 1, group = item.group.name.lowercase(), text = item.text.takeIf { !item.preview && it.isNotEmpty() }, requestId = reqId)
                        scope.launch {
                            val result = connection.actionConfirmed(reqId, payload)
                            if (result?.ok == true) {
                                when (action) {
                                    "edit" -> { queueState.removeKey(item.key); queueRevision++; composerFill = item.text }
                                    "delete" -> { queueState.removeKey(item.key); queueRevision++ }
                                    "promote" -> { queueState.promoteKey(item.key); queueRevision++ }
                                }
                            } else { snackbar.showSnackbar(result?.error ?: "Couldn't reach the office. The queue is unchanged.") }
                        }
                    } else null,
                    onSent = { prompt, queue -> sent++
                        val slash = SlashCommands.of(prompt)
                        if (!tty && !queue && slash != null) { if (slash.second?.kind == SlashCommands.Kind.Tty && !cloud) { ttyChoice = true; scope.launch { snackbar.showSnackbar("/${slash.first} opens in Raw TTY, where Droid shows it.") } } else { scope.launch { snackbar.showSnackbar("Sent /${slash.first} to ${worker.name}.") } } }
                    },
                    connected = connected,
                    blocked = cloud && cloudError != null,
                    onStop = if (!tty && worker.state.busy) { { if (!connection.send(if (cloud || mission) ClientMsg.interrupt(workerId) else ClientMsg.termInput(workerId, Keys.ESC))) { scope.launch { snackbar.showSnackbar("Couldn't reach the office. Nothing was sent.") } } } } else null,
                    intercept = if (tty) null else { prompt, queue -> val slash = SlashCommands.of(prompt)
                        when {
                            !queue && SlashCommands.nativeLimits(prompt, ai.factory.droidoffice.core.FactoryLimits.connected(factory)) -> { factoryLimits = true; true }
                            !queue && !cloud && SlashCommands.nativeCopy(prompt) -> { copying = true; true }
                            slash == null -> false
                            slash.second?.kind == SlashCommands.Kind.Blocked -> { scope.launch { snackbar.showSnackbar(if (mission) "/${slash.first} would end the Orchestrator’s Droid. Restart it from its menu instead." else "/${slash.first} would end ${worker.name}’s Droid. Send it home instead.") }; true }
                            queue -> { val refused = SlashCommands.refusal(prompt, worker.name, busy = worker.state.busy, queue = true); if (refused != null) { scope.launch { snackbar.showSnackbar(refused) }; true } else false }
                            cloud && slash.second?.kind == SlashCommands.Kind.Tty -> { scope.launch { snackbar.showSnackbar("/${slash.first} opens one of Droid's dialogs, which a cloud worker can't show here.") }; true }
                            worker.state.busy && slash.second?.midTurn != true -> { scope.launch { snackbar.showSnackbar(SlashCommands.refusal(prompt, worker.name, busy = true).orEmpty()) }; true } else -> false
                        }
                    },
                )
            }
        }
        if (sendingHome) SendHomeDialog(worker, onDismiss = { sendingHome = false }, onSent = { sendingHome = false; onBack() })
        if (orchestratorMenu && orchestrator != null) OrchestratorSheet(orchestrator, onDismiss = { orchestratorMenu = false })
        if (factoryLimits) ai.factory.droidoffice.ui.offices.SubscriptionsSheet { factoryLimits = false }
        if (copying) ThreadCopyDialog(threadEntries, worker.sessionId, onDismiss = { copying = false })
        openedQuestionMenu?.let { menu -> QuestionWorkspaceDialog(worker = worker, menu = menu, onDismiss = { openedQuestionMenu = null }, onRaw = { openedQuestionMenu = null; if (!worker.isCloud) ttyChoice = true }) }
    }
}
@Composable private fun Header(w: WorkerInfo, embedded: Boolean, connected: Boolean, onBack: () -> Unit, onSendHome: () -> Unit, mission: Boolean = false, blocked: Boolean = false, showContext: Boolean, views: (@Composable () -> Unit)? = null) {
    val now = rememberNow()
    val graph = LocalGraph.current
    val data by graph.connection.data.collectAsStateWithLifecycle()
    val catalogue by graph.connection.catalogue.collectAsStateWithLifecycle()
    val floorName = if (mission || data.floors.size <= 1) null else data.floorOfWorker(w.id)?.name?.ifBlank { null }
    Row(Modifier.fillMaxWidth().padding(start = 4.dp, end = 4.dp, top = if (compactWorkerWindow) 2.dp else 6.dp, bottom = if (compactWorkerWindow) 0.dp else 4.dp), verticalAlignment = Alignment.CenterVertically) {
        IconButton(onClick = onBack, modifier = Modifier.tagged(Tags.Worker.BACK)) { Icon(if (embedded) Icons.Default.Close else Icons.AutoMirrored.Filled.ArrowBack, "Back") }
        if (mission) Box(Modifier.padding(end = 8.dp)) { OrchestratorTile(if (w.state == WorkerStatus.NeedsInput) Palette.Danger else OrchestratorTint, small = true, animated = !blocked) } else WorkerDot(parseColor(w.color), w.state, 10.dp)
        Column(Modifier.weight(1f).padding(start = 2.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) { Text(w.name.ifBlank { w.id }, style = MaterialTheme.typography.titleLarge, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f).tagged(Tags.Worker.NAME)); if (views != null) Box(Modifier.tagged(Tags.Worker.THREAD_BAR)) { views() } }
            var modelAt = -1
            val parts = buildList {
                if (mission) add("Mission Control")
                (w.ssh?.where?.let { "☁ $it · SSH" } ?: w.cloud?.where?.let { "☁ $it" })?.let(::add)
                if (w.isShell) add("Shell") else Workers.modelId(w)?.let { modelAt = size; add(Models.plainName(catalogue.nameOf(it))) }
                if (!mission) { floorName?.let(::add); add(deskLabel(w.deskId).replaceFirstChar { it.uppercaseChar() }) }
                Workers.workedMs(w, now).takeIf { it >= 1000 }?.let { add(Workers.duration(it)) }
            }
            Row(verticalAlignment = Alignment.Top, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                WorkerModelLogo(w, catalogue, modifier = Modifier.padding(top = 1.dp).size(14.dp), behind = Palette.Bg)
                val effort = Workers.effort(w)?.takeIf { modelAt >= 0 }
                val spoken = parts.toMutableList().apply { if (effort != null) add(modelAt + 1, EffortDial.label(effort)) }.joinToString(" · ")
                MetaLine(parts, Modifier.weight(1f).tagged(Tags.Worker.META), spoken, effort?.let { e -> { EffortDialMark(e, Modifier.padding(start = 6.dp)) } }, modelAt.coerceAtLeast(0))
                if (showContext && connected && !w.state.asleep) w.contextPercent?.takeIf { it in 0..100 }?.let { percent ->
                    val tint = if (percent >= 90) Palette.Warning else Palette.TextSecondary
                    Row(Modifier.clearAndSetSemantics { automationTag(Tags.Worker.CONTEXT_USAGE); contentDescription = "Context used $percent%" }, verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                        CircularProgressIndicator(progress = { percent / 100f }, modifier = Modifier.size(13.dp), color = tint, strokeWidth = 2.dp, trackColor = Palette.BorderStrong)
                        Text("$percent%", style = LocalOfficeType.current.eyebrow, color = tint)
                    }
                }
            }
        }
        if (connected) StatusIcon(w.state, Modifier.padding(horizontal = 6.dp), acked = w.acked, tag = Tags.Worker.STATUS, blocked = blocked, size = 20.dp)
        // During a call the dock above hangs up, so the title gets the room back.
        if (mission && !graph.voice.state.collectAsStateWithLifecycle().value.active) ai.factory.droidoffice.ui.voice.CallIconButton(Tags.Orchestrator.CALL, enabled = connected, small = true)
        if (mission) IconButton(onClick = onSendHome, modifier = Modifier.tagged(Tags.Orchestrator.MENU)) { Icon(Icons.Default.MoreVert, "Orchestrator settings", tint = Palette.TextSecondary) } else IconButton(onClick = onSendHome, modifier = Modifier.tagged(Tags.Worker.SEND_HOME)) { Icon(OfficeIcons.Door, "Send home", tint = Palette.Danger) }
    }
}
@Composable private fun Actions(w: WorkerInfo, lead: (@Composable () -> Unit)? = null, resumable: Boolean = true, square: Boolean = lead != null) {
    val graph = LocalGraph.current
    val data by graph.connection.data.collectAsStateWithLifecycle()
    val uri = LocalUriHandler.current
    val pr = Workers.pr(w, data.pullsForWorker(w.id))
    val branch = w.worktree?.branch?.takeIf { it.isNotBlank() }
    if (lead == null && pr == null && branch == null && !(w.state.asleep && resumable)) return
    Row(Modifier.fillMaxWidth().then(if (lead != null) Modifier.tagged(Tags.Worker.THREAD_BAR) else Modifier).horizontalScroll(rememberScrollState()).padding(horizontal = 12.dp, vertical = if (compactWorkerWindow && lead != null) 0.dp else 4.dp), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
        lead?.invoke()
        if (w.state.asleep && resumable) ActionChip(OfficeIcons.Bolt, "Resume", Palette.Accent, Tags.Worker.RESUME, square = square) { graph.connection.send(ClientMsg.resume(w.id)) }
        when (pr?.first) {
            Workers.PrState.Open -> ActionChip(OfficeIcons.PullRequest, "PR #${pr.second.number}", Palette.Success, Tags.Worker.PR, square = square) { if (pr.second.url.isNotBlank()) uri.openUri(pr.second.url) }
            Workers.PrState.Merged -> ActionChip(OfficeIcons.PullRequest, "#${pr.second.number} merged", Color(0xFFB689EF), Tags.Worker.PR, square = square) { if (pr.second.url.isNotBlank()) uri.openUri(pr.second.url) }
            Workers.PrState.Opening -> ActionChip(OfficeIcons.PullRequest, "Opening PR…", Palette.Warning, Tags.Worker.PR, loading = true, square = square, onClick = null)
            null -> Unit
        }
        if (branch != null) ActionChip(OfficeIcons.Branch, branch, Palette.TextSecondary, Tags.Worker.BRANCH, square = square, onClick = null)
    }
}
@Composable private fun ActionChip(icon: ImageVector, text: String, color: Color, tag: String, loading: Boolean = false, square: Boolean = false, onClick: (() -> Unit)?) {
    val haptics = LocalHapticFeedback.current
    val shape = RoundedCornerShape(if (square) 4.dp else 8.dp)
    val inPhoneStrip = compactWorkerWindow && square
    Row(
        (if (themedPhoneWorker) Modifier else Modifier.clip(shape).background(Palette.Surface).border(1.dp, if (onClick != null) color.copy(alpha = 0.35f) else Palette.Border, shape))
            .then(if (onClick != null) Modifier.clickable { haptics.performHapticFeedback(HapticFeedbackType.ContextClick); onClick() } else Modifier).tagged(tag).heightIn(min = when {
                inPhoneStrip -> PhoneStripHeight
                themedPhoneWorker && onClick != null -> 48.dp
                else -> 0.dp
            }).padding(horizontal = if (themedPhoneWorker) 4.dp else 10.dp, vertical = if (inPhoneStrip) 2.dp else 7.dp).widthIn(max = 240.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (loading) Spinner(Modifier.size(13.dp), color) else Icon(icon, null, Modifier.size(14.dp), tint = color)
        Spacer(Modifier.width(6.dp))
        Text(text, style = MaterialTheme.typography.labelMedium, color = if (onClick != null) color else Palette.TextSecondary, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}
@Composable private fun Offline(phase: Phase, thread: Boolean, composing: Boolean) {
    AnimatedVisibility(phase != Phase.Connected, enter = expandVertically() + fadeIn(), exit = shrinkVertically() + fadeOut()) {
        Row(Modifier.fillMaxWidth().tagged(Tags.Worker.OFFLINE).padding(horizontal = 14.dp, vertical = 4.dp), verticalAlignment = Alignment.Top) {
            Box(Modifier.height(18.dp), contentAlignment = Alignment.Center) {
                if (phase == Phase.Connecting || phase == Phase.Reconnecting) Spinner(Modifier.size(12.dp), Palette.Warning)
                else Box(Modifier.size(7.dp).background(Palette.TextSecondary, RoundedCornerShape(1.dp)))
            }
            Spacer(Modifier.width(8.dp))
            Column(Modifier.semantics { liveRegion = LiveRegionMode.Polite }) {
                val last = if (thread) "This is the last of the thread the office sent." else "This is the last screen the office sent."
                Text(
                    when (phase) {
                        Phase.Offline -> "No network. $last"
                        Phase.Unauthorized -> "The office no longer lets this phone in."
                        else -> "Reconnecting. $last"
                    },
                    style = MaterialTheme.typography.bodySmall,
                    color = Palette.Warning,
                )
                if (composing) Text("Send is off, and nothing is sent later on its own. Your message stays here.", style = MaterialTheme.typography.bodySmall, color = Palette.Warning, modifier = Modifier.tagged(Tags.Worker.COMPOSER_OFFLINE))
            }
        }
    }
}
@Composable private fun NeedsYou(w: WorkerInfo, screen: ScreenState?, canAnswer: Boolean) {
    val read = remember(screen) { screen?.let(Choices::read) }
    val asking = w.state == WorkerStatus.NeedsInput
    val menu = read?.takeIf { !w.isShell && (asking || it.pointer != null) }
    val text = menu?.question ?: if (asking) Workers.detail(w)?.takeUnless(Asks::generic) ?: "Waiting on an answer" else null
    AnimatedVisibility(asking || menu != null, enter = expandVertically() + fadeIn(), exit = shrinkVertically() + fadeOut()) {
        ai.factory.droidoffice.ui.asks.AskCard(worker = w, menu = menu, question = text ?: "Waiting on an answer", where = null, context = null, enabled = canAnswer && asking, onOpenThread = null, modifier = Modifier.fillMaxWidth().tagged(Tags.Worker.NEEDS_YOU).padding(horizontal = 10.dp, vertical = 4.dp), inline = true, questionTag = Tags.Worker.QUESTION)
    }
}
@Composable private fun CloudError(w: WorkerInfo, error: String) {
    Text("☁ ${w.name.ifBlank { "It" }} can't work right now: ${error.trimEnd('.')}. Send is off.", style = MaterialTheme.typography.bodySmall, color = Palette.Danger, modifier = Modifier.fillMaxWidth().semantics { liveRegion = LiveRegionMode.Polite }.tagged(Tags.Worker.CLOUD_ERROR).padding(horizontal = 14.dp, vertical = 6.dp))
}
@Composable private fun Asleep(w: WorkerInfo) {
    val graph = LocalGraph.current
    val shade = if (themedPhoneWorker) Modifier.background(Palette.Surface.copy(alpha = .85f))
        else Modifier.background(Color(0xB3000000), RoundedCornerShape(12.dp))
    Box(Modifier.fillMaxSize().tagged(Tags.Worker.ASLEEP).then(shade), contentAlignment = Alignment.Center) {
        Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.padding(24.dp)) {
            Icon(OfficeIcons.Moon, null, Modifier.size(28.dp), tint = Palette.TextSecondary)
            Spacer(Modifier.height(8.dp))
            Text("${w.name} is asleep", style = MaterialTheme.typography.titleMedium)
            Text(if (w.isShell) "The shell exited. Resume starts a new one at the same desk." else "Its session ended. Resume picks the conversation up where it left off.", style = MaterialTheme.typography.bodySmall, modifier = Modifier.widthIn(max = 300.dp), textAlign = androidx.compose.ui.text.style.TextAlign.Center)
            Spacer(Modifier.height(14.dp))
            SecondaryButton("Resume", { graph.connection.send(ClientMsg.resume(w.id)) }, Modifier.tagged(Tags.Worker.ASLEEP_RESUME), icon = OfficeIcons.Bolt, color = Palette.Accent)
        }
    }
}
@Composable private fun Gone(synced: Boolean, embedded: Boolean, onBack: () -> Unit) {
    Column(Modifier.fillMaxSize().tagged(Tags.Worker.GONE)) {
        Row(Modifier.padding(4.dp)) { IconButton(onClick = onBack, modifier = Modifier.tagged(Tags.Worker.BACK)) { Icon(if (embedded) Icons.Default.Close else Icons.AutoMirrored.Filled.ArrowBack, "Back") } }
        Column(Modifier.fillMaxSize().padding(24.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
            if (!synced) { Spinner(Modifier.size(24.dp)) } else {
                Box(Modifier.size(56.dp).background(Palette.SurfaceRaised, CircleShape), contentAlignment = Alignment.Center) { Icon(OfficeIcons.Door, null, tint = Palette.TextSecondary) }
                Spacer(Modifier.height(12.dp))
                Text("This worker went home", style = MaterialTheme.typography.titleLarge)
                Text("Its desk is free again, or it's on another floor.", style = MaterialTheme.typography.bodySmall)
                Spacer(Modifier.height(16.dp))
                SecondaryButton("Back to the office", onBack, Modifier.tagged(Tags.Worker.GONE_BACK))
            }
        }
    }
}
@Composable private fun QuickKeyRow(workerId: String, shell: Boolean, phone: Boolean, directInput: Boolean, connected: Boolean, kittyFlags: Int, onPhone: () -> Unit, onDirect: () -> Unit) {
    val graph = LocalGraph.current
    val haptics = LocalHapticFeedback.current
    val store by graph.store.snapshot.collectAsStateWithLifecycle()
    val keys = if (shell) QuickKeys.shell else QuickKeys.arrange(store.settings.quickKeys)
    var arranging by rememberSaveable { mutableStateOf(false) }
    Row(Modifier.fillMaxWidth().tagged(Tags.Worker.KEYS).horizontalScroll(rememberScrollState()).padding(horizontal = 10.dp, vertical = if (compactWorkerWindow) 2.dp else 8.dp), horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
        QuickKey("Phone", "Resize the terminal for this phone", Tags.Worker.PHONE, selected = phone, checked = phone) { haptics.performHapticFeedback(HapticFeedbackType.KeyboardTap); onPhone() }
        QuickKey("Direct", "Type directly into the terminal", Tags.Worker.DIRECT_INPUT, selected = directInput, checked = directInput, enabled = connected || directInput) { haptics.performHapticFeedback(HapticFeedbackType.KeyboardTap); onDirect() }
        keys.forEach { key -> QuickKey(key.label, key.spoken, Tags.Worker.key(key.spoken), accent = key.bytes == Keys.ENTER) { haptics.performHapticFeedback(HapticFeedbackType.KeyboardTap); graph.connection.send(ClientMsg.termInput(workerId, QuickKeys.bytes(key, kittyFlags))) } }
        if (!shell) { QuickKey("", "Arrange the quick keys", Tags.Worker.KEYS_ARRANGE, icon = OfficeIcons.Sliders) { haptics.performHapticFeedback(HapticFeedbackType.KeyboardTap); arranging = true } }
    }
    if (arranging) QuickKeysSheet(store.settings.quickKeys, onDismiss = { arranging = false })
}
@Composable private fun QuickKey(label: String, spoken: String, tag: String, accent: Boolean = false, selected: Boolean = false, checked: Boolean? = null, icon: ImageVector? = null, enabled: Boolean = true, onClick: () -> Unit) {
    val shape = RoundedCornerShape(7.dp)
    val interaction = if (checked == null) Modifier.clickable(enabled = enabled, onClick = onClick) else Modifier.toggleable(checked, enabled = enabled, role = Role.Switch) { onClick() }
    Box(
        (if (themedPhoneWorker) Modifier.widthIn(min = 48.dp).clip(shape).background(if (selected) Palette.AccentMuted else Color.Transparent)
        else Modifier.widthIn(min = 40.dp).clip(shape).background(if (accent) Palette.AccentMuted else if (selected) Palette.SurfaceHigh else Palette.SurfaceRaised).border(1.dp, if (accent) Palette.Accent.copy(alpha = 0.5f) else Palette.BorderStrong, shape))
            .then(if (compactWorkerWindow) Modifier.heightIn(min = PhoneStripHeight) else Modifier.height(34.dp)).then(interaction).clearAndSetSemantics {
                contentDescription = spoken
                role = if (checked == null) Role.Button else Role.Switch
                this.selected = selected
                if (checked != null) toggleableState = ToggleableState(checked)
                workerKeyTag(tag)
            }.padding(horizontal = 10.dp),
        contentAlignment = Alignment.Center,
    ) { if (icon != null) { Icon(icon, null, tint = Palette.TextSecondary, modifier = Modifier.size(16.dp)) } else { Text(label, style = LocalOfficeType.current.monoBody.copy(fontSize = 13.sp, color = if (accent && !themedPhoneWorker) Palette.Accent else Palette.Text)) } }
}
@Composable private fun MetaLine(parts: List<String>, modifier: Modifier, spoken: String = parts.joinToString(" · "), mark: (@Composable () -> Unit)? = null, markAfter: Int = 0) {
    val style = LocalOfficeType.current.monoBody.copy(fontSize = 11.sp, lineHeight = 15.sp, color = Palette.TextSecondary)
    Layout(content = { parts.forEachIndexed { i, part -> if (i > 0) Text(" · ", style = style, maxLines = 1); if (mark != null && i == markAfter) Row(verticalAlignment = Alignment.CenterVertically) { Text(part, style = style); mark() } else Text(part, style = style) } }, modifier = modifier.clearAndSetSemantics { text = AnnotatedString(spoken) }) { measurables, constraints ->
        val loose = constraints.copy(minWidth = 0, minHeight = 0)
        val placeables = measurables.map { it.measure(loose) }
        val positions = arrayOfNulls<IntOffset>(placeables.size)
        var x = 0
        var y = 0
        var lineHeight = 0
        var width = 0
        for (i in placeables.indices step 2) {
            val part = placeables[i]
            val separator = placeables.getOrNull(i - 1)
            if (separator != null && x + separator.width + part.width > constraints.maxWidth) { y += lineHeight; x = 0; lineHeight = 0 } else if (separator != null) { positions[i - 1] = IntOffset(x, y); x += separator.width }
            positions[i] = IntOffset(x, y)
            x += part.width
            lineHeight = maxOf(lineHeight, part.height)
            width = maxOf(width, x)
        }
        layout(width.coerceIn(constraints.minWidth, constraints.maxWidth), (y + lineHeight).coerceAtLeast(constraints.minHeight)) { placeables.forEachIndexed { i, p -> positions[i]?.let { p.place(it) } } }
    }
}
