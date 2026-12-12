package ai.factory.droidoffice.ui.theme.artwork

import ai.factory.droidoffice.R
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.graphics.drawscope.withTransform
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.sin
import kotlin.random.Random

internal val SakuraMist = Artwork(
    id = "sakura-mist", name = "Sakura Mist", blurb = "A pastel dawn with cherry blossoms on the wind.",
    image = R.drawable.art_sakura_mist, preview = R.drawable.preview_sakura_mist,
    portrait = PortraitArt(R.drawable.art_sakura_mist_portrait, focalX = .25f, focalY = .41f),
    x = .5f, y = .5f,
    bg = Color(0xFF1A1117), tint = Color(0xFF22161E), text = Color(0xFFFFF4F8), muted = Color(0xFFD2B6C3),
    accent = Color(0xFFFF8FB8), accent2 = Color(0xFFFFD1E0), line = Color(0xFFFFE0EC), glass = .84f,
    terminal = TerminalInk("#fff4f8", "#ff8fb8", "#160e13", "#5a2c40"),
    shade = .06f, veilStart = .6f, veil = Color(0xFF28121E).copy(alpha = .35f),
    speed = .56f, stage = petals(),
    luminous = LuminousComposerPalette(
        surface = Color(0xFF11090F), core = Color(0xFFF49AB8), mid = Color(0xFFFFBFA8), hi = Color(0xFFFFE3CF),
        mix = Color(0xFFE59EFF), accent2 = Color(0xFFB996F8), incandescent = Color(0xFFFFF6F0),
        stop = Color(0xFFFB526B), stopHi = Color(0xFFFF78B4),
        rimStops = listOf(Color(0x8FA8587C), Color(0xD6F49AB8), Color(0xD1FFBFA8), Color(0xDBFFE3CF), Color(0xC7E59EFF), Color(0xB3B996F8), Color(0x57F49AB8)),
        bloomStops = listOf(Color(0x85A8587C), Color(0xFFF49AB8), Color(0xFFFFBFA8), Color(0xFFFFE3CF), Color(0xFFE59EFF), Color(0xFFB996F8), Color(0x57F49AB8)),
    ),
)

private fun petals(): DrawScope.(ArtEdge, Float) -> Unit {
    val random = Random(42)
    val seeds = List(22) { FloatArray(4) { random.nextFloat() } }
    val shape by lazy {
        Path().apply {
            moveTo(0f, 1f)
            cubicTo(-.28f, .84f, -.65f, -.08f, -.48f, -.67f)
            cubicTo(-.38f, -1.02f, -.12f, -1.10f, 0f, -.87f)
            cubicTo(.12f, -1.10f, .38f, -1.02f, .48f, -.67f)
            cubicTo(.65f, -.08f, .28f, .84f, 0f, 1f)
            close()
        }
    }
    val color = Brush.verticalGradient(
        0f to Color(0xFFFFF3E4), .65f to Color(0xFFF99EBE), 1f to Color(0xFFA03161), startY = -1f, endY = 1f,
    )
    val pollen = Color(0xFFFFCC7C)
    return { edge, t ->
        val wind = t * .48f + if (edge.right) 0f else 2f
        if (edge.picture) {
            val branch = edge.height * (if (edge.right) .72f else .23f)
            repeat(3) { i ->
                val radius = 17f - i * 3f
                withTransform({
                    translate(17f + 15f * i + 3f * sin(wind), branch + 28f * i + 2f * cos(wind + i))
                    rotate(22f * i + 7f * sin(wind), Offset.Zero)
                }) {
                    repeat(5) { j -> rotate(j * 72f, Offset.Zero) {
                        withTransform({
                            translate(0f, -radius * .82f)
                            scale(radius * 1.23f, radius, Offset.Zero)
                        }) { drawPath(shape, color, .88f) }
                        drawLine(pollen, Offset.Zero, Offset(1f, -radius * .5f), .7f)
                        drawCircle(pollen, 1.25f, Offset(1f, -radius * .5f))
                    } }
                }
            }
        }
        for ((x, y, spin, z) in seeds) {
            val radius = 2.5f + 10f * z * z
            val phase = t * (.61f + spin) + 30f * y
            val cx = 82f * x + 16f * sin(wind + 10f * y) + 5f * sin(phase)
            val cy = (edge.height * y + t * (10f + 2.1f * radius)) % (edge.height + 42f) - 21f + 6f * cos(phase)
            withTransform({
                translate(cx, cy)
                rotate(phase * 40f, Offset.Zero)
                scale(radius * (.12f + abs(cos(phase))), radius, Offset.Zero)
            }) { drawPath(shape, color, .4f + .49f * z) }
        }
    }
}
