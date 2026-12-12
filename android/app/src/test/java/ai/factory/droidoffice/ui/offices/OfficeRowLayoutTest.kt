package ai.factory.droidoffice.ui.offices

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class OfficeRowLayoutTest {
    @Test
    fun overflowStartsBelow520dp() {
        assertTrue(OfficeRowLayout.overflow(360f))
        assertTrue(OfficeRowLayout.overflow(519f))
        assertFalse(OfficeRowLayout.overflow(520f))
        assertFalse(OfficeRowLayout.overflow(640f))
    }

    @Test
    fun aPhoneRowCrushesTheNameBesideBothButtons() {
        val row = OfficeRowLayout.phoneRowDp(360f)
        assertEquals(328f, row)
        val name = OfficeRowLayout.nameDp(row, OfficeRowLayout.TAILSCALE_BADGE_DP, OfficeRowLayout.inlineActionsDp())
        assertTrue("name column is ${name}dp", name < 48f)
        assertEquals(20f, name)
    }

    @Test
    fun theOverflowButtonLeavesTheNameAColumn() {
        val row = OfficeRowLayout.phoneRowDp(360f)
        val name = OfficeRowLayout.nameDp(row, OfficeRowLayout.TAILSCALE_BADGE_DP, OfficeRowLayout.OVERFLOW_DP)
        assertTrue("name column is ${name}dp", name >= 96f)
        assertEquals(100f, name)
    }
}
