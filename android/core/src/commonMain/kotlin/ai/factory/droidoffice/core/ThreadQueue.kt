package ai.factory.droidoffice.core
import kotlinx.serialization.Serializable
import kotlinx.serialization.Transient
import kotlin.time.Clock
private fun nowMs(): Long = Clock.System.now().toEpochMilliseconds()
class ThreadQueue(saved: String? = null) {
    @Serializable data class Prompt(val id: Int, val text: String, val hasImage: Boolean, val after: Long, val at: Long = 0, val group: String = "queued") {
        @Transient var seen: Long = 0
        fun pendingGroup(): DroidQueue.Group = if (group == "steering") DroidQueue.Group.Steering else DroidQueue.Group.Queued
    }
    data class Shown(val key: String, val text: String, val hasImage: Boolean, val preview: Boolean, val more: Int)
    @Serializable private data class Saved(val session: String?, val sequence: Long, val items: List<Prompt>, val consumed: List<String>)
    private var session: String? = null; private var serial = 0; private val consumed = HashSet<String>()
    var sequence: Long = -1; private set
    var pending: List<Prompt> = emptyList(); private set
    init {
        saved?.takeIf { it.length <= 800_000 }?.let { runCatching { OfficeJson.decodeFromString(Saved.serializer(), it) }.getOrNull() }?.let { st -> session = st.session; sequence = st.sequence
            pending = st.items.takeLast(32).filter { it.id > 0 && it.text.length <= 20_000 }
            serial = pending.maxOfOrNull { it.id } ?: 0
            consumed += st.consumed.takeLast(2000)
        }
    }
    fun snapshot(): String = OfficeJson.encodeToString(Saved.serializer(), Saved(session, sequence, pending, consumed.toList()))
    fun sent(text: String, hasImage: Boolean, after: Long = sequence, at: Long = nowMs(), group: DroidQueue.Group = DroidQueue.Group.Queued) {
        pending = (pending + Prompt(++serial, text, hasImage, after, at, if (group == DroidQueue.Group.Steering) "steering" else "queued")).takeLast(32)
    }
    fun clear() { pending = emptyList(); consumed.clear() }
    private fun receiptId(key: String) = key.takeIf { it.startsWith("sent:") }?.substring(5)?.toIntOrNull()?.takeIf { it > 0 }
    fun removeKey(key: String) {
        val id = receiptId(key) ?: return
        pending = pending.filterNot { it.id == id }
        if (pending.isEmpty()) consumed.clear()
    }
    fun promoteKey(key: String, now: Long = nowMs()) {
        val id = receiptId(key) ?: return
        pending = pending.map { p -> if (p.id == id) p.copy(group = "steering", at = now).also { it.seen = 0 } else p }
    }
    fun sync(sessionId: String?, entries: List<ThreadEntry>): List<Prompt> {
        if (sessionId != null && session != null && sessionId != session) { pending = emptyList(); consumed.clear(); sequence = -1 }
        if (sessionId != null) session = sessionId
        for (e in entries) sequence = maxOf(sequence, e.seq)
        if (pending.isEmpty()) { consumed.clear(); return pending }
        for (e in entries.sortedBy { it.seq }) {
            if (e.role != ThreadRole.User || e.id in consumed) continue
            var matched = false
            for (start in pending.indices) {
                if (matched) break
                var joined = ""
                for (end in start until pending.size) {
                    val item = pending[end]
                    if (e.seq <= item.after) break
                    joined += item.text
                    val match = if (item.text.isNotEmpty()) e.kind == ThreadKind.Text && e.text?.trim() == joined
                    else start == end && item.hasImage && ((e.kind == ThreadKind.Notice && e.text == ThreadView.IMAGE_PLACEHOLDER) || (e.kind == ThreadKind.Text && e.text.isNullOrBlank() && e.images.isNotEmpty()))
                    if (match) { pending = pending.filterIndexed { idx, _ -> idx !in start..end }; consumed += e.id; matched = true; break }
                    if (item.text.isEmpty()) break
                }
            }
        }
        if (pending.isEmpty()) consumed.clear()
        return pending
    }
    fun shown(droid: List<DroidQueue.Row>?, now: Long = nowMs()): List<Shown> {
        fun own(p: Prompt) = Shown("sent:${p.id}", p.text, p.hasImage, false, 0)
        if (droid == null) return pending.map(::own)
        val used = HashSet<Int>()
        val out = droid.mapIndexed { i, row -> val p = pending.firstOrNull { it.id !in used && DroidQueue.showsAs(row, it.text) }
            if (p == null) Shown("droid:$i:${row.text}", row.text, false, row.cut || row.more > 0, row.more)
            else { used += p.id; p.seen = now; own(p) }
        }.toMutableList()
        pending = pending.filter { it.id in used || now - maxOf(it.at, it.seen) < GRACE_MS }
        for (p in pending) if (p.id !in used) out += own(p)
        if (pending.isEmpty()) consumed.clear()
        return out
    }
    data class Panel(val steering: List<Item>, val queued: List<Item>, val moreSteering: Int = 0, val moreQueued: Int = 0, val review: Boolean = false) {
        data class Item(val key: String, val group: DroidQueue.Group, val index: Int, val text: String, val hasImage: Boolean, val preview: Boolean, val more: Int)
        val items get() = steering + queued
        val steeringTotal get() = steering.size + moreSteering
        val queuedTotal get() = queued.size + moreQueued
        val total get() = steeringTotal + queuedTotal
        val isEmpty get() = total == 0
        companion object { val EMPTY = Panel(emptyList(), emptyList()) }
    }
    fun panel(droid: DroidQueue.PendingSnapshot?, now: Long = nowMs()): Panel {
        if (droid == null) {
            fun list(g: DroidQueue.Group) = pending.filter { it.pendingGroup() == g }.mapIndexed { i, p -> Panel.Item("sent:${p.id}", g, i, p.text, p.hasImage, false, 0) }
            return Panel(list(DroidQueue.Group.Steering), list(DroidQueue.Group.Queued))
        }
        val used = HashSet<Int>(); val updated = pending.toMutableList(); val matchedIdx = IntArray(droid.items.size) { -1 }
        fun matchesRow(row: DroidQueue.Row, p: Prompt) = if (p.text.isNotEmpty()) DroidQueue.showsAs(row, p.text) else p.hasImage && IMAGE_ONLY_ROW.containsMatchIn(row.text)
        fun hasOverflow(g: DroidQueue.Group) = (g == DroidQueue.Group.Steering && droid.moreSteering > 0) || (g == DroidQueue.Group.Queued && droid.moreQueued > 0)
        droid.items.forEachIndexed { i, entry -> val idx = updated.indexOfFirst { it.id !in used && it.pendingGroup() == entry.group && matchesRow(entry.row, it) }
            if (idx >= 0) { used += updated[idx].id; matchedIdx[i] = idx }
        }
        val unmatched = droid.items.indices.filter { matchedIdx[it] < 0 }
        for (i in unmatched) {
            val entry = droid.items[i]
            val cands = updated.indices.filter { idx -> val p = updated[idx]; p.id !in used && !hasOverflow(p.pendingGroup()) && matchesRow(entry.row, p) }
            if (cands.size != 1) continue
            val cand = updated[cands[0]]
            if (unmatched.count { matchesRow(droid.items[it].row, cand) } != 1) continue
            used += cand.id; matchedIdx[i] = cands[0]
        }
        val steeringRaw = ArrayList<Panel.Item>(); val queuedRaw = ArrayList<Panel.Item>()
        droid.items.forEachIndexed { i, entry -> val idx = matchedIdx[i]
            val item = if (idx >= 0) {
                val p = updated[idx]; val ng = if (entry.group == DroidQueue.Group.Steering) "steering" else "queued"
                val next = (if (p.group != ng) p.copy(group = ng) else p).also { it.seen = now }
                updated[idx] = next
                Panel.Item("sent:${next.id}", entry.group, 0, next.text, next.hasImage, false, 0)
            } else {
                val prefix = if (entry.group == DroidQueue.Group.Steering) "steer" else "droid"
                Panel.Item("$prefix:$i:${entry.row.text}", entry.group, 0, entry.row.text, false, entry.row.cut || entry.row.more > 0, entry.row.more)
            }
            if (entry.group == DroidQueue.Group.Steering) steeringRaw += item else queuedRaw += item
        }
        pending = updated.filter { p -> p.id in used || hasOverflow(p.pendingGroup()) || now - maxOf(p.at, p.seen) < GRACE_MS }
        for (p in pending) {
            val g = p.pendingGroup()
            if (p.id in used || hasOverflow(g)) continue
            val item = Panel.Item("sent:${p.id}", g, 0, p.text, p.hasImage, false, 0)
            if (g == DroidQueue.Group.Steering) steeringRaw += item else queuedRaw += item
        }
        if (pending.isEmpty()) consumed.clear()
        return Panel(steeringRaw.mapIndexed { i, it -> it.copy(index = i) }, queuedRaw.mapIndexed { i, it -> it.copy(index = i) }, droid.moreSteering, droid.moreQueued, droid.reviewActive)
    }
    companion object {
        const val GRACE_MS = 4_000L
        private val IMAGE_ONLY_ROW = Regex("""^Image 1: (?:/|[A-Za-z]:[\\/]).+""")
    }
}
