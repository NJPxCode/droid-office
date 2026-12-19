package ai.factory.droidoffice.ui.voice

import ai.factory.droidoffice.core.*
import ai.factory.droidoffice.session.*
import ai.factory.droidoffice.ui.*
import ai.factory.droidoffice.ui.components.*
import ai.factory.droidoffice.ui.home.rememberNow
import ai.factory.droidoffice.ui.theme.*
import androidx.compose.animation.*
import androidx.compose.animation.core.*
import androidx.compose.foundation.*
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.shape.*
import androidx.compose.foundation.text.*
import androidx.compose.foundation.text.input.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.draw.*
import androidx.compose.ui.graphics.*
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.*
import androidx.lifecycle.compose.collectAsStateWithLifecycle

@Composable fun rememberCallToggle(): (() -> Unit)? {
    val voice = LocalGraph.current.voice
    val haptics = LocalHapticFeedback.current
    if (!voice.supported) return null
    return { haptics.performHapticFeedback(HapticFeedbackType.Confirm); voice.toggle() }
}
/** Call in a header or card: a phone that turns into hang-up while the call runs. */
@Composable fun CallIconButton(tag: String, enabled: Boolean, modifier: Modifier = Modifier, small: Boolean = false) {
    val toggle = rememberCallToggle() ?: return
    val active by LocalGraph.current.voice.state.collectAsStateWithLifecycle()
    val on = active.active
    val label = if (on) "End the call" else "Call the Orchestrator"
    val color = if (!enabled && !on) Palette.TextTertiary else if (on) Palette.Danger else Palette.Success
    Box(
        modifier.size(if (small) 34.dp else 40.dp).clip(CircleShape).background(color.copy(alpha = if (on) 0.16f else 0.1f)).border(1.dp, color.copy(alpha = 0.35f), CircleShape)
            .clickable(enabled = enabled || on, role = Role.Button, onClickLabel = label, onClick = toggle).semantics { contentDescription = label; stateDescription = if (on) "On a call" else "No call" }.tagged(tag),
        contentAlignment = Alignment.Center,
    ) { Icon(if (on) OfficeIcons.PhoneOff else OfficeIcons.Phone, null, Modifier.size(if (small) 15.dp else 17.dp), tint = color) }
}

/** The ongoing call sits above every screen so it survives navigation. */
@Composable fun CallDock(onOpenOrchestrator: () -> Unit, onAnswerOrchestrator: () -> Unit, modifier: Modifier = Modifier) {
    val voice = LocalGraph.current.voice
    val state by voice.state.collectAsStateWithLifecycle()
    val snackbar = LocalSnackbar.current
    LaunchedEffect(voice) { voice.notices.collect { n -> snackbar.currentSnackbarData?.dismiss(); snackbar.showSnackbar(n.text, withDismissAction = n.warn) } }
    var shown by remember { mutableStateOf(state) }
    if (state.active) shown = state
    AnimatedVisibility(state.active, modifier.padding(horizontal = 10.dp, vertical = 6.dp),
        enter = slideInVertically { -it / 3 } + fadeIn(tween(220)) + scaleIn(initialScale = 0.97f),
        exit = slideOutVertically { -it / 3 } + fadeOut(tween(160)) + scaleOut(targetScale = 0.97f)) {
        Dock(voice, shown, { voice.expand(false); onOpenOrchestrator() }, { voice.expand(false); onAnswerOrchestrator() })
    }
}

