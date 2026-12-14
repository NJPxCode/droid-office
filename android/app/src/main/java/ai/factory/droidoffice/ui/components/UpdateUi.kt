package ai.factory.droidoffice.ui.components
import ai.factory.droidoffice.BuildConfig
import ai.factory.droidoffice.core.*
import ai.factory.droidoffice.ui.LocalGraph
import ai.factory.droidoffice.ui.theme.Palette
import android.app.Activity
import android.content.Intent
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.core.net.toUri
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import java.util.Locale
val LocalOpenUpdates = staticCompositionLocalOf<() -> Unit> { error("no update dialog") }
@Composable internal fun UpdateNotice(graph: ai.factory.droidoffice.AppGraph, snackbar: SnackbarHostState, open: () -> Unit) {
    var announced by rememberSaveable { mutableStateOf<String?>(null) }
    var activeConfirmSession by rememberSaveable { mutableStateOf<Int?>(null) }
    val update by graph.updates.state.collectAsStateWithLifecycle()
    val confirmation = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { r -> val sid = activeConfirmSession; activeConfirmSession = null; if (sid != null) graph.updates.onConfirmationFinished(sid, r.resultCode == Activity.RESULT_CANCELED) }
    LaunchedEffect(update.pendingAction?.id) {
        val pending = update.pendingAction ?: return@LaunchedEffect
        graph.updates.clearPendingAction(pending.id)
        fun fail() = graph.updates.installFailed("Couldn't open Android's installer. Download the update from GitHub instead.")
        val intent = (pending.action as? Intent)?.let { Intent(it).apply { removeFlags(Intent.FLAG_ACTIVITY_NEW_TASK) } } ?: return@LaunchedEffect fail()
        try { activeConfirmSession = pending.sessionId; confirmation.launch(intent) } catch (_: Exception) { activeConfirmSession = null; fail() }
    }
    LaunchedEffect(update.release?.version) { val v = update.release?.version ?: return@LaunchedEffect; if (announced != v) { announced = v; if (snackbar.showSnackbar("Droid Office $v is available.", "Update", true, SnackbarDuration.Long) == SnackbarResult.ActionPerformed) open() } }
}
@Composable fun UpdateSnackbar(data: SnackbarData) {
    Snackbar(
        modifier = Modifier.widthIn(max = 560.dp).tagged(Tags.App.SNACKBAR),
        action = { TextButton(data::performAction, Modifier.tagged(Tags.Update.NOTICE_OPEN)) { Text("Update", color = Palette.Accent) } },
        dismissAction = { IconButton(data::dismiss, Modifier.tagged(Tags.Update.NOTICE_DISMISS)) { Icon(Icons.Default.Close, "Dismiss", tint = Palette.TextSecondary) } },
        shape = RoundedCornerShape(10.dp), containerColor = Palette.SurfaceHover, contentColor = Palette.Text,
    ) { Text(data.visuals.message, Modifier.tagged(Tags.Update.NOTICE_STATUS)) }
}
@Composable fun UpdateRow() {
    val updates = LocalGraph.current.updates
    val state by updates.state.collectAsStateWithLifecycle()
    val open = LocalOpenUpdates.current
    Column(Modifier.fillMaxWidth().padding(top = 8.dp).tagged(Tags.Update.ROW)) { Text(status(state), style = MaterialTheme.typography.bodySmall, modifier = Modifier.tagged(Tags.Update.STATUS)); TextButton({ open(); updates.check(force = true) }, Modifier.tagged(Tags.Update.OPEN)) { Text(if (state.release == null) "Check for updates" else "Update app") } }
}
@Composable fun UpdateDialog(onDismiss: () -> Unit) {
    val context = LocalContext.current
    val updates = LocalGraph.current.updates
    val state by updates.state.collectAsStateWithLifecycle()
    var installAfterDownload by rememberSaveable { mutableStateOf(false) }
    val selfUpdate = BuildConfig.APPLICATION_ID == AppUpdates.PACKAGE
    LaunchedEffect(Unit) { updates.reconcileInstall() }
    fun startInstall() { val file = updates.state.value.file; if (file == null || !file.isFile) { installAfterDownload = true; updates.download() } else updates.install() }
    LaunchedEffect(state.phase, installAfterDownload) { if (installAfterDownload && state.phase == UpdatePhase.Ready) { installAfterDownload = false; startInstall() } else if (state.phase == UpdatePhase.Idle && state.error != null) installAfterDownload = false }
    fun browser() = try { context.startActivity(Intent(Intent.ACTION_VIEW, AppUpdates.LATEST_URL.toUri())) } catch (_: Exception) { updates.installFailed("No browser could open GitHub. The latest release is at ${AppUpdates.LATEST_URL}") }
    val direct = selfUpdate && state.release?.apk != null
    AlertDialog(
        onDismissRequest = onDismiss, modifier = Modifier.tagged(Tags.Update.DIALOG),
        containerColor = Palette.SurfaceRaised, shape = RoundedCornerShape(16.dp),
        title = { Text(if (state.release != null) "Update Droid Office" else "App updates") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Text("Installed: ${BuildConfig.VERSION_NAME}", style = MaterialTheme.typography.bodySmall)
                Text(status(state), modifier = Modifier.tagged(Tags.Update.DIALOG_STATUS))
                if (state.phase == UpdatePhase.Installing) { Text("Droid Office closes in a moment while Android finishes the update.", style = MaterialTheme.typography.bodySmall); LinearProgressIndicator(Modifier.fillMaxWidth().tagged(Tags.Update.PROGRESS), color = Palette.Accent, trackColor = Palette.SurfaceHigh) } else if (state.release != null) {
                    Text(
                        when {
                            !selfUpdate -> "Debug builds can't install release updates. Download the release APK instead."
                            !direct -> "This release isn't ready for in-app installation. Download its APK from GitHub instead."
                            else -> "Your paired offices stay on this phone. Android may ask you to allow installs from Droid Office, either just once or always. Reopen the app after installing."
                        },
                        style = MaterialTheme.typography.bodySmall,
                    )
                }
                if (state.phase == UpdatePhase.Downloading) {
                    val total = state.release?.apk?.size ?: 1
                    LinearProgressIndicator({ (state.bytes.toFloat() / total).coerceIn(0f, 1f) }, Modifier.fillMaxWidth().tagged(Tags.Update.PROGRESS), color = Palette.Accent, trackColor = Palette.SurfaceHigh)
                    Text("${mb(state.bytes)} / ${mb(total)} MB", style = MaterialTheme.typography.bodySmall)
                }
                state.error?.let { Text(it, color = Palette.Warning, modifier = Modifier.tagged(Tags.Update.ERROR)) }
                if ((state.release != null && direct && state.phase != UpdatePhase.Installing) || (state.release == null && state.error != null)) { TextButton(::browser, Modifier.tagged(Tags.Update.BROWSER)) { Text("Download newest version") } }
            }
        },
        confirmButton = {
            when {
                state.phase == UpdatePhase.Downloading -> TextButton({ installAfterDownload = false; updates.cancelDownload() }, Modifier.tagged(Tags.Update.CANCEL)) { Text("Cancel download") }
                state.phase == UpdatePhase.Installing -> TextButton({}, Modifier.tagged(Tags.Update.INSTALL), enabled = false) { Text("Installing…") }
                state.release != null && direct -> TextButton({ if (state.phase == UpdatePhase.Ready) startInstall() else { installAfterDownload = true; updates.download() } }, Modifier.tagged(Tags.Update.INSTALL), enabled = !state.busy) { Text(if (state.phase == UpdatePhase.Ready) "Install update" else "Update now") }
                state.release != null -> TextButton(::browser, Modifier.tagged(Tags.Update.DOWNLOAD)) { Text("Download newest version") } else -> TextButton({ updates.check(force = true) }, Modifier.tagged(Tags.Update.CHECK), enabled = !state.busy) { Text("Check again") }
            }
        },
        dismissButton = { TextButton(onDismiss, Modifier.tagged(Tags.Update.DISMISS)) { Text(if (state.phase == UpdatePhase.Downloading || state.phase == UpdatePhase.Installing) "Keep using app" else "Not now", color = Palette.TextSecondary) } },
    )
}
private fun status(state: UpdateState): String = when (state.phase) {
    UpdatePhase.Checking -> "Checking for updates…"
    UpdatePhase.Downloading -> "Downloading Droid Office ${state.release?.version}…"
    UpdatePhase.Ready -> "Droid Office ${state.release?.version} is ready to install."
    UpdatePhase.Installing -> "Updating Droid Office ${state.release?.version}…"
    UpdatePhase.Idle -> when {
        state.release != null -> "Droid Office ${state.release.version} is available."
        state.error != null -> "Couldn't check for updates."
        state.checked -> "You're up to date."
        else -> "Check for the latest Android app."
    }
}
private fun mb(bytes: Long) = String.format(Locale.ROOT, "%.1f", bytes / (1024.0 * 1024.0))
