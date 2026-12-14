package ai.factory.droidoffice.core
import java.io.File
import java.io.IOException
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*
enum class UpdatePhase { Idle, Checking, Downloading, Ready, Installing }
data class UpdateState(val phase: UpdatePhase = UpdatePhase.Idle, val release: AppRelease? = null, val checked: Boolean = false, val bytes: Long = 0, val file: File? = null, val sessionId: Int? = null, val pendingAction: PendingInstallAction? = null, val error: String? = null) { val busy get() = phase == UpdatePhase.Checking || phase == UpdatePhase.Downloading || phase == UpdatePhase.Installing }
class UpdateController(private val scope: CoroutineScope, private val source: UpdateSource, private val installer: UpdateInstaller, private val now: () -> Long = System::currentTimeMillis, private val cancelGraceMs: Long = 750L) {
    private val mutable = MutableStateFlow(UpdateState())
    val state = mutable.asStateFlow()
    private var job: Job? = null
    private var reconcileJob: Job? = null
    private var nextCheck = 0L
    private var nextActionId = 0L
    private var installActivityAt = 0L
    fun check(force: Boolean = false) {
        if (state.value.busy || state.value.phase == UpdatePhase.Ready || (!force && now() < nextCheck)) return
        val previous = job
        nextCheck = now() + 15 * 60_000
        mutable.update { it.copy(phase = UpdatePhase.Checking, error = null) }
        job = scope.launch {
            previous?.join()
            try { val release = source.latest(); mutable.value = UpdateState(release = release, checked = true); nextCheck = now() + 60 * 60_000 } catch (e: CancellationException) { throw e } catch (e: Exception) { mutable.update { it.copy(phase = UpdatePhase.Idle, error = (e as? IOException)?.message ?: "The office sent a release this app can't read.") } }
        }
    }
    fun download() {
        val current = state.value
        val release = current.release ?: return
        if (current.busy || release.apk == null) return
        val previous = job
        mutable.update { it.copy(phase = UpdatePhase.Downloading, bytes = 0, file = null, sessionId = null, pendingAction = null, error = null) }
        job = scope.launch {
            previous?.join()
            try { val file = source.download(release) { bytes -> mutable.update { it.copy(bytes = bytes) } }; mutable.update { it.copy(phase = UpdatePhase.Ready, file = file) } } catch (e: CancellationException) { throw e } catch (e: Exception) { mutable.update { it.copy(phase = UpdatePhase.Idle, file = null, error = (e as? IOException)?.message ?: "Couldn't download the update. Try again.") } }
        }
    }
    fun cancelDownload() { if (state.value.phase != UpdatePhase.Downloading) return; job?.cancel(); mutable.update { it.copy(phase = UpdatePhase.Idle, file = null, sessionId = null, pendingAction = null, error = null, bytes = 0) } }
    fun install() {
        val current = state.value
        if (current.phase != UpdatePhase.Ready) return
        val file = current.file ?: return
        val previous = job
        reconcileJob?.cancel()
        installActivityAt = now()
        mutable.update { it.copy(phase = UpdatePhase.Installing, sessionId = null, pendingAction = null, error = null) }
        job = scope.launch {
            previous?.join()
            try { val trackId: (Int) -> Unit = { createdId -> installActivityAt = now(); mutable.update { st -> if (st.phase == UpdatePhase.Installing && st.sessionId == null) st.copy(sessionId = createdId) else st } }; val sessionId = installer.install(file, trackId); trackId(sessionId) } catch (e: CancellationException) { mutable.update { st -> if (st.phase == UpdatePhase.Installing) st.copy(phase = UpdatePhase.Ready, sessionId = null, pendingAction = null) else st }; throw e } catch (e: Exception) {
                val missing = e is MissingUpdateFileException
                mutable.update { it.copy(phase = if (missing) UpdatePhase.Idle else UpdatePhase.Ready, file = if (missing) null else it.file, sessionId = null, pendingAction = null, error = (e as? IOException)?.message ?: "Couldn't open Android's installer. Download the update from GitHub instead.") }
            }
        }
    }
    fun onInstallOutcome(sessionId: Int, outcome: InstallOutcome) {
        val current = state.value
        if (current.phase != UpdatePhase.Installing) return
        if (current.sessionId != null && sessionId != -1 && current.sessionId != sessionId) return
        reconcileJob?.cancel()
        installActivityAt = now()
        val pendingAction = (outcome as? InstallOutcome.PendingUserAction)?.let { val effectiveId = if (sessionId != -1) sessionId else (current.sessionId ?: -1); PendingInstallAction(++nextActionId, effectiveId, it.action) }
        mutable.update { st -> if (st.phase != UpdatePhase.Installing) return@update st
            when (outcome) {
                is InstallOutcome.PendingUserAction -> st.copy(sessionId = pendingAction!!.sessionId, pendingAction = pendingAction, error = null)
                InstallOutcome.Succeeded -> UpdateState(checked = true)
                InstallOutcome.Aborted -> st.copy(phase = UpdatePhase.Ready, sessionId = null, pendingAction = null, error = null)
                is InstallOutcome.Failed -> st.copy(phase = UpdatePhase.Ready, sessionId = null, pendingAction = null, error = outcome.message)
            }
        }
    }
    fun clearPendingAction(actionId: Long) { mutable.update { st -> if (st.pendingAction?.id == actionId) st.copy(pendingAction = null) else st } }
    fun onConfirmationFinished(sessionId: Int, canceled: Boolean) {
        installActivityAt = now()
        if (!canceled) return
        val current = state.value
        if (current.phase != UpdatePhase.Installing || current.sessionId != sessionId) return
        scheduleReconcile(sessionId, cancelGraceMs)
    }
    fun reconcileInstall() {
        val current = state.value
        val sid = current.sessionId ?: return
        if (current.phase != UpdatePhase.Installing || current.pendingAction != null) return
        if (reconcileJob?.isActive == true) return
        val remaining = (cancelGraceMs - (now() - installActivityAt)).coerceAtLeast(0L)
        scheduleReconcile(sid, remaining)
    }
    private fun scheduleReconcile(sessionId: Int, delayMs: Long) {
        reconcileJob?.cancel()
        reconcileJob = scope.launch {
            if (delayMs > 0L) delay(delayMs)
            val current = state.value
            if (current.phase != UpdatePhase.Installing || current.sessionId != sessionId || current.pendingAction != null) return@launch
            if (installer.hasSession(sessionId)) return@launch
            mutable.update { st -> if (st.phase == UpdatePhase.Installing && st.sessionId == sessionId && st.pendingAction == null) { st.copy(phase = UpdatePhase.Ready, sessionId = null, error = null) } else { st } }
        }
    }
    fun installFailed(message: String) { reconcileJob?.cancel(); mutable.update { it.copy(phase = if (it.phase == UpdatePhase.Installing) UpdatePhase.Ready else it.phase, sessionId = if (it.phase == UpdatePhase.Installing) null else it.sessionId, pendingAction = null, error = message) } }
    fun clearError() { mutable.update { it.copy(error = null) } }
}
