package ai.factory.droidoffice.ui.theme.artwork

import ai.factory.droidoffice.R
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.DrawScope
import kotlin.math.cos
import kotlin.math.sin
import kotlin.random.Random

val CarbonsCopy = Artwork(
    id = "carbons-copy", name = "Carbon’s Copy", blurb = "Woven carbon, a forge-orange edge and sparks in the dark.",
    image = R.drawable.art_carbons_copy, preview = R.drawable.preview_carbons_copy,
    portrait = PortraitArt(R.drawable.art_carbons_copy_portrait, focalX = .5f, focalY = .5f),
    x = .30f, y = .50f,
    bg = Color(0xFF07070A), tint = Color(0xFF0A0A0E), text = Color(0xFFF2F0ED), muted = Color(0xFFAAA6A1),
    accent = Color(0xFFFF6A1F), accent2 = Color(0xFF7484FF), line = Color.White, glass = .74f,
    terminal = TerminalInk("#f2f0ed", "#ff6a1f", "#050507", "#3a2418"),
    speed = .8f, stage = carbon(),
    luminous = LuminousComposerPalette(
        surface = Color(0xFF050508), core = Color(0xFFFF6A1F), mid = Color(0xFFFF8F61), hi = Color(0xFFFF9CB2),
        mix = Color(0xFFE678FF), accent2 = Color(0xFF7484FF), incandescent = Color(0xFFFFF1E2),
        stop = Color(0xFFFC423F), stopHi = Color(0xFFFF63A1),
        rimStops = listOf(Color(0x8FB83A0C), Color(0xDBFF6A1F), Color(0xD1FF8F61), Color(0xD6FF9CB2), Color(0xC7E678FF), Color(0xC27484FF), Color(0x57FF6A1F)),
        bloomStops = listOf(Color(0x85B83A0C), Color(0xFFFF6A1F), Color(0xFFFF9CB2), Color(0xFFE678FF), Color(0xFF7484FF), Color(0x52FF6A1F)),
    ),
)

/** Copper and blue-steel tows twist past each other. Exchange the front and back at each crossing. */
private fun carbon(): DrawScope.(ArtEdge, Float) -> Unit {
    val copper = Color(0xFFFF8138)
    val steel = Color(0xFF848BFF)
    val orange = bloom(copper)
    val blue = bloom(steel)
    val sparks = embers(copper, Color(0xFFFFCA88), steel)
    return { edge, t ->
        val y = edge.height * (if (edge.right) .59f else .31f) + 12f * sin(.36f * t)
        if (edge.picture) {
            glow(if (edge.right) orange else blue, Offset(18f, y), 80f, .45f, 128f)
            for (i in -42..42) {
                val angle = i * .12f - .33f * t
                for (layer in 0..1) {
                    val side = if ((cos(angle) > 0f) == (layer == 1)) 1f else -1f
                    val depth = side * cos(angle)
                    val x = 32f + 25f * side * sin(angle) - i * .4f
                    val start = Offset(x, y + 4f * i)
                    val end = Offset(x + 3f * depth - .4f, start.y + 4.2f)
                    val width = 9f + 7f * depth
                    val color = if ((side > 0f) == edge.right) copper else steel
                    val shine = (1f - i * i / 1800f) * (.48f + .32f * depth)
                    drawLine(color, start, end, width, alpha = shine * .64f)
                    val lip = Offset(width * .46f, 0f)
                    drawLine(color, start + lip, end + lip, 1.4f, StrokeCap.Round, alpha = shine)
                    drawLine(Color.White, start - lip, end - lip, .65f, alpha = shine * .48f)
                }
            }
        }
        sparks(edge, t)
    }
}

internal fun embers(hot: Color, light: Color, cool: Color): DrawScope.(ArtEdge, Float) -> Unit {
    val random = Random(16)
    val sparks = List(32) { FloatArray(4) { random.nextFloat() } }
    val halo = bloom(hot)
    return { edge, t ->
        for ((x, y, heat, drift) in sparks) {
            val phase = t * (.4f + drift) + y * 40f
            val center = Offset(
                74f * x + 11f * sin(phase),
                edge.height + 10f - ((y + if (edge.right) .41f else 0f) * edge.height + t * (6f + 17f * heat)) % (edge.height + 20f),
            )
            val color = if (drift > .94f) cool else if (heat > .6f) light else hot
            val alpha = .39f + .26f * sin(phase * 1.7f)
            val radius = .45f + heat
            glow(halo, center, radius * 6f, alpha * .45f)
            drawLine(color, center, center + Offset(-1.8f * cos(phase), radius * 2.8f), radius, StrokeCap.Round, alpha = alpha)
        }
    }
}
