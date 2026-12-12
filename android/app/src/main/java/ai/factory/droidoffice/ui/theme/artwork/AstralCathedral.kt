package ai.factory.droidoffice.ui.theme.artwork

import ai.factory.droidoffice.R
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.graphics.lerp
import kotlin.math.cos
import kotlin.math.sin
import kotlin.random.Random

private val lavender = Color(0xFFC39BFF)
private val gold = Color(0xFFF3C46B)

internal val AstralCathedral = Artwork(
    id = "astral-cathedral", name = "Astral Cathedral", blurb = "Monoliths floating through a lavender haze.",
    image = R.drawable.art_astral_cathedral, preview = R.drawable.preview_astral_cathedral,
    portrait = PortraitArt(R.drawable.art_astral_cathedral_portrait, focalX = .5f, focalY = .25f),
    x = .5f, y = .4f,
    bg = Color(0xFF0D0A16), tint = Color(0xFF120E1F), text = Color(0xFFF5F0FF), muted = Color(0xFFB6AACB),
    accent = lavender, accent2 = gold, line = Color(0xFFE6DBFF), glass = .74f,
    terminal = TerminalInk("#f5f0ff", "#c39bff", "#0a0712", "#3a2c5a"),
    speed = .5f, stage = nebula(),
    luminous = LuminousComposerPalette(
        surface = Color(0xFF080510), core = Color(0xFFF0CB91), mid = Color(0xFFF7B6A2), hi = Color(0xFFFFC0DC),
        mix = Color(0xFFE5A6FF), accent2 = Color(0xFFCC9FFF), incandescent = Color(0xFFFFF5E1),
        stop = Color(0xFFF95B84), stopHi = Color(0xFFFF7EB6),
        rimStops = listOf(Color(0x8A8561A2), Color(0xDBF0CB91), Color(0xD1F7B6A2), Color(0xD6FFC0DC), Color(0xCCE5A6FF), Color(0xB8CC9FFF), Color(0x5CF0CB91)),
        bloomStops = listOf(Color(0x858561A2), Color(0xFFF0CB91), Color(0xFFF7B6A2), Color(0xFFFFC0DC), Color(0xFFE5A6FF), Color(0xFFCC9FFF), Color(0x57F0CB91)),
    ),
)

/** An octahedral prism floats inside a gold armillary. Cull its far faces as it turns. */
private fun nebula(): DrawScope.(ArtEdge, Float) -> Unit {
    val random = Random(32)
    val stars = List(48) { FloatArray(4) { random.nextFloat() } }
    val violetGas = bloom(lavender)
    val amberGas = bloom(gold)
    val hairline = Stroke(.72f)
    val face by lazy { Path() }
    return { edge, t ->
        val phase = t + if (edge.right) 0f else 4.8f
        val y = edge.height * (if (edge.right) .49f else .67f) + 12f * sin(phase * .7f)
        glow(violetGas, Offset(38f, y), 79f, .37f, 134f)
        if (edge.picture) withTransform({
            translate(39f, y)
            rotate(8f * cos(phase * .35f), Offset.Zero)
            if (!edge.right) scale(.54f, .54f, Offset.Zero)
        }) {
            val spin = phase * .47f + .28f
            drawArc(gold, 180f, 180f, false, Offset(-36f, -11f), Size(72f, 22f), .65f, hairline)
            val bead = Offset(36f * cos(phase), 11f * sin(phase))
            if (bead.y < 0f) glow(amberGas, bead, 7f, 1f)
            repeat(4) { i ->
                val a = spin + i * 1.5707964f
                val x = 19f * cos(a)
                val next = -19f * sin(a)
                if (next < x) {
                    for (pole in -1..1 step 2) {
                        face.rewind()
                        face.moveTo(0f, 49f * pole)
                        face.lineTo(x, 5f * sin(a))
                        face.lineTo(next, 5f * cos(a))
                        face.close()
                        val light = .5f + .5f * cos(a + pole * .82f)
                        drawPath(face, lerp(Color(0xFF321C64), if (pole == 1) gold else Color.White, light), .86f)
                        drawPath(face, lavender, .8f, hairline)
                    }
                }
            }
            drawArc(gold, 0f, 180f, false, Offset(-36f, -11f), Size(72f, 22f), .95f, hairline)
            if (bead.y >= 0f) glow(amberGas, bead, 7f, 1f)
            glow(amberGas, Offset(0f, 49f), 14f, .95f, 34f)
        }
        for ((x, altitude, brightness, seed) in stars) {
            val twinkle = .7f + .3f * sin(phase * (.7f + brightness) + seed * 6.28f)
            val at = Offset(90f * x, edge.height + 2f - (edge.height * altitude + phase * (3f + 8f * brightness)) % (edge.height + 4f))
            drawCircle(gold, .47f + brightness, at, brightness * twinkle, blendMode = BlendMode.Screen)
        }
    }
}
