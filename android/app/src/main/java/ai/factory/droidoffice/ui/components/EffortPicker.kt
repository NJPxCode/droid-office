package ai.factory.droidoffice.ui.components
import ai.factory.droidoffice.ui.theme.*
import ai.factory.droidoffice.ui.theme.artwork.Artwork
import androidx.compose.animation.*
import androidx.compose.animation.core.*
import androidx.compose.foundation.*
import androidx.compose.foundation.gestures.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.*
import androidx.compose.ui.graphics.*
import androidx.compose.ui.graphics.drawscope.*
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.*
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.*
import kotlin.math.roundToInt
@Immutable data class EffortSliderOption(val wire: String?, val label: String, val tagKey: String = wire ?: "default")
@Immutable private data class SliderColors(val cardBrush: Brush, val cardBorder: Color, val trackBg: Color, val trackBorder: Color, val fillColors: List<Color>, val glow: Color, val dotInactive: Color, val dotActive: Color, val monoReadout: Boolean = false)
private fun c(v: Long) = Color(v)
private fun lg(vararg v: Long) = Brush.linearGradient(v.map(::Color))
private fun sliderColors(artwork: Artwork?): SliderColors = when (artwork?.id) {
    "carbons-copy" -> SliderColors(lg(0xE618181E, 0xF00A0A0E), c(0x21FFFFFF), c(0xC7050508), c(0x1AFFFFFF), listOf(c(0xFF4B57C4), c(0xFFC65018), c(0xFFFF6A1F)), c(0x9EFA6A1F), c(0x4DFFFFFF), c(0xA8FFF6EE), true)
    "nightly-orbit" -> SliderColors(lg(0xE0100D2C, 0xEB0A081C), c(0x2ED9CCFF), c(0xB8070516), c(0x24D9CCFF), listOf(c(0xFF5D47BF), c(0xFFA97BFF), c(0xFFFF824D)), c(0xA3A97BFF), c(0x57D9CCFF), c(0xA8FFF6FF))
    "neo-tokyo" -> SliderColors(lg(0xD624102A, 0xE60C101F, 0xD60C2432), c(0x2EE2DCFF), c(0xC706070F), c(0x24E2DCFF), listOf(c(0xFFFF3F8E), c(0xFFCF4FC8), c(0xFF2FE0FF)), c(0xA62FE0FF), c(0x4DE2DCFF), c(0x9906060D))
    "kyoto-firefly" -> SliderColors(lg(0xEB05140F, 0xDB0D2119, 0xD1222C1C), c(0x38F3C45A), c(0xCC030C09), c(0x24D7F0E0), listOf(c(0xFF278A67), c(0xFF63BD7B), c(0xFFF3C45A)), c(0x9EF3C45A), c(0x4DD7F0E0), c(0x9E04100C))
    "orbital-foundry" -> SliderColors(lg(0xD6242C38, 0xE611151D, 0xDB2C1814), c(0x29FFD9CC), c(0xC7090A0E), c(0x1FFFD9CC), listOf(c(0xFF4370A6), c(0xFFA5523B), c(0xFFFF803B), c(0xFFFFB347)), c(0x9EFFB347), c(0x4DFFD9CC), c(0x94100805))
    "abyssal-biolume" -> SliderColors(lg(0xD6082A36, 0xEB030F1A), c(0x382EE6D6), c(0xCC020B14), c(0x24C9F4FF), listOf(c(0xFF6254DC), c(0xFF229FC4), c(0xFF2EE6D6)), c(0xA62EE6D6), c(0x52C9F4FF), c(0x9E020B14))
    "astral-cathedral" -> SliderColors(lg(0xD6301D42, 0xEB150D21), c(0x3DF0CB91), c(0xCC0B0814), c(0x26E6DBFF), listOf(c(0xFF7E59B2), c(0xFFBF83AA), c(0xFFF0CB91)), c(0x9EF0CB91), c(0x52E6DBFF), c(0x9E0D0A16))
    "sakura-mist" -> SliderColors(lg(0xD6402234, 0xEB231420), c(0x42EFACC0), c(0xC7160D13), c(0x29FFE0EC), listOf(c(0xFF8B4366), c(0xFFC86B8E), c(0xFFEFACC0)), c(0x9EEFACC0), c(0x57FFE0EC), c(0x991A1117))
    else -> SliderColors(Brush.verticalGradient(listOf(c(0x0DFFFFFF), c(0x07FFFFFF))), c(0x1CFFFFFF), c(0x14FFFFFF), c(0x14FFFFFF), listOf(c(0xFFCF4E0E), c(0xFFEE6018), c(0xFFFF7C3A)), c(0x85EE6018), c(0x47FFFFFF), c(0x9EFFFFFF))
}
@Composable fun EffortSlider(label: String, options: List<EffortSliderOption>, selectedWire: String?, onSelect: (String?) -> Unit, tagFor: (String) -> String, modifier: Modifier = Modifier, meta: String? = null, pinSelected: Boolean = false) {
    if (options.isEmpty()) return
    val haptics = LocalHapticFeedback.current
    val artwork = Palette.artwork
    val colors = remember(artwork?.id) { sliderColors(artwork) }
    val selectedIndex = remember(options, selectedWire) { options.indexOfFirst { it.wire == selectedWire }.coerceAtLeast(0) }
    val targetFraction = if (options.size > 1) selectedIndex.toFloat() / (options.size - 1) else 0f
    var dragging by remember { mutableStateOf(false) }
    var dragFraction by remember { mutableFloatStateOf(targetFraction) }
    var lastIndex by remember { mutableIntStateOf(selectedIndex) }
    var direction by remember { mutableIntStateOf(0) }
    val thumbStretch = remember { Animatable(1f) }
    LaunchedEffect(selectedIndex) {
        val diff = selectedIndex - lastIndex
        if (diff != 0) {
            direction = diff; lastIndex = selectedIndex
            thumbStretch.snapTo(1f)
            thumbStretch.animateTo(1.2f, tween(120, easing = FastOutSlowInEasing))
            thumbStretch.animateTo(1f, spring(0.72f, Spring.StiffnessMediumLow))
        }
    }
    val animatedFraction by animateFloatAsState(if (dragging) dragFraction else targetFraction, if (dragging) spring(stiffness = Spring.StiffnessHigh) else spring(0.86f, Spring.StiffnessMediumLow), label = "effort_fraction")
    fun selectStop(index: Int, tapped: Boolean = false) { val clamped = index.coerceIn(0, options.lastIndex); val picked = options[clamped]; if (clamped != selectedIndex || picked.wire != selectedWire || (tapped && pinSelected)) { haptics.performHapticFeedback(HapticFeedbackType.SegmentTick); onSelect(picked.wire) } }
    val shape = RoundedCornerShape(12.dp)
    val readoutStyle = (if (colors.monoReadout) LocalOfficeType.current.monoBody else MaterialTheme.typography.titleSmall).copy(fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold, color = Palette.Text)
    Column(modifier.fillMaxWidth().clip(shape).background(colors.cardBrush).border(1.dp, colors.cardBorder, shape).padding(horizontal = 12.dp, vertical = 10.dp), verticalArrangement = Arrangement.spacedBy(7.dp)) {
        Row(Modifier.fillMaxWidth(), Arrangement.SpaceBetween, Alignment.CenterVertically) { Text(label, style = MaterialTheme.typography.bodySmall.copy(fontSize = 12.sp, fontWeight = FontWeight.Medium, color = Palette.TextSecondary)); if (!meta.isNullOrEmpty()) Text(meta, style = LocalOfficeType.current.eyebrow.copy(fontSize = 10.sp, color = Palette.TextTertiary)) }
        Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(11.dp), Alignment.CenterVertically) {
            BoxWithConstraints(
                Modifier.weight(1f).height(28.dp).pointerInput(options) { val r = size.height / 2f; val u = (size.width - r * 2f).coerceAtLeast(1f); detectTapGestures { if (options.size > 1) selectStop((((it.x - r) / u).coerceIn(0f, 1f) * (options.size - 1)).roundToInt(), tapped = true) } }.pointerInput(options) {
                        if (options.size <= 1) return@pointerInput
                        val r = size.height / 2f; val u = (size.width - r * 2f).coerceAtLeast(1f)
                        fun pick(x: Float) { val f = ((x - r) / u).coerceIn(0f, 1f); dragFraction = f; selectStop((f * (options.size - 1)).roundToInt()) }
                        detectHorizontalDragGestures(onDragStart = { dragging = true; pick(it.x) }, onHorizontalDrag = { ch, _ -> ch.consume(); pick(ch.position.x) }, onDragEnd = { dragging = false }, onDragCancel = { dragging = false })
                    },
            ) {
                val density = LocalDensity.current
                val widthPx = with(density) { maxWidth.toPx() }; val heightPx = with(density) { 28.dp.toPx() }
                val hitboxPx = with(density) { 26.dp.toPx() }; val radiusPx = heightPx / 2f; val usablePx = (widthPx - heightPx).coerceAtLeast(0f)
                val f = if (dragging) dragFraction else animatedFraction
                Canvas(Modifier.fillMaxSize()) {
                    val corner = CornerRadius(radiusPx, radiusPx)
                    drawRoundRect(colors.trackBg, cornerRadius = corner)
                    drawRoundRect(colors.trackBorder, cornerRadius = corner, style = Stroke(1.dp.toPx()))
                    val fillW = (heightPx + usablePx * f).coerceIn(heightPx, widthPx)
                    drawRoundRect(Brush.horizontalGradient(colors.fillColors, 0f, fillW), size = Size(fillW, size.height), cornerRadius = corner)
                    val dotR = 2.dp.toPx()
                    for (i in options.indices) { val p = if (options.size > 1) i.toFloat() / (options.size - 1) else 0f; drawCircle(if (i < selectedIndex) colors.dotActive else colors.dotInactive, dotR, Offset(radiusPx + usablePx * p, size.height / 2f)) }
                    val center = Offset(radiusPx + usablePx * f, size.height / 2f); val thumbR = 9.5.dp.toPx()
                    drawCircle(Brush.radialGradient(listOf(colors.glow, Color.Transparent), center, thumbR * 1.8f), thumbR * 1.8f, center)
                    val s = thumbStretch.value
                    scale(s, 2f - s, center) { drawCircle(Color(0x45000000), thumbR + 1.dp.toPx(), center.copy(y = center.y + 1.dp.toPx())); drawCircle(Color.White, thumbR, center) }
                }
                options.forEachIndexed { idx, opt -> val p = if (options.size > 1) idx.toFloat() / (options.size - 1) else 0f
                    Box(Modifier.offset { IntOffset((radiusPx + usablePx * p - hitboxPx / 2f).roundToInt(), 0) }.width(26.dp).fillMaxHeight().semantics { contentDescription = opt.label }.selectable(idx == selectedIndex, role = Role.RadioButton) { selectStop(idx, tapped = true) }.tagged(tagFor(opt.tagKey)))
                }
            }
            Box(Modifier.widthIn(min = 64.dp), contentAlignment = Alignment.CenterEnd) {
                AnimatedContent(options[selectedIndex].label, transitionSpec = { val s = if (direction >= 0) 1 else -1; (slideInVertically(tween(200, easing = FastOutSlowInEasing)) { s * (it / 2) } + fadeIn(tween(180))) togetherWith (slideOutVertically(tween(160, easing = FastOutSlowInEasing)) { -s * (it / 2) } + fadeOut(tween(140))) }, label = "effort_readout") { Text(it, style = readoutStyle, textAlign = TextAlign.End, maxLines = 1) }
            }
        }
    }
}
