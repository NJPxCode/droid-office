package ai.factory.droidoffice.ui.home
import android.content.Context
import androidx.compose.runtime.*
import androidx.compose.ui.platform.LocalContext
@Composable internal fun rememberFloorOrderHint(): FloorOrderHint { val context = LocalContext.current; return remember(context) { FloorOrderHint(context) } }
internal class FloorOrderHint(context: Context) {
    private val prefs = context.getSharedPreferences("hints", Context.MODE_PRIVATE)
    private companion object {
        private const val LAUNCHES = 3
        private const val DRAGGED = "floor_order_dragged"
        private const val SEEN = "floor_order_launches"
        private var counted = false
    }
    fun shown(): Boolean {
        if (prefs.getBoolean(DRAGGED, false)) return false
        val seen = prefs.getInt(SEEN, 0)
        if (!counted) { counted = true; prefs.edit().putInt(SEEN, seen + 1).apply() }
        return seen < LAUNCHES
    }
    fun learned() { prefs.edit().putBoolean(DRAGGED, true).apply() }
}