@Composable private fun Dock(voice: VoiceCall, state: VoiceCallState, onOpenThread: () -> Unit, onAnswer: () -> Unit) {
    val data by LocalGraph.current.connection.data.collectAsStateWithLifecycle()
    val needs = VoiceNeeds.of(data.mission?.orchestrator?.agent?.worker)
    val now = rememberNow(500)
    val startedAt = state.startedAt
    val caption = state.caption
    val speaking = caption != null
    val label = when {
        speaking -> "Speaking"
        startedAt == null -> "Connecting…"
        else -> state.phase.label
    }
    val tint = when {
        speaking -> Palette.Text
        startedAt == null -> Palette.Warning
        state.phase == VoiceWorkPhase.Working -> Palette.Info
        state.phase == VoiceWorkPhase.Waiting -> Palette.Accent
        else -> Palette.Success
    }
    val color by animateColorAsState(tint, tween(220), label = "call tint")
    val corner by animateDpAsState(if (state.expanded) 20.dp else 32.dp, tween(240), label = "corner")
    val shape = RoundedCornerShape(corner)
    val draft = key(startedAt) { rememberTextFieldState() }
    var showHistory by remember(startedAt) { mutableStateOf(false) }
    Column(
        Modifier.widthIn(max = 560.dp).then(if (state.expanded) Modifier.fillMaxWidth() else Modifier.wrapContentWidth()).heightIn(max = rememberDockMaxHeight())
            .shadow(18.dp, shape, ambientColor = Color.Black, spotColor = Color.Black).clip(shape).background(Palette.SurfaceRaised)
            .border(1.dp, Brush.verticalGradient(listOf(color.copy(alpha = 0.45f), Palette.BorderStrong)), shape).animateContentSize(tween(240))
            .semantics { paneTitle = "Call with the Orchestrator" }.tagged(Tags.Call.DOCK),
    ) {
        Header(voice, state.expanded, label, color, startedAt?.let { voiceClock(now - it) }, speaking, onOpenThread)
        if (state.expanded) {
            HorizontalDivider(color = Palette.Border)
            Column(Modifier.weight(1f, fill = false).fillMaxWidth().verticalScroll(rememberScrollState())) {
                needs?.let { NeedsCard(it, state.nudge, onAnswer) }
                state.work?.let { work ->
                    val elapsed = state.workingSince?.let { now - it }
                    WorkStrip(work, elapsed?.let { if (it < 60_000) "${maxOf(1L, (it + 500) / 1000)}s" else "${it / 60_000}m" })
                }
                if (startedAt != null && caption == null && state.history.isEmpty() && needs == null) Text(
                    "Type to the Orchestrator. New messages are read aloud here.",
                    style = MaterialTheme.typography.bodySmall, color = Palette.TextSecondary,
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp).tagged(Tags.Call.EMPTY),
                )
                state.error?.let { error -> Text(error, style = MaterialTheme.typography.bodySmall, color = Palette.Warning,
                    modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp).semantics { liveRegion = LiveRegionMode.Polite }.tagged(Tags.Call.ERROR)) }
            }
            if (caption != null) {
                val captionScroll = rememberScrollState()
                LaunchedEffect(caption) { captionScroll.scrollTo(0) }
                Box(Modifier.padding(horizontal = 12.dp, vertical = 8.dp).fillMaxWidth().heightIn(max = 112.dp)
                    .clip(RoundedCornerShape(12.dp)).background(Palette.Surface).verticalScroll(captionScroll)) {
                    Text(caption, style = MaterialTheme.typography.bodyLarge, color = Palette.Text,
                        modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp).tagged(Tags.Call.CAPTION))
                }
            }
            if (startedAt != null && !speaking) TypeRow(draft, asking = needs != null) {
                if (voice.send(draft.text.toString())) draft.clearText()
            }
            if (startedAt != null) FlowRow(
                Modifier.fillMaxWidth().padding(horizontal = 12.dp), horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                if (speaking) {
                    CallAction("Interrupt", Tags.Call.INTERRUPT, voice::interrupt)
                    CallAction("Stop speaking", Tags.Call.STOP_SPEAKING, voice::stopSpeaking)
                }
                CallAction("Replay last", Tags.Call.REPLAY_LAST, { voice.replay() }, enabled = state.history.isNotEmpty())
                CallAction("History", Tags.Call.HISTORY, { voice.requestHistory(); showHistory = true })
            }
            Grabber(voice)
        }
    }
    if (showHistory && state.expanded) HistoryDialog(state.history, { showHistory = false }) { id ->
        showHistory = false
        voice.replay(id)
    }
}

