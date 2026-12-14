package ai.factory.droidoffice.ui.components
import ai.factory.droidoffice.core.*
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.*
import androidx.compose.ui.graphics.*
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.*
import kotlin.math.*
@Composable fun EffortDialMark(effort: Effort, modifier: Modifier = Modifier, height: Dp = 11.dp) {
    val color = Color(EffortDial.colors.getValue(effort))
    val sweep = 180f * EffortDial.fraction(effort)
    val label = EffortDial.label(effort)
    Canvas(modifier.size(height * (22f / 12.5f), height).semantics { contentDescription = label }) {
        val u = size.height / 12.5f; val c = Offset(11f * u, 11f * u)
        fun along(deg: Float, r: Float) = (deg * (PI / 180.0)).let { a -> Offset(c.x + r * u * cos(a).toFloat(), c.y + r * u * sin(a).toFloat()) }
        for (k in 0..5) drawLine(Color.White.copy(alpha = 0.28f), along(180f + k * 36f, 9.6f), along(180f + k * 36f, 10.6f), 0.7f * u)
        val r = 8f * u; val tl = Offset(c.x - r, c.y - r); val box = Size(r * 2, r * 2); val st = Stroke(1.6f * u, cap = StrokeCap.Round)
        drawArc(Color.White.copy(alpha = 0.13f), 180f, 180f, false, tl, box, style = st)
        drawArc(color, 180f, sweep, false, tl, box, style = st)
        drawLine(color, c, along(180f + sweep, 5f), 1.1f * u, StrokeCap.Round)
        drawCircle(Color(0xFFEDEDED), 1.5f * u, c)
    }
}
