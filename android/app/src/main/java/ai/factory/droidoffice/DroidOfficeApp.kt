package ai.factory.droidoffice
import ai.factory.droidoffice.core.UpdateController
import ai.factory.droidoffice.data.OfficeStore
import ai.factory.droidoffice.net.*
import ai.factory.droidoffice.notify.*
import ai.factory.droidoffice.session.*
import ai.factory.droidoffice.ui.theme.Palette
import ai.factory.droidoffice.ui.theme.artwork.Artworks
import ai.factory.droidoffice.update.*
import android.app.Application
import android.content.Context
import android.os.Build
import android.provider.Settings
import androidx.lifecycle.*
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*
class DroidOfficeApp : Application() {
    lateinit var graph: AppGraph
        private set
    override fun onCreate() { super.onCreate(); graph = AppGraph(this) }
}
val Context.graph: AppGraph get() = (applicationContext as DroidOfficeApp).graph
class AppVisibility {
    private val _foreground = MutableStateFlow(false)
    val foreground: StateFlow<Boolean> = _foreground.asStateFlow()
    val viewing = MutableStateFlow<String?>(null)
    internal fun set(on: Boolean) { _foreground.value = on }
}
class AppGraph(val app: Application) {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    val store = OfficeStore(app, scope)
    val api = OfficeApi()
    val network = NetworkMonitor(app)
    val deviceName: String = deviceName(app)
    val connection = OfficeConnection(scope, api, store, network, deviceName)
    val pairer = Pairer(api, store, deviceName, scope)
    val visibility = AppVisibility()
    val answers = Answers(connection)
    val alerts = Alerts(app, scope, connection, store, visibility)
    val voice = VoiceCall(scope, connection, ai.factory.droidoffice.voice.AndroidVoice(app))
    val updates = UpdateController(scope, GitHubUpdates(app, connection::appRelease), PackageSessionInstaller(app))
    val appVersion = BuildConfig.VERSION_NAME
    val backgroundConnectionNote = "Keep the connection open in the background, so alerts come even with the app closed. Shows a quiet ongoing notification."
    init {
        scope.launch { store.snapshot.filter { it.loaded }.map { it.settings.stayConnected && it.offices.isNotEmpty() }.distinctUntilChanged().collect { if (it) StayConnectedService.start(app) else StayConnectedService.stop(app) } }
        scope.launch { store.snapshot.map { it.settings.artworkId }.distinctUntilChanged().collect { Palette.artwork = Artworks.find(it) } }
        scope.launch { store.snapshot.map { it.settings.look }.distinctUntilChanged().collect { Palette.look = it } }
        scope.launch { combine(visibility.foreground, connection.link) { shown, link -> shown && link.phase == Phase.Connected }.distinctUntilChanged().filter { it }.collect { updates.check() } }
        ProcessLifecycleOwner.get().lifecycle.addObserver(object : DefaultLifecycleObserver {
            override fun onStart(owner: LifecycleOwner) {
                visibility.set(true)
                connection.hold(UI_HOLD)
                updates.reconcileInstall()
                if (store.snapshot.value.settings.stayConnected) StayConnectedService.start(app)
            }
            override fun onStop(owner: LifecycleOwner) { visibility.set(false); connection.release(UI_HOLD) }
        })
    }
    private companion object {
        const val UI_HOLD = "ui"
        fun deviceName(context: Context): String {
            val named = runCatching { Settings.Global.getString(context.contentResolver, Settings.Global.DEVICE_NAME) }.getOrNull()
            val model = Build.MODEL.orEmpty().let { m -> val maker = Build.MANUFACTURER.orEmpty(); if (m.startsWith(maker, ignoreCase = true) || maker.equals("Google", ignoreCase = true)) m else "$maker $m" }
            val name = named?.takeIf { it.isNotBlank() } ?: model.ifBlank { "Android" }
            return name.trim().take(24).trim()
        }
    }
}
