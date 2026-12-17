package ai.factory.droidoffice.ui.voice
import ai.factory.droidoffice.core.*
import ai.factory.droidoffice.session.*
import ai.factory.droidoffice.ui.*
import ai.factory.droidoffice.ui.components.*
import ai.factory.droidoffice.ui.home.rememberNow
import ai.factory.droidoffice.ui.theme.*
import ai.factory.droidoffice.ui.theme.artwork.artworkMotionEnabled
import androidx.compose.animation.*
import androidx.compose.animation.core.*
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.*
import androidx.compose.foundation.text.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.draw.*
import androidx.compose.ui.graphics.*
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.*
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.*
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
/** Green while it listens, the text color while Gemini speaks, the accent only while the owner is needed, blue while the Orchestrator works, amber while it connects or can't hear. */
private fun tint(phase: VoicePhase, muted: Boolean, noMic: Boolean): Color = when {
    (muted || noMic) && phase.quiet -> Palette.Warning
    phase == VoicePhase.Speaking -> Palette.Text.copy(alpha = 0.85f)
    phase == VoicePhase.Waiting -> Palette.Accent
    phase == VoicePhase.Working -> Palette.Info
    phase == VoicePhase.Connecting || phase == VoicePhase.Reconnecting -> Palette.Warning
    phase == VoicePhase.Hearing -> lerp(Palette.Success, Color.White, 0.3f)
    else -> Palette.Success
}
/** Starts or ends a call. The call connects first and asks for the microphone once it is live. Null where this phone can't place calls. */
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
/** The ongoing call: a card at the top of every screen, so the call survives navigation. Folded, it is a pill. The caller places it below the status bar. */
@Composable fun CallDock(onOpenOrchestrator: () -> Unit, onAnswerOrchestrator: () -> Unit, modifier: Modifier = Modifier) {
    val voice = LocalGraph.current.voice
    val state by voice.state.collectAsStateWithLifecycle()
    val snackbar = LocalSnackbar.current
    LaunchedEffect(voice) { voice.notices.collect { n -> snackbar.currentSnackbarData?.dismiss(); snackbar.showSnackbar(n.text, withDismissAction = n.warn) } }
    // The call is live: now ask for the microphone, so a call that can't start never prompts for it.
    val askMic = rememberMicRequest { granted -> voice.micAnswered(granted) }
    LaunchedEffect(state.askMic) { if (state.askMic) askMic() }
    var shown by remember { mutableStateOf(state) }
    if (state.active) shown = state
    AnimatedVisibility(state.active, modifier.padding(horizontal = 10.dp, vertical = 6.dp),
        enter = slideInVertically { -it / 3 } + fadeIn(tween(220)) + scaleIn(initialScale = 0.97f), exit = slideOutVertically { -it / 3 } + fadeOut(tween(160)) + scaleOut(targetScale = 0.97f)) {
        // The Orchestrator's screen is where the owner answers it and reads its Thread: the dock folds out of the way.
        Dock(voice, shown, { voice.expand(false); onOpenOrchestrator() }, { voice.expand(false); onAnswerOrchestrator() })
    }
}
@Composable private fun Dock(voice: VoiceCall, state: VoiceCallState, onOpenOrchestrator: () -> Unit, onAnswer: () -> Unit) {
    val now = rememberNow(200)
    val hold = remember { VoicePhaseHold() }
    val phase = hold.show(voice.phase(now), now)
    val noMic = !state.mic
    val color by animateColorAsState(tint(phase, state.muted, noMic), tween(260), label = "call tint")
    val time = if (state.startedAt != 0L) VoicePhase.clock(now - state.startedAt) else null
    val cost = if (state.startedAt != 0L) formatCost(if (state.costKnown) state.cost else null) else null
    val corner by animateDpAsState(if (state.expanded) 20.dp else 32.dp, tween(240), label = "corner")
    val shape = RoundedCornerShape(corner)
    val maxHeight = rememberDockMaxHeight()
    Column(
        Modifier.widthIn(max = 560.dp).then(if (state.expanded) Modifier.fillMaxWidth() else Modifier.wrapContentWidth()).heightIn(max = maxHeight)
            .shadow(18.dp, shape, ambientColor = Color.Black, spotColor = Color.Black).clip(shape).background(Palette.SurfaceRaised)
            .border(1.dp, Brush.verticalGradient(listOf(color.copy(alpha = 0.45f), Palette.BorderStrong)), shape).animateContentSize(tween(240, easing = FastOutSlowInEasing))
            .semantics { paneTitle = "Call with the Orchestrator" }.tagged(Tags.Call.DOCK),
    ) {
        Header(voice, state, phase, color, time, cost)
        // Only replies, warnings, mute and connect are read out, never every phase change.
        state.said?.let { said -> Box(Modifier.size(1.dp).semantics { liveRegion = LiveRegionMode.Polite; contentDescription = said.text }) }
        if (state.expanded) {
            HorizontalDivider(color = Palette.Border)
            Body(voice, state, phase, now, onOpenOrchestrator, onAnswer, Modifier.weight(1f, fill = false))
            HorizontalDivider(color = Palette.Border)
            Row(Modifier.fillMaxWidth().padding(top = 12.dp, bottom = 4.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(20.dp, Alignment.CenterHorizontally)) {
                if (state.mic) MuteButton(voice, state.muted)
                EndButton(voice)
            }
            Grabber(voice)
        }
    }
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
@Composable private fun Header(voice: VoiceCall, state: VoiceCallState, phase: VoicePhase, color: Color, time: String?, cost: String?) {
    val folded = !state.expanded
    val noMic = !state.mic
    Row(Modifier.then(if (folded) Modifier else Modifier.fillMaxWidth()).padding(start = if (folded) 6.dp else 12.dp, end = 6.dp, top = if (folded) 6.dp else 10.dp, bottom = if (folded) 6.dp else 10.dp), verticalAlignment = Alignment.CenterVertically) {
        // Muted shows on the mute button; the orb says mic-off only when there is no mic at all.
        Orb(voice, phase, color, noMic && phase.quiet, if (folded) 40.dp else 42.dp)
        Column(Modifier.then(if (folded) Modifier.widthIn(max = 190.dp) else Modifier.weight(1f)).padding(start = 10.dp, end = 8.dp)) {
            Text("Orchestrator", style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold), maxLines = 1)
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(VoicePhase.label(phase, state.muted, noMic, state.relaying), style = MaterialTheme.typography.bodySmall.copy(color = color), maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false).tagged(Tags.Call.PHASE))
                if (time != null) Text(" · $time", style = LocalOfficeType.current.monoBody.copy(fontSize = 12.sp, color = Palette.TextTertiary), maxLines = 1, modifier = Modifier.tagged(Tags.Call.TIME))
                if (cost != null) Text(" · $cost", style = LocalOfficeType.current.monoBody.copy(fontSize = 12.sp, color = Palette.TextTertiary), maxLines = 1, modifier = Modifier.tagged(Tags.Call.COST))
            }
        }
        if (folded) {
            if (state.mic) { MuteButton(voice, state.muted); Spacer(Modifier.width(6.dp)) }
            EndButton(voice)
            Spacer(Modifier.width(2.dp))
        }
        val rotation by animateFloatAsState(if (state.expanded) -90f else 90f, label = "fold")
        IconButton(onClick = { voice.expand(!state.expanded) }, modifier = Modifier.size(44.dp).semantics { stateDescription = if (state.expanded) "Expanded" else "Folded" }.tagged(Tags.Call.FOLD)) {
            Icon(OfficeIcons.Chevron, if (state.expanded) "Minimize the call" else "Expand the call", Modifier.size(18.dp).rotate(rotation), tint = Palette.TextSecondary)
        }
    }
}
/** What the Orchestrator asks, what it is on, the transcript in order, then the latest reply just above the type box. */
@Composable private fun Body(voice: VoiceCall, state: VoiceCallState, phase: VoicePhase, now: Long, onOpenOrchestrator: () -> Unit, onAnswer: () -> Unit, modifier: Modifier) {
    val data by LocalGraph.current.connection.data.collectAsStateWithLifecycle()
    val mission = data.mission
    val t = state.transcript
    var heroOpen by remember(t.hero?.lineId) { mutableStateOf(false) }
    Column(modifier.fillMaxWidth()) {
        val needs = VoiceNeeds.of(mission?.orchestrator?.agent?.worker)
        AnimatedVisibility(needs != null) { needs?.let { NeedsCard(it, state.nudge, onAnswer) } }
        val work = VoiceWork.of(mission, voice.busy, voice.waiting > 0)
        AnimatedVisibility(work != null) { work?.let { WorkStrip(it, if (voice.busy && state.workingSince != 0L) VoicePhase.lasted(now - state.workingSince) else null) } }
        if (t.empty) Text("Say what you want done. Gemini passes it to the Orchestrator and reads you the reply.", style = MaterialTheme.typography.bodySmall, color = Palette.TextSecondary,
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp).padding(top = 14.dp, bottom = 10.dp).tagged(Tags.Call.EMPTY))
        // An expanded reply takes the transcript's room, unless a question needs the owner.
        val roomy = heroOpen && needs == null
        if (!roomy) Transcript(t, Modifier.weight(1f, fill = false))
        t.hero?.let { Hero(it, heroOpen, { heroOpen = it }, relaying = state.relaying == VoiceReading.Reply && phase == VoicePhase.Speaking, quiet = needs != null, roomy = roomy, onOpen = onOpenOrchestrator) }
        TypeRow(voice, asking = needs != null)
    }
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
                withStyle(SpanStyle(color = Palette.TextTertiary)) { append(" · ${m.floorName.ifBlank { m.floor }}") }
                VoiceWork.doing(m)?.let { withStyle(SpanStyle(color = Palette.TextTertiary)) { append(" — $it") } }
            }, style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (work.more > 0) Text("and ${work.more} more", style = MaterialTheme.typography.bodySmall, color = Palette.TextTertiary)
        }
    }
    HorizontalDivider(color = Palette.Border)
}
/** The latest reply, above the type box: six lines (three while a question waits), Show more, and the Orchestrator's Thread. An accent rule marks it while Gemini reads it out. */
@Composable private fun Hero(hero: VoiceHero, expanded: Boolean, onToggle: (Boolean) -> Unit, relaying: Boolean, quiet: Boolean, roomy: Boolean, onOpen: () -> Unit) {
    // While a question waits on the owner, the last reply steps back to one quiet line.
    val open = expanded && !quiet
    var clipped by remember(hero.lineId) { mutableStateOf(false) }
    val shape = RoundedCornerShape(14.dp)
    val rule by animateDpAsState(if (relaying) 3.dp else 0.dp, tween(200), label = "relaying")
    Row(Modifier.padding(start = 12.dp, end = 12.dp, bottom = 12.dp).fillMaxWidth().height(IntrinsicSize.Min).clip(shape).background(Palette.Surface).border(1.dp, Palette.BorderStrong, shape)
        .semantics { stateDescription = if (relaying) "Being read out" else "" }.tagged(Tags.Call.HERO)) {
        Box(Modifier.width(rule).fillMaxHeight().background(Palette.Accent))
        Column(Modifier.weight(1f).padding(start = 14.dp, end = 4.dp, top = if (quiet) 8.dp else 4.dp, bottom = 8.dp).animateContentSize(tween(220)), verticalArrangement = Arrangement.spacedBy(if (quiet) 2.dp else 0.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(hero.label.uppercase(), style = LocalOfficeType.current.eyebrow.copy(fontSize = 10.sp, color = Palette.TextSecondary), modifier = Modifier.weight(1f))
                if (!quiet) TextButton(onClick = onOpen, contentPadding = PaddingValues(horizontal = 10.dp), modifier = Modifier.heightIn(min = 44.dp).tagged(Tags.Call.HERO_THREAD)) {
                    Text("Open Thread", style = MaterialTheme.typography.labelLarge, color = Palette.TextSecondary)
                }
            }
            val lines = if (open) Int.MAX_VALUE else if (quiet) 1 else 6
            val text = @Composable { m: Modifier ->
                Text(hero.text, style = if (quiet) MaterialTheme.typography.bodySmall else MaterialTheme.typography.bodyLarge.copy(fontSize = 15.sp, lineHeight = 22.sp), color = if (quiet) Palette.TextSecondary else Palette.Text, maxLines = lines, overflow = TextOverflow.Ellipsis,
                    onTextLayout = { if (!open) clipped = it.hasVisualOverflow }, modifier = m.padding(end = 10.dp))
            }
            if (open) Box(Modifier.heightIn(max = if (roomy) 420.dp else 200.dp).verticalScroll(rememberScrollState())) { text(Modifier) } else text(Modifier)
            if (!quiet && (clipped || open)) TextButton(onClick = { onToggle(!open) }, contentPadding = PaddingValues(horizontal = 0.dp), modifier = Modifier.heightIn(min = 44.dp).semantics { stateDescription = if (open) "Expanded" else "Folded" }.tagged(Tags.Call.HERO_MORE)) {
                Text(if (open) "Show less" else "Show more", style = MaterialTheme.typography.labelLarge, color = Palette.Accent)
            }
        }
    }
}
/** Breathes while the call waits on the network, the Orchestrator or the owner, and swells with whoever is speaking. */
@Composable private fun Orb(voice: VoiceCall, phase: VoicePhase, color: Color, micOff: Boolean, size: Dp) {
    val motion = artworkMotionEnabled()
    val waiting = phase == VoicePhase.Connecting || phase == VoicePhase.Reconnecting || phase == VoicePhase.Working || phase == VoicePhase.Waiting
    val level = remember { mutableFloatStateOf(0f) }
    val listening = motion && !waiting && !micOff
    LaunchedEffect(listening) {
        if (!listening) { level.floatValue = 0f; return@LaunchedEffect }
        while (true) withFrameMillis { level.floatValue = level.floatValue * 0.55f + voice.level() * 0.45f }
    }
    val breath = if (motion && waiting) rememberInfiniteTransition(label = "orb").animateFloat(0f, 1f, infiniteRepeatable(tween(1600, easing = FastOutSlowInEasing), RepeatMode.Reverse), label = "breath") else null
    Box(Modifier.size(size).drawBehind {
        val l = level.floatValue
        val b = breath?.value ?: 0f
        val r = this.size.minDimension / 2f
        val swell = if (waiting) 0.82f + 0.3f * b else 0.8f + 0.42f * l
        drawCircle(color.copy(alpha = if (waiting) 0.14f + 0.18f * b else 0.14f + 0.5f * l), r * swell)
        if (!waiting && l > 0.04f) drawCircle(color.copy(alpha = 0.25f * l), r * (swell + 0.12f), style = Stroke(1.dp.toPx()))
    }.tagged(Tags.Call.ORB), contentAlignment = Alignment.Center) {
        Box(Modifier.size(size * 0.74f).clip(CircleShape).background(Palette.Surface).border(1.dp, color, CircleShape), contentAlignment = Alignment.Center) {
            Icon(if (micOff) OfficeIcons.MicOff else OfficeIcons.Phone, null, Modifier.size(14.dp), tint = color)
        }
    }
}
@Composable private fun Transcript(transcript: VoiceTranscript, modifier: Modifier) {
    val lines = transcript.shown
    if (lines.isEmpty()) { Spacer(Modifier.height(10.dp)); return }
    val list = rememberLazyListState()
    val last = lines.last()
    // The transcript follows new lines unless the owner scrolled up to read; their own words bring it back down.
    var pinned by remember { mutableStateOf(true) }
    LaunchedEffect(list.isScrollInProgress) { if (!list.isScrollInProgress) pinned = !list.canScrollForward }
    LaunchedEffect(last.id, last.text.length) { if (pinned || last.who == VoiceWho.You) { pinned = true; list.animateScrollToItem(lines.lastIndex) } }
    // A card appearing above shrinks the transcript: keep its newest line in view.
    val newest by rememberUpdatedState(lines.lastIndex)
    LaunchedEffect(list) { snapshotFlow { list.layoutInfo.viewportSize.height }.collect { if (pinned) list.scrollToItem(newest) } }
    // Lines scrolled into the top padding fade out instead of peeking under the card above.
    LazyColumn(modifier.fillMaxWidth().heightIn(max = 260.dp).graphicsLayer { compositingStrategy = CompositingStrategy.Offscreen }.drawWithContent {
        drawContent()
        drawRect(Brush.verticalGradient(0f to Color.Transparent, 14.dp.toPx() / size.height to Color.Black), blendMode = BlendMode.DstIn)
    }.semantics { contentDescription = "Call transcript" }.tagged(Tags.Call.TRANSCRIPT), state = list,
        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        items(lines, key = { it.id }) { line -> Line(line, Modifier.animateItem()) }
    }
}
@Composable private fun Line(line: VoiceLine, modifier: Modifier = Modifier) {
    val eyebrow = LocalOfficeType.current.eyebrow.copy(fontSize = 9.5.sp)
    val m = modifier.fillMaxWidth().tagged(Tags.Call.line(line.id))
    when (line.who) {
        VoiceWho.You -> Column(m, horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(3.dp)) {
            Text(line.label.uppercase(), style = eyebrow.copy(color = if (line.tone == VoiceTone.Sent) Palette.Info else Palette.TextTertiary))
            Text(line.text.trim(), style = MaterialTheme.typography.bodyMedium, color = Palette.Text, textAlign = TextAlign.End,
                modifier = Modifier.widthIn(max = 320.dp).clip(RoundedCornerShape(12.dp, 12.dp, 3.dp, 12.dp)).background(Palette.SurfaceHigh).border(1.dp, Palette.Border, RoundedCornerShape(12.dp, 12.dp, 3.dp, 12.dp)).padding(horizontal = 12.dp, vertical = 8.dp))
        }
        // Gemini only relays, so its words stay quiet.
        VoiceWho.Gemini -> Column(m, verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(line.label.uppercase(), style = eyebrow.copy(color = Palette.TextTertiary))
            Text(line.text.trim(), style = MaterialTheme.typography.bodySmall, color = Palette.TextSecondary)
        }
        VoiceWho.Note -> {
            val color = when (line.tone) { VoiceTone.Sent -> Palette.Info; VoiceTone.Warn -> Palette.Warning; VoiceTone.Info -> Palette.BorderStrong }
            Row(m.height(IntrinsicSize.Min).semantics(mergeDescendants = true) {}) {
                Box(Modifier.width(2.dp).fillMaxHeight().background(color))
                Column(Modifier.padding(start = 10.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(line.label.uppercase(), style = eyebrow.copy(color = if (line.tone == VoiceTone.Info) Palette.TextTertiary else color))
                    Text(line.text, style = MaterialTheme.typography.bodySmall, color = if (line.tone == VoiceTone.Warn) Palette.Warning else Palette.TextSecondary)
                }
            }
        }
        // An earlier reply, folded to two lines until tapped.
        VoiceWho.Reply -> {
            var open by remember(line.id) { mutableStateOf(false) }
            Column(m.clip(RoundedCornerShape(10.dp)).background(Palette.Accent.copy(alpha = 0.08f)).clickable(onClickLabel = if (open) "Fold the reply" else "Show the whole reply") { open = !open }
                .semantics { stateDescription = if (open) "Expanded" else "Folded" }.padding(horizontal = 12.dp, vertical = 8.dp).animateContentSize(tween(200)), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(line.label.uppercase(), style = eyebrow.copy(color = Palette.Accent))
                Text(line.text, style = MaterialTheme.typography.bodySmall, color = Palette.Text, maxLines = if (open) Int.MAX_VALUE else 2, overflow = TextOverflow.Ellipsis)
            }
        }
    }
}
/** Typed text goes to the Orchestrator as written, without Gemini rewording it. */
@Composable private fun TypeRow(voice: VoiceCall, asking: Boolean) {
    var text by remember { mutableStateOf("") }
    fun send() { if (voice.send(text)) text = "" }
    val shape = RoundedCornerShape(22.dp)
    Row(Modifier.fillMaxWidth().padding(start = 12.dp, end = 12.dp, bottom = 12.dp).clip(shape).background(Palette.Surface).border(1.dp, Palette.Border, shape).padding(start = 14.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.weight(1f).padding(vertical = 11.dp), contentAlignment = Alignment.CenterStart) {
            if (text.isEmpty()) Text(if (asking) "Answer the question above first" else "Type to the Orchestrator…", style = MaterialTheme.typography.bodyMedium, color = Palette.TextTertiary)
            BasicTextField(text, { text = it.take(4000) }, singleLine = true, textStyle = MaterialTheme.typography.bodyMedium.copy(color = Palette.Text), cursorBrush = SolidColor(Palette.Accent),
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Send), keyboardActions = KeyboardActions(onSend = { send() }),
                modifier = Modifier.fillMaxWidth().semantics { contentDescription = "Type a message to the Orchestrator" }.tagged(Tags.Call.INPUT))
        }
        val ready = text.isNotBlank()
        val fill by animateColorAsState(if (ready) Palette.Accent else Color.Transparent, label = "send")
        Box(Modifier.size(44.dp).padding(4.dp).clip(CircleShape).background(fill).clickable(enabled = ready, role = Role.Button, onClickLabel = "Send to the Orchestrator") { send() }.semantics { contentDescription = "Send to the Orchestrator" }.tagged(Tags.Call.SEND), contentAlignment = Alignment.Center) {
            Icon(OfficeIcons.ArrowUp, null, Modifier.size(17.dp), tint = if (ready) Palette.Bg else Palette.TextTertiary)
        }
    }
}
/** Mute and hang up are the same 44 dp round buttons, in the dock and in its pill. */
@Composable private fun MuteButton(voice: VoiceCall, muted: Boolean) {
    val haptics = LocalHapticFeedback.current
    Box(Modifier.size(44.dp).clip(CircleShape).background(if (muted) Palette.Warning.copy(alpha = 0.14f) else Palette.SurfaceHover).border(1.dp, if (muted) Palette.Warning else Palette.BorderStrong, CircleShape)
        .toggleable(muted, role = Role.Switch) { haptics.performHapticFeedback(HapticFeedbackType.ToggleOn); voice.setMuted(it) }.semantics { contentDescription = if (muted) "Unmute" else "Mute" }.tagged(Tags.Call.MUTE), contentAlignment = Alignment.Center) {
        Icon(if (muted) OfficeIcons.MicOff else OfficeIcons.Mic, null, Modifier.size(18.dp), tint = if (muted) Palette.Warning else Palette.Text)
    }
}
@Composable private fun EndButton(voice: VoiceCall) {
    val haptics = LocalHapticFeedback.current
    Box(Modifier.size(44.dp).clip(CircleShape).background(Palette.Danger).clickable(role = Role.Button, onClickLabel = "End call") { haptics.performHapticFeedback(HapticFeedbackType.Confirm); voice.end() }
        .semantics { contentDescription = "End call" }.tagged(Tags.Call.END), contentAlignment = Alignment.Center) {
        Icon(OfficeIcons.PhoneOff, null, Modifier.size(18.dp), tint = Color.White)
    }
}
