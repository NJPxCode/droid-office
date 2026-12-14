package ai.factory.droidoffice.core
import kotlin.math.*
object ThreadScroll {
    const val BREAK = 80f; const val JUMP = 120f; const val REFOLLOW = 16f
    const val GLIDE_MIN = 24f; const val GLIDE_TAU_MS = 50.0; const val SETTLED = 2f
    const val QUICK_MS = 180; const val FRAME_MS = 16.0
    fun follows(following: Boolean, back: Boolean, fromBottom: Float?): Boolean = (fromBottom ?: Float.MAX_VALUE).let { far -> if (following) !((back && far > 1f) || far > BREAK) else far <= REFOLLOW }
    fun showJump(following: Boolean, fromBottom: Float?): Boolean = !following && (fromBottom ?: Float.MAX_VALUE) > JUMP
    fun glides(grown: Float, viewport: Float, reducedMotion: Boolean = false): Boolean = !reducedMotion && grown > GLIDE_MIN && grown <= viewport
    fun glideStep(remaining: Float, dtMs: Double): Float = if (remaining <= SETTLED) remaining
        else min(remaining, max(1f, (remaining * (1 - exp(-max(0.0, dtMs) / GLIDE_TAU_MS))).toFloat()))
    fun quick(t: Float): Float = 1f - (1f - t.coerceIn(0f, 1f)).toDouble().pow(3).toFloat()
    fun keepBottom(before: Int, after: Int): Int = before - after
}
