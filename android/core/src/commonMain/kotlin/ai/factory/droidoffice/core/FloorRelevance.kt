package ai.factory.droidoffice.core
import kotlin.math.*
data class FloorSignals(val needsInput: Int = 0, val unackedDone: Int = 0, val busy: Int = 0, val totalWorkers: Int = 0, val lastVisitedAt: Long? = null, val lastWorkerAt: Long? = null, val hires: Int? = null)
object FloorRelevance {
    private const val HOUR_MS = 3_600_000.0
    private const val VISIT_HALF_LIFE_MS = 24 * HOUR_MS
    private const val WORKER_HALF_LIFE_MS = 72 * HOUR_MS
    private const val LN2 = 0.6931471805599453
    fun signals(f: FloorInfo, desk: Collection<WorkerInfo>?, current: Boolean): FloorSignals {
        if (desk == null) return signals(f)
        val ws = desk.filter { it.id != ORCHESTRATOR_ID && !it.remote }
        var needs = 0; var done = 0; var busy = 0
        for (w in ws) {
            if (w.state == WorkerStatus.NeedsInput) needs++
            else if (w.lead.isNullOrEmpty() && w.state == WorkerStatus.Done && !w.acked) done++
            if (w.state == WorkerStatus.Working || w.state == WorkerStatus.Starting) busy++
        }
        if (!current && f.waiting > needs + done) needs += f.waiting - (needs + done)
        return FloorSignals(needs, done, busy, ws.size, f.lastVisitedAt, f.lastWorkerAt, f.hires)
    }
    fun signals(f: FloorInfo) = FloorSignals(needsInput = f.waiting, busy = f.busy, totalWorkers = f.workers, lastVisitedAt = f.lastVisitedAt, lastWorkerAt = f.lastWorkerAt, hires = f.hires)
    private fun count(n: Int?, cap: Int) = if (n == null || n <= 0) 0 else min(n, cap)
    private fun recency(at: Long?, now: Long, halfLife: Double) = if (at == null || at <= 0) 0.0 else 1.0 / (1.0 + max(0L, now - at).toDouble() / halfLife)
    private fun log2(x: Double): Double {
        val bits = x.toRawBits()
        return if ((bits and 0x000FFFFFFFFFFFFFL) == 0L && x > 0) (((bits ushr 52) and 0x7FF) - 1023).toDouble() else ln(x) / LN2
    }
    fun score(s: FloorSignals, now: Long): Double {
        val staffed = count(s.totalWorkers, 5)
        val total = count(s.needsInput, 5) * 1000.0 + count(s.unackedDone, 5) * 500.0 + count(s.busy, 5) * 300.0 + staffed * 200.0 +
            recency(s.lastVisitedAt, now, VISIT_HALF_LIFE_MS) * 120.0 +
            (if (staffed > 0) 1.0 else recency(s.lastWorkerAt, now, WORKER_HALF_LIFE_MS)) * 80.0 +
            log2(1.0 + count(s.hires, 1023)) * 7.0
        return floor(total * 1000 + 0.5) / 1000
    }
    fun rank(floors: List<Pair<String, FloorSignals>>, now: Long): List<String> = floors.mapIndexed { i, (id, s) -> Triple(id, i, score(s, now)) }
            .sortedWith(compareByDescending<Triple<String, Int, Double>> { it.third }.thenBy { it.second }).map { it.first }
    data class TabFit(val shown: List<String>, val hidden: List<String>)
    fun fit(widths: List<Pair<String, Int>>, ranked: List<String>, current: String?, available: Int, more: Int): TabFit {
        val width = widths.associate { (id, w) -> id to max(0, w) }
        val ids = widths.map { it.first }
        if (width.values.sum() <= available) return TabFit(ids, emptyList())
        val room = available - max(0, more)
        val shown = LinkedHashSet<String>(); var used = 0
        if (current != null && current in width) { shown += current; used += width.getValue(current) }
        val order = ranked.filter { it in width } + ids.filter { it !in ranked }
        for (id in order) {
            if (id in shown) continue
            val w = width.getValue(id)
            if (used + w > room) break
            shown += id; used += w
        }
        return TabFit(ids.filter { it in shown }, order.filter { it !in shown })
    }
}
