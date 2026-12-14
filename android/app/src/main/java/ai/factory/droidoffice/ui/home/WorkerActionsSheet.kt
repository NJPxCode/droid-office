package ai.factory.droidoffice.ui.home
import ai.factory.droidoffice.core.*
import ai.factory.droidoffice.session.Phase
import ai.factory.droidoffice.ui.LocalGraph
import ai.factory.droidoffice.ui.components.*
import ai.factory.droidoffice.ui.theme.*
import ai.factory.droidoffice.ui.worker.*
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
@OptIn(ExperimentalMaterial3Api::class) @Composable
fun WorkerActionsSheet(worker: WorkerInfo, onDismiss: () -> Unit) {
    val connection = LocalGraph.current.connection
    val link by connection.link.collectAsStateWithLifecycle()
    val data by connection.data.collectAsStateWithLifecycle()
    var action by remember(worker.id) { mutableStateOf<String?>(null) }
    val live = link.phase == Phase.Connected && data.synced
    val current = data.deskWorker(worker.id)
    val floorName = data.floorOfWorker(worker.id)?.name?.ifBlank { null }
    val showFloor = floorName != null && (data.floors.size > 1 || data.workerFloorId(worker.id) != data.floorId)
    val refusal = when {
        !live -> "Disconnected. Reconnect to use worker actions."
        current == null -> "The worker has left."
        else -> WorkerActions.forkRefusal(current)
    }
    when (action) {
        "fork" -> ForkWorkerDialog(worker, onDismiss)
        "dismiss" -> SendHomeDialog(worker, onDismiss, onDismiss)
        else -> ModalBottomSheet(onDismissRequest = onDismiss, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true), containerColor = Palette.SurfaceRaised, contentColor = Palette.Text, shape = RoundedCornerShape(topStart = 24.dp, topEnd = 24.dp), tonalElevation = 0.dp, modifier = Modifier.tagged(Tags.WorkerActions.SHEET)) {
            Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(start = 20.dp, end = 20.dp, bottom = 16.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    val display = current ?: worker
                    Box(Modifier.size(44.dp).clip(RoundedCornerShape(12.dp)).background(Palette.SurfaceHigh).border(1.dp, Palette.Border, RoundedCornerShape(12.dp)), contentAlignment = Alignment.Center) { Icon(if (display.isShell) OfficeIcons.Shell else OfficeIcons.Agent, null, Modifier.size(24.dp), tint = Palette.TextSecondary) }
                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Text(display.name.ifBlank { display.id }, style = MaterialTheme.typography.headlineSmall, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.tagged(Tags.WorkerActions.NAME))
                        val kind = when {
                            display.isShell -> "Shell"
                            display.isSsh -> "SSH Droid"
                            display.isCloud -> "Cloud Droid"
                            else -> "Local Droid"
                        }
                        val sub = listOfNotNull(kind, floorName.takeIf { showFloor }, statusLook(display.state, display.acked).label).joinToString(" · ")
                        Text(sub, style = MaterialTheme.typography.bodySmall)
                    }
                }
                Column(Modifier.clip(RoundedCornerShape(12.dp)).background(Palette.SurfaceHover).border(1.dp, Palette.Border, RoundedCornerShape(12.dp))) {
                    WorkerActionRow(
                        label = "Fork",
                        description = refusal ?: "Continue in a new worker",
                        icon = OfficeIcons.Fork,
                        enabled = refusal == null,
                        tag = Tags.WorkerActions.FORK,
                        descriptionTag = if (refusal != null) Tags.WorkerActions.FORK_REASON else null,
                        onClick = { val latest = connection.data.value.deskWorker(worker.id); if (connection.connected && latest != null && WorkerActions.forkRefusal(latest) == null) action = "fork" },
                    )
                    HorizontalDivider(Modifier.padding(horizontal = 16.dp), color = Palette.Border)
                    WorkerActionRow(label = "Dismiss", description = if (showFloor) "Remove from $floorName" else "Remove from this floor", icon = OfficeIcons.Trash, enabled = live && current != null, tag = Tags.WorkerActions.DISMISS, color = Palette.Danger, onClick = { if (connection.connected && connection.data.value.deskWorker(worker.id) != null) action = "dismiss" })
                }
            }
        }
    }
}
@Composable private fun WorkerActionRow(label: String, description: String, icon: ImageVector, enabled: Boolean, tag: String, onClick: () -> Unit, color: Color = Palette.Text, descriptionTag: String? = null) {
    val ink = if (enabled) color else Palette.TextSecondary
    Row(Modifier.fillMaxWidth().heightIn(min = 72.dp).clickable(enabled = enabled, role = Role.Button, onClick = onClick).tagged(tag).padding(horizontal = 16.dp, vertical = 14.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(16.dp)) {
        Icon(icon, null, Modifier.size(22.dp), tint = ink)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) { Text(label, style = MaterialTheme.typography.titleMedium, color = ink); Text(description, style = MaterialTheme.typography.bodySmall, modifier = if (descriptionTag != null) Modifier.tagged(descriptionTag) else Modifier) }
    }
}
