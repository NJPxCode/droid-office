package ai.factory.droidoffice.core
data class TermSize(val cols: Int, val rows: Int)
class PhoneSizing(original: TermSize? = null, sentSizes: List<TermSize> = emptyList()) {
    var original: TermSize? = original; private set
    private val sizes = sentSizes.toMutableList()
    val sentSizes: List<TermSize> get() = sizes.toList()
    private val lastSent: TermSize? get() = sizes.lastOrNull()
    private var requested: TermSize? = lastSent
    private var confirmed = false
    fun request(current: TermSize, target: TermSize, finding: Boolean = false): TermSize? {
        if (finding) return null
        if (original == null) original = current
        if (target == requested) return null
        if (target == current && (lastSent == null || lastSent == target)) { requested = target; return null }
        return target
    }
    fun sent(size: TermSize) { sizes.remove(size); sizes.add(size); requested = size }
    fun takenOver(current: TermSize): Boolean {
        if (current == lastSent) confirmed = true
        return sizes.isNotEmpty() && current !in sizes && (confirmed || current != original)
    }
    fun disconnected() { requested = null; confirmed = false }
    fun restore(current: TermSize): TermSize? = original?.takeIf { sizes.isNotEmpty() && (current in sizes || current == it) }
    fun release() { original = null; sizes.clear(); requested = null; confirmed = false }
}
