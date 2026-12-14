package ai.factory.droidoffice.ui.components
import ai.factory.droidoffice.ui.LocalGraph
import android.Manifest
import android.app.Activity
import android.content.*
import android.content.pm.PackageManager
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.*
import androidx.compose.ui.platform.LocalContext
import androidx.core.app.ActivityCompat
import androidx.core.content.*
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
@Stable class NotifyPermission internal constructor() {
    var granted by mutableStateOf(false); internal set
    var asked by mutableStateOf(false); internal set
    internal var onAsk: () -> Unit = {}
    fun ask() = onAsk()
}
@Composable fun rememberNotifyPermission(): NotifyPermission {
    val context = LocalContext.current
    val alerts = LocalGraph.current.alerts
    val prefs = remember(context) { context.getSharedPreferences("permissions", Context.MODE_PRIVATE) }
    val state = remember(context) { NotifyPermission().apply { granted = alerts.canNotify(); asked = prefs.getBoolean("notifications_asked", false) } }
    val launcher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { state.granted = alerts.canNotify() }
    state.onAsk = {
        val activity = context.findActivity()
        val denied = ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        if (denied && (!state.asked || (activity != null && ActivityCompat.shouldShowRequestPermissionRationale(activity, Manifest.permission.POST_NOTIFICATIONS)))) { prefs.edit { putBoolean("notifications_asked", true) }; state.asked = true; launcher.launch(Manifest.permission.POST_NOTIFICATIONS) } else context.startActivity(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName))
    }
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { state.granted = alerts.canNotify() }
    return state
}
private tailrec fun Context.findActivity(): Activity? = when (this) { is Activity -> this; is ContextWrapper -> baseContext.findActivity(); else -> null }