@Composable private fun Header(
    voice: VoiceCall, expanded: Boolean, label: String, color: Color, time: String?, speaking: Boolean, onOpenThread: () -> Unit,
) {
    Row(Modifier.then(if (expanded) Modifier.fillMaxWidth() else Modifier).padding(start = 8.dp, end = 4.dp, top = 6.dp, bottom = 6.dp),
        verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(36.dp).clip(CircleShape).background(color.copy(alpha = 0.12f)).border(1.dp, color.copy(alpha = 0.55f), CircleShape)
            .tagged(Tags.Call.ORB), contentAlignment = Alignment.Center) {
            Icon(OfficeIcons.Phone, null, Modifier.size(15.dp), tint = color)
        }
        Column(Modifier.weight(1f, fill = expanded).widthIn(max = if (expanded) Dp.Unspecified else 176.dp)
            .clickable(role = Role.Button, onClickLabel = "Open Orchestrator Thread", onClick = onOpenThread).padding(horizontal = 8.dp, vertical = 4.dp)) {
            Text("Orchestrator", style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold), maxLines = 1, overflow = TextOverflow.Ellipsis)
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(label, style = MaterialTheme.typography.bodySmall, color = color, maxLines = 1, overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false).tagged(Tags.Call.PHASE))
                if (time != null) Text(" · $time", style = LocalOfficeType.current.monoBody.copy(fontSize = 12.sp, color = Palette.TextTertiary),
                    maxLines = 1, modifier = Modifier.tagged(Tags.Call.TIME))
            }
        }
        if (!expanded && speaking) CallAction("Interrupt", Tags.Call.INTERRUPT, voice::interrupt)
        EndButton(voice)
        val rotation by animateFloatAsState(if (expanded) -90f else 90f, label = "fold")
        IconButton(onClick = { voice.expand(!expanded) }, modifier = Modifier.size(44.dp).semantics { stateDescription = if (expanded) "Expanded" else "Folded" }.tagged(Tags.Call.FOLD)) {
            Icon(OfficeIcons.Chevron, if (expanded) "Minimize the call" else "Expand the call", Modifier.size(18.dp).rotate(rotation), tint = Palette.TextSecondary)
        }
    }
}

@Composable private fun CallAction(label: String, tag: String, onClick: () -> Unit, enabled: Boolean = true) {
    TextButton(onClick = onClick, enabled = enabled, contentPadding = PaddingValues(horizontal = 8.dp), modifier = Modifier.tagged(tag)) { Text(label) }
}

@Composable private fun HistoryDialog(messages: List<VoiceHistoryMessage>, onDismiss: () -> Unit, onReplay: (String) -> Unit) {
    AlertDialog(
        onDismissRequest = onDismiss,
        modifier = Modifier.tagged(Tags.Call.HISTORY_DIALOG),
        title = { Text("Call history") },
        text = {
            if (messages.isEmpty()) Text("No messages to replay yet.")
            else LazyColumn(Modifier.heightIn(max = 360.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                items(messages.asReversed(), key = { it.messageId }) { message ->
                    Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(Palette.Surface)
                        .clickable(role = Role.Button, onClickLabel = "Replay this message") { onReplay(message.messageId) }
                        .padding(12.dp).tagged(Tags.Call.replay(message.messageId))) {
                        Text(message.sentences.joinToString(" ") { it.text }, maxLines = 3, overflow = TextOverflow.Ellipsis)
                        Text("Replay", color = Palette.Accent, style = MaterialTheme.typography.labelMedium)
                    }
                }
            }
        },
        confirmButton = { CallAction("Done", Tags.Call.HISTORY_CLOSE, onDismiss) },
    )
}

