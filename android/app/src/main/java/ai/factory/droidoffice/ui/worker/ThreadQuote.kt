package ai.factory.droidoffice.ui.worker
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.text.contextmenu.builder.item
import androidx.compose.foundation.text.contextmenu.modifier.appendTextContextMenuComponents
import androidx.compose.foundation.text.selection.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
private object QuoteKey
private val LocalQuote = compositionLocalOf<((String) -> Unit)?> { null }
@Composable internal fun QuoteSelections(enabled: Boolean, onQuote: (String) -> Unit, content: @Composable () -> Unit) { CompositionLocalProvider(LocalQuote provides onQuote.takeIf { enabled }) { Box(Modifier.fillMaxSize()) { content() } } }
@OptIn(ExperimentalFoundationApi::class) @Composable
internal fun ThreadSelection(content: @Composable () -> Unit) {
    val quote = LocalQuote.current
    val state = rememberSelectionState()
    val menu = if (quote == null) Modifier else Modifier.appendTextContextMenuComponents {
        item(QuoteKey, "Quote") {
            val text = state.selectedTexts.joinToString("\n") { it.text }
            if (text.isNotEmpty()) quote(text)
            state.clear()
            close()
        }
    }
    SelectionContainer(state, menu, content)
}
