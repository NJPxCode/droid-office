package ai.factory.droidoffice.ui.worker
import ai.factory.droidoffice.core.Tags
import ai.factory.droidoffice.ui.components.*
import ai.factory.droidoffice.ui.theme.*
import androidx.compose.animation.*
import androidx.compose.animation.core.*
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.draw.*
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.*
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.*
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.*
import kotlin.random.Random
import kotlinx.coroutines.delay
internal object ThreadMotion {
    val Ease = CubicBezierEasing(0.22f, 1f, 0.36f, 1f)
    const val OPEN_MS = 280
    const val CLOSE_MS = 200
    const val TURN_MS = 150
    const val FADE_MS = 100
    const val THINKING_SHIMMER_MS = 2_000
    val open: EnterTransition = expandVertically(tween(OPEN_MS, easing = Ease), expandFrom = Alignment.Top) + fadeIn(tween(OPEN_MS, easing = Ease)) + slideInVertically(tween(OPEN_MS, easing = Ease)) { it.coerceAtMost(8) } +
            scaleIn(tween(OPEN_MS, easing = Ease), initialScale = 0.985f, transformOrigin = TransformOrigin(0f, 0f))
    val close: ExitTransition = shrinkVertically(tween(CLOSE_MS, easing = Ease), shrinkTowards = Alignment.Top) + fadeOut(tween(CLOSE_MS, easing = Ease))
}
@Composable internal fun rememberSweep(periodMs: Int): State<Float> = rememberInfiniteTransition(label = "sweep").animateFloat(0f, 1f, infiniteRepeatable(tween(periodMs, easing = LinearEasing)), label = "sweep")
internal fun Modifier.shimmer(sweep: State<Float>, highlight: Color, base: Color, span: Float) = this.graphicsLayer { compositingStrategy = CompositingStrategy.Offscreen }.drawWithContent {
        drawContent()
        val w = size.width * span
        val x = -w + sweep.value * (size.width + w)
        drawRect(Brush.linearGradient(0f to base, 0.4f to base, 0.5f to highlight, 0.6f to base, 1f to base, start = Offset(x, 0f), end = Offset(x + w, 0f)), blendMode = BlendMode.SrcIn)
    }
