package ai.factory.droidoffice.ui.theme.artwork

import ai.factory.droidoffice.R
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.graphics.lerp
import kotlin.math.cos
import kotlin.math.pow
import kotlin.math.sin
import kotlin.random.Random

internal val NightlyOrbit = Artwork(
    id = "nightly-orbit", name = "Nightly Orbit", blurb = "A violet dawn breaking over a sleeping planet.",
    image = R.drawable.art_nightly_orbit, preview = R.drawable.preview_nightly_orbit,
    portrait = PortraitArt(R.drawable.art_nightly_orbit_portrait, focalX = .72f, focalY = .77f),
    x = .5f, y = .8f,
    bg = Color(0xFF07051A), tint = Color(0xFF0B0820), text = Color(0xFFF1EEFF), muted = Color(0xFFAEA6CF),
    accent = Color(0xFFA97BFF), accent2 = Color(0xFFFF7A45), line = Color(0xFFD9CCFF), glass = .72f,
    terminal = TerminalInk("#f1eeff", "#a97bff", "#05031a", "#33245c"),
    speed = .6f, stage = starfield(),
    luminous = LuminousComposerPalette(
        surface = Color(0xFF050312), core = Color(0xFFA97BFF), mid = Color(0xFF8D9EFF), hi = Color(0xFFA3C4FF),
        mix = Color(0xFFFF88B8), accent2 = Color(0xFFFF7A45), incandescent = Color(0xFFFFE9DC),
        stop = Color(0xFFFF5268), stopHi = Color(0xFFFF79B0),
        rimStops = listOf(Color(0x8A5C3EB8), Color(0xD6A97BFF), Color(0xCC8D9EFF), Color(0xD6A3C4FF), Color(0xDBFF88B8), Color(0xD1FF7A45), Color(0x5CFFB48B)),
        bloomStops = listOf(Color(0x855C3EB8), Color(0xFFA97BFF), Color(0xFF8D9EFF), Color(0xFFA3C4FF), Color(0xFFFF88B8), Color(0xFFFF7A45), Color(0x57FFB48B)),
    ),
)

private data class Star(
    val x: Float, val y: Float, val color: Color, val magnitude: Float, val alpha: Float,
    val speed: Float, val frequency: Float, val phase: Float, val spikes: Boolean,
)

/** The back half of the rings goes behind the planet; the near half cuts across the terminator. */
private fun starfield(): DrawScope.(ArtEdge, Float) -> Unit {
    val random = Random(26)
    val tones = arrayOf(Color.White, Color(0xFFCBB8FF), Color(0xFFFFB08A))
    val stars = buildList {
        fun layer(count: Int, speed: Float, opacity: Float, near: Boolean = false) {
            repeat(count) {
                val x = random.nextFloat()
                val y = random.nextFloat() * .78f
                val sky = ((.78f - y) / .30f).coerceIn(0f, 1f)
                val magnitude = random.nextFloat().pow(2.5f)
                val tint = lerp(Color.White, tones.random(random), .25f + .6f * random.nextFloat())
                add(Star(x, y, tint, magnitude, .9f * opacity * sky * sky * (3f - 2f * sky),
                    speed, .8f + 2.4f * random.nextFloat(), random.nextFloat() * 40f, near && magnitude > .86f))
            }
        }
        layer(16, 1.2f, 1f, near = true)
        layer(34, .6f, .8f)
        layer(60, .3f, .55f)
    }
    val halo = bloom(Color(0xFFAD77FF))
    val globe = Brush.radialGradient(
        0f to Color(0xFF211337), .60f to Color(0xFF3E2564), .84f to Color(0xFFA378DD), 1f to Color(0xFFFFBD91),
        center = Offset(7f, -8f), radius = 34f,
    )
    val rings = listOf(Stroke(1.4f), Stroke(3.4f), Stroke(.68f))
    return { edge, t ->
        val phase = if (edge.right) t else t + 16f
        for (star in stars) {
            val center = Offset((star.x * 112f + phase * star.speed) % 112f - 6f, star.y * edge.height)
            val alpha = star.alpha * (.75f + .25f * sin(phase * star.frequency * .5f + star.phase)) * (.3f + .7f * star.magnitude)
            val radius = .38f + .71f * star.magnitude
            drawCircle(star.color, radius, center, alpha, blendMode = BlendMode.Screen)
            if (star.spikes) {
                glow(halo, center, 8f, alpha * .35f)
                drawLine(star.color, center - Offset(4f, 0f), center + Offset(4f, 0f), .55f, alpha = alpha * .57f)
                drawLine(star.color, center - Offset(0f, 5f), center + Offset(0f, 5f), .55f, alpha = alpha * .57f)
            }
        }
        val y = edge.height * (if (edge.right) .36f else .6f) + 15f * sin(phase * .16f)
        glow(halo, Offset(24f, y), 88f, .42f)
        if (edge.picture) withTransform({
            translate(41f + 5f * sin(phase * .13f), y)
            rotate(24f + 5f * sin(phase * .22f), Offset.Zero)
            if (!edge.right) scale(.49f, .49f, Offset.Zero)
        }) {
            val incline = .29f + .08f * sin(.26f * phase)
            val angle = phase * .44f + 2.4f
            repeat(2) { pass ->
                if (pass == 1) drawCircle(globe, 24f, Offset.Zero)
                for ((i, ring) in rings.withIndex()) {
                    val r = 33f + i * 5f
                    drawArc(tones[if (i == 1) 1 else 2], if (pass == 0) 180f else 0f, 180f, false,
                        Offset(-r, -r * incline), Size(2 * r, 2 * r * incline), .72f, ring)
                }
                if ((sin(angle) > 0f) == (pass == 1)) {
                    val moon = Offset(47f * cos(angle), 47f * incline * sin(angle))
                    glow(halo, moon, 9f, .85f)
                    drawCircle(tones[2], 2.6f, moon)
                }
            }
        }
    }
}
