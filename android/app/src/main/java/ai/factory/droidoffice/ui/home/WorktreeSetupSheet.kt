package ai.factory.droidoffice.ui.home

import ai.factory.droidoffice.core.*
import ai.factory.droidoffice.core.Tags.WorktreeSetup as Tag
import ai.factory.droidoffice.ui.LocalGraph
import ai.factory.droidoffice.ui.components.*
import ai.factory.droidoffice.ui.theme.*
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import kotlin.uuid.Uuid
import kotlinx.coroutines.launch

@Composable internal fun WorktreeWarning(warning: String, onOpen: () -> Unit) {
    val title = when (warning) {
        "failed" -> "Worktree setup failed"
        "invalid" -> "Fix worktree setup"
        else -> "Set up worktrees"
    }
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 4.dp)
            .panel(RoundedCornerShape(6.dp), Palette.Surface, Palette.Warning.copy(alpha = 0.5f))
            .clickable(role = Role.Button, onClick = onOpen).tagged(Tag.WARNING).heightIn(min = 48.dp).padding(horizontal = 12.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Icon(OfficeIcons.Branch, null, Modifier.size(18.dp), tint = Palette.Warning)
        Text(title, Modifier.weight(1f), style = MaterialTheme.typography.titleSmall, color = Palette.Warning)
        Icon(OfficeIcons.Chevron, null, Modifier.size(18.dp), tint = Palette.Warning)
    }
}

@Composable internal fun WorktreeSetupSheet(state: WorktreeSetupState, name: String, onDismiss: () -> Unit, onHire: () -> Unit) {
    val connection = LocalGraph.current.connection
    val scope = rememberCoroutineScope()
    var editing by remember { mutableStateOf<WorktreeSetupState?>(null) }
    var command by remember { mutableStateOf("") }
    var patterns by remember { mutableStateOf("") }
    var saving by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    fun refresh() {
        error = if (connection.send(ClientMsg.worktreeSetupGet(state.floor))) null else "Disconnected. Reconnect to check this floor."
    }
    LaunchedEffect(state.floor) { refresh() }
    fun save(change: SetupChange) {
        if (saving) return
        val plan = editing ?: state
        saving = true
        error = null
        scope.launch {
            val id = Uuid.random().toString()
            val result = connection.actionConfirmed(id, ClientMsg.worktreeSetupSet(plan, id, change))
            saving = false
            if (result?.ok == true) editing = null else error = result?.error ?: "Save not confirmed. Recheck the plan before trying again."
        }
    }
    val missing = state.warning == "missing"
    val suggest = missing && state.suggestion != null
    val stale = editing?.revision?.let { it != state.revision } == true && !saving
    OfficeSheet(onDismiss, Modifier.tagged(Tag.SHEET)) {
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 20.dp).padding(bottom = 20.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Eyebrow(listOfNotNull(name, state.branch).joinToString(" / "))
                    Text("Worktree setup", style = MaterialTheme.typography.titleLarge)
                }
                IconButton(onClick = onDismiss, modifier = Modifier.tagged(Tag.CLOSE)) { Icon(Icons.Default.Close, "Close") }
            }
            if (editing == null) {
                Text(state.description, Modifier.tagged(Tag.STATUS), style = MaterialTheme.typography.bodyMedium)
                Text(state.preview, Modifier.fillMaxWidth().panel(RoundedCornerShape(6.dp)).padding(12.dp).tagged(Tag.PLAN), style = MaterialTheme.typography.bodyMedium.copy(fontFamily = FontFamily.Monospace))
                if (missing) {
                    val label = if (suggest) "Use automatic setup" else if (state.resolved.copy.isEmpty()) "No setup needed" else "Keep copy only"
                    PrimaryButton(label, { save(SetupChange.Automatic) }, Modifier.fillMaxWidth().tagged(Tag.AUTO), enabled = !saving)
                }
                SecondaryButton("Have a worker set it up…", onHire, Modifier.fillMaxWidth().tagged(Tag.WORKER), enabled = !saving && !state.task.isNullOrBlank(), icon = OfficeIcons.Agent)
                Text("A worker tests the setup in its own worktree and proposes a .droid-office.json change for review.", style = MaterialTheme.typography.bodySmall)
                SecondaryButton(if (state.override?.automatic == false) "Edit setup" else "Customize", {
                    command = state.command.orEmpty()
                    patterns = state.resolved.copy.joinToString("\n")
                    editing = state
                    error = null
                }, Modifier.fillMaxWidth().tagged(Tag.EDIT), enabled = !saving)
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                    TextButton(onClick = ::refresh, enabled = !saving, modifier = Modifier.tagged(Tag.REFRESH)) { Text("Recheck") }
                    if (state.override != null || state.error != null) TextButton(onClick = { save(SetupChange.Reset) }, enabled = !saving, modifier = Modifier.tagged(Tag.RESET)) { Text("Reset to defaults") }
                }
            } else {
                val options = KeyboardOptions(autoCorrectEnabled = false)
                OutlinedTextField(command, { command = it }, Modifier.fillMaxWidth().tagged(Tag.COMMAND), label = { Text("Setup command") }, supportingText = { Text("Leave blank to skip installation.") }, keyboardOptions = options, enabled = !saving, maxLines = 5)
                OutlinedTextField(patterns, { patterns = it }, Modifier.fillMaxWidth().tagged(Tag.COPY), label = { Text("Files to copy") }, supportingText = { Text("One gitignore pattern per line. Leave blank to copy nothing.") }, keyboardOptions = options, enabled = !saving, maxLines = 6)
                PrimaryButton("Save for this floor", { save(SetupChange.Custom(command, patterns)) }, Modifier.fillMaxWidth().tagged(Tag.SAVE), enabled = !stale, loading = saving)
                SecondaryButton("Cancel", { editing = null; error = null }, Modifier.fillMaxWidth().tagged(Tag.CANCEL), enabled = !saving)
            }
            val problem = if (stale) "Setup changed. Cancel to review the new plan." else error
            if (problem != null) Text(problem, Modifier.tagged(Tag.ERROR), style = MaterialTheme.typography.bodySmall, color = Palette.Danger)
        }
    }
}
