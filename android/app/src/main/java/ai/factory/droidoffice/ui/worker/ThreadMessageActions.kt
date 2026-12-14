package ai.factory.droidoffice.ui.worker
import ai.factory.droidoffice.core.*
import ai.factory.droidoffice.ui.components.tagged
import ai.factory.droidoffice.ui.theme.*
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.*
import kotlinx.coroutines.*
@Composable internal fun ThreadMessageActions(id: String, text: String, at: Long?, user: Boolean, onQuote: ((String) -> Unit)?, onRewind: (() -> Unit)?, modifier: Modifier = Modifier) {
    val clipboard = LocalClipboard.current
    val scope = rememberCoroutineScope()
    var copied by remember(id) { mutableStateOf(false) }
    var now by remember(id) { mutableLongStateOf(workerNowMillis()) }
    LaunchedEffect(id, at) { while (at != null) { delay(60_000); now = workerNowMillis() } }
    Row(modifier.heightIn(min = 32.dp), verticalAlignment = Alignment.CenterVertically) {
        if (user && onRewind != null) { MessageAction(OfficeIcons.Rewind, "Rewind conversation to this message", Tags.Worker.threadMessageRewind(id), onRewind) }
        MessageAction(if (copied) OfficeIcons.Check else OfficeIcons.Copy, "Copy message", Tags.Worker.threadMessageCopy(id)) {
            scope.launch {
                clipboard.setClipEntry(workerTextClip("Message", text))
                copied = true
                delay(2_000)
                copied = false
            }
        }
        if (!user && onQuote != null) { MessageAction(OfficeIcons.Quote, "Quote message", Tags.Worker.threadMessageQuote(id)) { onQuote(text) } }
        if (at != null) { Text(ThreadActions.ago(at, now), style = MaterialTheme.typography.bodySmall.copy(fontSize = 11.sp, lineHeight = 14.sp, color = ThreadPalette.TextTertiary), modifier = Modifier.padding(start = 8.dp, end = 4.dp).tagged(Tags.Worker.threadMessageTime(id))) }
    }
}
@Composable private fun MessageAction(icon: androidx.compose.ui.graphics.vector.ImageVector, label: String, tag: String, onClick: () -> Unit) {
    Row(Modifier.clip(RoundedCornerShape(4.dp)).clickable(role = Role.Button, onClickLabel = label, onClick = onClick).tagged(tag).size(32.dp), verticalAlignment = Alignment.CenterVertically) { Icon(icon, label, Modifier.size(32.dp).padding(8.dp), tint = ThreadPalette.TextSecondary) }
}
