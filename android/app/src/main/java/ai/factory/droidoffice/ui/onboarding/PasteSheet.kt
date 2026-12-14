package ai.factory.droidoffice.ui.onboarding
import ai.factory.droidoffice.core.*
import ai.factory.droidoffice.ui.components.*
import ai.factory.droidoffice.ui.theme.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.*
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.text.input.*
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
@OptIn(ExperimentalMaterial3Api::class) @Composable
fun PasteSheet(onDismiss: () -> Unit, onInvite: (PairingInvite) -> Unit) {
    val state = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    var text by remember { mutableStateOf("") }
    var error by remember { mutableStateOf<String?>(null) }
    val clipboard = LocalClipboard.current
    val scope = rememberCoroutineScope()
    val focus = remember { FocusRequester() }
    LaunchedEffect(Unit) { focus.requestFocus() }
    fun submit() {
        when (val r = Pairing.parse(text)) {
            is InviteParse.Ok -> onInvite(r.invite)
            is InviteParse.Invalid -> error = r.reason
        }
    }
    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = state, containerColor = Palette.Surface, shape = RoundedCornerShape(topStart = 22.dp, topEnd = 22.dp)) {
        Column(Modifier.fillMaxWidth().tagged(Tags.Paste.SHEET).padding(horizontal = 22.dp).navigationBarsPadding().imePadding().padding(bottom = 16.dp)) {
            Eyebrow("Pair by link")
            Spacer(Modifier.height(6.dp))
            Text("Paste the join link", style = MaterialTheme.typography.headlineSmall)
            Spacer(Modifier.height(6.dp))
            Text("Use the Tailscale HTTPS pairing link from the office's terminal or Settings → Phone & web. Both devices need Tailscale.", style = MaterialTheme.typography.bodySmall)
            Spacer(Modifier.height(16.dp))
            OutlinedTextField(
                value = text,
                onValueChange = { text = it; error = null },
                modifier = Modifier.fillMaxWidth().focusRequester(focus).tagged(Tags.Paste.INPUT),
                placeholder = { Text("https://…ts.net:8444/?t=…", style = LocalOfficeType.current.monoBody, color = Palette.TextTertiary) },
                textStyle = LocalOfficeType.current.monoBody,
                isError = error != null,
                supportingText = error?.let { { Text(it) } },
                minLines = 2,
                maxLines = 4,
                shape = RoundedCornerShape(10.dp),
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, imeAction = ImeAction.Go, autoCorrectEnabled = false),
                keyboardActions = KeyboardActions(onGo = { submit() }),
                colors = OutlinedTextFieldDefaults.colors(focusedBorderColor = Palette.Accent, unfocusedBorderColor = Palette.BorderStrong, cursorColor = Palette.Accent),
            )
            Spacer(Modifier.height(12.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                SecondaryButton("From clipboard", { scope.launch { val pasted = clipboard.joinLinkText(); if (pasted.isNotBlank()) { text = pasted; submit() } else error = "The clipboard is empty" } }, Modifier.weight(1f).tagged(Tags.Paste.CLIPBOARD), icon = OfficeIcons.Paste)
                PrimaryButton("Pair", ::submit, Modifier.weight(1f).tagged(Tags.Paste.SUBMIT), enabled = text.isNotBlank(), icon = OfficeIcons.Link)
            }
        }
    }
}
