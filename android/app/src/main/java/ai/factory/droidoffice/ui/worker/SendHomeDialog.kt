package ai.factory.droidoffice.ui.worker
import ai.factory.droidoffice.core.*
import ai.factory.droidoffice.session.Phase
import ai.factory.droidoffice.ui.*
import ai.factory.droidoffice.ui.components.*
import ai.factory.droidoffice.ui.home.deskLabel
import ai.factory.droidoffice.ui.theme.Palette
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlin.uuid.Uuid
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.first
fun describeWorktree(s: WorktreeState, branch: String): Pair<List<String>, Boolean> {
    if (s.error != null) return listOf("Couldn't check the worktree: ${s.error}.") to true
    val lines = mutableListOf<String>()
    if (!s.exists) lines += "The worktree folder is already gone."
    if (s.dirty > 0) { lines += "⚠️ ${plural(s.dirty, "uncommitted change")} in the worktree. Deleting it loses them." }
    if (s.unpushed > 0) { lines += "⚠️ ${plural(s.unpushed, "commit")} on $branch that no remote has. Deleting the branch loses them." } else if (s.ahead > 0) lines += "${plural(s.ahead, "commit")} on $branch, all pushed or merged."
    if (lines.isEmpty()) lines += "Nothing on the branch yet and a clean worktree: safe to delete."
    return lines to s.risky
}
private fun plural(n: Int, noun: String) = "$n $noun${if (n == 1) "" else "s"}"
@Composable fun SendHomeDialog(w: WorkerInfo, onDismiss: () -> Unit, onSent: () -> Unit, suggestDelete: Boolean = false) {
    val graph = LocalGraph.current
    val snackbar = LocalSnackbar.current
    val data by graph.connection.data.collectAsStateWithLifecycle()
    val link by graph.connection.link.collectAsStateWithLifecycle()
    val floor = remember(w.id) { data.workerFloorId(w.id) ?: data.floorId }
    val office = remember(w.id) { data.officeId }
    val scope = rememberCoroutineScope()
    var pending by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val wt = w.worktree?.takeIf { it.branch.isNotBlank() }
    var choice by remember(w.id, wt) { mutableStateOf<String?>(null) }
    var inspection by remember(w.id, wt) { mutableStateOf<WorktreeState?>(null) }
    val (cleanup, canConfirm) = WorkerActions.cleanup(inspection, choice, suggestDelete)
    var deleteSession by remember(w.id) { mutableStateOf(false) }
    if (wt != null) {
        LaunchedEffect(w.id, wt) {
            val inspectionId = Uuid.random().toString()
            val state = coroutineScope {
                val answer = async(start = CoroutineStart.UNDISPATCHED) {
                    graph.connection.worktrees.first { it.workerId == w.id && it.inspectionId == inspectionId }
                }
                graph.connection.send(ClientMsg.worktree(w.id, inspectionId))
                withTimeoutOrNull(8_000) { answer.await() }.also { answer.cancel() }
            }
            inspection = state?.state ?: WorktreeState(error = "the office did not answer")
        }
    }
    val labels = mapOf("keep" to "Send home", "worktree" to "Send home, delete worktree", "all" to "Send home, delete both")
    val currentFloor = data.workerFloorId(w.id)
    val floorGone = floor == null || (data.floors.isNotEmpty() && data.floors.none { it.id == floor }) || (currentFloor != null && currentFloor != floor)
    val refusal = when {
        link.phase != Phase.Connected -> "Disconnected. Nothing can be sent."
        data.officeId != office || floorGone -> "The active floor changed. Nothing was sent."
        data.deskWorker(w.id) == null -> "The worker has left."
        else -> null
    }
    AlertDialog(
        onDismissRequest = { if (!pending) onDismiss() },
        modifier = Modifier.tagged(Tags.SendHome.DIALOG),
        containerColor = Palette.SurfaceRaised,
        shape = RoundedCornerShape(16.dp),
        title = { Text("Send ${w.name} home?", style = MaterialTheme.typography.headlineSmall) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                Text(if (w.isCloud || w.isSsh) FactoryCloud.sendHome(w) else "This stops the session at ${deskLabel(w.deskId)} for everyone and frees the desk." + if (wt != null) " ${w.name} worked in its own worktree on 🌿 ${wt.branch}:" else "", style = MaterialTheme.typography.bodyMedium)
                if (w.isCloud) {
                    Spacer(Modifier.height(10.dp))
                    Row(Modifier.fillMaxWidth().toggleable(deleteSession, enabled = !pending, role = Role.Switch) { deleteSession = it }.tagged(Tags.SendHome.DELETE_SESSION).padding(vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f)) { Text("Also delete its Factory session", style = MaterialTheme.typography.titleSmall); Text("Its transcript and settings go with it", style = MaterialTheme.typography.bodySmall) }
                        Switch(checked = deleteSession, onCheckedChange = null, colors = SwitchDefaults.colors(checkedTrackColor = Palette.Danger, checkedThumbColor = Palette.Bg, uncheckedTrackColor = Palette.SurfaceHigh, uncheckedBorderColor = Palette.BorderStrong))
                    }
                }
                if (wt != null) {
                    Spacer(Modifier.height(10.dp))
                    listOf(Triple("all", "Delete the worktree and its branch", "Removes ${wt.path} and ${wt.branch}."), Triple("worktree", "Delete the worktree, keep the branch", "${wt.branch} stays for a pull request or a later checkout."), Triple("keep", "Keep both", "Leaves everything as it is; droid-office prune tidies up later.")).forEach { (value, title, sub) -> Row(Modifier.fillMaxWidth().selectable(cleanup == value, enabled = !pending, role = Role.RadioButton) { choice = value }.tagged(Tags.SendHome.option(value)).padding(vertical = 4.dp), verticalAlignment = Alignment.Top) { RadioButton(cleanup == value, null, colors = RadioButtonDefaults.colors(selectedColor = Palette.Accent)); Column(Modifier.padding(top = 10.dp)) { Text(title, style = MaterialTheme.typography.titleSmall); Text(sub, style = MaterialTheme.typography.bodySmall) } }
                    }
                    Spacer(Modifier.height(8.dp))
                    val s = inspection?.let { describeWorktree(it, wt.branch) }
                    if (s == null) { Row(verticalAlignment = Alignment.CenterVertically) { Spinner(Modifier.size(12.dp), Palette.TextSecondary); Spacer(Modifier.size(8.dp)); Text("Checking what ${wt.branch} holds…", style = MaterialTheme.typography.bodySmall) } } else { s.first.forEach { Text(it, style = MaterialTheme.typography.bodySmall, color = if (s.second) Palette.Warning else Palette.TextSecondary) } }
                }
                (refusal ?: error)?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = Palette.Warning, modifier = Modifier.tagged(Tags.SendHome.ERROR)) }
            }
        },
        confirmButton = {
            TextButton(enabled = !pending && refusal == null && canConfirm, onClick = {
                val latest = graph.connection.data.value
                val latestFloor = latest.workerFloorId(w.id) ?: latest.floorId
                if (!graph.connection.connected || latestFloor != floor || latest.officeId != office || latest.deskWorker(w.id) == null) return@TextButton
                choice = cleanup
                pending = true
                error = null
                val crossFloor = latest.floorId != floor
                val receiptScope = if (crossFloor) graph.scope else scope
                receiptScope.launch {
                    val id = Uuid.random().toString()
                    val result = WorkerActions.confirm(onFinished = { pending = false }) { graph.connection.actionConfirmed(id, ClientMsg.kill(w.id, if (wt != null) cleanup else null, deleteSession = w.isCloud && deleteSession, requestId = id, floor = floor)) }
                    if (result?.ok == true) { if (scope.isActive) onSent() } else {
                        val warning = result?.error ?: "Dismissal could not be confirmed. Check the floor before trying again. Nothing will be resent automatically."
                        val current = graph.connection.data.value
                        if (crossFloor && current.officeId == office && (!scope.isActive || current.deskWorker(w.id) == null)) { snackbar.showSnackbar(warning, withDismissAction = true) } else error = warning
                    }
                }
            }, modifier = Modifier.tagged(Tags.SendHome.CONFIRM)) { Text(if (pending) "Sending home…" else labels.getValue(if (wt != null) cleanup else "keep"), color = if (pending || refusal != null) Palette.TextSecondary else Palette.Danger) }
        },
        dismissButton = { TextButton(enabled = !pending, onClick = onDismiss, modifier = Modifier.tagged(Tags.SendHome.CANCEL)) { Text("Never mind", color = Palette.TextSecondary) } },
    )
}
