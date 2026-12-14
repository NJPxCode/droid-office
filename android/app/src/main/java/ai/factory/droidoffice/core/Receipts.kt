package ai.factory.droidoffice.core
import ai.factory.droidoffice.data.PhoneLock
internal interface ReceiptDirectory {
    fun name(key: String): String
    fun read(name: String): String?
    fun replace(name: String, text: String)
    fun delete(name: String): Boolean
    fun files(): Map<String, Long>
}
class Receipts internal constructor(private val dir: ReceiptDirectory) {
    enum class Saved {
        Kept,
        Removed,
        TooLarge,
        Failed,
    }
    sealed interface Loaded {
        data class Found(val snapshot: String?) : Loaded
        data class Failed(val reason: String) : Loaded
    }
    private val lock = PhoneLock()
    fun load(key: String): Loaded = lock.withLock {
        try { val text = dir.read(dir.name(key)) ?: return Loaded.Found(null); val head = text.substringBefore('\n'); if (head != key || '\n' !in text) Loaded.Found(null) else Loaded.Found(text.substringAfter('\n')) } catch (e: Exception) { Loaded.Failed(e.message ?: "Couldn't read this worker's receipts") }
    }
    fun save(key: String, snapshot: String?): Saved = lock.withLock {
        val file = dir.name(key)
        try {
            if (snapshot == null) return if (dir.delete(file)) Saved.Removed else Saved.Failed
            if (snapshot.length > MAX_CHARS) { return if (dir.delete(file)) Saved.TooLarge else Saved.Failed }
            dir.replace(file, key + "\n" + snapshot)
            dir.files().entries.sortedByDescending { it.value }.drop(MAX_WORKERS).forEach { dir.delete(it.key) }
            Saved.Kept
        } catch (e: Exception) { runCatching { dir.delete(file) }; Saved.Failed }
    }
    fun removeOffice(officeId: String) = lock.withLock { dir.files().keys.forEach { f -> if (runCatching { dir.read(f) }.getOrNull()?.startsWith("$officeId/") == true) dir.delete(f) } }
    companion object {
        const val MAX_WORKERS = 12
        const val MAX_CHARS = 800_000
        fun restorable(queue: ThreadQueue, snapshot: String): Boolean = snapshot.length <= MAX_CHARS && ThreadQueue(snapshot).pending.map { it.text to it.hasImage } == queue.pending.map { it.text to it.hasImage }
        fun merge(loaded: ThreadQueue, early: ThreadQueue): ThreadQueue { for (p in early.pending) loaded.sent(p.text, p.hasImage, p.after); return loaded }
    }
}
