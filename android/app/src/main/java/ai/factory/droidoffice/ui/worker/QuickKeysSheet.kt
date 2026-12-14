package ai.factory.droidoffice.ui.worker
import ai.factory.droidoffice.core.*
import ai.factory.droidoffice.ui.LocalGraph
import ai.factory.droidoffice.ui.components.*
import ai.factory.droidoffice.ui.theme.*
import androidx.compose.foundation.*
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.*
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.*
import kotlinx.coroutines.launch
private val RowHeight = 48.dp
private val RowGap = 6.dp
@OptIn(ExperimentalMaterial3Api::class) @Composable
fun QuickKeysSheet(saved: List<String>?, onDismiss: () -> Unit) {
    val graph = LocalGraph.current
    val haptics = LocalHapticFeedback.current
    val sheet = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    val scope = rememberCoroutineScope()
    val step = with(LocalDensity.current) { (RowHeight + RowGap).toPx() }
    var order by remember { mutableStateOf(QuickKeys.normalize(saved)) }
    var dragging by remember { mutableStateOf<String?>(null) }
    var offset by remember { mutableFloatStateOf(0f) }
    val keys = remember { QuickKeys.all.associateBy { it.id } }
    fun save() = graph.scope.launch { graph.store.settings { it.copy(quickKeys = QuickKeys.toSaved(order)) } }
    fun move(from: Int, to: Int) {
        val next = QuickKeys.move(order, from, to)
        if (next == order) return
        haptics.performHapticFeedback(HapticFeedbackType.SegmentTick)
        order = next
    }
    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = sheet, containerColor = Palette.Surface, shape = RoundedCornerShape(topStart = 22.dp, topEnd = 22.dp)) {
        Column(Modifier.fillMaxWidth().tagged(Tags.Worker.KEYS_SHEET).padding(horizontal = 20.dp).navigationBarsPadding().padding(bottom = 14.dp)) {
            Eyebrow("Quick keys", color = Palette.Accent)
            Spacer(Modifier.height(4.dp))
            Text("Arrange the keys", style = MaterialTheme.typography.headlineSmall)
            Spacer(Modifier.height(4.dp))
            Text("Drag a key by its handle, or move it with the arrows. This phone keeps the order, through updates too.", style = MaterialTheme.typography.bodySmall)
            Spacer(Modifier.height(14.dp))
            Column(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(RowGap)) {
                order.forEachIndexed { i, id -> val k = keys.getValue(id)
                    key(id) {
                        val lifted = dragging == id
                        Row(
                            Modifier.fillMaxWidth().height(RowHeight).zIndex(if (lifted) 1f else 0f).graphicsLayer { translationY = if (lifted) offset else 0f }
                                .panel(RoundedCornerShape(12.dp), if (lifted) Palette.SurfaceHigh else Palette.SurfaceRaised, if (lifted) Palette.Accent.copy(alpha = 0.5f) else Palette.Border).tagged(Tags.Worker.arrangeKey(id)).padding(end = 4.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Box(
                                Modifier.size(RowHeight).semantics { contentDescription = "Drag ${k.spoken}" }.pointerInput(id) {
                                        detectDragGestures(onDragStart = { haptics.performHapticFeedback(HapticFeedbackType.LongPress); dragging = id; offset = 0f }, onDragEnd = { dragging = null; offset = 0f; save() }, onDragCancel = { dragging = null; offset = 0f; save() }) { change, amount -> change.consume()
                                            offset += amount.y
                                            val at = order.indexOf(id)
                                            if (offset > step / 2 && at < order.lastIndex) { move(at, at + 1); offset -= step } else if (offset < -step / 2 && at > 0) { move(at, at - 1); offset += step }
                                        }
                                    },
                                contentAlignment = Alignment.Center,
                            ) { Icon(OfficeIcons.Grip, null, tint = Palette.TextTertiary, modifier = Modifier.size(18.dp)) }
                            Box(Modifier.height(30.dp).widthIn(min = 40.dp).panel(RoundedCornerShape(7.dp), if (k.bytes == Keys.ENTER) Palette.AccentMuted else Palette.Surface, if (k.bytes == Keys.ENTER) Palette.Accent.copy(alpha = 0.5f) else Palette.BorderStrong).padding(horizontal = 10.dp), contentAlignment = Alignment.Center) { Text(k.label, style = LocalOfficeType.current.monoBody.copy(fontSize = 13.sp, color = if (k.bytes == Keys.ENTER) Palette.Accent else Palette.Text)) }
                            Text(k.spoken, Modifier.weight(1f).padding(start = 12.dp), style = MaterialTheme.typography.bodyMedium)
                            IconButton(onClick = { move(i, i - 1); save() }, enabled = i > 0, modifier = Modifier.tagged(Tags.Worker.arrangeUp(id))) { Icon(OfficeIcons.ArrowUp, "Move ${k.spoken} up", Modifier.size(18.dp)) }
                            IconButton(onClick = { move(i, i + 1); save() }, enabled = i < order.lastIndex, modifier = Modifier.tagged(Tags.Worker.arrangeDown(id))) { Icon(OfficeIcons.ArrowDown, "Move ${k.spoken} down", Modifier.size(18.dp)) }
                        }
                    }
                }
            }
            Spacer(Modifier.height(14.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                SecondaryButton("Reset to default", { haptics.performHapticFeedback(HapticFeedbackType.Confirm); order = QuickKeys.defaultOrder; save() }, Modifier.weight(1f).tagged(Tags.Worker.KEYS_RESET), enabled = order != QuickKeys.defaultOrder)
                PrimaryButton("Done", { scope.launch { sheet.hide() }.invokeOnCompletion { onDismiss() } }, Modifier.weight(1f).tagged(Tags.Worker.KEYS_DONE))
            }
        }
    }
}
