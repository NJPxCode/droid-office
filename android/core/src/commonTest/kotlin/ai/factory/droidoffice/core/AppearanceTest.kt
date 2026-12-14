package ai.factory.droidoffice.core
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue
class AppearanceTest {
    private val web = mapOf(
        .72f to listOf(.18f to .12f, .32f to .24f, .5f to .4f, .72f to .62f, .86f to .8f, 1f to 1f),
        .74f to listOf(.2f to .14f, .34f to .26f, .52f to .42f, .74f to .64f, .88f to .82f, 1f to 1f),
        .84f to listOf(.3f to .24f, .44f to .36f, .62f to .52f, .84f to .74f, .94f to .88f, 1f to 1f),
    )
    @Test fun brightGrayTakesTheNinetiethPercentileAndCountsTransparentAsDark() {
        val black = 0xFF000000.toInt()
        val white = 0xFFFFFFFF.toInt()
        assertEquals(0, Glass.brightGray(IntArray(20) { if (it < 19) black else white }))
        assertEquals(255, Glass.brightGray(IntArray(20) { if (it < 18) black else white }))
        assertEquals(0, Glass.brightGray(IntArray(10) { 0x00FFFFFF }))
        assertEquals(128, Glass.brightGray(IntArray(4) { 0xFF808080.toInt() }))
    }
    @Test fun unknownOrMissingIdsReadAsDefaults() {
        assertEquals(GlassLevel.Frosted, GlassLevel.parse(null))
        assertEquals(GlassLevel.Frosted, GlassLevel.parse("hazy"))
        assertEquals(GlassLevel.Crystal, GlassLevel.parse("crystal"))
        assertEquals(WallpaperSource.Artwork, WallpaperSource.parse("custom"))
        assertEquals(WallpaperDim.None, WallpaperDim.parse(null))
        assertEquals(WallpaperBlur.Strong, WallpaperBlur.parse("strong"))
        assertEquals(BackdropMotion.Live, BackdropMotion.parse("paused"))
        assertEquals(listOf("crystal", "clear", "tinted", "frosted", "smoked", "solid"), GlassLevel.entries.map { it.id })
    }
}
