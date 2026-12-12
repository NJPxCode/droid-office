package ai.factory.droidoffice.artwork

import ai.factory.droidoffice.ui.theme.artwork.artworkAnimates
import ai.factory.droidoffice.ui.theme.artwork.edgeWidth
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ArtworkBackdropTest {
    @Test fun motionStaysOutsideTheMiddleThreeQuartersIncludingFractionalPixels() {
        assertEquals(154f, edgeWidth(1236f, 2676f), 0f)
        assertEquals(180f, edgeWidth(1440f, 900f), 0f)
        assertEquals(260f, edgeWidth(3440f, 1000f), 0f)
        assertEquals(0f, edgeWidth(7f, 720f), 0f)
    }

    @Test fun eitherMotionScaleCanHoldTheStillFrame() {
        assertFalse(artworkAnimates(0f, 1f))
        assertFalse(artworkAnimates(1f, 0f))
        assertTrue(artworkAnimates(.5f, 1f))
    }
}
