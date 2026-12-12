package ai.factory.droidoffice.ui.theme.artwork

import ai.factory.droidoffice.R
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.DrawScope
import kotlin.math.sin
import kotlin.random.Random

internal val NeoTokyo = Artwork(
    id = "neo-tokyo", name = "Neo Tokyo", blurb = "Neon from the skyline ripples across the river.",
    image = R.drawable.art_neo_tokyo, preview = R.drawable.preview_neo_tokyo,
    portrait = PortraitArt(R.drawable.art_neo_tokyo_portrait, focalX = .73f, focalY = .34f),
    x = .60f, y = .50f,
    bg = Color(0xFF06060D), tint = Color(0xFF090914), text = Color(0xFFF4F1FF), muted = Color(0xFFAAA5C2),
    accent = Color(0xFFFF3F8E), accent2 = Color(0xFF2FE0FF), line = Color(0xFFE2DCFF), glass = .72f,
    terminal = TerminalInk("#f4f1ff", "#ff3f8e", "#05050c", "#4a1a33"),
    speed = .7f, stage = canal(),
    luminous = LuminousComposerPalette(
        surface = Color(0xFF05050C), core = Color(0xFFFF599D), mid = Color(0xFFFA66D2), hi = Color(0xFFEC9BFF),
        mix = Color(0xFF9290FF), accent2 = Color(0xFF2FE0FF), incandescent = Color(0xFFF4E8FF),
        stop = Color(0xFFFF4252), stopHi = Color(0xFFFF6EA8),
        rimStops = listOf(Color(0x8FD62676), Color(0xDBFF599D), Color(0xD1FA66D2), Color(0xCCEC9BFF), Color(0xD69290FF), Color(0xDB2FE0FF), Color(0x6674E8FF)),
        bloomStops = listOf(Color(0x85D62676), Color(0xFFFF599D), Color(0xFFFA66D2), Color(0xFF9290FF), Color(0xFF2FE0FF), Color(0x5C2FE0FF)),
    ),
)

/** Out-of-focus lights along the far quay scatter in shortening ripples toward the horizon. */
private fun canal(): DrawScope.(ArtEdge, Float) -> Unit {
    val neon = arrayOf(Color(0xFFFF459B), Color(0xFF38DEFF), Color(0xFFFFA66C))
    val halos = neon.map(::bloom)
    val random = Random(51)
    val lights = List(14) { FloatArray(4) { random.nextFloat() } }
    return { edge, t ->
        val horizon = edge.height * (if (edge.right) .54f else .64f)
        for ((i, seed) in lights.withIndex()) {
            val (x, y, z, phase) = seed
            val hue = if (i % 7 == 0) 2 else if ((i % 2 == 0) == edge.right) 0 else 1
            val lamp = Offset(x * 87f, horizon - y * y * edge.height * .37f)
            val radius = 1f + z * z * 5f
            val pulse = .52f + .18f * sin(t * (.51f + z) + phase * 31f)
            glow(halos[hue], lamp, radius * 5f, pulse, radius * 7f)
            drawCircle(neon[hue], radius, lamp, pulse * .56f, blendMode = BlendMode.Screen)
            if (!edge.picture || i > 3) continue
            val base = Offset(12f + i * 17f, horizon)
            glow(halos[hue], base, 17f, pulse, 63f)
            repeat(30) { j ->
                val depth = j / 30f
                val wave = sin(4.5f * j + i + t * 1.5f) + .52f * sin(1.3f * j - t)
                val p = base + Offset(wave * (2f + 4f * depth), 109f * depth * depth)
                val span = Offset((1f + 9f * depth) * (.8f + .37f * wave), 0f)
                drawLine(neon[hue], p - span, p + span, .5f + depth, StrokeCap.Round,
                    alpha = pulse * (1f - depth) * (.68f + .2f * wave), blendMode = BlendMode.Screen)
            }
        }
    }
}
