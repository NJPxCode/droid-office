package ai.factory.droidoffice.ui.theme.artwork

import ai.factory.droidoffice.R
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.withTransform
import kotlin.math.cos
import kotlin.math.sin
import kotlin.random.Random

internal val AbyssalBiolume = Artwork(
    id = "abyssal-biolume", name = "Abyssal", blurb = "Bioluminescent currents deep in the trench.",
    image = R.drawable.art_abyssal_biolume, preview = R.drawable.preview_abyssal_biolume,
    portrait = PortraitArt(R.drawable.art_abyssal_biolume_portrait, focalX = .55f, focalY = .37f),
    x = .50f, y = .40f,
    bg = Color(0xFF020B14), tint = Color(0xFF03101C), text = Color(0xFFEAF8FB), muted = Color(0xFF93B4BF),
    accent = Color(0xFF2EE6D6), accent2 = Color(0xFF7A6BFF), line = Color(0xFFC9F4FF), glass = .72f,
    terminal = TerminalInk("#eaf8fb", "#2ee6d6", "#010910", "#0f3a44"),
    speed = .7f, stage = caustics(Color(0xFF2EE6D6), Color(0xFF7A6BFF), Color(0xFFBAFCFF)),
    luminous = LuminousComposerPalette(
        surface = Color(0xFF030A0E), core = Color(0xFF2EE6D6), mid = Color(0xFF3CC9EC), hi = Color(0xFF79C8FF),
        mix = Color(0xFF84A2FF), accent2 = Color(0xFF7A6BFF), incandescent = Color(0xFFD8FFFA),
        stop = Color(0xFFFE577D), stopHi = Color(0xFFFF63A1),
        rimStops = listOf(Color(0x940E8F98), Color(0xC72EE6D6), Color(0xC23CC9EC), Color(0xD179C8FF), Color(0xB884A2FF), Color(0xA87A6BFF), Color(0x572EE6D6)),
        bloomStops = listOf(Color(0x8C0E8F98), Color(0xFF2EE6D6), Color(0xFF79C8FF), Color(0xFF84A2FF), Color(0xFF7A6BFF), Color(0x592EE6D6)),
    ),
)

/** A short contraction propels each bell. The tentacles follow the stroke with a delay. */
private fun caustics(teal: Color, violet: Color, ice: Color): DrawScope.(ArtEdge, Float) -> Unit {
    val random = Random(34)
    val motes = List(43) { FloatArray(4) { random.nextFloat() } }
    val haze = bloom(teal)
    val dome = Brush.radialGradient(
        0f to violet.copy(alpha = .73f), .61f to teal.copy(alpha = .25f), .93f to teal.copy(alpha = .68f), 1f to ice,
        center = Offset.Zero, radius = 29f,
    )
    val fine = Stroke(.85f)
    val broad = Stroke(2.1f)
    val path by lazy { Path() }
    return { edge, t ->
        val phase = if (edge.right) t else t + 4.9f
        val beat = 1.48f * phase
        val stroke = .5f + .5f * cos(beat - .56f * (1f - cos(beat)))
        val width = 1f - .22f * stroke * stroke
        val y = edge.height * (if (edge.right) .42f else .67f) + 15f * cos(.17f * phase) - 5f * sin(beat)
        glow(haze, Offset(36f, y), 85f, .28f, 127f)
        if (edge.picture) withTransform({
            translate(43f + 8f * sin(.29f * phase), y)
            rotate(11f * cos(.29f * phase), Offset.Zero)
            if (!edge.right) scale(.58f, .58f, Offset.Zero)
        }) {
            for (i in -4..4) {
                val root = 5.6f * i * width
                val length = 76f + 17f * cos(2.6f * i)
                path.rewind()
                path.moveTo(root, 0f)
                for (j in 1..24) {
                    val d = j / 24f
                    val wave = 6f * sin(10f * d + i - beat) + 10f * sin(4f * d - phase * .4f)
                    path.lineTo(root * (1f - d * .44f) + d * wave, d * length)
                }
                drawPath(path, if (i % 2 == 0) teal else violet, .58f, style = if (i in -1..1) broad else fine)
            }
            withTransform({ scale(width, .64f + .24f * stroke * stroke, Offset.Zero) }) {
                drawArc(dome, 180f, 180f, true, Offset(-29f, -29f), Size(58f, 58f))
                for (i in 1..3) {
                    val r = i * 7f
                    drawArc(ice, 180f, 180f, false, Offset(-r, -29f), Size(2 * r, 58f), .31f, fine)
                }
                drawOval(violet, Offset(-29f, -6f), Size(58f, 12f), .52f)
                drawOval(ice, Offset(-29f, -6f), Size(58f, 12f), .86f, fine)
            }
        }
        for ((x, y0, glint, drift) in motes) {
            val center = Offset(x * 91f + 7f * sin(phase * .33f + y0 * 9f), edge.height + 4f - (y0 * edge.height + phase * (2f + 5f * glint)) % (edge.height + 8f))
            val alpha = .29f + .19f * sin(phase * (.6f + drift) + x * 30f)
            drawCircle(if (glint > .65f) violet else ice, .6f + glint * 1.2f, center, alpha)
        }
    }
}
