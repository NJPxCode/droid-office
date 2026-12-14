package ai.factory.droidoffice.ui.theme.artwork
import ai.factory.droidoffice.ui.theme.DrawableId
import androidx.compose.runtime.Immutable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.DrawScope
data class TerminalInk(val foreground: String, val cursor: String, val background: String, val selection: String)
data class PortraitArt(val image: DrawableId, val focalX: Float, val focalY: Float)
@Immutable data class LuminousComposerPalette(
    val surface: Color, val core: Color, val mid: Color, val hi: Color, val mix: Color,
    val accent2: Color, val incandescent: Color, val stop: Color, val stopHi: Color,
    val rimStops: List<Color> = listOf(core.copy(alpha = 0.68f), core, mid, hi, mix, accent2, core.copy(alpha = 0.45f)),
    val bloomStops: List<Color> = listOf(core.copy(alpha = 0.52f), core, mid, hi, mix, accent2, core.copy(alpha = 0.34f)),
)
data class ArtEdge(val height: Float, val right: Boolean, val picture: Boolean)
data class Artwork(
    val id: String, val name: String, val blurb: String, val image: DrawableId, val preview: DrawableId,
    val x: Float, val y: Float, val bg: Color, val tint: Color, val text: Color, val muted: Color,
    val accent: Color, val accent2: Color, val line: Color, val glass: Float, val terminal: TerminalInk,
    val speed: Float = 1f, val stage: DrawScope.(ArtEdge, Float) -> Unit, val luminous: LuminousComposerPalette,
    val shade: Float = 0f, val veilStart: Float = .55f, val veil: Color = Color.Black.copy(alpha = .55f), val portrait: PortraitArt? = null,
) {
    internal fun phoneArt(isPortrait: Boolean, smallestWidthDp: Int) = portrait?.takeIf { isPortrait && smallestWidthDp in 1 until 600 }
}
object Artworks {
    val all = listOfNotNull(CarbonsCopy, NightlyOrbit, NeoTokyo, KyotoFirefly, OrbitalFoundry, AbyssalBiolume, AstralCathedral, SakuraMist)
    fun find(id: String?) = all.find { it.id == id }
}
