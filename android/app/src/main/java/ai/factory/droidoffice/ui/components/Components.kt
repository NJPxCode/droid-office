package ai.factory.droidoffice.ui.components
import ai.factory.droidoffice.R
import ai.factory.droidoffice.core.*
import ai.factory.droidoffice.ui.theme.*
import androidx.compose.animation.core.*
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.draw.*
import androidx.compose.ui.geometry.*
import androidx.compose.ui.graphics.*
import androidx.compose.ui.graphics.drawscope.*
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.*
import kotlin.math.*
data class StatusLook(val label: String, val color: Color, val loud: Boolean = false)
fun statusLook(status: WorkerStatus, acked: Boolean = true): StatusLook {
    val word = Workers.statusWord(status, acked)
    return when (status) {
        WorkerStatus.NeedsInput -> StatusLook(word, Palette.Danger, loud = true)
        WorkerStatus.Working -> StatusLook(word, Palette.Warning)
        WorkerStatus.Starting, WorkerStatus.Idle -> StatusLook(word, Palette.Info)
        WorkerStatus.Done -> StatusLook(word, Palette.Success)
        WorkerStatus.Exited, WorkerStatus.Offline, WorkerStatus.Unknown -> StatusLook(word, Palette.TextSecondary)
    }
}
@Composable fun paneInsets(embedded: Boolean): WindowInsets = WindowInsets.safeDrawing.only(if (embedded) WindowInsetsSides.Top + WindowInsetsSides.End else WindowInsetsSides.Top + WindowInsetsSides.Horizontal)
fun parseColor(hex: String, fallback: Color = Palette.TextSecondary): Color = runCatching { val h = hex.removePrefix("#"); if (h.length != 6) fallback else Color(0xFF000000 or h.toLong(16)) }.getOrDefault(fallback)
fun Modifier.tagged(name: String) = semantics { automationTag(name) }
@Composable fun StatusIcon(status: WorkerStatus, modifier: Modifier = Modifier, acked: Boolean = true, tag: String? = null, blocked: Boolean = false, size: Dp = 18.dp) {
    val look = if (blocked) StatusLook("Blocked", Palette.Warning) else statusLook(status, acked)
    val mark = when {
        blocked -> Mark.Blocked
        status == WorkerStatus.Working -> Mark.Working
        status == WorkerStatus.Starting -> Mark.Starting
        status == WorkerStatus.Idle -> Mark.Ready
        status == WorkerStatus.NeedsInput -> Mark.NeedsYou
        status == WorkerStatus.Done -> if (acked) Mark.Done else Mark.DoneNew
        status.asleep -> Mark.Asleep
        else -> Mark.Unknown
    }
    val semantics = modifier.size(size).clearAndSetSemantics { contentDescription = look.label; if (tag != null) automationTag(tag) }
    if (mark == Mark.Asleep) { Box(semantics, contentAlignment = Alignment.Center) { Icon(OfficeIcons.Moon, null, Modifier.size(size * 0.86f), tint = look.color) }; return }
    val phase = if (mark.period > 0) rememberInfiniteTransition("status").animateFloat(0f, 1f, infiniteRepeatable(tween(mark.period, easing = LinearEasing)), "phase") else null
    val drawn = remember(mark) { Animatable(if (mark == Mark.DoneNew) 0f else 1f) }
    LaunchedEffect(mark) { if (mark == Mark.DoneNew) drawn.animateTo(1f, tween(460, easing = FastOutSlowInEasing)) }
    Canvas(semantics) {
        val s = this.size.minDimension; val w = s * 0.12f; val t = phase?.value ?: 0f
        fun at(x: Float, y: Float) = Offset(s * x, s * y)
        fun exclaim(a: Float) { drawLine(look.color.copy(alpha = a), at(0.5f, 0.16f), at(0.5f, 0.58f), w * 1.15f, StrokeCap.Round); drawCircle(look.color.copy(alpha = a), w * 0.72f, at(0.5f, 0.82f)) }
        when (mark) {
            Mark.Working -> {
                val bar = s * 0.17f; val gap = s * 0.115f; val left = (s - 3 * bar - 2 * gap) / 2
                for (i in 0..2) { val h = s * (0.26f + 0.6f * (0.5f - 0.5f * cos(2f * PI.toFloat() * ((t + i * 0.22f) % 1f)))); drawRoundRect(look.color, Offset(left + i * (bar + gap), s * 0.88f - h), Size(bar, h), CornerRadius(bar / 2)) }
            }
            Mark.Starting -> rotate(t * 360f) { drawArc(look.color, 0f, 270f, false, at(0.14f, 0.14f), Size(s * 0.72f, s * 0.72f), style = Stroke(w, cap = StrokeCap.Round)) }
            Mark.Ready -> {
                drawPath(Path().apply { moveTo(s * 0.14f, s * 0.26f); lineTo(s * 0.40f, s * 0.5f); lineTo(s * 0.14f, s * 0.74f) }, look.color, style = Stroke(w, cap = StrokeCap.Round, join = StrokeJoin.Round))
                if (t < 0.55f) drawLine(look.color, at(0.54f, 0.76f), at(0.86f, 0.76f), w, StrokeCap.Round)
            }
            Mark.NeedsYou -> exclaim(0.4f + 0.6f * (0.5f + 0.5f * cos(2f * PI.toFloat() * t)))
            Mark.Blocked -> exclaim(1f)
            Mark.Done, Mark.DoneNew -> {
                val c = if (mark == Mark.Done) look.color.copy(alpha = 0.6f) else look.color
                val a = at(0.14f, 0.52f); val b = at(0.39f, 0.77f); val d = at(0.86f, 0.27f)
                val f1 = (b - a).getDistance(); val f2 = (d - b).getDistance(); val len = drawn.value * (f1 + f2)
                if (len > 0f) drawLine(c, a, a + (b - a) * (len.coerceAtMost(f1) / f1), w, StrokeCap.Round)
                if (len > f1) drawLine(c, b, b + (d - b) * ((len - f1) / f2), w, StrokeCap.Round)
            }
            Mark.Asleep, Mark.Unknown -> drawLine(look.color, at(0.25f, 0.5f), at(0.75f, 0.5f), w, StrokeCap.Round)
        }
    }
}
private enum class Mark(val period: Int) { Working(900), Starting(900), Ready(1100), NeedsYou(1200), Blocked(0), Done(0), DoneNew(0), Asleep(0), Unknown(0) }
@Composable fun CardMark(icon: ImageVector, spoken: String, modifier: Modifier = Modifier, count: Int? = null) {
    Row(modifier.padding(start = 6.dp).clip(RoundedCornerShape(4.dp)).background(Palette.SurfaceHigh).clearAndSetSemantics { contentDescription = spoken }.padding(horizontal = 5.dp, vertical = 2.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(3.dp)) { Icon(icon, null, Modifier.size(12.dp), tint = Palette.TextSecondary); if (count != null) Text("$count", style = LocalOfficeType.current.eyebrow.copy(fontSize = 10.sp, color = Palette.TextSecondary, letterSpacing = 0.sp)) }
}
@Composable fun WorkerDot(color: Color, status: WorkerStatus, size: Dp = 12.dp) {
    val ring by rememberInfiniteTransition("dot").animateFloat(0f, 1f, infiniteRepeatable(tween(1400, easing = LinearEasing)), "ring")
    Box(Modifier.size(size * 2.2f), contentAlignment = Alignment.Center) {
        if (status == WorkerStatus.NeedsInput) { Canvas(Modifier.size(size * 2.2f)) { drawCircle(Palette.Danger.copy(alpha = (1f - ring) * 0.6f), this.size.minDimension / 2 * (0.45f + ring * 0.55f), style = Stroke(2.dp.toPx())) } }
        Box(Modifier.size(size).clip(CircleShape).background(if (status.asleep) color.copy(alpha = 0.35f) else color).border(1.dp, Palette.BorderStrong, CircleShape))
    }
}
@Composable fun RouteBadge(kind: RouteKind?, connected: Boolean, modifier: Modifier = Modifier, unpaired: Boolean = false, tag: String? = null) {
    val (icon, label) = when {
        unpaired -> OfficeIcons.Unplug to "Unpaired"
        kind == RouteKind.Lan -> OfficeIcons.Wifi to "Wi-Fi"
        kind == RouteKind.Tailscale -> OfficeIcons.Tailscale to "Tailscale"
        kind == RouteKind.Remote -> OfficeIcons.Globe to "Internet"
        else -> OfficeIcons.Unplug to "Offline"
    }
    val spoken = when { unpaired || kind == null -> label; connected -> "Connected over $label"; else -> "Not connected, last over $label" }
    Row(
        modifier.clearAndSetSemantics { contentDescription = spoken; if (tag != null) automationTag(tag) }.clip(RoundedCornerShape(50)).background(Palette.SurfaceRaised).border(1.dp, Palette.Border, RoundedCornerShape(50)).padding(start = 8.dp, end = 10.dp, top = 4.dp, bottom = 4.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) { Box(Modifier.size(6.dp).clip(CircleShape).background(if (connected) Palette.Success else Palette.TextSecondary)); Icon(icon, null, Modifier.size(13.dp), tint = Palette.Text); Text(label, style = LocalOfficeType.current.eyebrow.copy(color = Palette.Text, fontSize = 10.sp)) }
}
@Composable fun Eyebrow(text: String, modifier: Modifier = Modifier, color: Color = Palette.TextSecondary) = Text(text.uppercase(), modifier, style = LocalOfficeType.current.eyebrow.copy(color = color))
fun Modifier.panel(shape: RoundedCornerShape = RoundedCornerShape(12.dp), color: Color = Palette.Pane, border: Color = Palette.Border) = clip(shape).background(color).border(1.dp, border, shape)
@Composable fun PrimaryButton(text: String, onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true, icon: ImageVector? = null, loading: Boolean = false) {
    val haptics = LocalHapticFeedback.current
    Button(onClick = { haptics.performHapticFeedback(HapticFeedbackType.Confirm); onClick() }, modifier = modifier.height(52.dp), enabled = enabled && !loading, shape = RoundedCornerShape(10.dp), colors = ButtonDefaults.buttonColors(Palette.Accent, Palette.Bg, Palette.SurfaceHover, Palette.TextTertiary), contentPadding = PaddingValues(horizontal = 20.dp)) { ButtonContent(text, icon, loading) }
}
@Composable fun BoxScope.HireFab(tag: String, onClick: () -> Unit) { FloatingActionButton(onClick, Modifier.align(Alignment.BottomEnd).windowInsetsPadding(WindowInsets.navigationBars).padding(18.dp).tagged(tag), CircleShape, Palette.Accent, Palette.Bg) { Icon(Icons.Default.Add, "Hire") } }
@Composable fun SecondaryButton(text: String, onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true, icon: ImageVector? = null, color: Color = Palette.Text) {
    OutlinedButton(onClick, modifier.height(52.dp), enabled, RoundedCornerShape(10.dp), ButtonDefaults.outlinedButtonColors(containerColor = Palette.Surface, contentColor = color), border = BorderStroke(1.dp, Palette.BorderStrong), contentPadding = PaddingValues(horizontal = 18.dp)) { ButtonContent(text, icon, false) }
}
@Composable private fun RowScope.ButtonContent(text: String, icon: ImageVector?, loading: Boolean) {
    if (loading) { Spinner(Modifier.size(18.dp), Palette.Bg); Box(Modifier.width(10.dp)) } else if (icon != null) { Icon(icon, null, Modifier.size(18.dp)); Box(Modifier.width(8.dp)) }
    Text(text, color = if (Palette.artwork != null) LocalContentColor.current else Color.Unspecified, fontWeight = FontWeight.SemiBold, fontSize = 15.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
}
@Composable fun Spinner(modifier: Modifier = Modifier, color: Color = Palette.Accent) { val angle by rememberInfiniteTransition("spin").animateFloat(0f, 360f, infiniteRepeatable(tween(900, easing = LinearEasing)), "angle"); Canvas(modifier) { rotate(angle) { drawArc(color, 0f, 270f, false, style = Stroke(2.dp.toPx(), cap = StrokeCap.Round)) } } }
@Composable fun GlyphMark(modifier: Modifier = Modifier, size: Dp = 96.dp, spin: Boolean = true, glow: Boolean = true) {
    val t = rememberInfiniteTransition("glyph")
    val angle by t.animateFloat(0f, 360f, infiniteRepeatable(tween(24_000, easing = LinearEasing)), "angle")
    val breathe by t.animateFloat(0.55f, 1f, infiniteRepeatable(tween(2400, easing = FastOutSlowInEasing), RepeatMode.Reverse), "breathe")
    Box(modifier.size(size * 1.8f), contentAlignment = Alignment.Center) {
        if (glow) Box(Modifier.size(size * 1.8f).drawBehind { drawCircle(Brush.radialGradient(listOf(Palette.Accent.copy(alpha = 0.32f * breathe), Palette.Accent.copy(alpha = 0.08f * breathe), Color.Transparent)), this.size.minDimension / 2) })
        Icon(officePainter(R.drawable.ic_glyph), null, Modifier.size(size).drawWithContent { if (spin) rotate(angle) { this@drawWithContent.drawContent() } else drawContent() }, tint = Palette.Text)
    }
}
@Composable fun Chip(text: String, selected: Boolean, onClick: () -> Unit, modifier: Modifier = Modifier, icon: ImageVector? = null, badge: Int = 0, badgeColor: Color = Palette.Danger, leading: (@Composable () -> Unit)? = null) {
    val haptics = LocalHapticFeedback.current
    val shape = RoundedCornerShape(8.dp)
    Row(
        modifier.clip(shape).background(if (selected) Palette.Text else Palette.Surface).border(1.dp, if (selected) Palette.Text else Palette.Border, shape).selectable(selected) { haptics.performHapticFeedback(HapticFeedbackType.SegmentTick); onClick() }.padding(horizontal = 12.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(7.dp),
    ) {
        when {
            leading != null -> leading()
            icon != null -> Icon(icon, null, Modifier.size(15.dp), tint = if (selected) Palette.Bg else Palette.TextSecondary)
        }
        Text(text, style = MaterialTheme.typography.labelLarge, color = if (selected) Palette.Bg else Palette.Text, maxLines = 1, overflow = TextOverflow.Ellipsis)
        if (badge > 0) Box(Modifier.clip(RoundedCornerShape(4.dp)).background(badgeColor).padding(horizontal = 5.dp, vertical = 1.dp)) { Text("$badge", style = LocalOfficeType.current.eyebrow.copy(color = Color.White, fontSize = 10.sp, fontWeight = FontWeight.SemiBold)) }
    }
}
fun Modifier.dotGrid(color: Color = Color(0x10FFFFFF), step: Dp = 22.dp) = drawBehind { val s = step.toPx(); var y = s / 2; while (y < size.height) { var x = s / 2; while (x < size.width) { drawCircle(color, 1.1f, Offset(x, y)); x += s }; y += s } }
@Composable fun rememberHaptics(enabled: Boolean): (HapticFeedbackType) -> Unit { val h = LocalHapticFeedback.current; return remember(enabled, h) { { if (enabled) h.performHapticFeedback(it) } } }
@OptIn(ExperimentalMaterial3Api::class) @Composable
fun OfficeSheet(onDismiss: () -> Unit, modifier: Modifier = Modifier, containerColor: Color = Palette.Surface, content: @Composable ColumnScope.() -> Unit) { val state = rememberModalBottomSheetState(skipPartiallyExpanded = true); ModalBottomSheet(onDismiss, modifier, state, containerColor = containerColor, contentColor = Palette.Text, dragHandle = { BottomSheetDefaults.DragHandle(color = Palette.BorderStrong) }, content = content) }
