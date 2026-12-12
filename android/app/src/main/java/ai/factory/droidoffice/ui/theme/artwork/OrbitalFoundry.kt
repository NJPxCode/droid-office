package ai.factory.droidoffice.ui.theme.artwork

import ai.factory.droidoffice.R
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import kotlin.math.cos
import kotlin.math.sin

internal val OrbitalFoundry = Artwork(
    id = "orbital-foundry", name = "Orbital Foundry", blurb = "A ring forge burning against the black of space.",
    image = R.drawable.art_orbital_foundry, preview = R.drawable.preview_orbital_foundry,
    portrait = PortraitArt(R.drawable.art_orbital_foundry_portrait, focalX = .5f, focalY = .27f),
    x = .50f, y = .45f,
    bg = Color(0xFF0A0505), tint = Color(0xFF100707), text = Color(0xFFFBEFEA), muted = Color(0xFFC0A59C),
    accent = Color(0xFFFF5A36), accent2 = Color(0xFFFFB347), line = Color(0xFFFFD9CC), glass = .74f,
    terminal = TerminalInk("#fbefea", "#ff5a36", "#080303", "#4a1d14"),
    speed = 1.1f, stage = foundry(),
    luminous = LuminousComposerPalette(
        surface = Color(0xFF070609), core = Color(0xFFFF803B), mid = Color(0xFFFFB347), hi = Color(0xFFFFE088),
        mix = Color(0xFFC978FF), accent2 = Color(0xFF5B9EF0), incandescent = Color(0xFFFFF1D6),
        stop = Color(0xFFFC423F), stopHi = Color(0xFFFF63A1),
        rimStops = listOf(Color(0x85C4723A), Color(0xD6FF803B), Color(0xDBFFB347), Color(0xD6FFE088), Color(0xBDC978FF), Color(0xC75B9EF0), Color(0x52FF803B)),
        bloomStops = listOf(Color(0x7AB96630), Color(0xFFFF803B), Color(0xFFFFB347), Color(0xFFFFE088), Color(0xFFC978FF), Color(0xFF5B9EF0), Color(0x57FF803B)),
    ),
)

/** Counter-rotating courses of heat shields sweep past the incandescent rim. */
private fun foundry(): DrawScope.(ArtEdge, Float) -> Unit {
    val hot = Color(0xFFFF5A36)
    val sun = Color(0xFFFFCE86)
    val corona = bloom(hot)
    val sparks = embers(hot, sun, Color(0xFFFFE2A8))
    val plate = Stroke(6f)
    val rim = Stroke(1.3f)
    return { edge, t ->
        if (edge.picture) {
            val center = Offset(-88f, edge.height * (if (edge.right) .48f else .71f))
            for (i in -6..6) {
                val a = i * .14f
                glow(corona, center + Offset(cos(a), sin(a)) * 129f, 46f, .27f + .09f * sin(23f * a + t))
            }
            drawCircle(Color(0xFF180712), 125f, center, .8f)
            drawCircle(sun, 125f, center, .86f, style = rim)
            for (course in 0..1) {
                val radius = 137f + 11f * course
                val origin = center - Offset(radius, radius)
                val span = Size(radius * 2f, radius * 2f)
                val phase = t * (if (course == 0) 5f else -2.5f)
                repeat(24) { i ->
                    val a = phase + 15f * i
                    drawArc(Color(0xFF250E1B), a, 14f, false, origin, span, .82f, plate)
                    drawArc(if (course == 0) sun else hot, a, 12f, false, origin, span, .46f, rim)
                    drawArc(sun, a, 1.5f, false, origin, span, .86f, rim)
                }
            }
        }
        sparks(edge, t)
    }
}
