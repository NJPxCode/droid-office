package ai.factory.droidoffice.ui.worker
import ai.factory.droidoffice.core.*
import ai.factory.droidoffice.ui.*
import ai.factory.droidoffice.ui.asks.AskCard
import ai.factory.droidoffice.ui.components.*
import ai.factory.droidoffice.ui.theme.*
import ai.factory.droidoffice.ui.theme.artwork.artworkMotionEnabled
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.*
import androidx.compose.foundation.*
import androidx.compose.foundation.gestures.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.relocation.*
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.*
import androidx.compose.runtime.snapshots.SnapshotStateMap
import androidx.compose.ui.*
import androidx.compose.ui.draw.*
import androidx.compose.ui.graphics.*
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.style.*
import androidx.compose.ui.unit.*
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.*
import kotlinx.coroutines.*
@Composable internal fun InlineViewToggle(tty: Boolean, onTty: (Boolean) -> Unit) {
    val shape = RoundedCornerShape(4.dp)
    Row(if (themedPhoneWorker) Modifier else Modifier.background(Palette.Surface, shape).border(1.dp, Palette.Border, shape).padding(2.dp)) { InlineSegment("Thread", !tty, Tags.Worker.VIEW_THREAD) { onTty(false) }; InlineSegment("Raw TTY", tty, Tags.Worker.VIEW_TTY) { onTty(true) } }
}
@Composable private fun InlineSegment(text: String, on: Boolean, tag: String, onClick: () -> Unit) {
    Box(
        Modifier.clip(RoundedCornerShape(3.dp)).background(if (!on) Color.Transparent else if (themedPhoneWorker) Palette.AccentMuted else Palette.SurfaceHigh).clickable(role = Role.Tab, onClick = onClick).semantics { selected = on }.tagged(tag)
            .heightIn(min = if (compactWorkerWindow) PhoneStripHeight else 30.dp).padding(horizontal = if (compactWorkerWindow) 8.dp else 10.dp),
        contentAlignment = Alignment.Center,
    ) { Text(text.uppercase(), style = LocalOfficeType.current.eyebrow.copy(color = if (on) Palette.Text else Palette.TextSecondary)) }
}
private const val LOADING_POLL_MS = 2_000L
private const val RECONCILE_POLL_MS = 15_000L
private const val HEAD = "thread.head"
private const val NEWER = "thread.newer"
private const val ASK = "thread.ask"
private const val STATUS = "thread.status"
private const val PLAN_BAR = "thread.plan.bar"
internal const val DIFF_FULL = "diff.full:"
internal const val SHOWN_CHARS = 6_000
private const val MORE = "more:"
private const val USER_LINES = 8
@Composable internal fun Thread(
    w: WorkerInfo,
    screen: ScreenState?,
    canAnswer: Boolean,
    connected: Boolean,
    modifier: Modifier,
    queued: ThreadQueue,
    queueRevision: Int,
    queueReady: Boolean,
    onQueueChanged: () -> Unit,
    onTty: () -> Unit,
    followRequest: Int = 0,
    rawTty: Boolean = true,
    onOpenWorker: ((String) -> Unit)? = null,
    live: ThreadLive? = null,
    search: Boolean = false,
    onSearch: (Boolean) -> Unit = {},
    onQuote: (String) -> Unit = {},
    onRewind: ((entryId: String, restore: String, files: List<String>) -> Unit)? = null,
    rewinding: Boolean = false,
    rewindError: String? = null,
    onRewindCancel: () -> Unit = {},
    onQueuePanel: (ThreadQueue.Panel) -> Unit = {},
    feeds: ThreadFeeds = remember { ThreadFeeds() },
    onEntries: (List<ThreadEntry>) -> Unit = {},
) {
    val graph = LocalGraph.current
    val connection = graph.connection
    val snackbar = LocalSnackbar.current
    val scope = rememberCoroutineScope()
    val data by connection.data.collectAsStateWithLifecycle()
    val store by graph.store.snapshot.collectAsStateWithLifecycle()
    val effectiveFloor = data.workerFloorId(w.id) ?: data.floorId
    val floorScope = MissionControl.floorScope(effectiveFloor, w.id)
    val kept = "${data.officeId}/$floorScope/${w.id}/${w.createdAt}"
    val feed = remember(kept) { feeds.obtain(kept, w.id) }
    DisposableEffect(feed) { onDispose { feed.disconnected() } }
    var state by remember(feed) { mutableStateOf(feed.state) }
    var polls by remember(feed) { mutableIntStateOf(0) }
    val life by LocalLifecycleOwner.current.lifecycle.currentStateAsState()
    val visible = life.isAtLeast(Lifecycle.State.STARTED)
    val bootingLocally by rememberUpdatedState(w.kind == "agent" && !w.isCloud && w.lost == null && w.state == WorkerStatus.Starting)
    var arriving by remember(feed, visible, connected, w.sessionId) { mutableStateOf<String?>(null) }
    LaunchedEffect(feed, visible, connected, w.sessionId) {
        var sawLatest = false
        connection.threads.collect { msg -> val previous = feed.state
            val now = workerNowMillis()
            feed.startup(bootingLocally, now)
            if (!feed.receive(msg, now)) return@collect
            state = feed.state
            if (feed.needsFullRefresh) { polls++; return@collect }
            if (msg.before != null || feed.state.error != null) return@collect
            if (msg is ServerMsg.ThreadSnapshot && msg.unchanged) return@collect
            val tail = previous.entries.lastOrNull()
            val last = state.rows.lastOrNull() as? ThreadRow.Message
            if (sawLatest && w.cloud == null && !previous.newerTrimmed && previous.sessionId == feed.state.sessionId && tail != null && last != null && last.role == ThreadRole.Assistant && last.from > tail.seq && feed.latestContains(tail.id, tail.seq)) arriving = last.id
            sawLatest = visible && connected
        }
    }
    DisposableEffect(feed, connected, visible, MissionControl.floorScope(data.floorId, w.id)) {
        if (connected && visible) connection.send(ClientMsg.threadWatch(w.id, true, have = feed.latestHave(w.sessionId)))
        onDispose { if (connected && visible) connection.send(ClientMsg.threadWatch(w.id, false)) }
    }
    LaunchedEffect(feed, w.sessionId, connected, visible, polls) {
        if (!connected) { feed.disconnected(); state = feed.state; return@LaunchedEffect }
        if (!visible) return@LaunchedEffect
        while (isActive) {
            val now = workerNowMillis()
            feed.startup(bootingLocally, now)
            feed.latest(now, w.sessionId)?.let { req -> if (!connection.send(ClientMsg.threadRead(w.id, req, have = feed.latestHave(w.sessionId)))) feed.unsent(req) }
            feed.tick(now)
            state = feed.state
            delay(if (feed.state.phase == ThreadPhase.Loading) LOADING_POLL_MS else RECONCILE_POLL_MS)
        }
    }
    LaunchedEffect(state.loadingEarlier) { while (state.loadingEarlier) { delay(1_000L); if (feed.tick(workerNowMillis())) state = feed.state } }
    val menu = remember(w.isShell, w.cloud?.menu, screen) { Asks.menu(w, screen) }
    val asking = w.state == WorkerStatus.NeedsInput
    val showAsk = asking || menu?.pointer != null
    val rows = if (state.support == ThreadSupport.Supported) state.rows else emptyList()
    val loaded = remember(state.entries) { state.entries.associateBy { it.id } }
    LaunchedEffect(state.entries) { onEntries(state.entries) }
    val droidQueue = remember(screen) { screen?.let(DroidQueue::readPending) }
    var clock by remember(feed) { mutableLongStateOf(0L) }
    var holding by remember(queued) { mutableStateOf(false) }
    LaunchedEffect(queued, queueRevision, queueReady, state.sessionId, state.entries, droidQueue, clock) {
        val before = queued.snapshot()
        if (queueReady) queued.sync(state.sessionId, state.entries)
        onQueuePanel(queued.panel(droidQueue, workerNowMillis()))
        holding = queued.pending.isNotEmpty()
        if (queueReady && before != queued.snapshot()) onQueueChanged()
    }
    LaunchedEffect(holding) { while (holding) { delay(1_000); clock = workerNowMillis() } }
    val list = rememberLazyListState()
    val open = rememberSaveable(kept, saver = OpenSaver) { mutableStateMapOf() }
    var openSession by rememberSaveable(kept) { mutableStateOf<String?>(null) }
    LaunchedEffect(state.sessionId) { val session = state.sessionId ?: return@LaunchedEffect; if (openSession != null && openSession != session) open.clear(); openSession = session }
    var follow by rememberSaveable(kept) { mutableStateOf(true) }
    val reveal = arriving != null && arriving == rows.lastOrNull()?.id && follow && !search && artworkMotionEnabled()
    var revealBeat by remember(arriving) { mutableIntStateOf(0) }
    LaunchedEffect(arriving, reveal) { if (reveal) repeat(3) { delay(400); revealBeat++ }; arriving = null }
    var inspecting by rememberSaveable(kept) { mutableStateOf(false) }
    val place = rememberSaveable(kept, saver = PlaceSaver) { Place() }
    var anchor by remember(feed) { mutableStateOf<Pair<String, Int>?>(null) }
    var autoScrolling by remember(feed) { mutableStateOf(false) }
    var stuck by remember(feed) { mutableStateOf(false) }
    var searchQuery by rememberSaveable(kept) { mutableStateOf("") }
    var searchActive by rememberSaveable(kept) { mutableIntStateOf(0) }
    val matches = remember(rows, loaded, searchQuery) { ThreadSearch.find(rows, { row -> loaded[row.id]?.text ?: (row as? ThreadRow.Notice)?.text }, searchQuery) }
    LaunchedEffect(matches.size) { if (matches.isEmpty()) searchActive = 0 else searchActive = searchActive.coerceIn(0, matches.lastIndex) }
    LaunchedEffect(search, searchActive, matches.getOrNull(searchActive)?.rowId) {
        if (!search) return@LaunchedEffect
        val row = matches.getOrNull(searchActive)?.rowId ?: return@LaunchedEffect
        val at = rows.indexOfFirst { it.id == row }
        if (at >= 0) { follow = false; autoScrolling = true; try { list.animateScrollToItem(at + 1) } finally { autoScrolling = false } }
    }
    var rewindTarget by remember(feed) { mutableStateOf<ThreadRow.Message?>(null) }
    var rewindSent by remember(feed) { mutableStateOf(false) }
    LaunchedEffect(rewinding, rewindError) { if (rewindSent && !rewinding) { if (rewindError == null) rewindTarget = null; rewindSent = false } }
    val density = LocalDensity.current
    fun fromBottom(): Float {
        val info = list.layoutInfo
        val last = info.visibleItemsInfo.lastOrNull() ?: return Float.MAX_VALUE
        if (info.totalItemsCount == 0 || last.index != info.totalItemsCount - 1) return Float.MAX_VALUE
        return with(density) { (last.offset + last.size - info.viewportEndOffset).toDp().value }
    }
    LaunchedEffect(list, feed) { snapshotFlow { Triple(list.isScrollInProgress, list.canScrollForward, list.lastScrolledBackward) }.collect { (scrolling, _, back) -> if (scrolling && !autoScrolling) { follow = ThreadScroll.follows(follow, back, fromBottom()) && !inspecting } } }
    LaunchedEffect(list, feed, rows) {
        snapshotFlow { list.firstVisibleItemIndex to list.firstVisibleItemScrollOffset }.collect { (index, offset) -> if (place.pending || rows.isEmpty()) return@collect
            place.key = if (index == 0) null else rows.getOrNull(index - 1)?.id
            place.offset = offset
            place.session = state.sessionId
        }
    }
    LaunchedEffect(rows) {
        if (!place.pending || rows.isEmpty()) return@LaunchedEffect
        val key = place.key
        val at = rows.indexOfFirst { it.id == key }
        place.pending = false
        if (follow || key == null || at < 0 || (place.session != null && place.session != state.sessionId)) return@LaunchedEffect
        autoScrolling = true
        try { list.scrollToItem(at + 1, place.offset) } finally { autoScrolling = false }
    }
    suspend fun toBottom(quick: Boolean = false): Boolean {
        autoScrolling = true
        return try {
            val lastItem = list.layoutInfo.totalItemsCount - 1
            if (lastItem < 0) return true
            if (quick) {
                if (list.layoutInfo.visibleItemsInfo.none { it.index == lastItem }) list.scrollToItem((lastItem - 1).coerceAtLeast(0))
                if (list.layoutInfo.visibleItemsInfo.none { it.index == lastItem }) list.scrollToItem(lastItem)
                val remaining = with(density) { fromBottom().dp.toPx() }
                if (remaining > 0f && remaining.isFinite()) list.animateScrollBy(remaining, tween(ThreadScroll.QUICK_MS, easing = Easing(ThreadScroll::quick)))
            } else { if (list.layoutInfo.visibleItemsInfo.none { it.index == lastItem }) list.scrollToItem(lastItem); list.scrollBy(100_000f) }
            true
        } catch (e: CancellationException) { currentCoroutineContext().ensureActive(); false } finally { autoScrolling = false }
    }
    suspend fun glideBottom(): Boolean {
        autoScrolling = true
        return try {
            var previous = withFrameNanos { it }
            while (list.canScrollForward) {
                val remaining = with(density) { fromBottom().dp.toPx() }
                if (remaining <= with(density) { ThreadScroll.SETTLED.dp.toPx() }) break
                val frame = withFrameNanos { it }
                val step = ThreadScroll.glideStep(remaining, (frame - previous) / 1_000_000.0)
                previous = frame
                list.scrollBy(step)
            }
            true
        } catch (e: CancellationException) { currentCoroutineContext().ensureActive(); false } finally { autoScrolling = false }
    }
    LaunchedEffect(list, feed) {
        snapshotFlow { Triple(follow && anchor == null && !state.newerTrimmed && list.canScrollForward, list.isScrollInProgress && !autoScrolling, list.layoutInfo.viewportSize) }.collect { (behind, ownerScrolling, _) -> if (!behind) stuck = false
                if (!behind || ownerScrolling || autoScrolling) return@collect
                repeat(3) {
                    val distance = with(density) { fromBottom().dp.toPx() }
                    val viewport = list.layoutInfo.viewportSize.height.toFloat()
                    val done = if (ThreadScroll.glides(distance, viewport)) glideBottom() else toBottom()
                    if (!done) return@collect
                    withFrameNanos { }
                    if (!list.canScrollForward) { stuck = false; return@collect }
                }
                stuck = true
            }
    }
    LaunchedEffect(list, feed) {
        var before: Int? = null
        snapshotFlow { list.layoutInfo.viewportSize.height }.collect { after -> val old = before
            before = after
            if (old != null && old != after && !follow && !autoScrolling) list.scrollBy(ThreadScroll.keepBottom(old, after).toFloat())
        }
    }
    LaunchedEffect(state.entries.firstOrNull()?.id, state.loadingEarlier) {
        val (id, offset) = anchor ?: return@LaunchedEffect
        if (state.loadingEarlier) return@LaunchedEffect
        val at = ThreadView.rowOf(rows, id)
        if (at >= 0) { list.scrollToItem(at + 1); list.scrollBy(-offset.toFloat()) }
        anchor = null
    }
    fun earlier(keepFollowing: Boolean = false) {
        if (!connected) return
        val (req, before) = feed.earlier(workerNowMillis()) ?: return
        if (!keepFollowing) {
            val first = list.layoutInfo.visibleItemsInfo.firstOrNull { it.key != HEAD }
            val row = rows.firstOrNull { it.id == first?.key } ?: rows.firstOrNull()
            anchor = row?.let { r -> (r.sourceIds.lastOrNull() ?: r.id) to (first?.takeIf { it.key == r.id }?.offset ?: 0) }
            follow = false
        }
        if (!connection.send(ClientMsg.threadRead(w.id, req, before))) feed.unsent(req)
        state = feed.state
    }
    LaunchedEffect(list, state.hasMore, state.loadingEarlier, connected) {
        if (!state.hasMore || state.loadingEarlier || !connected || rows.isEmpty()) return@LaunchedEffect
        snapshotFlow { list.layoutInfo.visibleItemsInfo.any { it.key == HEAD } }.collect { atTop -> val ownerScrolling = list.isScrollInProgress && !autoScrolling; if (atTop && state.hasMore && !state.loadingEarlier) earlier(keepFollowing = follow && !ownerScrolling) }
    }
    fun inspect() { follow = false; inspecting = true }
    fun resume() { inspecting = false; follow = true; scope.launch { toBottom(quick = true) } }
    fun newer() {
        if (!connected) return
        feed.backToLatest()
        state = feed.state
        inspecting = false
        follow = true
        polls++
    }
    var resumed by remember(feed) { mutableIntStateOf(followRequest) }
    LaunchedEffect(followRequest) { if (followRequest == resumed) return@LaunchedEffect; resumed = followRequest; resume() }
    fun retry() {
        if (!connected) return
        feed.retry()
        state = feed.state
        polls++
    }
    fun toggleExploration(seg: ThreadView.Segment.Exploration, defaultOpen: Boolean) { val choices = ThreadView.Open.toggleExploration(seg, defaultOpen, open); open.putAll(choices); if (choices[seg.key] == true) inspect() }
    fun toggleActivity(a: ThreadRow.Activity, isOpen: Boolean) { val choices = ThreadView.Open.toggleFolded(a, isOpen); open.putAll(choices); if (choices[a.id] == true) inspect() }
    fun flip(key: String, isOpen: Boolean) { open[key] = !isOpen; if (!isOpen) inspect() }
    val liveNow = live?.takeIf { connected && !state.newerTrimmed && it.status != ThreadLive.Status.Idle && (it.after == null || it.after == state.entries.lastOrNull()?.id) }
    val liveSkew = remember(live?.rev, live?.at) { live?.let { workerNowMillis() - it.at } ?: 0L }
    val blocked = asking || liveNow?.waiting != null || liveNow?.working == "waiting_for_tool_confirmation"
    val turnSince = liveNow?.turnStartedAt?.takeIf { !blocked }?.let { it + liveSkew }
    val phase = remember(liveNow, rows) { liveNow?.phase(ThreadTurnLine.running(rows)) }
    val phaseSince = turnSince?.takeIf { !ThreadTurnLine.headed(rows) }
    val allWorkers = remember(data) { data.allDeskWorkers }
    val team = remember(w.id, allWorkers) { ThreadTeam.active(w.id, allWorkers) }
    val showTeam = team.isNotEmpty() && ThreadTeam.visible(visible && connected && data.synced && !state.newerTrimmed, showAsk || blocked, phase)
    val showPhase = !showTeam && phase != null && ThreadTurnLine.showsLive(phase, rows)
    val activePlan = remember(state.entries, w.state.busy, w.todos) { val fromEntries = ThreadView.latestPlan(state.entries, w.state.busy); if (fromEntries != null) fromEntries.takeUnless { it.stale } else ThreadView.fallbackPlan(w.todos) }
    val pictures = remember(effectiveFloor, w.id) { effectiveFloor?.let { PictureSource(it, w.id) } }
    val floorDir = remember(data.floors, effectiveFloor) { data.floors.firstOrNull { it.id == effectiveFloor }?.dir }
    Column(modifier.background(if (Palette.artwork == null) ThreadPalette.Bg else Color.Transparent).tagged(Tags.Worker.THREAD)) {
        if (search) { ThreadSearchBar(query = searchQuery, active = searchActive, count = matches.size, onQuery = { searchQuery = it; searchActive = 0 }, onStep = { searchActive = ThreadSearch.step(searchActive, matches.size, it) }, onClose = { onSearch(false) }) }
        BoxWithConstraints(Modifier.weight(1f).fillMaxWidth().clipToBounds()) {
            val side = maxOf(18.dp, (maxWidth - READING_WIDTH) / 2)
            LazyColumn(state = list, modifier = Modifier.fillMaxSize().tagged(Tags.Worker.THREAD_LIST), contentPadding = PaddingValues(start = side, end = side, top = 4.dp, bottom = 16.dp)) {
                item(key = HEAD) { Head(w, state, connected, rawTty, feed.booting, onEarlier = ::earlier, onRetry = ::retry, onTty = onTty) }
                itemsIndexed(rows, key = { _, r -> r.id }, contentType = { _, r -> r::class }) { i, r -> Box(
                        Modifier.padding(top = gap(if (i > 0) rows[i - 1] else null, r)).animateItem(fadeInSpec = if (r is ThreadRow.Message && (w.cloud == null || r.role == ThreadRole.User)) null else tween(150), fadeOutSpec = tween(100))
                            .then(if (search && matches.getOrNull(searchActive)?.rowId == r.id) Modifier.border(1.dp, ThreadPalette.Accent, RoundedCornerShape(4.dp)) else Modifier),
                    ) {
                        ProvidePictures(pictures) {
                            when (r) {
                                is ThreadRow.Message -> {
                                    val all = open[MORE + r.id] == true
                                    val isStreaming = w.cloud != null && w.state.busy && i == rows.lastIndex && r.role == ThreadRole.Assistant
                                    val entry = loaded[r.id]
                                    val actions = open["msg.actions:" + r.id] == true
                                    Message(
                                        w, r, entry?.text.orEmpty(), entry?.images.orEmpty(), all, isStreaming,
                                        revealBeat = if (reveal && arriving == r.id) revealBeat else null,
                                        at = entry?.at,
                                        actions = actions,
                                        offerActions = r.role == ThreadRole.User || ThreadActions.endsReply(rows, i),
                                        onActions = { flip("msg.actions:" + r.id, actions) },
                                        onMore = { flip(MORE + r.id, all) },
                                        onQuote = onQuote,
                                        onRewind = onRewind?.let { { rewindTarget = r } },
                                    )
                                }
                                is ThreadRow.Notice -> Notice(w, r, loaded[r.id])
                                is ThreadRow.Activity -> Activity(
                                    a = r,
                                    open = open,
                                    loaded = loaded,
                                    asking = asking,
                                    allWorkers = allWorkers,
                                    deskWorker = data::deskWorker,
                                    onOpenWorker = onOpenWorker,
                                    floorDir = floorDir,
                                    onToggleExploration = ::toggleExploration,
                                    onFlip = ::flip,
                                    live = live?.let { snapshot -> { id: String -> ToolCards.live(snapshot.tools, id) } },
                                    livePhaseSince = live?.phaseSince,
                                    groupToolSteps = store.settings.groupToolSteps,
                                    onToggleActivity = ::toggleActivity,
                                    turnSince = turnSince,
                                )
                            }
                        }
                    }
                }
                if (state.newerTrimmed) item(key = NEWER) {
                    Column(Modifier.fillMaxWidth().padding(top = 16.dp), horizontalAlignment = Alignment.CenterHorizontally) { Text("Newer messages were let go to make room for older ones.", style = MaterialTheme.typography.bodySmall, textAlign = TextAlign.Center); QuietButton("Back to the latest", OfficeIcons.ArrowDown, Tags.Worker.THREAD_NEWER, connected, ::newer, Modifier.padding(top = 8.dp)) }
                }
                if (phase != null && showPhase) item(key = "live:status") { LiveStatusRow(phase.label, more = phase.more, operation = phase.kind == ThreadLive.PhaseKind.Operation, working = phase.kind == ThreadLive.PhaseKind.Working, since = phaseSince) }
                val inHeader = store.settings.showContext && w.contextPercent != null && liveNow?.context == null
                if (!blocked && !inHeader) liveNow?.contextLabel()?.let { label ->
                    item(key = "live:context") {
                        Text(label, modifier = Modifier.padding(top = 4.dp).tagged(Tags.Worker.THREAD_CONTEXT), color = ThreadPalette.TextSecondary, style = MaterialTheme.typography.bodySmall)
                    }
                }
                if (showTeam) {
                    item(key = "live:team") {
                        Text("Team activity", style = MaterialTheme.typography.bodySmall, color = ThreadPalette.TextTertiary, modifier = Modifier.padding(top = 16.dp, bottom = 4.dp))
                    }
                    items(team, key = { "live:team:${it.id}" }) { member ->
                        Row(Modifier.fillMaxWidth().tagged(Tags.Worker.threadTeammate(member.id)).padding(vertical = 4.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                            Text(member.name, style = MaterialTheme.typography.bodySmall, color = ThreadPalette.Text, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.widthIn(max = 120.dp))
                            Text(member.activity, style = MaterialTheme.typography.bodySmall, color = ThreadPalette.TextSecondary, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                        }
                    }
                }
                if (showAsk) item(key = ASK) {
                    Box(Modifier.padding(top = 12.dp)) {
                        if (menu == null) { NeedsTty(w.name, Asks.question(PendingAsk(w, null), state.entries), if (rawTty) onTty else null) } else {
                            AskCard(worker = w, menu = menu, question = remember(w, menu, state.entries) { Asks.question(PendingAsk(w, menu), state.entries) }, where = null, context = null, enabled = canAnswer, inline = true, connected = connected, entries = state.entries, onOpenThread = if (rawTty) onTty else null)
                        }
                    }
                }
            }
            if (!themedPhoneWorker) Box(Modifier.align(Alignment.TopCenter).fillMaxWidth().height(8.dp).background(Brush.verticalGradient(listOf(ThreadPalette.Bg, Color.Transparent))))
            if ((ThreadScroll.showJump(follow, fromBottom()) || stuck) && rows.isNotEmpty() && !state.newerTrimmed) { Jump(Modifier.align(Alignment.BottomCenter).padding(bottom = 16.dp), ::resume) }
        }
        if (activePlan != null && state.support == ThreadSupport.Supported) {
            val planOpen = open[PLAN_BAR] == true
            Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.TopCenter) { StickyPlanBar(plan = activePlan, isOpen = planOpen, onToggle = { open[PLAN_BAR] = !planOpen }, modifier = Modifier.widthIn(max = READING_WIDTH + 20.dp).fillMaxWidth().padding(start = 10.dp, end = 10.dp, top = 4.dp, bottom = 6.dp), working = w.state.busy) }
        }
        rewindTarget?.let { target -> ThreadRewindDialog(text = loaded[target.id]?.text.orEmpty(), busy = rewinding, error = rewindError, files = remember(rows, target.id) { ThreadTurns.rewindFiles(rows, target.id) }, onChoose = { restore, files -> rewindSent = true; onRewind?.invoke(target.id, restore, files) }, onCancel = { rewindTarget = null; onRewindCancel() })
        }
    }
}
internal class Reveal(val modifier: Modifier, val ask: () -> Unit)
@Composable internal fun rememberReveal(): Reveal {
    val requester = remember { BringIntoViewRequester() }
    var asked by remember { mutableIntStateOf(0) }
    LaunchedEffect(asked) {
        if (asked == 0) return@LaunchedEffect
        withFrameNanos { }
        withFrameNanos { }
        requester.bringIntoView()
    }
    return remember(requester) { Reveal(Modifier.bringIntoViewRequester(requester)) { asked++ } }
}
private val OpenSaver = Saver<SnapshotStateMap<String, Boolean>, ArrayList<String>>(save = { m -> ArrayList(m.map { (key, on) -> (if (on) "1" else "0") + key }) }, restore = { saved -> mutableStateMapOf<String, Boolean>().apply { saved.filter { it.isNotEmpty() }.forEach { put(it.drop(1), it[0] == '1') } } })
private class Place {
    var key: String? = null
    var offset = 0
    var session: String? = null
    var pending = false
}
private val PlaceSaver = Saver<Place, ArrayList<String?>>(
    save = { arrayListOf(it.key, it.offset.toString(), it.session) },
    restore = { saved -> Place().apply {
            key = saved.getOrNull(0)
            offset = saved.getOrNull(1)?.toIntOrNull() ?: 0
            session = saved.getOrNull(2)
            pending = key != null
        }
    },
)
private fun gap(prev: ThreadRow?, row: ThreadRow): Dp {
    if (prev == null) return 8.dp
    return when (row) {
        is ThreadRow.Message -> when {
            row.role == ThreadRole.User -> if (prev is ThreadRow.Message && prev.role == ThreadRole.User) 8.dp else 28.dp
            row.startsTurn -> 20.dp
            prev is ThreadRow.Activity -> 10.dp
            else -> 14.dp
        }
        is ThreadRow.Activity -> if (prev is ThreadRow.Message) 10.dp else 6.dp
        is ThreadRow.Notice -> 16.dp
    }
}
@Composable private fun Jump(modifier: Modifier, onClick: () -> Unit) {
    val shape = RoundedCornerShape(4.dp)
    Box(modifier.size(28.dp).clip(shape).background(ThreadPalette.Surface).border(1.dp, ThreadPalette.BorderStrong, shape).clickable(onClickLabel = "Scroll to bottom", role = Role.Button, onClick = onClick).semantics { contentDescription = "Scroll to bottom" }.tagged(Tags.Worker.THREAD_JUMP), contentAlignment = Alignment.Center) { Icon(OfficeIcons.Chevron, null, Modifier.size(14.dp).rotate(90f).tagged(Tags.Worker.THREAD_JUMP_LABEL), tint = ThreadPalette.Text) }
}
@Composable private fun QuietButton(text: String, icon: androidx.compose.ui.graphics.vector.ImageVector, tag: String, enabled: Boolean, onClick: () -> Unit, modifier: Modifier = Modifier, tall: Boolean = false) {
    val shape = RoundedCornerShape(4.dp)
    Row(modifier.clip(shape).border(1.dp, ThreadPalette.BorderStrong, shape).clickable(enabled = enabled, role = Role.Button, onClick = onClick).tagged(tag).heightIn(min = if (tall) 44.dp else 36.dp).padding(horizontal = 12.dp), verticalAlignment = Alignment.CenterVertically) {
        Icon(icon, null, Modifier.size(13.dp), tint = if (enabled) ThreadPalette.TextSecondary else ThreadPalette.TextTertiary)
        Spacer(Modifier.width(8.dp))
        Text(text.uppercase(), style = LocalOfficeType.current.eyebrow.copy(color = if (enabled) ThreadPalette.Text else ThreadPalette.TextTertiary))
    }
}
@Composable private fun Head(w: WorkerInfo, state: ThreadState, connected: Boolean, rawTty: Boolean, booting: Boolean, onEarlier: () -> Unit, onRetry: () -> Unit, onTty: () -> Unit) {
    Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
        if (state.entries.isEmpty() || state.support != ThreadSupport.Supported) { Empty(w, state, connected, rawTty, booting, onRetry, onTty); return@Column }
        when {
            state.loadingEarlier || state.hasMore -> Column(Modifier.fillMaxWidth().padding(top = 16.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.weight(1f).height(1.dp).background(ThreadPalette.Border))
                    Text(
                        if (state.loadingEarlier) "Loading previous messages…" else "Load previous messages",
                        style = MaterialTheme.typography.bodySmall.copy(fontSize = 12.sp, color = if (connected && !state.loadingEarlier) ThreadPalette.TextSecondary else ThreadPalette.TextTertiary),
                        modifier = Modifier.clip(RoundedCornerShape(4.dp)).clickable(enabled = connected && !state.loadingEarlier, role = Role.Button, onClick = onEarlier).tagged(Tags.Worker.THREAD_EARLIER).padding(horizontal = 12.dp, vertical = 8.dp),
                    )
                    Box(Modifier.weight(1f).height(1.dp).background(ThreadPalette.Border))
                }
                state.earlierError?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = ThreadPalette.Danger, modifier = Modifier.padding(top = 6.dp)) }
            } else -> Eyebrow("Start of the session", Modifier.padding(vertical = 10.dp).tagged(Tags.Worker.THREAD_START), color = ThreadPalette.TextSecondary)
        }
        state.error?.let {
            Row(Modifier.fillMaxWidth().padding(top = 8.dp).panel(RoundedCornerShape(4.dp), ThreadPalette.Danger.copy(alpha = 0.07f), ThreadPalette.Danger.copy(alpha = 0.32f)).tagged(Tags.Worker.THREAD_ERROR).padding(start = 12.dp, end = 4.dp, top = 4.dp, bottom = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                Text("The office couldn't update the thread: $it", style = MaterialTheme.typography.bodySmall, color = ThreadPalette.Danger, modifier = Modifier.weight(1f).padding(vertical = 6.dp))
                Box(Modifier.clip(RoundedCornerShape(3.dp)).clickable(enabled = connected, role = Role.Button, onClick = onRetry).tagged(Tags.Worker.THREAD_RETRY).heightIn(min = 36.dp).padding(horizontal = 10.dp), contentAlignment = Alignment.Center) { Text("RETRY", style = LocalOfficeType.current.eyebrow.copy(color = if (connected) ThreadPalette.Text else ThreadPalette.TextTertiary)) }
            }
        }
    }
}
@Composable private fun Empty(w: WorkerInfo, state: ThreadState, connected: Boolean, rawTty: Boolean, booting: Boolean, onRetry: () -> Unit, onTty: () -> Unit) {
    data class Look(val title: String, val body: String, val color: Color, val retry: Boolean, val tty: Boolean)
    val look = when {
        !connected -> Look("Not connected", "Not connected. The thread loads once the phone reaches the office.", ThreadPalette.TextSecondary, retry = false, tty = true)
        state.phase == ThreadPhase.Ready && state.support != ThreadSupport.Supported -> Look(state.support.title.orEmpty(), state.support.message.orEmpty(), ThreadPalette.Warning, retry = false, tty = true)
        state.phase == ThreadPhase.Loading && booting -> Look("Starting the Droid", "Starting the Droid…", ThreadPalette.TextSecondary, retry = false, tty = false)
        state.phase == ThreadPhase.Loading -> Look("Loading the conversation", "Loading the thread…", ThreadPalette.TextSecondary, retry = false, tty = false)
        w.id == ORCHESTRATOR_ID && w.sessionId == null && state.entries.isEmpty() -> Look("Starting its conversation", "The Orchestrator's conversation shows here once its session starts.", ThreadPalette.TextSecondary, retry = false, tty = true)
        state.phase == ThreadPhase.Error -> Look("Couldn't read the thread", "The office couldn't read the thread: ${state.error?.trimEnd('.') ?: "no reason given"}.", ThreadPalette.Danger, retry = true, tty = true)
        state.phase == ThreadPhase.Unavailable && !rawTty -> Look("No thread to show", "This office can't read this worker's Factory session yet. Update Droid Office on your computer, or try again.", ThreadPalette.Warning, retry = true, tty = false)
        state.phase == ThreadPhase.Unavailable -> Look("No thread to show", "This office doesn't send threads, or can't read this worker's session. Raw TTY shows everything.", ThreadPalette.Warning, retry = true, tty = true)
        else -> Look("Start a conversation", "Your messages and the worker’s replies will appear here.", ThreadPalette.TextTertiary, retry = false, tty = false)
    }
    val loading = connected && state.phase == ThreadPhase.Loading
    val unreadable = connected && state.phase == ThreadPhase.Ready && state.support != ThreadSupport.Supported
    Column(Modifier.fillMaxWidth().then(if (unreadable) Modifier.tagged(Tags.Worker.THREAD_UPDATE) else Modifier).padding(top = 56.dp, bottom = 12.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        Box(Modifier.size(20.dp), contentAlignment = Alignment.Center) { if (loading) Spinner(Modifier.size(16.dp), ThreadPalette.TextSecondary) else Box(Modifier.size(7.dp).background(look.color, RoundedCornerShape(1.dp))) }
        Text(look.title, style = MaterialTheme.typography.titleSmall, textAlign = TextAlign.Center, modifier = Modifier.padding(top = 12.dp).semantics { heading() })
        Text(look.body, style = MaterialTheme.typography.bodySmall, color = ThreadPalette.TextSecondary, textAlign = TextAlign.Center, modifier = Modifier.widthIn(max = 300.dp).padding(top = 4.dp).semantics { liveRegion = LiveRegionMode.Polite }.tagged(Tags.Worker.THREAD_STATE))
        val tty = look.tty && rawTty
        if (look.retry || tty) {
            Row(Modifier.padding(top = 18.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) { if (look.retry) QuietButton("Try again", OfficeIcons.Retry, Tags.Worker.THREAD_RETRY, connected, onRetry); if (tty) QuietButton("Raw TTY", OfficeIcons.Terminal, Tags.Worker.THREAD_RAW_TTY, true, onTty) }
        }
    }
    w.prompt?.takeIf { it.isNotBlank() && state.phase != ThreadPhase.Loading }?.let { p -> Text(p, style = MaterialTheme.typography.bodyMedium.copy(fontSize = 15.sp, lineHeight = 22.sp), maxLines = 12, overflow = TextOverflow.Ellipsis, modifier = Modifier.fillMaxWidth().padding(top = 28.dp).userBlock().tagged(Tags.Worker.THREAD_PROMPT)) }
}
internal fun Modifier.disclosure(open: Boolean, onToggle: () -> Unit) = this.toggleable(open, role = Role.Button) { onToggle() }.semantics { stateDescription = if (open) "Expanded" else "Collapsed" }
private fun Modifier.clampLines(lines: Int, onClipped: (Boolean) -> Unit) = this.clipToBounds().layout { measurable, constraints -> val p = measurable.measure(constraints.copy(maxHeight = Constraints.Infinity))
    val limit = (22.sp * lines).roundToPx()
    onClipped(p.height > limit)
    layout(p.width, p.height.coerceAtMost(limit).coerceIn(constraints.minHeight, constraints.maxHeight)) { p.place(0, 0) }
}
private fun Modifier.promptWidth() = this.layout { measurable, constraints -> val cap = if (!constraints.hasBoundedWidth) constraints.maxWidth
    else (constraints.maxWidth * if (constraints.maxWidth.toDp() < NARROW_COLUMN) 0.9f else 0.8f).toInt()
    val p = measurable.measure(constraints.copy(minWidth = 0, maxWidth = cap))
    layout(p.width, p.height) { p.place(0, 0) }
}
private val NARROW_COLUMN = 560.dp
private fun Modifier.userBlock() = this.background(ThreadPalette.UserSlab, RoundedCornerShape(4.dp)).padding(horizontal = 12.dp, vertical = 9.dp)
@Composable private fun Message(w: WorkerInfo, m: ThreadRow.Message, text: String, images: List<ThreadImage>, all: Boolean, streaming: Boolean, revealBeat: Int?, at: Long?, actions: Boolean, offerActions: Boolean, onActions: () -> Unit, onMore: () -> Unit, onQuote: (String) -> Unit, onRewind: (() -> Unit)?) {
    val tag = Modifier.fillMaxWidth().tagged(Tags.Worker.threadEntry(m.id))
    if (m.role == ThreadRole.User) {
        val reveal = rememberReveal()
        val pictures = images.isNotEmpty() && LocalPictureSource.current != null
        Column(tag.then(reveal.modifier).then(if (offerActions) Modifier.clickable(onClick = onActions) else Modifier), verticalArrangement = Arrangement.spacedBy(8.dp), horizontalAlignment = Alignment.End) {
            if (pictures) ThreadPictures(images, "Picture you sent", null, end = true)
            if (!pictures || text.isNotBlank()) Column(Modifier.promptWidth().userBlock()) {
                var clipped by remember(m.id) { mutableStateOf(false) }
                ThreadSelection { MarkdownText(text, if (all) Modifier else Modifier.clampLines(USER_LINES) { if (clipped != it) clipped = it }, surface = ThreadPalette.UserSlab, breaks = true) }
                if (all || clipped) {
                    Row(Modifier.clip(RoundedCornerShape(3.dp)).disclosure(all) { if (!all) reveal.ask(); onMore() }.tagged(Tags.Worker.threadMore(m.id)).heightIn(min = 40.dp).padding(top = 4.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) { Text(if (all) "SHOW LESS" else "SHOW ALL", style = LocalOfficeType.current.eyebrow.copy(color = ThreadPalette.Text)); Spacer(Modifier.width(6.dp)); Icon(OfficeIcons.Chevron, null, Modifier.size(13.dp).rotate(if (all) -90f else 90f), tint = ThreadPalette.TextSecondary) }
                }
            }
            AnimatedVisibility(actions && offerActions) { ThreadMessageActions(m.id, text, at, user = true, onQuote = null, onRewind = onRewind, modifier = Modifier.tagged(Tags.Worker.threadMessageActions(m.id))) }
        }
    } else {
        Column(tag.then(if (offerActions) Modifier.clickable(onClick = onActions) else Modifier)) {
            val files = LocalFilePreview.current
            ThreadSelection { MarkdownText(text, streaming = streaming, onOpenPath = files?.let { it::open }, rich = true, revealBeat = revealBeat) }
            AnimatedVisibility(actions && offerActions) { ThreadMessageActions(m.id, text, at, user = false, onQuote = onQuote, onRewind = null, modifier = Modifier.tagged(Tags.Worker.threadMessageActions(m.id))) }
        }
    }
}
@Composable private fun Notice(w: WorkerInfo, n: ThreadRow.Notice, entry: ThreadEntry?) {
    val tag = Modifier.fillMaxWidth().tagged(Tags.Worker.threadEntry(n.id))
    when (n.tone) {
        NoticeTone.Attachment -> Box(tag, contentAlignment = if (n.role == ThreadRole.User) Alignment.CenterEnd else Alignment.CenterStart) {
            val images = entry?.images.orEmpty()
            if (images.isNotEmpty() && LocalPictureSource.current != null) { ThreadPictures(images, if (n.role == ThreadRole.User) "Picture you sent" else "Picture from ${w.name}", null, end = n.role == ThreadRole.User) } else { Text(n.text, style = MaterialTheme.typography.bodySmall.copy(color = ThreadPalette.TextSecondary)) }
        }
        NoticeTone.Danger -> Row(tag.panel(RoundedCornerShape(4.dp), ThreadPalette.Danger.copy(alpha = 0.07f), ThreadPalette.Danger.copy(alpha = 0.3f)).padding(horizontal = 12.dp, vertical = 9.dp), verticalAlignment = Alignment.CenterVertically) { Box(Modifier.size(6.dp).background(ThreadPalette.Danger, RoundedCornerShape(1.dp))); Spacer(Modifier.width(10.dp)); Text(n.text, style = MaterialTheme.typography.bodySmall, color = ThreadPalette.Danger) }
        NoticeTone.Quiet -> Row(tag.padding(vertical = 16.dp).then(if (n.text.startsWith("Compacted")) Modifier.tagged(Tags.Worker.THREAD_COMPACTION) else Modifier), verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.weight(1f).height(1.dp).background(ThreadPalette.Border))
            Text(n.text, style = MaterialTheme.typography.bodySmall.copy(fontSize = 11.sp, color = ThreadPalette.TextTertiary), textAlign = TextAlign.Center, modifier = Modifier.padding(horizontal = 12.dp).weight(4f, fill = false))
            Box(Modifier.weight(1f).height(1.dp).background(ThreadPalette.Border))
        }
    }
}
@Composable private fun NeedsTty(name: String, question: String, onTty: (() -> Unit)?) {
    Column(Modifier.fillMaxWidth().panel(RoundedCornerShape(4.dp), ThreadPalette.Danger.copy(alpha = 0.07f), ThreadPalette.Danger.copy(alpha = 0.4f)).tagged(Tags.Asks.CARD).padding(12.dp)) {
        Eyebrow("${name.ifBlank { "Droid" }} needs your answer", color = ThreadPalette.Danger)
        Text(question, style = MaterialTheme.typography.titleMedium, modifier = Modifier.padding(top = 6.dp).tagged(Tags.Asks.QUESTION))
        Text(if (onTty == null) "The office can't answer this one from the phone. Answer it in its Factory session." else "The phone can't read this question off the terminal. Answer it in Raw TTY.", style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(top = 6.dp).tagged(Tags.Asks.WAITING))
        if (onTty != null) Row(Modifier.fillMaxWidth().padding(top = 10.dp), horizontalArrangement = Arrangement.End) { QuietButton("Answer in Raw TTY", OfficeIcons.Terminal, Tags.Worker.THREAD_RAW_TTY, true, onTty) }
    }
}
@Composable internal fun ThreadWaiting(w: WorkerInfo, onTty: (() -> Unit)?) {
    Row(Modifier.fillMaxWidth().padding(start = 10.dp, end = 10.dp, bottom = 10.dp).panel(RoundedCornerShape(4.dp), ThreadPalette.Surface, ThreadPalette.BorderStrong).tagged(Tags.Worker.THREAD_WAITING).padding(start = 12.dp, end = 6.dp, top = 6.dp, bottom = 6.dp), verticalAlignment = Alignment.CenterVertically) {
        Text("${w.name.ifBlank { "It" }} is waiting on a question. Answer it above${if (onTty != null) ", or in Raw TTY," else ""} before sending a message.", style = MaterialTheme.typography.bodySmall, modifier = Modifier.weight(1f).padding(vertical = 6.dp))
        if (onTty != null) { Spacer(Modifier.width(8.dp)); QuietButton("Raw TTY", OfficeIcons.Terminal, Tags.Worker.THREAD_WAITING_TTY, true, onTty) }
    }
}
