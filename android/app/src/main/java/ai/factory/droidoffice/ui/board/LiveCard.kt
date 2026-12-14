package ai.factory.droidoffice.ui.board
import ai.factory.droidoffice.core.*
import ai.factory.droidoffice.ui.components.*
import ai.factory.droidoffice.ui.theme.Palette
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.*
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
@OptIn(ExperimentalMaterial3Api::class) @Composable
internal fun StickySheet(id: String, sticky: WbSticky?, canMove: Boolean, onDone: (text: String, color: String) -> Unit, onMove: () -> Unit, onDelete: () -> Unit) {
    var text by rememberSaveable(id) { mutableStateOf(sticky?.text.orEmpty()) }
    var color by rememberSaveable(id) { mutableStateOf(sticky?.color?.takeIf { it in WB_STICKY_COLORS } ?: WB_STICKY_COLORS.first()) }
    ModalBottomSheet(onDismissRequest = { onDone(text, color) }, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true), containerColor = Palette.Surface, shape = RoundedCornerShape(topStart = 22.dp, topEnd = 22.dp)) {
        Column(Modifier.fillMaxWidth().tagged(Tags.Board.STICKY_SHEET).navigationBarsPadding().imePadding().padding(start = 18.dp, end = 18.dp, bottom = 18.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Eyebrow("Sticky note", color = Palette.Accent)
            val paper = parseColor(WhiteboardView.stickyColor(color), Palette.Warning)
            OutlinedTextField(
                value = text,
                onValueChange = { text = it.take(WB_MAX_STICKY_TEXT) },
                modifier = Modifier.fillMaxWidth().tagged(Tags.Board.STICKY_INPUT),
                placeholder = { Text("Write a note", color = Color(0x991B1B1B)) },
                textStyle = MaterialTheme.typography.bodyLarge.copy(color = Color(0xFF1B1B1B)),
                minLines = 3,
                maxLines = 8,
                shape = RoundedCornerShape(10.dp),
                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
                colors = OutlinedTextFieldDefaults.colors(focusedBorderColor = Palette.Accent.copy(alpha = 0.6f), unfocusedBorderColor = paper, cursorColor = Color(0xFF1B1B1B), focusedContainerColor = paper, unfocusedContainerColor = paper),
            )
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                for (c in WB_STICKY_COLORS) {
                    val on = c == color
                    Box(Modifier.size(34.dp).clip(CircleShape).background(parseColor(WhiteboardView.stickyColor(c), Palette.Warning)).border(if (on) 3.dp else 1.dp, if (on) Palette.Text else Palette.BorderStrong, CircleShape).selectable(on) { color = c }.semantics { contentDescription = c.replaceFirstChar { it.uppercase() } }.tagged(Tags.Board.stickyColor(c)))
                }
            }
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                SecondaryButton("Done", { onDone(text, color) }, Modifier.weight(1f).tagged(Tags.Board.STICKY_SAVE))
                if (canMove) SecondaryButton("Move", onMove, Modifier.weight(1f).tagged(Tags.Board.STICKY_MOVE))
                SecondaryButton("Delete", onDelete, Modifier.weight(1f).tagged(Tags.Board.STICKY_DELETE), color = Palette.Danger)
            }
        }
    }
}
internal class BoardPicture(val mime: String, val bytes: ByteArray, val width: Int, val height: Int)
internal val PICTURE_TYPES = setOf("image/png", "image/jpeg", "image/webp", "image/gif")
internal const val MAX_PICTURE_BYTES = 10 * 1024 * 1024
internal const val MAX_PICTURE_SIDE = 2560
