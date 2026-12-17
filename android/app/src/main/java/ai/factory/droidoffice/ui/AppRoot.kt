package ai.factory.droidoffice.ui
import ai.factory.droidoffice.AppGraph
import ai.factory.droidoffice.core.*
import ai.factory.droidoffice.notify.Banner
import ai.factory.droidoffice.session.Phase
import ai.factory.droidoffice.ui.board.BoardCardScreen
import ai.factory.droidoffice.ui.components.*
import ai.factory.droidoffice.ui.offices.OfficesScreen
import ai.factory.droidoffice.ui.onboarding.*
import ai.factory.droidoffice.ui.theme.*
import ai.factory.droidoffice.ui.theme.artwork.ArtworkBackdrop
import ai.factory.droidoffice.ui.worker.WorkerScreen
import androidx.compose.animation.*
import androidx.compose.animation.core.tween
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.*
import androidx.compose.ui.hapticfeedback.*
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.*
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation3.runtime.*
import androidx.navigation3.ui.NavDisplay
import androidx.savedstate.serialization.SavedStateConfiguration
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*
import kotlinx.serialization.Serializable
import kotlinx.serialization.modules.*
sealed interface Incoming {
    data class Link(val raw: String) : Incoming
    data class Deep(val link: DeepLink) : Incoming
    data class Worker(val officeId: String, val workerId: String) : Incoming
    data class Floor(val officeId: String, val floorId: String) : Incoming
}
@Serializable data object WelcomeKey : NavKey
@Serializable data object ScanKey : NavKey
@Serializable data class PairKey(val invite: PairingInvite) : NavKey
@Serializable data object HomeKey : NavKey
@Serializable data class WorkerKey(val id: String, val draft: String? = null, val floorHint: String? = null, val view: WorkerLinkView? = null, val openQuestion: Boolean = false, val questionId: String? = null, val launchId: Int = 0) : NavKey
@Serializable data object OfficesKey : NavKey
@Serializable data class BoardCardKey(val floor: String, val card: String) : NavKey
private val navigationState = SavedStateConfiguration {
    serializersModule = SerializersModule {
        polymorphic(NavKey::class) {
            subclass(WelcomeKey.serializer()); subclass(ScanKey.serializer()); subclass(PairKey.serializer())
            subclass(HomeKey.serializer()); subclass(WorkerKey.serializer()); subclass(OfficesKey.serializer()); subclass(BoardCardKey.serializer())
        }
    }
}
val LocalGraph = staticCompositionLocalOf<AppGraph> { error("no graph") }
val LocalSnackbar = staticCompositionLocalOf<SnackbarHostState> { error("no snackbar") }
val LocalSnackbarLift = staticCompositionLocalOf<MutableState<Dp?>> { error("no snackbar") }
class Nav(private val stack: NavBackStack<NavKey>) {
    val top: NavKey? get() = stack.lastOrNull()
    fun push(key: NavKey) { if (stack.lastOrNull() != key) stack.add(key) }
    fun pop() { if (stack.size > 1) stack.removeAt(stack.lastIndex) }
    fun replaceTop(key: NavKey) { if (stack.isEmpty()) stack.add(key) else stack[stack.lastIndex] = key }
    fun reset(key: NavKey) { stack.add(key); while (stack.size > 1) stack.removeAt(0) }
    fun home() { if (stack.firstOrNull() != HomeKey) reset(HomeKey) else while (stack.size > 1) stack.removeAt(stack.lastIndex) }
    fun contains(predicate: (NavKey) -> Boolean) = stack.any(predicate)
}
@Composable fun AppRoot(graph: AppGraph, incoming: MutableStateFlow<Incoming?>) {
    val snapshot by graph.store.snapshot.collectAsStateWithLifecycle()
    if (!snapshot.loaded) { Box(Modifier.fillMaxSize().background(Palette.Bg)); return }
    val stack = rememberNavBackStack(navigationState, if (snapshot.offices.isEmpty()) WelcomeKey else HomeKey)
    val nav = remember(stack) { Nav(stack) }
    val appScope = rememberCoroutineScope()
    val snackbar = remember { SnackbarHostState() }
    val snackbarLift = remember { mutableStateOf<Dp?>(null) }
    var showUpdate by rememberSaveable { mutableStateOf(false) }
    var requestedTab by rememberSaveable { mutableStateOf<MainTab?>(null) }
    var deepLaunchId by rememberSaveable { mutableIntStateOf(0) }
    var pendingDeepLinkJson by rememberSaveable { mutableStateOf<String?>(null) }
    val pendingDeepLink = remember(pendingDeepLinkJson) { pendingDeepLinkJson?.let { raw -> runCatching { OfficeJson.decodeFromString(DeepLink.serializer(), raw) }.getOrNull() } }
    LaunchedEffect(pendingDeepLinkJson, pendingDeepLink) { if (pendingDeepLinkJson != null && pendingDeepLink == null) pendingDeepLinkJson = null }
    fun setPendingDeepLink(next: DeepLink?) { pendingDeepLinkJson = next?.let { OfficeJson.encodeToString(DeepLink.serializer(), it) } }
    UpdateNotice(graph, snackbar) { showUpdate = true }
    val pending by incoming.collectAsStateWithLifecycle()
    LaunchedEffect(pending) {
        when (val p = pending) {
            is Incoming.Link -> when (val r = Pairing.parse(p.raw)) { is InviteParse.Ok -> nav.push(PairKey(r.invite)); is InviteParse.Invalid -> snackbar.showSnackbar(r.reason) }
            is Incoming.Deep -> { setPendingDeepLink(p.link); if (graph.store.snapshot.value.offices.isEmpty()) { if (!nav.contains { it is WelcomeKey || it is ScanKey || it is PairKey }) nav.reset(WelcomeKey) } else { nav.home() } }
            is Incoming.Worker -> { if (graph.store.snapshot.value.offices.any { it.id == p.officeId }) { graph.store.setActive(p.officeId); nav.home(); nav.push(WorkerKey(p.workerId)) } }
            is Incoming.Floor -> {
                if (graph.store.snapshot.value.offices.any { it.id == p.officeId }) {
                    graph.store.setActive(p.officeId)
                    requestedTab = MainTab.Office
                    nav.home()
                    graph.connection.link.first { it.phase == Phase.Connected }
                    graph.connection.goFloor(p.floorId)
                }
            }
            null -> Unit
        }
        if (pending != null) incoming.value = null
    }
    LaunchedEffect(snapshot.offices.isEmpty()) { if (snapshot.offices.isEmpty() && !nav.contains { it is WelcomeKey || it is ScanKey || it is PairKey }) nav.reset(WelcomeKey) }
    val link by graph.connection.link.collectAsStateWithLifecycle()
    val data by graph.connection.data.collectAsStateWithLifecycle()
    LaunchedEffect(link.phase) { if (link.phase == Phase.Unauthorized && nav.contains { it is WorkerKey || it is BoardCardKey }) nav.home() }
    val inOnboarding = stack.any { it is WelcomeKey || it is ScanKey || it is PairKey }
    LaunchedEffect(pendingDeepLink, snapshot.offices, snapshot.activeId, inOnboarding, link.phase, link.officeId, data.officeId, data.synced, data.floorId) {
        val deep = pendingDeepLink ?: return@LaunchedEffect
        if (snapshot.offices.isEmpty() || inOnboarding) return@LaunchedEffect
        val candidates = snapshot.offices.map { OfficeRouteCandidate(id = it.id, bases = it.bases, lastBase = it.lastBase) }
        val targetOfficeId = deep.resolveOfficeId(candidates, snapshot.active?.id)
        if (targetOfficeId == null) { setPendingDeepLink(null); appScope.launch { snackbar.showSnackbar("That office isn’t paired on this phone.") }; return@LaunchedEffect }
        if (snapshot.active?.id != targetOfficeId) { graph.store.setActive(targetOfficeId); return@LaunchedEffect }
        if (link.phase == Phase.Unauthorized && link.officeId == targetOfficeId) { setPendingDeepLink(null); return@LaunchedEffect }
        when (val t = deep.target) {
            is DeepLinkTarget.Worker -> {
                val launch = ++deepLaunchId
                setPendingDeepLink(null)
                val nextKey = WorkerKey(id = t.workerId, floorHint = t.floorId, view = t.view, launchId = launch)
                if ((nav.top as? WorkerKey)?.id == t.workerId) nav.replaceTop(nextKey) else { nav.home(); nav.push(nextKey) }
            }
            is DeepLinkTarget.Question -> {
                val launch = ++deepLaunchId
                setPendingDeepLink(null)
                val nextKey = WorkerKey(id = t.workerId, floorHint = t.floorId, openQuestion = true, questionId = t.questionId, launchId = launch)
                if ((nav.top as? WorkerKey)?.id == t.workerId) nav.replaceTop(nextKey) else { nav.home(); nav.push(nextKey) }
            }
            is DeepLinkTarget.Floor -> {
                if (nav.top != HomeKey) nav.home()
                if (link.phase != Phase.Connected || link.officeId != targetOfficeId || data.officeId != targetOfficeId || !data.synced) { return@LaunchedEffect }
                val resolved = DeepLinks.resolveFloorId(data.floors, t.floorId)
                setPendingDeepLink(null)
                if (resolved != null) { if (requestedTab != MainTab.Office) requestedTab = MainTab.Office; if (data.floorId != resolved) graph.connection.goFloor(resolved) } else { appScope.launch { snackbar.showSnackbar("Floor “${t.floorId}” is no longer open.") } }
            }
            is DeepLinkTarget.Card -> {
                if (nav.top != HomeKey) nav.home()
                if (link.phase != Phase.Connected || link.officeId != targetOfficeId || data.officeId != targetOfficeId || !data.synced) { return@LaunchedEffect }
                val linkFloor = t.floorId
                val resolvedFloor = if (linkFloor != null) { DeepLinks.resolveFloorId(data.floors, linkFloor) } else { data.floorId }
                if (t.floorId != null && resolvedFloor == null) { setPendingDeepLink(null); appScope.launch { snackbar.showSnackbar("Floor “${t.floorId}” is no longer open.") }; return@LaunchedEffect }
                val cardFloor = resolvedFloor ?: return@LaunchedEffect
                setPendingDeepLink(null)
                requestedTab = MainTab.Board
                if (data.floorId != cardFloor) graph.connection.goFloor(cardFloor)
                nav.home()
                nav.push(BoardCardKey(floor = cardFloor, card = t.cardId))
            }
        }
    }
    LaunchedEffect(Unit) { graph.connection.toasts.collect { t -> snackbar.currentSnackbarData?.takeIf { it.visuals.actionLabel == null }?.dismiss(); launch { snackbar.showSnackbar(t.text, withDismissAction = t.level != "info") } } }
    LaunchedEffect(Unit) {
        graph.connection.pinged.collect { p -> val name = graph.connection.data.value.deskWorker(p.worker)?.name?.ifBlank { null } ?: "The worker"; launch { snackbar.showSnackbar(if (p.ok) WhiteboardPing.outcome(name, p.how) else p.error ?: "Couldn't ping $name", withDismissAction = !p.ok) } }
    }
    var banner by remember { mutableStateOf<Banner?>(null) }
    LaunchedEffect(Unit) { graph.alerts.banners.collect { banner = it; launch { delay(6_000); if (banner == it) banner = null } } }
    val systemHaptics = LocalHapticFeedback.current
    val haptics = remember(snapshot.settings.haptics, systemHaptics) {
        if (snapshot.settings.haptics) systemHaptics else object : HapticFeedback { override fun performHapticFeedback(hapticFeedbackType: HapticFeedbackType) = Unit }
    }
    CompositionLocalProvider(LocalGraph provides graph, LocalSnackbar provides snackbar, LocalSnackbarLift provides snackbarLift, LocalHapticFeedback provides haptics, LocalOpenUpdates provides { showUpdate = true }) {
        Box(Modifier.fillMaxSize().background(Palette.Bg)) {
            Palette.artwork?.let { ArtworkBackdrop(it) }
            // A folded call keeps its pill's height free at the top, so it never covers a screen's header.
            val call by graph.voice.state.collectAsStateWithLifecycle()
            var dockHeight by remember { mutableIntStateOf(0) }
            val density = androidx.compose.ui.platform.LocalDensity.current
            val reserve by androidx.compose.animation.core.animateDpAsState(if (call.active && !call.expanded) with(density) { dockHeight.toDp() } else 0.dp, tween(240), label = "call reserve")
            val callTop = WindowInsets.statusBars.union(WindowInsets.displayCutout).only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal)
            NavDisplay(
                modifier = if (reserve > 0.dp) Modifier.windowInsetsPadding(callTop.only(WindowInsetsSides.Top)).padding(top = reserve) else Modifier,
                backStack = stack,
                onBack = { nav.pop() },
                transitionSpec = { forward() },
                popTransitionSpec = { backward() },
                predictivePopTransitionSpec = { backward() },
                entryProvider = entryProvider {
                    entry<WelcomeKey> { WelcomeScreen(onScan = { nav.push(ScanKey) }, onLink = { invite -> nav.push(PairKey(invite)) }, pendingDeepLink = pendingDeepLink) }
                    entry<ScanKey> { ScanScreen(onBack = { nav.pop() }, onInvite = { invite -> nav.push(PairKey(invite)) }) }
                    entry<PairKey> { key -> PairScreen(invite = key.invite, onDone = { nav.reset(HomeKey) }, onRescan = { nav.pop(); if (nav.top != ScanKey) nav.push(ScanKey) }, onCancel = { nav.pop() }) }
                    entry<HomeKey> { MainTabs(onOpenWorker = { id, draft -> nav.push(WorkerKey(id, draft)) }, onOpenCard = { floor, card -> nav.push(BoardCardKey(floor, card)) }, onScan = { nav.push(ScanKey) }, requestedTab = requestedTab, onTabShown = { requestedTab = null }) }
                    entry<WorkerKey> { key -> WorkerScreen(workerId = key.id, onBack = { nav.pop() }, draft = key.draft, onOpenWorker = { nav.push(WorkerKey(it)) }, floorHint = key.floorHint, initialView = key.view, openQuestion = key.openQuestion, questionId = key.questionId, launchId = key.launchId) }
                    entry<BoardCardKey> { key -> BoardCardScreen(floorId = key.floor, cardId = key.card, onBack = { nav.pop() }, onNavigateCard = { nextId -> nav.replaceTop(BoardCardKey(key.floor, nextId)) }) }
                    entry<OfficesKey> { OfficesScreen(onBack = { nav.pop() }, onPairNew = { nav.push(ScanKey) }, onSwitched = { nav.home() }) }
                },
            )
            // A heads-up stacks above the call's dock instead of covering it; the column takes the status bar once.
            Column(Modifier.align(Alignment.TopCenter).windowInsetsPadding(callTop), horizontalAlignment = Alignment.CenterHorizontally) {
                AlertBanner(banner = banner, onOpen = { b -> banner = null; if ((nav.top as? WorkerKey)?.id != b.workerId) nav.push(WorkerKey(b.workerId)) }, onDismiss = { banner = null })
                ai.factory.droidoffice.ui.voice.CallDock(
                    onOpenOrchestrator = { if ((nav.top as? WorkerKey)?.id != ORCHESTRATOR_ID) nav.push(WorkerKey(ORCHESTRATOR_ID)) },
                    // Answer it goes straight to the answer sheet, like a question notification.
                    onAnswerOrchestrator = {
                        val key = WorkerKey(ORCHESTRATOR_ID, openQuestion = true, launchId = ++deepLaunchId)
                        if ((nav.top as? WorkerKey)?.id == ORCHESTRATOR_ID) nav.replaceTop(key) else nav.push(key)
                    },
                    modifier = Modifier.onSizeChanged { dockHeight = it.height })
            }
            SnackbarHost(snackbar, Modifier.align(Alignment.BottomCenter).windowInsetsPadding(WindowInsets.navigationBars.union(WindowInsets.ime)).padding(bottom = snackbarLift.value ?: 84.dp)) { data ->
                if (data.visuals.actionLabel == "Update") UpdateSnackbar(data) else Snackbar(data, shape = RoundedCornerShape(10.dp), containerColor = Palette.SurfaceHover, contentColor = Palette.Text, actionColor = Palette.Accent, dismissActionContentColor = Palette.TextSecondary, modifier = Modifier.widthIn(max = 560.dp).tagged(Tags.App.SNACKBAR))
            }
            if (showUpdate) UpdateDialog(onDismiss = { showUpdate = false })
        }
    }
}
private fun forward(): ContentTransform = (slideInHorizontally(tween(320)) { it / 6 } + fadeIn(tween(220))) togetherWith (slideOutHorizontally(tween(320)) { -it / 12 } + fadeOut(tween(180)))
private fun backward(): ContentTransform = (slideInHorizontally(tween(300)) { -it / 12 } + fadeIn(tween(220))) togetherWith (slideOutHorizontally(tween(300)) { it / 6 } + fadeOut(tween(180)))
@Composable private fun AlertBanner(banner: Banner?, onOpen: (Banner) -> Unit, onDismiss: () -> Unit, modifier: Modifier = Modifier) {
    val haptics = LocalHapticFeedback.current
    LaunchedEffect(banner) { if (banner != null) haptics.performHapticFeedback(HapticFeedbackType.Reject) }
    var last by remember { mutableStateOf(banner) }
    if (banner != null) last = banner
    AnimatedVisibility(visible = banner != null, modifier = modifier.windowInsetsPadding(WindowInsets.statusBars).padding(12.dp), enter = slideInVertically { -it } + fadeIn() + scaleIn(initialScale = 0.96f), exit = slideOutVertically { -it } + fadeOut() + scaleOut(targetScale = 0.96f)) {
        val b = last ?: return@AnimatedVisibility
        val color = if (b.needsInput) Palette.Danger else Palette.Success
        Row(
            Modifier.widthIn(max = 560.dp).fillMaxWidth().background(Palette.SurfaceHover, RoundedCornerShape(14.dp)).background(color.copy(alpha = 0.08f), RoundedCornerShape(14.dp)).clickable(onClickLabel = "Open ${b.name}") { onOpen(b) }.tagged(Tags.App.BANNER).padding(horizontal = 12.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            WorkerDot(parseColor(b.color), if (b.needsInput) WorkerStatus.NeedsInput else WorkerStatus.Done, size = 10.dp)
            Column(Modifier.weight(1f)) { Text(if (b.needsInput) "${b.name} needs you" else "${b.name} is done", style = MaterialTheme.typography.titleSmall); b.detail?.let { Text(it, style = MaterialTheme.typography.bodySmall, maxLines = 2, overflow = TextOverflow.Ellipsis) } }
            Text("OPEN", style = LocalOfficeType.current.eyebrow.copy(color = Palette.Accent))
            Icon(Icons.Default.Close, "Dismiss", Modifier.size(18.dp).clickable { onDismiss() }.tagged(Tags.App.BANNER_DISMISS), tint = Palette.TextSecondary)
        }
    }
}
