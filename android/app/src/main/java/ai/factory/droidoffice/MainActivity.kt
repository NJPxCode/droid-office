package ai.factory.droidoffice
import ai.factory.droidoffice.core.*
import ai.factory.droidoffice.ui.*
import ai.factory.droidoffice.ui.theme.*
import android.content.Intent
import android.os.Bundle
import androidx.activity.*
import androidx.activity.compose.setContent
import androidx.compose.runtime.DisposableEffect
import androidx.core.splashscreen.SplashScreen.Companion.installSplashScreen
import kotlinx.coroutines.flow.MutableStateFlow
class MainActivity : ComponentActivity() {
    private val incoming = MutableStateFlow<Incoming?>(null)
    override fun onCreate(savedInstanceState: Bundle?) {
        val splash = installSplashScreen()
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        val graph = graph
        splash.setKeepOnScreenCondition { !graph.store.snapshot.value.loaded }
        if (savedInstanceState == null) incoming.value = read(intent)
        setContent {
            val themed = Palette.artwork != null
            DisposableEffect(themed) { if (themed) { val dark = SystemBarStyle.dark(android.graphics.Color.TRANSPARENT); enableEdgeToEdge(statusBarStyle = dark, navigationBarStyle = dark) }; onDispose { if (themed) enableEdgeToEdge() } }
            DroidOfficeTheme { AppRoot(graph, incoming) }
        }
    }
    override fun onStart() { super.onStart(); graph.voice.setForeground(true) }
    override fun onStop() { graph.voice.setForeground(false); super.onStop() }
    override fun onNewIntent(intent: Intent) { super.onNewIntent(intent); setIntent(intent); read(intent)?.let { incoming.value = it } }
    private fun read(intent: Intent?): Incoming? {
        intent ?: return null
        return when (intent.action) {
            Intent.ACTION_VIEW -> { val raw = intent.dataString?.take(4096) ?: return null; DeepLinks.parse(raw)?.let { return Incoming.Deep(it) }; if (Pairing.parseOrNull(raw) != null || raw.startsWith("${DeepLinks.SCHEME}://${Pairing.HOST}", ignoreCase = true)) { Incoming.Link(raw) } else { null } }
            Intent.ACTION_SEND -> { val raw = intent.getStringExtra(Intent.EXTRA_TEXT)?.take(4096) ?: return null; DeepLinks.parse(raw)?.let { return Incoming.Deep(it) }; Pairing.parseOrNull(raw)?.let { Incoming.Link(raw) } }
            ACTION_OPEN_WORKER -> { val office = intent.getStringExtra(EXTRA_OFFICE)?.takeIf { ID.matches(it) } ?: return null; val worker = intent.getStringExtra(EXTRA_WORKER)?.takeIf { ID.matches(it) } ?: return null; Incoming.Worker(office, worker) }
            ACTION_OPEN_FLOOR -> { val office = intent.getStringExtra(EXTRA_OFFICE)?.takeIf { ID.matches(it) } ?: return null; val floor = intent.getStringExtra(EXTRA_FLOOR)?.takeIf { ID.matches(it) } ?: return null; Incoming.Floor(office, floor) } else -> null
        }
    }
    companion object {
        const val ACTION_OPEN_WORKER = "ai.factory.droidoffice.OPEN_WORKER"
        const val ACTION_OPEN_FLOOR = "ai.factory.droidoffice.OPEN_FLOOR"
        const val EXTRA_OFFICE = "office"
        const val EXTRA_WORKER = "worker"
        const val EXTRA_FLOOR = "floor"
        private val ID = Regex("^[A-Za-z0-9_\\-:.]{1,64}$")
    }
}
