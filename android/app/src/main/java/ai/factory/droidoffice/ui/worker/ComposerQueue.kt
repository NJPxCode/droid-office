package ai.factory.droidoffice.ui.worker
import ai.factory.droidoffice.core.*
import ai.factory.droidoffice.ui.components.tagged
import ai.factory.droidoffice.ui.theme.*
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.*
@Composable internal fun ComposerQueue(panel: ThreadQueue.Panel, connected: Boolean, onClear: () -> Unit, onAction: ((action: String, item: ThreadQueue.Panel.Item) -> Unit)?) {
    val hasSteering = panel.steeringTotal > 0
    val hasQueued = panel.queuedTotal > 0
    val hasBoth = hasSteering && hasQueued
    Column(Modifier.fillMaxWidth().tagged(Tags.Worker.COMPOSER_QUEUE)) {
        if (hasSteering) { QueueGroup(group = DroidQueue.Group.Steering, items = panel.steering, more = panel.moreSteering, connected = connected, onAction = onAction, onClear = if (!hasBoth) onClear else null, offset = 0) }
        if (hasBoth) { Box(Modifier.fillMaxWidth().height(1.dp).background(ThreadPalette.Border)) }
        if (hasQueued) { QueueGroup(group = DroidQueue.Group.Queued, items = panel.queued, more = panel.moreQueued, connected = connected, onAction = onAction, onClear = if (!hasBoth) onClear else null, offset = panel.steering.size) }
        if (hasBoth) {
            Box(Modifier.fillMaxWidth().height(1.dp).background(ThreadPalette.Border))
            Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) { Text("${panel.steeringTotal} steering · ${panel.queuedTotal} queued", style = MaterialTheme.typography.bodySmall.copy(fontSize = 11.sp, color = ThreadPalette.TextTertiary), modifier = Modifier.weight(1f)); ClearAllButton(connected, onClear) }
        }
    }
}
@Composable private fun ClearAllButton(connected: Boolean, onClear: () -> Unit) {
    Text(
        "Clear all",
        style = MaterialTheme.typography.bodySmall.copy(fontSize = 12.sp, fontWeight = FontWeight.Medium, color = if (connected) ThreadPalette.TextSecondary else ThreadPalette.TextTertiary),
        modifier = Modifier.clip(RoundedCornerShape(999.dp)).clickable(enabled = connected, role = Role.Button, onClickLabel = "Clear all pending messages", onClick = onClear).tagged(Tags.Worker.COMPOSER_QUEUE_CLEAR).padding(horizontal = 8.dp, vertical = 4.dp),
    )
}
@Composable private fun QueueGroup(group: DroidQueue.Group, items: List<ThreadQueue.Panel.Item>, more: Int, connected: Boolean, onAction: ((action: String, item: ThreadQueue.Panel.Item) -> Unit)?, onClear: (() -> Unit)?, offset: Int) {
    val isSteering = group == DroidQueue.Group.Steering
    val luminous = Palette.artwork?.luminous
    val accentColor = luminous?.hi ?: Palette.Accent
    val badgeColor = if (isSteering) accentColor else ThreadPalette.TextSecondary
    val countBg = if (isSteering) accentColor.copy(alpha = 0.16f) else ThreadPalette.Text.copy(alpha = 0.08f)
    val countText = if (isSteering) accentColor else ThreadPalette.TextSecondary
    val total = items.size + more
    Row(Modifier.fillMaxWidth().padding(start = 12.dp, end = 6.dp, top = 8.dp, bottom = 2.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        Icon(if (isSteering) OfficeIcons.Bolt else OfficeIcons.Clock, contentDescription = null, modifier = Modifier.size(12.dp), tint = badgeColor)
        Text(if (isSteering) "STEERING" else "QUEUED", style = LocalOfficeType.current.eyebrow.copy(fontSize = 10.5.sp, fontWeight = FontWeight.SemiBold, color = badgeColor))
        Box(Modifier.clip(CircleShape).background(countBg).padding(horizontal = 6.dp, vertical = 1.dp), contentAlignment = Alignment.Center) { Text("$total", style = LocalOfficeType.current.monoBody.copy(fontSize = 10.sp, fontWeight = FontWeight.SemiBold, color = countText)) }
        Text(if (isSteering) "Next step" else "After turn", style = MaterialTheme.typography.bodySmall.copy(fontSize = 11.sp, color = ThreadPalette.TextTertiary))
        Spacer(Modifier.weight(1f))
        if (onClear != null) ClearAllButton(connected, onClear)
    }
    var expandedKeys by remember { mutableStateOf(emptySet<String>()) }
    items.forEachIndexed { i, item -> val n = offset + i + 1
        val expandable = !item.preview && (item.text.contains('\n') || item.text.length > 96)
        val expanded = expandable && item.key in expandedKeys
        Row(
            Modifier.fillMaxWidth().heightIn(min = 36.dp).padding(start = 12.dp, end = 4.dp, top = if (expanded) 4.dp else 0.dp, bottom = if (i == items.lastIndex && more == 0) 6.dp else if (expanded) 4.dp else 0.dp).tagged(Tags.Worker.composerQueued(n)),
            verticalAlignment = if (expanded) Alignment.Top else Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            val markerTop = if (expanded) 3.dp else 0.dp
            if (isSteering) { Box(Modifier.padding(top = markerTop).width(3.dp).height(16.dp).clip(CircleShape).background(accentColor)) } else {
                Box(Modifier.padding(top = markerTop).size(18.dp).clip(RoundedCornerShape(5.dp)).background(ThreadPalette.Text.copy(alpha = 0.06f)).border(1.dp, ThreadPalette.Border, RoundedCornerShape(5.dp)), contentAlignment = Alignment.Center) { Text("${i + 1}", style = LocalOfficeType.current.monoBody.copy(fontSize = 10.sp, color = ThreadPalette.TextTertiary)) }
            }
            Text(
                item.text.ifEmpty { "Image attached" },
                style = MaterialTheme.typography.bodySmall.copy(fontSize = 13.sp, color = ThreadPalette.Text),
                maxLines = if (expanded) Int.MAX_VALUE else 1,
                overflow = if (expanded) TextOverflow.Clip else TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f).then(if (expandable) { Modifier.clip(RoundedCornerShape(4.dp)).clickable(role = Role.Button, onClickLabel = if (expanded) "Collapse message" else "Expand message") { expandedKeys = if (expanded) expandedKeys - item.key else expandedKeys + item.key }.padding(vertical = 2.dp) } else Modifier),
            )
            if (item.hasImage) Icon(OfficeIcons.Picture, "Image attached", Modifier.size(13.dp), tint = ThreadPalette.TextSecondary)
            if (item.more > 0 || item.preview) Text("…", color = ThreadPalette.TextTertiary)
            val imageOnly = (item.hasImage && item.text.isEmpty()) || (!item.key.startsWith("sent:") && Regex("""^Image 1: (?:/|[A-Za-z]:[\\/]).+""").containsMatchIn(item.text))
            if (onAction != null && !imageOnly) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    if (item.group == DroidQueue.Group.Queued) { QueueAction(OfficeIcons.ArrowUp, "Steer now", Tags.Worker.composerQueuedSendNow(n), connected, accentTint = accentColor) { onAction("promote", item) } }
                    if (!item.preview && !item.hasImage) { QueueAction(OfficeIcons.SquarePen, "Edit message", Tags.Worker.composerQueuedEdit(n), connected) { onAction("edit", item) } }
                    QueueAction(OfficeIcons.Trash, "Remove from queue", Tags.Worker.composerQueuedRemove(n), connected) { onAction("delete", item) }
                }
            }
        }
    }
    if (more > 0) { Text("+$more more ${if (isSteering) "steering" else "queued"}", style = LocalOfficeType.current.monoBody.copy(fontSize = 11.sp, color = ThreadPalette.TextTertiary), modifier = Modifier.padding(start = 12.dp, end = 12.dp, bottom = 6.dp)) }
}
@Composable private fun QueueAction(icon: androidx.compose.ui.graphics.vector.ImageVector, label: String, tag: String, enabled: Boolean, accentTint: Color? = null, onClick: () -> Unit) {
    Box(Modifier.size(32.dp).clip(RoundedCornerShape(6.dp)).clickable(enabled = enabled, role = Role.Button, onClickLabel = label, onClick = onClick).tagged(tag), contentAlignment = Alignment.Center) {
        Icon(
            icon,
            label,
            Modifier.size(14.dp),
            tint = when {
                !enabled -> ThreadPalette.TextTertiary
                accentTint != null -> accentTint
                else -> ThreadPalette.TextSecondary
            },
        )
    }
}
