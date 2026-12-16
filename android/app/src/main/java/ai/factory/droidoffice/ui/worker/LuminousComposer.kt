package ai.factory.droidoffice.ui.worker
import ai.factory.droidoffice.ui.theme.artwork.*
import androidx.compose.animation.core.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.*
import androidx.compose.ui.geometry.*
import androidx.compose.ui.graphics.*
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.shadow.Shadow
import androidx.compose.ui.platform.LocalGraphicsContext
import androidx.compose.ui.unit.*
internal enum class LuminousCadence {
    Idle,
    Focused,
    Thinking,
    Ready,
}
private val BLOOM_RADIUS = 14.dp
internal fun luminousContrastRatio(a: Color, b: Color): Float { val la = a.luminance(); val lb = b.luminance(); return (maxOf(la, lb) + 0.05f) / (minOf(la, lb) + 0.05f) }
internal fun luminousContrastInk(surface: Color, fill: Color): Color = if (luminousContrastRatio(Color.White, fill) >= luminousContrastRatio(surface, fill)) Color.White else surface
@Composable internal fun Modifier.luminousComposerShell(palette: LuminousComposerPalette, cadence: LuminousCadence, cornerRadius: Dp, onArtwork: Boolean): Modifier {
    val moving = isArtworkMotionLive() && cadence != LuminousCadence.Ready
    val transitionDuration = if (cadence == LuminousCadence.Ready) 240 else 300
    val targetRimAlpha = when (cadence) {
        LuminousCadence.Idle -> 0.42f
        LuminousCadence.Focused -> 0.94f
        LuminousCadence.Thinking -> 1.0f
        LuminousCadence.Ready -> 0.28f
    }
    val targetBloomMin = when (cadence) {
        LuminousCadence.Idle -> 0.13f
        LuminousCadence.Focused -> 0.44f
        LuminousCadence.Thinking -> 0.58f
        LuminousCadence.Ready -> 0.10f
    }
    val targetBloomMax = when (cadence) {
        LuminousCadence.Idle -> 0.25f
        LuminousCadence.Focused -> 0.58f
        LuminousCadence.Thinking -> 0.72f
        LuminousCadence.Ready -> 0.10f
    }
    val rimAlpha: State<Float> = animateFloatAsState(targetValue = targetRimAlpha, animationSpec = tween(transitionDuration, easing = ThreadMotion.Ease), label = "lumenRimAlpha")
    val bloomMin: State<Float> = animateFloatAsState(targetValue = targetBloomMin, animationSpec = tween(transitionDuration, easing = ThreadMotion.Ease), label = "lumenBloomMin")
    val bloomMax: State<Float> = animateFloatAsState(targetValue = targetBloomMax, animationSpec = tween(transitionDuration, easing = ThreadMotion.Ease), label = "lumenBloomMax")
    val driftMs = when (cadence) {
        LuminousCadence.Thinking -> 4_800
        LuminousCadence.Focused -> 9_000
        LuminousCadence.Idle -> 14_000
        LuminousCadence.Ready -> 14_000
    }
    val breathMs = when (cadence) {
        LuminousCadence.Thinking -> 3_200
        LuminousCadence.Focused -> 4_000
        LuminousCadence.Idle -> 4_800
        LuminousCadence.Ready -> 4_800
    }
    val staticZero = remember { mutableFloatStateOf(0f) }
    val staticMid = remember { mutableFloatStateOf(0.5f) }
    val drift: State<Float>
    val breath: State<Float>
    if (moving) {
        val infinite = rememberInfiniteTransition(label = "luminousComposer")
        drift = infinite.animateFloat(initialValue = 0f, targetValue = 1f, animationSpec = infiniteRepeatable(animation = tween(driftMs, easing = if (cadence == LuminousCadence.Thinking) LinearEasing else ThreadMotion.Ease), repeatMode = RepeatMode.Reverse), label = "lumenDrift")
        breath = infinite.animateFloat(initialValue = 0f, targetValue = 1f, animationSpec = infiniteRepeatable(animation = tween(breathMs, easing = ThreadMotion.Ease), repeatMode = RepeatMode.Reverse), label = "lumenBreath")
    } else { drift = staticZero; breath = staticMid }
    val surfaceAlpha = if (onArtwork) 0.90f else 0.94f
    val graphics = LocalGraphicsContext.current
    // Compose caches a blurred bitmap for every distinct Shadow and never evicts it, so an animated brush or
    // alpha leaks one bitmap per frame. Keep the Shadow fixed and tint it with the moving gradient instead.
    val bloom = remember(graphics, cornerRadius) { graphics.shadowContext.createDropShadowPainter(RoundedCornerShape(cornerRadius), Shadow(radius = BLOOM_RADIUS, color = Color.White)) }
    val bloomLayer = remember { Paint() }
    return this.drawBehind {
            val w = size.width
            val h = size.height
            if (w <= 0f || h <= 0f) return@drawBehind
            val glow = (bloomMin.value + (bloomMax.value - bloomMin.value) * breath.value).coerceIn(0f, 1f)
            if (glow > 0f) {
                val reach = BLOOM_RADIUS.toPx() * 2f
                val span = w * 2.2f
                val shift = -drift.value * (span - w)
                bloomLayer.alpha = glow
                drawContext.canvas.withSaveLayer(Rect(-reach, -reach, w + reach, h + reach), bloomLayer) {
                    with(bloom) { draw(size) }
                    drawRect(Brush.linearGradient(palette.bloomStops, Offset(shift, 0f), Offset(shift + span, h * 0.35f)), Offset(-reach, -reach), Size(w + reach * 2f, h + reach * 2f), blendMode = BlendMode.SrcIn)
                }
            }
            val radiusPx = cornerRadius.toPx()
            val cr = CornerRadius(radiusPx, radiusPx)
            drawRoundRect(color = palette.surface.copy(alpha = surfaceAlpha), cornerRadius = cr)
            val coreWashRadius = maxOf(w * 0.62f, h * 1.15f)
            drawRoundRect(brush = Brush.radialGradient(colors = listOf(palette.core.copy(alpha = 0.068f), Color.Transparent), center = Offset(w * 0.12f, 0f), radius = coreWashRadius), cornerRadius = cr)
            val accent2WashRadius = maxOf(w * 0.56f, h * 1.05f)
            drawRoundRect(brush = Brush.radialGradient(colors = listOf(palette.accent2.copy(alpha = 0.068f), Color.Transparent), center = Offset(w * 0.88f, h), radius = accent2WashRadius), cornerRadius = cr)
        }.drawWithContent {
            drawContent()
            val w = size.width
            val h = size.height
            if (w <= 0f || h <= 0f) return@drawWithContent
            val radiusPx = cornerRadius.toPx()
            val cr = CornerRadius(radiusPx, radiusPx)
            val span = w * 2.2f
            val shift = -drift.value * (span - w)
            val rimBrush = Brush.linearGradient(colors = palette.rimStops, start = Offset(shift, 0f), end = Offset(shift + span, h * 0.35f))
            val inset = 1.dp.toPx()
            drawRoundRect(
                brush = Brush.verticalGradient(0f to palette.incandescent.copy(alpha = 0.11f), 0.35f to Color.Transparent, startY = 0f, endY = h),
                topLeft = Offset(inset, inset),
                size = Size((w - inset * 2f).coerceAtLeast(0f), (h - inset * 2f).coerceAtLeast(0f)),
                cornerRadius = CornerRadius((radiusPx - inset).coerceAtLeast(0f), (radiusPx - inset).coerceAtLeast(0f)),
                style = Stroke(width = 1.dp.toPx()),
            )
            val strokePx = 1.5.dp.toPx()
            val half = strokePx * 0.5f
            drawRoundRect(brush = rimBrush, topLeft = Offset(half, half), size = Size((w - strokePx).coerceAtLeast(0f), (h - strokePx).coerceAtLeast(0f)), cornerRadius = CornerRadius((radiusPx - half).coerceAtLeast(0f), (radiusPx - half).coerceAtLeast(0f)), style = Stroke(width = strokePx), alpha = rimAlpha.value.coerceIn(0f, 1f))
        }
}