/** The sheet's handle: drag it up to fold the call into its pill. */
@Composable private fun Grabber(voice: VoiceCall) {
    var pulled by remember { mutableFloatStateOf(0f) }
    Box(Modifier.fillMaxWidth().height(20.dp).draggable(rememberDraggableState { pulled += it }, Orientation.Vertical, onDragStarted = { pulled = 0f }, onDragStopped = { v -> if (pulled < -24f || v < -600f) voice.expand(false) })
        .semantics { contentDescription = "Drag up to minimize the call" }, contentAlignment = Alignment.Center) {
        Box(Modifier.size(36.dp, 4.dp).clip(RoundedCornerShape(2.dp)).background(Palette.BorderStrong))
    }
}
@Composable private fun rememberDockMaxHeight(): Dp {
    val info = androidx.compose.ui.platform.LocalWindowInfo.current
    val density = androidx.compose.ui.platform.LocalDensity.current
    return with(density) { (info.containerSize.height * 0.72f).toDp() }.coerceAtLeast(320.dp)
}

/** What the Orchestrator asks: the dock's loudest card. It is answered on the Orchestrator's screen, never by voice. */
@Composable private fun NeedsCard(needs: VoiceNeeds, nudge: Int, onOpen: () -> Unit) {
    val shape = RoundedCornerShape(14.dp)
    // Typing while the question waits shakes it once: the Orchestrator takes nothing else until it is answered.
    val shake = remember { Animatable(0f) }
    val haptics = LocalHapticFeedback.current
    LaunchedEffect(nudge) {
        if (nudge == 0) return@LaunchedEffect
        haptics.performHapticFeedback(HapticFeedbackType.Reject)
        shake.animateTo(0f, keyframes { durationMillis = 240; -4f at 60; 4f at 150 })
    }
    Column(Modifier.padding(start = 12.dp, end = 12.dp, top = 12.dp).graphicsLayer { translationX = shake.value * density }.fillMaxWidth().clip(shape)
        .background(Brush.verticalGradient(listOf(Palette.Accent.copy(alpha = 0.16f), Palette.Accent.copy(alpha = 0.06f)))).border(1.dp, Palette.Accent.copy(alpha = 0.45f), shape)
        .padding(horizontal = 16.dp, vertical = 12.dp).semantics(mergeDescendants = true) { contentDescription = "The Orchestrator needs your answer: ${needs.question}" }.tagged(Tags.Call.NEEDS), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text("NEEDS YOUR ANSWER", style = LocalOfficeType.current.eyebrow.copy(fontSize = 10.sp, color = Palette.Accent))
        Text(needs.question, style = MaterialTheme.typography.bodyLarge.copy(fontSize = 15.sp, lineHeight = 21.sp, fontWeight = FontWeight.Medium), color = Palette.Text, maxLines = 4, overflow = TextOverflow.Ellipsis)
        needs.options?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = Palette.TextSecondary, maxLines = 2, overflow = TextOverflow.Ellipsis) }
        Box(Modifier.padding(top = 6.dp).heightIn(min = 40.dp).clip(RoundedCornerShape(20.dp)).background(Palette.Accent).clickable(role = Role.Button, onClick = onOpen)
            .padding(horizontal = 16.dp, vertical = 9.dp).tagged(Tags.Call.NEEDS_OPEN), contentAlignment = Alignment.Center) {
            Text("Answer it", style = MaterialTheme.typography.labelLarge, color = Palette.Bg)
        }
    }
}
@Composable private fun WorkStrip(work: VoiceWork, elapsed: String?) {
    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 10.dp).semantics(mergeDescendants = true) {}.tagged(Tags.Call.WORK), verticalArrangement = Arrangement.spacedBy(3.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            // Paused on the owner's answer: no spinner and no clock, nothing is moving.
            if (work.paused) Box(Modifier.size(12.dp), contentAlignment = Alignment.Center) { Box(Modifier.size(6.dp).clip(CircleShape).background(Palette.TextTertiary)) }
            else Spinner(Modifier.size(12.dp), color = Palette.Info)
            Text(work.label, style = MaterialTheme.typography.bodySmall, color = if (work.paused) Palette.TextSecondary else Palette.Text, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
            if (elapsed != null && !work.paused) Text(elapsed, style = LocalOfficeType.current.monoBody.copy(fontSize = 12.sp, color = Palette.Info), modifier = Modifier.tagged(Tags.Call.WORK_TIME))
        }
        if (work.team.isNotEmpty()) Column(Modifier.padding(start = 20.dp).tagged(Tags.Call.TEAM), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            for (m in work.team) Text(buildAnnotatedString {
                withStyle(SpanStyle(color = Palette.Text, fontWeight = FontWeight.Medium)) { append(m.name) }
                if (m.floor.isNotBlank()) withStyle(SpanStyle(color = Palette.TextTertiary)) { append(" · ${m.floor}") }
                m.doing?.let { withStyle(SpanStyle(color = Palette.TextTertiary)) { append(" — $it") } }
            }, style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (work.more > 0) Text("and ${work.more} more", style = MaterialTheme.typography.bodySmall, color = Palette.TextTertiary)
        }
    }
    HorizontalDivider(color = Palette.Border)
}

