package ai.factory.droidoffice.ui
import ai.factory.droidoffice.core.*
import ai.factory.droidoffice.ui.board.WhiteboardScreen
import ai.factory.droidoffice.ui.components.tagged
import ai.factory.droidoffice.ui.home.*
import ai.factory.droidoffice.ui.offices.OfficesScreen
import ai.factory.droidoffice.ui.theme.*
import ai.factory.droidoffice.ui.workers.WorkersScreen
import androidx.compose.animation.Crossfade
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
enum class MainTab(val label: String, val icon: ImageVector, val tag: String) {
    Workers("Workers", OfficeIcons.Workers, Tags.Tab.WORKERS),
    Office("Office", OfficeIcons.Building, Tags.Tab.OFFICE),
    Board("Board", OfficeIcons.Whiteboard, Tags.Tab.BOARD),
    Me("Me", OfficeIcons.Agent, Tags.Tab.ME),
}
@Composable fun MainTabs(onOpenWorker: (id: String, draft: String?) -> Unit, onOpenCard: (floor: String, card: String) -> Unit, onScan: () -> Unit, requestedTab: MainTab? = null, onTabShown: (() -> Unit)? = null) {
    val graph = LocalGraph.current
    val store by graph.store.snapshot.collectAsStateWithLifecycle()
    val officeId = store.active?.id
    val data by graph.connection.data.collectAsStateWithLifecycle()
    val waiting = data.totalWaitingCount
    val boards by graph.connection.boards.collectAsStateWithLifecycle()
    val changed = data.floorId?.let { boards[it]?.board?.changedCards() } ?: 0
    val badge = { t: MainTab -> if (t == MainTab.Workers) waiting else if (t == MainTab.Board) changed else 0 }
    var tab by rememberSaveable { mutableStateOf<MainTab?>(null) }
    var hiring by rememberSaveable { mutableStateOf(false) }
    var workersSelected by rememberSaveable(officeId) { mutableStateOf<String?>(null) }
    var officeSelected by rememberSaveable(officeId, data.floorId) { mutableStateOf<String?>(null) }
    val snackbar = LocalSnackbar.current
    LaunchedEffect(requestedTab) { if (requestedTab != null) { tab = requestedTab; if (requestedTab == MainTab.Office) officeSelected = null; onTabShown?.invoke() } }
    LaunchedEffect(data.synced) { if (tab == null && requestedTab == null && data.synced) tab = if (waiting > 0) MainTab.Workers else MainTab.Office }
    val shown = requestedTab ?: tab ?: MainTab.Office
    BoxWithConstraints(Modifier.fillMaxSize().background(Palette.Screen)) {
        val wide = maxWidth >= 840.dp
        val content: @Composable (Modifier) -> Unit = { m -> BoxWithConstraints(m) {
                val split = maxWidth >= 840.dp
                val open by rememberUpdatedState<(String) -> Unit> { id -> when {
                        split && shown == MainTab.Workers -> workersSelected = id
                        split && shown == MainTab.Office -> officeSelected = id
                        else -> onOpenWorker(id, null)
                    }
                }
                LaunchedEffect(graph.connection, officeId) { graph.connection.hired.collectHires(onShell = { open(it.id) }, onDroid = { w -> val result = snackbar.showSnackbar("${w.name} is at ${deskLabel(w.deskId)}", actionLabel = "Open", withDismissAction = true); if (result == SnackbarResult.ActionPerformed) open(w.id) }) }
                Crossfade(shown, animationSpec = tween(160), label = "tab") { t -> when (t) {
                        MainTab.Workers -> WorkersScreen(onOpenWorker = open, onOpenRawTty = { id -> onOpenWorker(id, "") }, selected = workersSelected, onCloseWorker = { workersSelected = null }, onHire = { hiring = true }, onScan = onScan)
                        MainTab.Office -> HomeScreen(onOpenWorker = open, selected = officeSelected, onCloseWorker = { officeSelected = null }, onOffices = { tab = MainTab.Me }, onScan = onScan)
                        MainTab.Board -> WhiteboardScreen(onOpenCard = onOpenCard)
                        MainTab.Me -> OfficesScreen(onBack = { tab = MainTab.Office }, onPairNew = onScan, onSwitched = { tab = MainTab.Office }, embedded = true)
                    }
                }
            }
        }
        if (wide) {
            Row(Modifier.fillMaxSize()) {
                NavigationRail(containerColor = Palette.Surface, modifier = Modifier.fillMaxHeight().tagged(Tags.Tab.BAR)) {
                    MainTab.entries.forEach { t -> NavigationRailItem(
                            selected = t == shown,
                            onClick = { tab = t; onTabShown?.invoke() },
                            icon = { TabIcon(t, badge(t)) },
                            label = { Text(t.label, style = MaterialTheme.typography.labelMedium) },
                            colors = NavigationRailItemDefaults.colors(selectedIconColor = Palette.Accent, selectedTextColor = Palette.Accent, indicatorColor = Palette.AccentMuted, unselectedIconColor = Palette.TextSecondary, unselectedTextColor = Palette.TextSecondary),
                            modifier = Modifier.tagged(t.tag),
                        )
                    }
                }
                Box(Modifier.width(1.dp).fillMaxHeight().background(Palette.Border))
                content(Modifier.weight(1f).fillMaxHeight())
            }
        } else {
            val typing = WindowInsets.ime.getBottom(LocalDensity.current) > 0
            Column(Modifier.fillMaxSize()) {
                content(Modifier.weight(1f).fillMaxWidth().then(if (typing) Modifier else Modifier.consumeWindowInsets(WindowInsets.navigationBars)))
                if (!typing) Box(Modifier.fillMaxWidth().height(1.dp).background(Palette.Border))
                if (!typing) NavigationBar(containerColor = Palette.Surface, tonalElevation = 0.dp, modifier = Modifier.tagged(Tags.Tab.BAR)) {
                    MainTab.entries.forEach { t -> NavigationBarItem(
                            selected = t == shown,
                            onClick = { tab = t; onTabShown?.invoke() },
                            icon = { TabIcon(t, badge(t)) },
                            label = { Text(t.label, style = MaterialTheme.typography.labelMedium) },
                            colors = NavigationBarItemDefaults.colors(selectedIconColor = Palette.Accent, selectedTextColor = Palette.Accent, indicatorColor = Palette.AccentMuted, unselectedIconColor = Palette.TextSecondary, unselectedTextColor = Palette.TextSecondary),
                            modifier = Modifier.tagged(t.tag),
                        )
                    }
                }
            }
        }
    }
    if (hiring) HireSheet(onDismiss = { hiring = false })
}
@Composable private fun TabIcon(t: MainTab, badge: Int) {
    val what = if (t == MainTab.Board) "changed" else "waiting"
    BadgedBox(badge = { if (badge > 0) Badge(containerColor = Palette.Danger, contentColor = Palette.Text, modifier = Modifier.semantics { contentDescription = "$badge $what" }) { Text("$badge", style = LocalOfficeType.current.eyebrow.copy(color = Palette.Text)) } }) { Icon(t.icon, t.label) }
}
