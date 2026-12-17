package ai.factory.droidoffice.ui.mission
import ai.factory.droidoffice.core.*
import ai.factory.droidoffice.net.ModelCatalogue
import ai.factory.droidoffice.session.*
import ai.factory.droidoffice.ui.*
import ai.factory.droidoffice.ui.components.*
import ai.factory.droidoffice.ui.home.ModelPicker
import ai.factory.droidoffice.ui.theme.*
import ai.factory.droidoffice.ui.worker.*
import androidx.compose.animation.core.*
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.*
import androidx.compose.ui.graphics.*
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.style.*
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.first
internal val IdleOrchestrator = WorkerInfo(id = ORCHESTRATOR_ID, name = ORCHESTRATOR_NAME, color = ORCHESTRATOR_COLOR, status = "idle")
internal suspend fun follow(connection: OfficeConnection, member: MissionTeamMember, open: (String) -> Unit): Boolean {
    if (MissionControl.onAnotherFloor(member, connection.data.value.floorId)) { if (!connection.goFloor(member.floor)) return false; withTimeoutOrNull(8_000) { connection.data.first { MissionControl.arrived(member, it.floorId, it.workers.keys) } } ?: return false } else if (member.id !in connection.data.value.workers) return false
    open(member.id)
    return true
}
@Composable internal fun rememberFollow(onOpen: ((String) -> Unit)?): ((MissionTeamMember) -> Unit)? {
    val connection = LocalGraph.current.connection
    val snackbar = LocalSnackbar.current
    val scope = rememberCoroutineScope()
    var pending by remember { mutableStateOf<Job?>(null) }
    val open = onOpen ?: return null
    return { member -> pending?.cancel(); pending = scope.launch { if (!follow(connection, member, open)) snackbar.showSnackbar("Couldn't reach ${member.name} on ${member.floorName.ifBlank { member.floor }}. Try again.") } }
}
@Composable internal fun TeamStrip(team: List<MissionTeamMember>, onOpen: (MissionTeamMember) -> Unit, modifier: Modifier = Modifier, tag: String = Tags.Orchestrator.TEAM) {
    if (team.isEmpty()) return
    Row(modifier.fillMaxWidth().tagged(tag).horizontalScroll(rememberScrollState()).padding(horizontal = 12.dp, vertical = 4.dp), horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) { Eyebrow("Team", Modifier.padding(end = 2.dp)); MissionControl.arrangeTeam(team).forEach { m -> key(m.id) { MemberChip(m) { onOpen(m) } } } }
}
@Composable internal fun MemberChip(m: MissionTeamMember, onClick: () -> Unit) {
    val shape = RoundedCornerShape(4.dp)
    val look = statusLook(m.state)
    Row(
        Modifier.clip(shape).background(Palette.Surface).border(1.dp, if (look.loud) Palette.Danger.copy(alpha = 0.5f) else Palette.Border, shape).clickable(onClickLabel = "Open ${m.name} on ${m.floorName.ifBlank { m.floor }}", onClick = onClick)
            .tagged(Tags.Orchestrator.member(m.id)).padding(start = 2.dp, end = 10.dp, top = 2.dp, bottom = 2.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        WorkerDot(look.color, m.state, 7.dp)
        Text(m.name.ifBlank { m.id }, style = MaterialTheme.typography.labelMedium, maxLines = 1)
        Text(" · ${m.floorName.ifBlank { m.floor }}", style = LocalOfficeType.current.eyebrow.copy(color = Palette.TextTertiary), maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.widthIn(max = 140.dp))
    }
}
@Composable internal fun OrchestratorBlocked(reason: String) {
    Row(Modifier.fillMaxWidth().padding(start = 10.dp, end = 10.dp, bottom = 10.dp).panel(RoundedCornerShape(4.dp), Palette.Warning.copy(alpha = 0.06f), Palette.Warning.copy(alpha = 0.35f)).semantics { liveRegion = LiveRegionMode.Polite }.tagged(Tags.Orchestrator.BLOCKED).padding(horizontal = 14.dp, vertical = 12.dp), verticalAlignment = Alignment.Top) {
        Box(Modifier.padding(top = 6.dp).size(7.dp).background(Palette.Warning, RoundedCornerShape(1.dp)))
        Spacer(Modifier.width(10.dp))
        Column { Text("The Orchestrator can't start", style = MaterialTheme.typography.titleSmall); Text(reason, style = MaterialTheme.typography.bodySmall, color = Palette.TextSecondary) }
    }
}
@Composable private fun IdleHeader(embedded: Boolean, onBack: () -> Unit, sub: String, animated: Boolean, onMenu: (() -> Unit)?, call: Boolean, connected: Boolean) {
    Row(Modifier.fillMaxWidth().padding(start = 4.dp, end = 4.dp, top = 6.dp, bottom = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        IconButton(onClick = onBack, modifier = Modifier.tagged(Tags.Worker.BACK)) { Icon(if (embedded) Icons.Default.Close else Icons.AutoMirrored.Filled.ArrowBack, "Back") }
        OrchestratorTile(OrchestratorTint, small = true, animated = animated)
        Column(Modifier.weight(1f).padding(start = 10.dp)) {
            Text(ORCHESTRATOR_NAME, style = MaterialTheme.typography.titleLarge, maxLines = 1, modifier = Modifier.tagged(Tags.Worker.NAME))
            Text(sub, style = LocalOfficeType.current.monoBody.copy(color = Palette.TextSecondary, fontSize = MaterialTheme.typography.bodySmall.fontSize), maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.tagged(Tags.Worker.META))
        }
        if (call && !LocalGraph.current.voice.state.collectAsStateWithLifecycle().value.active) ai.factory.droidoffice.ui.voice.CallIconButton(Tags.Orchestrator.CALL, enabled = connected, small = true)
        if (onMenu != null) IconButton(onClick = onMenu, modifier = Modifier.tagged(Tags.Orchestrator.MENU)) { Icon(Icons.Default.MoreVert, "Orchestrator settings", tint = Palette.TextSecondary) }
    }
}
@Composable internal fun OrchestratorIdle(state: OrchestratorState?, synced: Boolean, embedded: Boolean, onBack: () -> Unit, onOpenWorker: ((String) -> Unit)? = null) {
    val graph = LocalGraph.current
    val connection = graph.connection
    val link by connection.link.collectAsStateWithLifecycle()
    val snackbar = LocalSnackbar.current
    val scope = rememberCoroutineScope()
    var menu by remember { mutableStateOf(false) }
    var fill by remember { mutableStateOf<String?>(null) }
    val connected = link.phase == Phase.Connected
    val on = state?.settings?.on == true
    val blocked = MissionControl.orchestratorBlocked(state)
    val team = MissionControl.team(state)
    val follow = rememberFollow(onOpenWorker)
    Column(Modifier.fillMaxSize().tagged(Tags.Screen.WORKER).background(Palette.Screen).windowInsetsPadding(paneInsets(embedded)).windowInsetsPadding(WindowInsets.ime.union(WindowInsets.navigationBars).only(WindowInsetsSides.Bottom))) {
        IdleHeader(embedded, onBack, if (state == null) "Mission Control" else if (!on) "Mission Control · off" else if (blocked != null) "Mission Control · blocked" else "Mission Control · ready", animated = on && blocked == null, onMenu = if (state == null) null else ({ menu = true }), call = on && blocked == null, connected = connected)
        Box(Modifier.fillMaxWidth().height(1.dp).background(Palette.Border))
        if (team.isNotEmpty()) { TeamStrip(team, onOpen = { follow?.invoke(it) }); Box(Modifier.fillMaxWidth().height(1.dp).background(Palette.Border)) }
        Column(Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 24.dp, vertical = 28.dp), horizontalAlignment = Alignment.CenterHorizontally) {
            when {
                state == null && !synced -> Spinner(Modifier.padding(top = 60.dp).size(24.dp))
                state == null -> Text("This office has no Orchestrator yet. Update Droid Office on the Mac to get Mission Control.", style = MaterialTheme.typography.bodyMedium, color = Palette.TextSecondary, textAlign = TextAlign.Center, modifier = Modifier.padding(top = 60.dp).widthIn(max = 380.dp).tagged(Tags.Orchestrator.OFF))
                !on -> Column(Modifier.widthIn(max = 420.dp).tagged(Tags.Orchestrator.OFF), horizontalAlignment = Alignment.CenterHorizontally) {
                    Spacer(Modifier.height(36.dp))
                    OrchestratorTile(Palette.TextSecondary, animated = false)
                    Spacer(Modifier.height(14.dp))
                    Text("The Orchestrator is off", style = MaterialTheme.typography.headlineSmall)
                    Spacer(Modifier.height(6.dp))
                    Text("It's hidden in the office and on this phone, and its session is stopped. Workers it hired keep working, reporting to nobody until it's back.", style = MaterialTheme.typography.bodyMedium, color = Palette.TextSecondary, textAlign = TextAlign.Center)
                    Spacer(Modifier.height(20.dp))
                    PrimaryButton("Turn it on", { if (!connection.send(ClientMsg.orchestratorSet(state.settings.copy(on = true)))) scope.launch { snackbar.showSnackbar("Couldn't reach the office. Nothing changed.") } }, Modifier.tagged(Tags.Orchestrator.TURN_ON), enabled = connected, icon = OfficeIcons.Bolt)
                } else -> Intro(enabled = connected && blocked == null, onExample = { fill = it })
            }
        }
        if (on) {
            if (blocked != null) OrchestratorBlocked(blocked)
            else Composer(IdleOrchestrator, connected = connected, thread = true, onArtwork = themedPhoneWorker, fill = fill, onFilled = { fill = null })
        }
    }
    if (menu && state != null) OrchestratorSheet(state, onDismiss = { menu = false })
}
@Composable private fun Intro(enabled: Boolean, onExample: (String) -> Unit) {
    Column(Modifier.widthIn(max = 520.dp).fillMaxWidth().tagged(Tags.Orchestrator.INTRO)) {
        Column(Modifier.fillMaxWidth().panel(RoundedCornerShape(3.dp), Palette.Surface, Palette.BorderStrong)) {
            Row(Modifier.fillMaxWidth().background(Palette.SurfaceRaised).padding(horizontal = 12.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                Text("01", style = LocalOfficeType.current.eyebrow.copy(color = Palette.Accent))
                Spacer(Modifier.width(6.dp))
                Eyebrow("Mission Control", Modifier.weight(1f))
                Box(Modifier.size(5.dp).background(if (enabled) Palette.Accent else Palette.Warning, RoundedCornerShape(1.dp)))
                Spacer(Modifier.width(6.dp))
                Eyebrow("Building-wide agent")
            }
            HorizontalDivider(color = Palette.Border)
            Row(Modifier.fillMaxWidth().background(Palette.Bg).padding(horizontal = 16.dp, vertical = 14.dp), verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.size(48.dp).panel(RoundedCornerShape(3.dp), Palette.Surface, if (enabled) OrchestratorTint.copy(alpha = 0.5f) else Palette.BorderStrong), contentAlignment = Alignment.Center) { OrchestratorMark(if (enabled) OrchestratorTint else Palette.Warning, Modifier.size(28.dp), animated = enabled) }
                OrchestratorBus(enabled = enabled, modifier = Modifier.weight(1f).height(44.dp))
            }
        }
        Spacer(Modifier.height(14.dp))
        Text("Point it at the building.", style = MaterialTheme.typography.headlineSmall)
        Spacer(Modifier.height(6.dp))
        Text(MissionControl.PITCH, style = MaterialTheme.typography.bodyMedium, color = Palette.TextSecondary)
        Spacer(Modifier.height(18.dp))
        Row(verticalAlignment = Alignment.CenterVertically) { Text("02", style = LocalOfficeType.current.eyebrow.copy(color = Palette.Accent)); Spacer(Modifier.width(6.dp)); Eyebrow("Suggested dispatches") }
        Spacer(Modifier.height(8.dp))
        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            MissionControl.examples.forEachIndexed { i, (tag, prompt) -> Column(Modifier.fillMaxWidth().panel(RoundedCornerShape(3.dp), Palette.Surface, Palette.BorderStrong).clickable(enabled = enabled, onClickLabel = "Use this prompt") { onExample(prompt) }.tagged(Tags.Orchestrator.example(i + 1)).padding(horizontal = 12.dp, vertical = 10.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                        Text("0${i + 1}", style = LocalOfficeType.current.eyebrow.copy(color = Palette.Accent))
                        Spacer(Modifier.width(6.dp))
                        Eyebrow(tag, Modifier.weight(1f), color = Palette.TextSecondary)
                        Text("→", style = LocalOfficeType.current.monoBody.copy(color = if (enabled) Palette.TextTertiary else Palette.TextTertiary.copy(alpha = 0.5f)))
                    }
                    Text(prompt, style = MaterialTheme.typography.bodyMedium, color = if (enabled) Palette.Text else Palette.TextSecondary)
                }
            }
        }
        Spacer(Modifier.height(12.dp))
        Text("Wakes only on your prompt or when its own crew reports back.", style = MaterialTheme.typography.bodySmall, color = Palette.TextSecondary)
    }
}
@Composable private fun OrchestratorBus(enabled: Boolean, modifier: Modifier = Modifier) {
    val phase = if (enabled) { rememberInfiniteTransition(label = "bus").animateFloat(0f, 1f, infiniteRepeatable(tween(2700, easing = LinearEasing), RepeatMode.Restart), label = "packet") } else null
    val rails = remember { Path() }
    val railColor = Palette.BorderStrong
    val accentColor = if (enabled) Palette.Accent else Palette.Warning
    val padFill = Palette.SurfaceRaised
    Canvas(modifier) {
        val midY = size.height / 2f
        val topY = 7f / 44f * size.height
        val botY = 37f / 44f * size.height
        val stroke = Stroke(1.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round)
        val pad = 5.dp.toPx()
        val padX = size.width - pad
        val busSpan = (size.width - 12.dp.toPx()).coerceAtLeast(80.dp.toPx()).coerceAtMost(165.dp.toPx())
        val jx = (padX - busSpan).coerceAtLeast(8.dp.toPx())
        val sx = (jx + 24.dp.toPx()).coerceAtMost(padX - 24.dp.toPx())
        val jBox = 4.dp.toPx()
        val jHalf = jBox / 2f
        rails.reset()
        rails.moveTo(0f, midY)
        rails.lineTo(jx - jHalf, midY)
        rails.moveTo(jx + jHalf, midY)
        rails.lineTo(sx, midY)
        rails.lineTo(sx, topY)
        rails.lineTo(padX, topY)
        rails.moveTo(jx + jHalf, midY)
        rails.lineTo(padX, midY)
        rails.moveTo(jx + jHalf, midY)
        rails.lineTo(sx, midY)
        rails.lineTo(sx, botY)
        rails.lineTo(padX, botY)
        drawPath(rails, railColor, style = stroke)
        drawRoundRect(accentColor, Offset(jx - jHalf, midY - jHalf), Size(jBox, jBox), CornerRadius(0.6.dp.toPx()))
        for (ry in floatArrayOf(topY, midY, botY)) { drawRoundRect(padFill, Offset(padX, ry - pad / 2f), Size(pad, pad), CornerRadius(1.dp.toPx())); drawRoundRect(railColor, Offset(padX, ry - pad / 2f), Size(pad, pad), CornerRadius(1.dp.toPx()), style = stroke) }
        if (enabled) {
            val base = phase?.value ?: 0f
            val pktW = 10.dp.toPx()
            val pktH = 2.dp.toPx()
            val pktEnd = padX - 5.dp.toPx() - pktW
            fun drawPacket(startX: Float, railY: Float, offset: Float) {
                val travel = (pktEnd - startX).coerceAtLeast(0f)
                if (travel <= 0f) return
                val t = (base + offset) % 1f
                val alpha = when {
                    t < 0.12f -> t / 0.12f
                    t < 0.68f -> 1f
                    t < 0.80f -> 1f - (t - 0.68f) / 0.12f
                    else -> 0f
                }
                if (alpha <= 0f) return
                val frac = (t / 0.68f).coerceIn(0f, 1f)
                val eased = frac * frac * (3f - 2f * frac)
                val x = startX + travel * eased
                drawRoundRect(accentColor.copy(alpha = alpha), Offset(x, railY - pktH / 2f), Size(pktW, pktH), CornerRadius(0.5.dp.toPx()))
            }
            drawPacket(sx + 6.dp.toPx(), topY, 0f)
            drawPacket(jx + 10.dp.toPx(), midY, 0.33f)
            drawPacket(sx + 6.dp.toPx(), botY, 0.67f)
        }
    }
}
@OptIn(ExperimentalMaterial3Api::class) @Composable
fun OrchestratorSheet(state: OrchestratorState, onDismiss: () -> Unit) {
    val graph = LocalGraph.current
    val connection = graph.connection
    val link by connection.link.collectAsStateWithLifecycle()
    val availability by connection.availability.collectAsStateWithLifecycle()
    val snackbar = LocalSnackbar.current
    val scope = rememberCoroutineScope()
    var catalogue by remember { mutableStateOf<ModelCatalogue?>(null) }
    var loading by remember { mutableStateOf(true) }
    var resetting by remember { mutableStateOf(false) }
    val connected = link.phase == Phase.Connected
    LaunchedEffect(connected) {
        if (!connected || catalogue != null) return@LaunchedEffect
        loading = true
        catalogue = connection.models()
        loading = false
    }
    val s = state.settings
    fun set(next: OrchestratorSettings) { if (!connection.send(ClientMsg.orchestratorSet(next))) scope.launch { snackbar.showSnackbar("Couldn't reach the office. Nothing changed.") } }
    val modelId = OrchestratorPick.model(s.model, state.choice, catalogue?.defaultModel)
    val model = catalogue?.models?.firstOrNull { it.id == modelId }
    val efforts = model?.supportedReasoningEfforts?.mapNotNull(Effort::of).orEmpty()
    val knownEffort = OrchestratorPick.effort(s.effort, state.choice)
    val shownEffort = ModelEffort.shown(knownEffort, model?.supportedReasoningEfforts.orEmpty(), ModelEffort.defaultOf(modelId, model?.defaultReasoningEffort, catalogue?.defaultModel, catalogue?.defaultReasoningEffort))
    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true), containerColor = Palette.SurfaceRaised, contentColor = Palette.Text, shape = RoundedCornerShape(topStart = 16.dp, topEnd = 16.dp), tonalElevation = 0.dp, modifier = Modifier.tagged(Tags.Orchestrator.SHEET)) {
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(start = 20.dp, end = 20.dp, bottom = 20.dp), verticalArrangement = Arrangement.spacedBy(18.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                OrchestratorTile(if (s.on) OrchestratorTint else Palette.TextSecondary, animated = s.on && state.blocked == null)
                Column(Modifier.weight(1f).padding(start = 12.dp)) { Text(ORCHESTRATOR_NAME, style = MaterialTheme.typography.headlineSmall); Text("Plans and directs workers on every floor", style = MaterialTheme.typography.bodySmall) }
            }
            ai.factory.droidoffice.ui.voice.rememberCallToggle()?.let { toggle ->
                val calling by graph.voice.state.collectAsStateWithLifecycle()
                if (calling.active) SecondaryButton("End the call", { toggle(); onDismiss() }, Modifier.fillMaxWidth().tagged(Tags.Orchestrator.SHEET_CALL), icon = OfficeIcons.PhoneOff, color = Palette.Danger)
                else PrimaryButton("Call the Orchestrator", { toggle(); onDismiss() }, Modifier.fillMaxWidth().tagged(Tags.Orchestrator.SHEET_CALL), enabled = connected && s.on && state.blocked == null, icon = OfficeIcons.Phone)
            }
            Row(Modifier.fillMaxWidth().panel(RoundedCornerShape(8.dp), Palette.SurfaceHover).toggleable(s.on, enabled = connected, role = Role.Switch) { set(s.copy(on = it)) }.tagged(Tags.Orchestrator.SWITCH).padding(horizontal = 14.dp, vertical = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) { Text("On", style = MaterialTheme.typography.titleSmall); Text(if (s.on) "Off hides it in the office and here. Its team keeps working, reporting to nobody." else "Off. Its team keeps working, reporting to nobody until it's back.", style = MaterialTheme.typography.bodySmall) }
                Spacer(Modifier.width(10.dp))
                Switch(checked = s.on, onCheckedChange = null, enabled = connected, colors = SwitchDefaults.colors(checkedTrackColor = Palette.Accent, checkedThumbColor = Palette.Bg, uncheckedTrackColor = Palette.SurfaceHigh, uncheckedBorderColor = Palette.BorderStrong))
            }
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Eyebrow("Model", Modifier.weight(1f))
                    if (s.model != null) TextButton(onClick = { set(s.copy(model = null, effort = null)) }, enabled = connected, modifier = Modifier.tagged(Tags.Orchestrator.MODEL_DEFAULT)) { Text("Use the office's default", color = Palette.Accent, style = MaterialTheme.typography.labelMedium) }
                }
                ModelPicker(catalogue, loading && connected, s.model, availability) { m -> set(s.copy(model = m.id, effort = s.effort?.takeIf { e -> m.supportedReasoningEfforts?.contains(e) == true })) }
                if (s.model == null) Text(MissionControl.officeDefaultNote(state.choice, model?.displayName ?: modelId), style = MaterialTheme.typography.bodySmall, color = Palette.TextTertiary, modifier = Modifier.tagged(Tags.Orchestrator.OFFICE_DEFAULT))
                Text(MissionControl.MODEL_CHANGE, style = MaterialTheme.typography.bodySmall, color = Palette.TextTertiary)
            }
            if (efforts.isNotEmpty()) EffortSlider(label = "Reasoning", options = efforts.map { EffortSliderOption(wire = it.wire, label = it.label) }, selectedWire = shownEffort, onSelect = { w -> if (s.effort != w) set(s.copy(effort = w)) }, tagFor = Tags.Orchestrator::effort, pinSelected = true) else if (knownEffort != null) Text(OrchestratorPick.effortNote(knownEffort), style = MaterialTheme.typography.bodySmall, color = Palette.TextSecondary, modifier = Modifier.tagged(Tags.Orchestrator.EFFORT_KNOWN))
            SecondaryButton("Restart", { resetting = true }, Modifier.fillMaxWidth().tagged(Tags.Orchestrator.NEW_CONVERSATION), enabled = connected && s.on && state.agent != null, icon = OfficeIcons.Retry)
        }
    }
    if (resetting) AlertDialog(
        onDismissRequest = { resetting = false },
        containerColor = Palette.SurfaceRaised,
        modifier = Modifier.tagged(Tags.Orchestrator.NEW_DIALOG),
        title = { Text("Restart the Orchestrator?") },
        text = { Text("This ends its Droid session and starts a fresh one with an empty context, so it forgets this conversation. Workers it hired keep working and stay on its team.") },
        confirmButton = {
            TextButton(onClick = { resetting = false; if (connection.send(ClientMsg.orchestratorReset())) onDismiss() else scope.launch { snackbar.showSnackbar("Couldn't reach the office. Nothing changed.") } }, modifier = Modifier.tagged(Tags.Orchestrator.NEW_CONFIRM)) { Text("Restart", color = Palette.Danger) }
        },
        dismissButton = { TextButton(onClick = { resetting = false }, modifier = Modifier.tagged(Tags.Orchestrator.NEW_CANCEL)) { Text("Cancel", color = Palette.TextSecondary) } },
    )
}