internal fun seconds(ms: Long): String = "${maxOf(1L, ms / 1000)}s"
@Composable internal fun ThinkingBlock(id: String, text: String, live: Boolean, open: Boolean, onToggle: () -> Unit, modifier: Modifier = Modifier, tookMs: Long? = null, startedAtMs: Long? = null, redacted: Boolean = false) {
    val reveal = rememberReveal()
    val seen = remember(id) { workerNowMillis() }
    var now by remember(id) { mutableLongStateOf(workerNowMillis()) }
    LaunchedEffect(id, live) { while (live) { now = workerNowMillis(); delay(1_000) } }
    val duration = if (live) seconds(now - (startedAtMs ?: seen)) else tookMs?.let(::seconds)
    val label = when {
        live -> "Thinking for $duration"
        duration != null -> "Thought for $duration"
        else -> "Thought"
    }
    Column(modifier.fillMaxWidth().then(reveal.modifier).tagged(Tags.Worker.threadEntry(id))) {
        if (redacted) {
            Row(Modifier.heightIn(min = 28.dp), verticalAlignment = Alignment.CenterVertically) {
                Icon(OfficeIcons.Lock, null, Modifier.size(12.dp), tint = ThreadPalette.TextTertiary)
                Spacer(Modifier.width(8.dp))
                Text("Thinking content redacted by provider", style = MaterialTheme.typography.bodySmall.copy(fontSize = 13.sp, color = ThreadPalette.ToolLabel, fontStyle = androidx.compose.ui.text.font.FontStyle.Italic))
            }
            return@Column
        }
        val turn by animateFloatAsState(if (open) 90f else 0f, tween(ThreadMotion.TURN_MS), label = "chevron")
        Row(
            Modifier.clip(RoundedCornerShape(4.dp)).disclosure(open) { if (!open) reveal.ask(); onToggle() }.clearAndSetSemantics {
                contentDescription = if (open) "Collapse $label" else "Expand $label"
                stateDescription = if (open) "Expanded" else "Collapsed"
                role = Role.Button
                onClick { onToggle(); true }
            }.tagged(Tags.Worker.threadToggle(id)).heightIn(min = 34.dp).padding(vertical = 3.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            val style = MaterialTheme.typography.bodySmall.copy(fontSize = 13.sp, lineHeight = 18.sp)
            if (live) {
                val sweep = rememberSweep(ThreadMotion.THINKING_SHIMMER_MS)
                Text("Thinking", style = style.copy(color = ThreadPalette.ToolLabel), modifier = Modifier.shimmer(sweep, ThreadPalette.Text, ThreadPalette.ToolLabel, span = 4f))
                Text(" for $duration", style = style.copy(color = ThreadPalette.TextTertiary))
            } else { Text(buildAnnotatedString { append("Thought"); if (duration != null) withStyle(SpanStyle(color = ThreadPalette.TextTertiary)) { append(" for $duration") } }, style = style.copy(color = ThreadPalette.ToolLabel)) }
            Icon(OfficeIcons.Chevron, null, Modifier.padding(start = 6.dp).size(12.dp).graphicsLayer { rotationZ = turn }, tint = ThreadPalette.TextTertiary)
        }
        AnimatedVisibility(open, enter = ThreadMotion.open, exit = ThreadMotion.close) {
            Box(Modifier.fillMaxWidth().heightIn(max = 300.dp).verticalScroll(rememberScrollState()).padding(start = 12.dp, top = 2.dp, bottom = 4.dp)) { ThreadSelection { Text(text, style = MaterialTheme.typography.bodySmall.copy(fontSize = 13.sp, lineHeight = 20.8.sp, color = ThreadPalette.TextTertiary)) } }
        }
    }
}
private val RETRY_PATTERN = Regex("retry|error|fail", RegexOption.IGNORE_CASE)
@Composable internal fun LiveStatusRow(label: String, modifier: Modifier = Modifier, more: Int = 0, operation: Boolean = true, working: Boolean = false, since: Long? = null) {
    val isRetry = operation && RETRY_PATTERN.containsMatchIn(label)
    val sweep = rememberSweep(ThreadMotion.THINKING_SHIMMER_MS)
    val spin = rememberSweep(3_200)
    val glyphColor = if (isRetry) Color(0xFFE5A93C) else MaterialTheme.colorScheme.primary
    val baseColor = if (isRetry) Color(0xFFE5A93C).copy(alpha = 0.6f) else ThreadPalette.ToolLabel
    val highlightColor = if (isRetry) Color(0xFFE5A93C) else ThreadPalette.Text
    val style = MaterialTheme.typography.bodySmall.copy(fontSize = 13.sp, lineHeight = 18.sp, color = baseColor, fontFeatureSettings = "tnum")
    Row(modifier = modifier.fillMaxWidth().semantics { contentDescription = label }.tagged(Tags.Worker.THREAD_STATUS).padding(vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
        Text("✳", style = MaterialTheme.typography.bodySmall.copy(fontSize = 14.sp, lineHeight = 16.sp, color = glyphColor), modifier = Modifier.padding(end = 8.dp).graphicsLayer { rotationZ = spin.value * 360f })
        Text(if (working && since != null) "Working for " else label, style = style, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false).semantics { liveRegion = LiveRegionMode.Polite }.shimmer(sweep, highlightColor, baseColor, span = 4f))
        if (since != null) { if (!working) Spacer(Modifier.width(6.dp)); TurnClock(since, style.copy(color = ThreadPalette.TextTertiary)) }
        if (more > 0) { Text("+$more running", style = style.copy(color = ThreadPalette.TextTertiary), maxLines = 1, modifier = Modifier.padding(start = 8.dp).tagged(Tags.Worker.THREAD_STATUS_MORE)) }
    }
}