@Composable private fun TypeRow(draft: TextFieldState, asking: Boolean, send: () -> Unit) {
    val shape = RoundedCornerShape(22.dp)
    Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp).clip(shape).background(Palette.Surface).border(1.dp, Palette.Border, shape).padding(start = 14.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        BasicTextField(
            state = draft, lineLimits = TextFieldLineLimits.SingleLine, inputTransformation = InputTransformation.maxLength(4000),
            textStyle = MaterialTheme.typography.bodyMedium.copy(color = Palette.Text), cursorBrush = SolidColor(Palette.Accent),
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Send), onKeyboardAction = { send() },
            modifier = Modifier.weight(1f).semantics { contentDescription = "Type a message to the Orchestrator" }.tagged(Tags.Call.INPUT),
            decorator = { input ->
                Box(Modifier.fillMaxWidth().padding(vertical = 11.dp), contentAlignment = Alignment.CenterStart) {
                    if (draft.text.isEmpty()) Text(if (asking) "Answer the question above first" else "Type to the Orchestrator…",
                        style = MaterialTheme.typography.bodyMedium, color = Palette.TextTertiary)
                    input()
                }
            },
        )
        val ready = draft.text.isNotBlank()
        val fill by animateColorAsState(if (ready) Palette.Accent else Color.Transparent, label = "send")
        Box(Modifier.size(44.dp).padding(4.dp).clip(CircleShape).background(fill).clickable(enabled = ready, role = Role.Button, onClickLabel = "Send to the Orchestrator") { send() }.semantics { contentDescription = "Send to the Orchestrator" }.tagged(Tags.Call.SEND), contentAlignment = Alignment.Center) {
            Icon(OfficeIcons.ArrowUp, null, Modifier.size(17.dp), tint = if (ready) Palette.Bg else Palette.TextTertiary)
        }
    }
}

@Composable private fun EndButton(voice: VoiceCall) {
    val haptics = LocalHapticFeedback.current
    Box(Modifier.size(44.dp).clip(CircleShape).background(Palette.Danger).clickable(role = Role.Button, onClickLabel = "End call") { haptics.performHapticFeedback(HapticFeedbackType.Confirm); voice.end() }
        .semantics { contentDescription = "End call" }.tagged(Tags.Call.END), contentAlignment = Alignment.Center) {
        Icon(OfficeIcons.PhoneOff, null, Modifier.size(18.dp), tint = Color.White)
    }
}
