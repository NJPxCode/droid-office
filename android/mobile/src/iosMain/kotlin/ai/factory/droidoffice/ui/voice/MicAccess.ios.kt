package ai.factory.droidoffice.ui.voice
import androidx.compose.runtime.*
/** iOS has no call audio path yet, so the Call button stays hidden and nothing asks for the microphone. */
@Composable internal fun rememberMicRequest(onResult: (Boolean) -> Unit): () -> Unit {
    val result by rememberUpdatedState(onResult)
    return remember { { result(false) } }
}
