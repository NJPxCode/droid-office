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
import kotlin.math.cos
import kotlin.math.sin
import kotlin.math.sqrt
import kotlin.random.Random

internal val KyotoFirefly = Artwork(
    id = "kyoto-firefly", name = "Kyoto Firefly", blurb = "A mossy temple garden lit by drifting fireflies.",
    image = R.drawable.art_kyoto_firefly, preview = R.drawable.preview_kyoto_firefly,
    portrait = PortraitArt(R.drawable.art_kyoto_firefly_portrait, focalX = .35f, focalY = .28f),
    x = .5f, y = .5f,
    bg = Color(0xFF04100C), tint = Color(0xFF061510), text = Color(0xFFEEF6EF), muted = Color(0xFFA1B8AA),
    accent = Color(0xFFF3C45A), accent2 = Color(0xFF4FD1A1), line = Color(0xFFD7F0E0), glass = .72f,
    terminal = TerminalInk("#eef6ef", "#f3c45a", "#030d09", "#2c3a1e"),
    speed = .7f, stage = lanterns(),
    luminous = LuminousComposerPalette(
        surface = Color(0xFF030C08), core = Color(0xFFF3C45A), mid = Color(0xFFFFA963), hi = Color(0xFFFF9E84),
        mix = Color(0xFFB8FB7A), accent2 = Color(0xFF4FD1A1), incandescent = Color(0xFFFFF2CF),
        stop = Color(0xFFFC5A54), stopHi = Color(0xFFFF7A98),
        rimStops = listOf(Color(0x8FC47248), Color(0xB8FF9E84), Color(0xCCFFA963), Color(0xDBF3C45A), Color(0xD6B8FB7A), Color(0xC24FD1A1), Color(0x61268A6C)),
        bloomStops = listOf(Color(0x80C47248), Color(0xFFFF9E84), Color(0xFFFFA963), Color(0xFFF3C45A), Color(0xFFB8FB7A), Color(0xFF4FD1A1), Color(0x57268A6C)),
    ),
)

private fun lanterns(): DrawScope.(ArtEdge, Float) -> Unit {
    val random = Random(37)
    val flies = List(24) { FloatArray(4) { random.nextFloat() } }
    val ink = Color(0xFF361512)
    val candle = bloom(Color(0xFFFF9C32))
    val lime = bloom(Color(0xFFC9FF7A))
    val paper = Brush.radialGradient(
        0f to Color(0xFFFFF8C1), .53f to Color(0xFFFFB446), 1f to Color(0xFFC83D17),
        center = Offset(2f, 1f), radius = 26f,
    )
    val rib = Stroke(.75f)
    return { edge, t ->
        val breeze = t * .65f + if (edge.right) 0f else 2.1f
        if (edge.picture) withTransform({
            translate(39f, edge.height * (if (edge.right) .38f else .66f))
            rotate(5f * sin(breeze), Offset(0f, -88f))
            if (!edge.right) scale(.62f, .62f, Offset.Zero)
        }) {
            drawLine(ink, Offset(0f, -edge.height * 1.2f), Offset.Zero, 1.2f, alpha = .64f)
            glow(candle, Offset.Zero, 76f, .54f + .07f * cos(t * 2f))
            drawOval(paper, Offset(-21f, -28f), Size(42f, 56f), .88f)
            for (i in -5..5) {
                val w = 21f * sqrt(1f - i * i / 36f)
                drawArc(ink, 0f, 180f, false, Offset(-w, 4.67f * i - 2f), Size(w * 2, 4f), .48f, rib)
            }
            drawRect(ink, Offset(-11f, -28f), Size(22f, 4f))
            drawRect(ink, Offset(-11f, 24f), Size(22f, 4f))
            drawLine(ink, Offset(0f, 27f), Offset(0f, 35f), 1f)
            drawLine(Color(0xFFDD5421), Offset(0f, 35f), Offset(3f * sin(breeze - .6f), 47f), 3f)
        }
        for ((x, y, z, phase) in flies) {
            val a = breeze * (.38f + z) + 26f * phase
            val center = Offset(80f * x + 12f * sin(a), edge.height * y + 15f * cos(a * 1.3f))
            val pulse = .53f + .46f * sin(a * 1.7f)
            val light = pulse * pulse
            val hue = if (phase > .6f) lime else candle
            glow(hue, center, 12f + z * 13f, light * .42f)
            glow(hue, center, 2f + z * 4f, light)
            drawCircle(Color(0xFFFFF8B6), .7f + z, center, light, blendMode = BlendMode.Plus)
        }
    }
}
