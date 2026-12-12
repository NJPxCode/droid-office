package ai.factory.droidoffice.ui.offices

/**
 * The Me tab's office row. From [INLINE_MIN_DP] up, Rename and Forget sit on the row. Below that
 * they move into one overflow menu: on a 360dp phone the row is only [phoneRowDp] wide, and the
 * icon, Tailscale pill and two text buttons leave the name 20dp.
 */
object OfficeRowLayout {
    /** Row width at which the two text buttons still leave the name a readable column. */
    const val INLINE_MIN_DP = 520f

    const val SCREEN_PADDING_DP = 16f
    const val PAD_START_DP = 14f
    const val PAD_END_DP = 4f
    const val ICON_DP = 38f
    const val GAP_DP = 12f

    /**
     * "Tailscale": 8+10 padding, a 6dp dot, a 13dp icon, two 6dp gaps, and nine 10.5sp mono glyphs.
     */
    const val TAILSCALE_BADGE_DP = 112f

    /** "Rename" or "Forget" at 14sp with 8dp of horizontal padding, above Material's 58dp button minimum. */
    const val TEXT_BUTTON_DP = 64f

    /** The overflow [androidx.compose.material3.IconButton]. */
    const val OVERFLOW_DP = 48f

    fun overflow(widthDp: Float): Boolean = widthDp < INLINE_MIN_DP

    /** The row's width on the Me tab: the screen, less the page's horizontal padding. */
    fun phoneRowDp(screenDp: Float): Float = screenDp - SCREEN_PADDING_DP * 2

    /** Dp left for the office name after the icon, the route pill and the action control. */
    fun nameDp(rowDp: Float, badgeDp: Float, actionsDp: Float): Float =
        rowDp - PAD_START_DP - PAD_END_DP - ICON_DP - GAP_DP - badgeDp - actionsDp

    fun inlineActionsDp(): Float = TEXT_BUTTON_DP * 2
}
