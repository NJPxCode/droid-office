package ai.factory.droidoffice.artwork
import ai.factory.droidoffice.ui.theme.artwork.Artworks
import ai.factory.droidoffice.ui.worker.*
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
class LuminousComposerTest {
    @Test fun everyArtworkDefinesHighContrastLuminousComposerPalette() {
        assertEquals(8, Artworks.all.size)
        for (theme in Artworks.all) {
            val l = theme.luminous
            assertTrue("${theme.id} needs >= 3 rim stops", l.rimStops.size >= 3)
            assertTrue("${theme.id} needs >= 3 bloom stops", l.bloomStops.size >= 3)
            val draftContrast = luminousContrastRatio(theme.text, l.surface)
            assertTrue("${theme.id} draft text contrast on luminous surface must be >= 7:1 (got $draftContrast)", draftContrast >= 7f)
            val mutedContrast = luminousContrastRatio(theme.muted, l.surface)
            assertTrue("${theme.id} secondary text contrast on luminous surface must be >= 4.5:1 (got $mutedContrast)", mutedContrast >= 4.5f)
            val sendInk = luminousContrastInk(l.surface, l.core)
            val sendContrast = luminousContrastRatio(sendInk, l.core)
            assertTrue("${theme.id} Send icon contrast on luminous core must be >= 4.5:1 (got $sendContrast)", sendContrast >= 4.5f)
        }
    }
}
