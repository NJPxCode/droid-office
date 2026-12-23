package ai.factory.droidoffice.core
import kotlinx.serialization.json.JsonObject
/** All mounted views share one worker attachment. Only a visible TTY needs its stream. */
class TermViews(private val views: Map<Any, Boolean> = emptyMap()) {
    val streaming = true in views.values
    fun update(view: Any, tty: Boolean?): TermViews? = when {
        views[view] == tty -> this
        tty != null -> TermViews(views + (view to tty))
        views.size == 1 -> null
        else -> TermViews(views - view)
    }
    fun attach(workerId: String) = if (streaming) ClientMsg.attach(workerId) else ClientMsg.watch(workerId)
}
sealed interface TermEvent {
    data class Snapshot(val data: String, val cols: Int, val rows: Int, val format: String? = null, val graphics: String? = null, val continuation: JsonObject? = null) : TermEvent
    data class Data(val data: String, val replayed: Boolean = false) : TermEvent
    data class Resize(val size: TermSize) : TermEvent
}
class TermFeed(private val maxPendingChars: Int = MAX_PENDING_CHARS) {
    private var snapshot: TermEvent.Snapshot? = null
    private val pending = ArrayList<TermEvent>()
    private var pendingChars = 0
    private var listener: ((TermEvent) -> Unit)? = null
    private var request: Any? = null
    private var drawn = false
    val waitingListener get() = listener?.takeUnless { drawn }
    fun requested(sent: Boolean) {
        if (sent) clear()
        request = if (sent) Any() else null
    }
    fun pendingRequest(forListener: (TermEvent) -> Unit): Any? = if (listener === forListener) request else null
    private fun clear(next: TermEvent.Snapshot? = null) { snapshot = next; pending.clear(); pendingChars = 0 }
    fun push(e: TermEvent) {
        if (e is TermEvent.Snapshot) { request = null; drawn = true }
        else if (!drawn && request != null) return
        listener?.let { return it(e) }
        if (e is TermEvent.Snapshot) { clear(e); return }
        if (snapshot == null) return
        val chars = (e as? TermEvent.Data)?.data?.length ?: 32
        if (pendingChars + chars > maxPendingChars) { clear(); return }
        pending += e; pendingChars += chars
    }
    fun listen(l: (TermEvent) -> Unit): Boolean {
        val s = snapshot
        drawn = s != null
        if (s != null) { l(s); pending.forEach { l(if (it is TermEvent.Data) it.copy(replayed = true) else it) } }
        clear(); listener = l; return s != null
    }
    fun unlisten(l: (TermEvent) -> Unit) { if (listener === l) listener = null }
    companion object { const val MAX_PENDING_CHARS = 1 shl 20 }
}
