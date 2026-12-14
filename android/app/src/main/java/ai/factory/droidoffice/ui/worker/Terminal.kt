package ai.factory.droidoffice.ui.worker
import ai.factory.droidoffice.core.*
import ai.factory.droidoffice.session.Phase
import ai.factory.droidoffice.ui.LocalGraph
import ai.factory.droidoffice.ui.components.*
import ai.factory.droidoffice.ui.theme.Palette
import androidx.compose.animation.*
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
private val TermBg = Color(TermPalette.BACKGROUND)
internal abstract class TerminalPage(private val onMessage: (TerminalPage, PageMsg) -> Unit, private val onGone: (TerminalPage) -> Unit) {
    private var ready = false
    protected var ended = false
        private set
    private var hasSnapshot = false
    var clipboardWritable: () -> Boolean = { false }
    val listener: (TermEvent) -> Unit = { event -> if (event is TermEvent.Snapshot) hasSnapshot = true; send(TermPage.event(event, hasSnapshot && clipboardWritable())) }
    protected fun receive(msg: PageMsg) { if (ended) return; if (msg == PageMsg.Ready) { if (ready) return; ready = true }; onMessage(this, msg) }
    protected fun rendererGone() { if (ended) return; ended = true; onGone(this) }
    fun send(script: String) { if (ready && !ended) evaluate(script) }
    fun writeClipboard(text: String) { if (ready && !ended && clipboardWritable()) copyIfAttached(text) }
    fun destroy() {
        ended = true
        clipboardWritable = { false }
        typeDirectly(false)
        disposeView()
    }
    protected abstract fun evaluate(script: String)
    protected abstract fun copyIfAttached(text: String)
    protected abstract fun disposeView()
    abstract fun typeDirectly(enabled: Boolean)
    abstract fun setCsiEnter(enabled: Boolean)
    @Composable abstract fun Surface(modifier: Modifier, unframed: Boolean, drawn: Boolean)
}
@Composable internal fun Terminal(workerId: String, screen: ScreenState?, view: TermView, live: Boolean, modifier: Modifier = Modifier, navigation: TerminalNavigation, onFit: (PageMsg.Fit) -> Unit = {}, directInput: Boolean = false, csiEnter: Boolean = false, onKittyFlags: (Int) -> Unit = {}) {
    val connection = LocalGraph.current.connection
    val data by connection.data.collectAsStateWithLifecycle()
    val fontScale = LocalDensity.current.fontScale
    var generation by remember(workerId) { mutableIntStateOf(0) }
    var drawn by remember(workerId, generation) { mutableStateOf(false) }
    var unavailable by remember(workerId, generation) { mutableStateOf(false) }
    var atBottom by remember(workerId, generation) { mutableStateOf(true) }
    var viewingImage by remember(workerId) { mutableStateOf<PageMsg.Image?>(null) }
    val latestView by rememberUpdatedState(view)
    val latestLive by rememberUpdatedState(live)
    val latestFit by rememberUpdatedState(onFit)
    val latestScale by rememberUpdatedState(fontScale)
    val art = Palette.artwork
    val unframed = themedPhoneWorker
    val colors = remember(art, unframed) { val ink = art?.terminal; val ground = ink?.background?.let { if (unframed) "${it}00" else it }; TermPage.colors(ink?.foreground, ink?.cursor, ground, ink?.selection) }
    val latestColors by rememberUpdatedState(colors)
    val latestKittyFlags by rememberUpdatedState(onKittyFlags)
    val workerName = if (workerId == ORCHESTRATOR_ID) { data.mission?.orchestrator?.agent?.worker?.name ?: "Orchestrator" } else { data.deskWorker(workerId)?.name }
    val page = key(workerId, generation) {
        rememberTerminalPage(
            onMessage = { p, msg -> when (msg) {
                    PageMsg.Ready -> {
                        navigation.setRenderer(p)
                        p.send(latestColors)
                        p.send(TermPage.config(latestScale, latestView))
                        val feed = connection.feed(workerId)
                        p.clipboardWritable = { latestLive && feed != null && connection.feed(workerId) === feed && connection.link.value.phase == Phase.Connected && connection.data.value.synced }
                        if (feed == null || !feed.listen(p.listener)) connection.resnapshot(workerId)
                    }
                    PageMsg.Drawn -> { unavailable = false; drawn = true; navigation.onDrawn() }
                    is PageMsg.Matches -> if (navigation.page === p) navigation.accept(msg)
                    is PageMsg.SearchClosed -> if (navigation.page === p) navigation.closed(msg.request)
                    is PageMsg.ClipboardWrite -> if (!unavailable) p.writeClipboard(msg.text)
                    is PageMsg.Prompts -> navigation.prompts = msg.available
                    PageMsg.Unavailable -> unavailable = true
                    is PageMsg.Bottom -> atBottom = msg.at
                    is PageMsg.Fit -> latestFit(msg)
                    is PageMsg.Kitty -> latestKittyFlags(msg.flags)
                    is PageMsg.Image -> viewingImage = msg
                    is PageMsg.Input -> if (TermPage.acceptsInput(latestLive, drawn, unavailable)) connection.send(ClientMsg.termInput(workerId, msg.data))
                }
            },
            onGone = { p -> navigation.detach(p); generation++ },
        )
    }
    DisposableEffect(page) { onDispose { navigation.detach(page); connection.feed(workerId)?.unlisten(page.listener); page.destroy() } }
    LaunchedEffect(page, view) { page.send(TermPage.view(view)) }
    LaunchedEffect(page, colors) { page.send(colors) }
    LaunchedEffect(page, fontScale) { page.send(TermPage.config(fontScale, view)) }
    val typing = directInput && TermPage.acceptsInput(live, drawn, unavailable)
    LaunchedEffect(page, typing) { page.typeDirectly(typing) }
    LaunchedEffect(page, csiEnter) { page.setCsiEnter(csiEnter) }
    Box(modifier.then(if (unframed) Modifier else Modifier.border(1.dp, Palette.Border, RoundedCornerShape(12.dp)).clip(RoundedCornerShape(12.dp)).background(TermBg)).tagged(Tags.Worker.TERMINAL).semantics { contentDescription = "Terminal: " + (screen?.lastLine() ?: "nothing on it yet"); if (screen != null) text = AnnotatedString(screen.text()) }) {
        key(page) { page.Surface(Modifier.fillMaxSize(), unframed, drawn) }
        if (unavailable) { Text(TERMINAL_UNAVAILABLE, Modifier.align(Alignment.Center).padding(16.dp)) } else if (!drawn) { Column(Modifier.align(Alignment.Center), horizontalAlignment = Alignment.CenterHorizontally) { Spinner(Modifier.size(22.dp)); Spacer(Modifier.height(10.dp)); Text("Opening the terminal…", style = MaterialTheme.typography.bodySmall) } }
        AnimatedVisibility(drawn && !atBottom, Modifier.align(Alignment.BottomCenter).padding(bottom = 10.dp), enter = fadeIn(), exit = fadeOut()) {
            Row(Modifier.clip(RoundedCornerShape(50)).background(Palette.SurfaceHigh).clickable { page.send(TermPage.scrollToBottom()) }.tagged(Tags.Worker.LATEST).then(if (unframed) Modifier.heightIn(min = 48.dp) else Modifier).padding(horizontal = 12.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) { Icon(Icons.Default.KeyboardArrowDown, null, Modifier.size(16.dp), tint = Palette.Text); Spacer(Modifier.width(4.dp)); Text("Latest", style = MaterialTheme.typography.labelMedium) }
        }
    }
    viewingImage?.let { image -> KittyPictureViewer(image, about = workerName) { viewingImage = null } }
}
