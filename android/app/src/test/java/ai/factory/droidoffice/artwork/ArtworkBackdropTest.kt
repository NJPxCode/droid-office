package ai.factory.droidoffice.artwork
import ai.factory.droidoffice.ui.theme.artwork.artworkAnimates
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
class ArtworkBackdropTest {
    @Test fun eitherMotionScaleCanHoldTheStillFrame() { assertFalse(artworkAnimates(0f, 1f)); assertFalse(artworkAnimates(1f, 0f)); assertTrue(artworkAnimates(.5f, 1f)) }
}
