package ai.factory.droidoffice.ui.offices
object OfficeRowLayout {
    const val INLINE_MIN_DP = 520f
    const val SCREEN_PADDING_DP = 16f
    const val PAD_START_DP = 14f
    const val PAD_END_DP = 4f
    const val ICON_DP = 38f
    const val GAP_DP = 12f
    const val TAILSCALE_BADGE_DP = 112f
    const val TEXT_BUTTON_DP = 64f
    const val OVERFLOW_DP = 48f
    fun overflow(widthDp: Float): Boolean = widthDp < INLINE_MIN_DP
    fun phoneRowDp(screenDp: Float): Float = screenDp - SCREEN_PADDING_DP * 2
    fun nameDp(rowDp: Float, badgeDp: Float, actionsDp: Float): Float = rowDp - PAD_START_DP - PAD_END_DP - ICON_DP - GAP_DP - badgeDp - actionsDp
    fun inlineActionsDp(): Float = TEXT_BUTTON_DP * 2
}
