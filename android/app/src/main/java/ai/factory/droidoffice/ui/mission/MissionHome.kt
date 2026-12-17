package ai.factory.droidoffice.ui.mission
import ai.factory.droidoffice.R
import ai.factory.droidoffice.core.*
import ai.factory.droidoffice.net.nameOf
import ai.factory.droidoffice.ui.LocalGraph
import ai.factory.droidoffice.ui.components.*
import ai.factory.droidoffice.ui.theme.*
import androidx.compose.animation.*
import androidx.compose.animation.core.*
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.*
import androidx.compose.ui.draw.*
import androidx.compose.ui.geometry.*
import androidx.compose.ui.graphics.*
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.*
import androidx.lifecycle.compose.collectAsStateWithLifecycle
@Composable fun MissionControlSection(mission: MissionControlState?, now: Long, selected: String?, onOpen: (String) -> Unit, modifier: Modifier = Modifier) {
    if (mission == null || !MissionControl.shown(mission)) return
    var expanded by rememberSaveable { mutableStateOf(true) }
    val rotation by animateFloatAsState(if (expanded) 90f else 0f, label = "Mission Control arrow")
    Column(modifier.fillMaxWidth().tagged(Tags.Mission.SECTION)) {
        Row(Modifier.fillMaxWidth().tagged(Tags.Mission.TOGGLE).semantics { stateDescription = if (expanded) "Expanded" else "Collapsed" }.clickable(onClickLabel = if (expanded) "Collapse Mission Control" else "Expand Mission Control") { expanded = !expanded }.padding(horizontal = 4.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) { Eyebrow("Mission Control", Modifier.weight(1f)); Eyebrow(MissionControl.caption(mission), color = Palette.TextTertiary); Icon(OfficeIcons.Chevron, null, Modifier.padding(start = 8.dp).size(16.dp).rotate(rotation), tint = Palette.TextTertiary) }
        AnimatedVisibility(expanded, enter = expandVertically() + fadeIn(), exit = shrinkVertically() + fadeOut()) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                val o = mission.orchestrator
                val openOrchestrator = { onOpen(ORCHESTRATOR_ID) }
                if (o.settings.on) OrchestratorCard(o.agent, MissionControl.team(o), MissionControl.orchestratorBlocked(o), now, selected == ORCHESTRATOR_ID, openOrchestrator) else OrchestratorOffRow(openOrchestrator)
                if (mission.bots.isNotEmpty()) { Column(Modifier.fillMaxWidth().panel(RoundedCornerShape(12.dp))) { mission.bots.forEachIndexed { i, bot -> key(bot.worker.id) { if (i > 0) HorizontalDivider(color = Palette.Border); BotRow(bot, selected == bot.worker.id) { onOpen(bot.worker.id) } } } } }
                Spacer(Modifier.height(2.dp))
            }
        }
    }
}
@Composable private fun OrchestratorOffRow(onOpen: () -> Unit) {
    Row(Modifier.fillMaxWidth().panel(RoundedCornerShape(12.dp)).clickable(onClickLabel = "Open the Orchestrator", onClick = onOpen).tagged(Tags.Mission.ORCHESTRATOR_OFF).padding(12.dp), verticalAlignment = Alignment.CenterVertically) {
        OrchestratorTile(Palette.TextSecondary, small = true, animated = false)
        Column(Modifier.weight(1f).padding(start = 10.dp)) { Text("Orchestrator is off", style = MaterialTheme.typography.titleSmall); Text("Open it to turn it on", style = MaterialTheme.typography.bodySmall, color = Palette.TextSecondary) }
        Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, null, Modifier.size(18.dp), tint = Palette.TextTertiary)
    }
}
@Composable private fun OrchestratorCard(agent: MissionAgent?, team: List<MissionTeamMember>, blocked: String?, now: Long, selected: Boolean, onOpen: () -> Unit) {
    val catalogue by LocalGraph.current.connection.catalogue.collectAsStateWithLifecycle()
    val link by LocalGraph.current.connection.link.collectAsStateWithLifecycle()
    val connected = link.phase == ai.factory.droidoffice.session.Phase.Connected
    val w = agent?.worker
    val state = w?.state ?: WorkerStatus.Idle
    val loud = state == WorkerStatus.NeedsInput
    val border = when {
        selected -> OrchestratorTint
        loud -> Palette.Danger.copy(alpha = 0.5f)
        else -> OrchestratorTint.copy(alpha = 0.28f)
    }
    Column(Modifier.fillMaxWidth().panel(RoundedCornerShape(12.dp), if (loud) Palette.Danger.copy(alpha = 0.05f) else Palette.Surface, border).clickable(onClickLabel = "Open the Orchestrator", onClick = onOpen).tagged(Tags.Mission.ORCHESTRATOR).padding(start = 12.dp, end = 12.dp, top = 12.dp, bottom = 12.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            OrchestratorTile(if (loud) Palette.Danger else OrchestratorTint, animated = blocked == null)
            Column(Modifier.weight(1f).padding(start = 10.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) { Text(ORCHESTRATOR_NAME, style = MaterialTheme.typography.titleMedium, maxLines = 1, modifier = Modifier.weight(1f)); Spacer(Modifier.width(6.dp)); if (blocked == null) { StatusIcon(state, acked = w?.acked ?: true, tag = Tags.Mission.ORCHESTRATOR_STATUS); Spacer(Modifier.width(8.dp)); ai.factory.droidoffice.ui.voice.CallIconButton(Tags.Mission.ORCHESTRATOR_CALL, enabled = connected, small = true) } }
                val model = w?.let(Workers::modelId)?.let(catalogue::nameOf)?.let(Models::plainName)
                val effort = w?.let(Workers::effort)?.takeIf { model != null }
                val rest = buildList {
                    MissionControl.teamLine(team)?.let(::add)
                    w?.let { Workers.workedMs(it, now) }?.takeIf { it >= 1_000 }?.let { add(Workers.duration(it)) }
                    val waitingSince = w?.waitingSince
                    if ((state == WorkerStatus.NeedsInput || (state == WorkerStatus.Done && w?.acked == false)) && waitingSince != null) add(Workers.ago(waitingSince, now))
                }.joinToString(" · ").uppercase()
                val style = LocalOfficeType.current.eyebrow.copy(fontSize = 10.sp)
                Row(Modifier.tagged(Tags.Mission.ORCHESTRATOR_META), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text((model ?: MissionControl.OFFICE_DEFAULT).uppercase(), style = style, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                    if (effort != null) EffortDialMark(effort)
                    if (rest.isNotEmpty()) Text("· $rest", style = style, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                }
            }
        }
        val (title, detail) = Workers.headline(w?.let(Workers::title), w?.let(Workers::detail) ?: if (blocked == null) MissionControl.READY else null)
        if (title != null || detail != null) {
            Column(Modifier.padding(start = 42.dp, top = 8.dp)) {
                if (title != null) Text(title, style = MaterialTheme.typography.bodyMedium, maxLines = 2, overflow = TextOverflow.Ellipsis)
                if (detail != null) Text(detail, style = MaterialTheme.typography.bodySmall, color = if (loud) Palette.Text.copy(alpha = 0.85f) else Palette.TextSecondary, maxLines = if (loud) 3 else 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.tagged(Tags.Mission.ORCHESTRATOR_DETAIL))
            }
        }
        val todos = w?.let(Workers::todos)
        if (todos != null) {
            val line = Workers.todoLine(todos)
            Row(Modifier.padding(start = 42.dp, top = 8.dp).fillMaxWidth().semantics(mergeDescendants = true) { contentDescription = "Todo list $line" }, verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                LinearProgressIndicator(progress = { Workers.todoFraction(todos) }, modifier = Modifier.width(56.dp).height(3.dp), color = Palette.Accent, trackColor = Palette.SurfaceHigh)
                Text(Workers.todoCount(todos), style = LocalOfficeType.current.eyebrow.copy(fontSize = 10.sp), color = Palette.TextSecondary, maxLines = 1)
                todos.current?.takeIf { it.isNotBlank() }?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = Palette.TextSecondary, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false)) }
            }
        }
        if (blocked != null) Text(blocked, style = MaterialTheme.typography.bodySmall, color = Palette.Warning, maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(start = 42.dp, top = 8.dp).tagged(Tags.Mission.ORCHESTRATOR_BLOCKED))
    }
}
@Composable private fun BotRow(bot: MissionAgent, selected: Boolean, onOpen: () -> Unit) {
    val w = bot.worker
    val look = statusLook(w.state)
    Row(Modifier.fillMaxWidth().then(if (selected) Modifier.background(Palette.AccentMuted) else Modifier).clickable(onClickLabel = "Open ${w.name.ifBlank { w.id }}", onClick = onOpen).tagged(Tags.Mission.bot(w.id)).padding(start = 12.dp, end = 8.dp, top = 10.dp, bottom = 10.dp), verticalAlignment = Alignment.CenterVertically) {
        BotTile(bot.grokBot, if (w.state.asleep) Palette.TextSecondary else look.color, small = true)
        Column(Modifier.weight(1f).padding(start = 10.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) { Text(w.name.ifBlank { w.id }, style = MaterialTheme.typography.titleSmall, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false)); if (!bot.grokBot) { Spacer(Modifier.width(6.dp)); MissionTag("EXTERNAL") } }
            val line = listOfNotNull(MissionControl.botLine(bot), MissionControl.teamLine(bot.team)).joinToString(" · ")
            Text(line, style = MaterialTheme.typography.bodySmall, color = Palette.TextSecondary, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, null, Modifier.size(18.dp), tint = Palette.TextTertiary)
    }
}
@Composable internal fun AgentTile(icon: ImageVector, tint: Color, small: Boolean = false) {
    val shape = RoundedCornerShape(if (small) 5.dp else 6.dp)
    Box(Modifier.size(if (small) 26.dp else 32.dp).clip(shape).background(tint.copy(alpha = 0.1f)).border(1.dp, tint.copy(alpha = 0.4f), shape), contentAlignment = Alignment.Center) { Icon(icon, null, Modifier.size(if (small) 15.dp else 18.dp), tint = tint) }
}
@Composable internal fun OrchestratorTile(tint: Color, small: Boolean = false, animated: Boolean = true) {
    val shape = RoundedCornerShape(if (small) 5.dp else 6.dp)
    Box(Modifier.size(if (small) 26.dp else 32.dp).clip(shape).background(tint.copy(alpha = 0.1f)).border(1.dp, tint.copy(alpha = 0.4f), shape), contentAlignment = Alignment.Center) { OrchestratorMark(tint, Modifier.size(if (small) 15.dp else 18.dp), animated = animated) }
}
private fun pulsePhase(t: Float): Float = when {
    t < 0.42f -> 0f
    t < 0.50f -> { val x = (t - 0.42f) / 0.08f; x * x * (3f - 2f * x) }
    t < 0.84f -> 1f
    t < 0.92f -> { val x = 1f - (t - 0.84f) / 0.08f; x * x * (3f - 2f * x) } else -> 0f
}
@Composable internal fun OrchestratorMark(tint: Color, modifier: Modifier = Modifier, animated: Boolean = true) {
    val phase = if (animated) { rememberInfiniteTransition(label = "orchestrator").animateFloat(0f, 1f, infiniteRepeatable(tween(2100, easing = LinearEasing), RepeatMode.Restart), label = "phase") } else null
    val arrow = remember { Path() }
    Canvas(modifier) {
        val u = size.minDimension / 24f
        val stroke = Stroke(1.75f * u, cap = StrokeCap.Round, join = StrokeJoin.Round)
        val p = if (animated) pulsePhase(phase?.value ?: 0f) else 0f
        drawRoundRect(tint, Offset(7f * u, 7f * u), Size(10f * u, 10f * u), CornerRadius(2f * u), style = stroke)
        drawRoundRect(tint.copy(alpha = if (animated) 1f - 0.32f * p else 1f), Offset(10.5f * u, 10.5f * u), Size(3f * u, 3f * u), CornerRadius(0.6f * u))
        drawLine(tint, Offset(12f * u, 7f * u), Offset(12f * u, 4.5f * u), strokeWidth = 1.75f * u, cap = StrokeCap.Round)
        drawRoundRect(tint.copy(alpha = if (animated) 0.55f + 0.45f * p else 1f), Offset(10.5f * u, 1.5f * u), Size(3f * u, 3f * u), CornerRadius(0.6f * u))
        drawLine(tint, Offset(7f * u, 12f * u), Offset(4.5f * u, 12f * u), strokeWidth = 1.75f * u, cap = StrokeCap.Round)
        drawRoundRect(tint.copy(alpha = if (animated) 0.55f + 0.45f * (1f - p) else 1f), Offset(1.5f * u, 10.5f * u), Size(3f * u, 3f * u), CornerRadius(0.6f * u))
        drawLine(tint, Offset(12f * u, 17f * u), Offset(12f * u, 20.5f * u), strokeWidth = 1.75f * u, cap = StrokeCap.Round)
        drawLine(tint, Offset(7f * u, 20.5f * u), Offset(17f * u, 20.5f * u), strokeWidth = 1.75f * u, cap = StrokeCap.Round)
        val dx = if (animated) 1.35f * p else 0f
        val arrowTint = tint.copy(alpha = if (animated) 0.75f + 0.25f * p else 1f)
        drawLine(arrowTint, Offset((17f + dx) * u, 12f * u), Offset((21f + dx) * u, 12f * u), strokeWidth = 1.75f * u, cap = StrokeCap.Round)
        arrow.reset()
        arrow.moveTo((18.75f + dx) * u, 9.75f * u)
        arrow.lineTo((21f + dx) * u, 12f * u)
        arrow.lineTo((18.75f + dx) * u, 14.25f * u)
        drawPath(arrow, arrowTint, style = stroke)
    }
}
@Composable internal fun BotTile(grokBot: Boolean, tint: Color, small: Boolean = false) {
    if (!grokBot) { AgentTile(OfficeIcons.Antenna, tint, small = small); return }
    val shape = RoundedCornerShape(if (small) 5.dp else 6.dp)
    Box(Modifier.size(if (small) 26.dp else 32.dp).clip(shape).border(1.dp, tint.copy(alpha = 0.4f), shape), contentAlignment = Alignment.Center) { Image(officePainter(R.drawable.grokbot), contentDescription = null, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize()) }
}
@Composable private fun MissionTag(text: String) { Text(text, style = LocalOfficeType.current.eyebrow.copy(fontSize = 9.sp, color = Palette.TextSecondary), modifier = Modifier.clip(RoundedCornerShape(3.dp)).background(Palette.SurfaceHigh).padding(horizontal = 5.dp, vertical = 1.dp)) }
internal val OrchestratorTint: Color = parseColor(ORCHESTRATOR_COLOR)
