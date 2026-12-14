package ai.factory.droidoffice.core
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.*
import kotlin.math.round
import kotlin.random.Random
const val WB_OWNER = "owner"
const val WB_CANONICAL_WIDTH = 1280
const val WB_MAX_STICKY_TEXT = 2_000
val WB_STICKY_COLORS = listOf("yellow", "pink", "blue", "green", "orange", "purple")
@Serializable data class WbAuthor(val kind: String = "owner", val id: String? = null, val name: String? = null, val color: String? = null) {
    val isOwner: Boolean get() = kind == "owner"
    val reader: String get() = if (isOwner) WB_OWNER else id.orEmpty()
}
@Serializable data class WbStamp(val rev: Long = 0, val author: WbAuthor = WbAuthor())
@Serializable data class WbPoint(val x: Double = 0.0, val y: Double = 0.0)
@Serializable data class WbAnchor(val kind: String = "point", val point: WbPoint = WbPoint(), val wbId: String? = null, val selector: String? = null, val quote: String? = null)
@Serializable data class WbBox(val x: Double = 0.0, val y: Double = 0.0, val w: Double = 0.0, val h: Double = 0.0)
@Serializable data class WbMessage(val id: String, val author: WbAuthor = WbAuthor(), val text: String = "", val at: Long = 0, val stamp: WbStamp = WbStamp())
@Serializable data class WbThreadStamps(val resolved: WbStamp = WbStamp(), val anchor: WbStamp = WbStamp())
@Serializable data class WbThread(val id: String, val anchor: WbAnchor = WbAnchor(), val detached: Boolean = false, val resolved: Boolean = false, val messages: List<WbMessage> = emptyList(), val stamps: WbThreadStamps = WbThreadStamps())
@Serializable data class WbSticky(val id: String, val text: String = "", val color: String = "yellow", val anchor: WbAnchor = WbAnchor(), val box: WbBox = WbBox(), val detached: Boolean = false, val stamps: Map<String, WbStamp> = emptyMap())
@Serializable data class WbFileRef(val hash: String = "", val size: Long = 0, val mime: String = "")
@Serializable data class WbPicture(val id: String, val file: WbFileRef = WbFileRef(), val anchor: WbAnchor = WbAnchor(), val box: WbBox = WbBox(), val detached: Boolean = false, val stamps: Map<String, WbStamp> = emptyMap())
@Serializable data class WbLink(val path: String = "", val dir: Boolean = false, val status: String = "ok", val reason: String? = null, val app: WbApp? = null)
@Serializable data class WbApp(val builtSig: String? = null, val build: WbBuild? = null)
@Serializable data class WbBuild(val state: String = "ok", val at: Long = 0, val log: String? = null)
@Serializable data class WbContent(val entry: String = "", val format: String? = null, val files: Map<String, WbFileRef> = emptyMap())
@Serializable data class WbCardStamps(val title: WbStamp = WbStamp(), val content: WbStamp? = null, val state: Map<String, WbStamp> = emptyMap())
@Serializable data class WbCard(
    val id: String, val kind: String = "html", val title: String = "", val author: WbAuthor = WbAuthor(),
    val createdAt: Long = 0, val updatedAt: Long = 0, val content: WbContent? = null, val link: WbLink? = null,
    val threads: List<WbThread> = emptyList(), val stickies: List<WbSticky> = emptyList(),
    val pictures: List<WbPicture> = emptyList(), val stamps: WbCardStamps = WbCardStamps(),
) {
    val isCanvas: Boolean get() = kind == "canvas"
    val openThreads: Int get() = threads.count { !it.resolved }
    val format: String get() {
        if (isCanvas) return "canvas"
        val c = content ?: return "html"
        if (c.format in setOf("markdown", "video", "image", "app", "html")) return c.format!!
        if ("document.md" in c.files) return "markdown"
        val keys = c.files.keys
        return when {
            keys.any { it.startsWith("video.") } -> "video"
            keys.size == 2 && "index.html" in keys && keys.any { it.startsWith("image.") } -> "image"
            else -> "html"
        }
    }
    fun stamps(): Sequence<WbStamp> = sequence {
        yield(stamps.title)
        stamps.content?.let { yield(it) }
        yieldAll(stamps.state.values)
        for (t in threads) { yield(t.stamps.resolved); yield(t.stamps.anchor); for (m in t.messages) yield(m.stamp) }
        for (s in stickies) yieldAll(s.stamps.values)
        for (p in pictures) yieldAll(p.stamps.values)
    }
}
@Serializable data class WbSelection(val kind: String = "grid", val id: String? = null)
@Serializable data class WbTombstone(val kind: String = "", val id: String = "", val card: String = "", val parent: String? = null, val rev: Long = 0, val author: WbAuthor = WbAuthor(), val at: Long = 0)
@Serializable data class WbBoard(val rev: Long = 0, val cards: List<WbCard> = emptyList(), val selection: WbSelection = WbSelection(), val reads: Map<String, Map<String, Long>> = emptyMap(), val tombstones: List<WbTombstone> = emptyList()) {
    fun card(id: String): WbCard? = cards.firstOrNull { it.id == id }
    fun newestFirst(): List<WbCard> = cards.asReversed().sortedByDescending { it.createdAt }
    fun readPoint(reader: String, card: String): Long = reads[reader]?.get(card) ?: 0
    fun isChanged(stamp: WbStamp, reader: String, since: Long): Boolean = stamp.rev > since && stamp.author.reader != reader
    fun changed(cardId: String, reader: String = WB_OWNER): Boolean {
        val since = readPoint(reader, cardId)
        return (card(cardId)?.stamps()?.any { isChanged(it, reader, since) } == true) || tombstones.any { it.card == cardId && it.rev > since && it.author.reader != reader }
    }
    fun threadChanged(card: WbCard, thread: WbThread, reader: String = WB_OWNER): Boolean = threadChangedSince(thread, readPoint(reader, card.id), reader)
    fun threadChangedSince(thread: WbThread, since: Long, reader: String = WB_OWNER): Boolean = isChanged(thread.stamps.resolved, reader, since) || thread.messages.any { isChanged(it.stamp, reader, since) }
    fun changedCards(reader: String = WB_OWNER): Int = cards.count { changed(it.id, reader) }
    fun changedMarks(card: WbCard, since: Long, reader: String = WB_OWNER): Set<String> = buildSet {
        for (t in card.threads) if (threadChangedSince(t, since, reader) || isChanged(t.stamps.anchor, reader, since)) add(t.id)
        for (s in card.stickies) if (s.stamps.values.any { isChanged(it, reader, since) }) add(s.id)
        for (p in card.pictures) if (p.stamps.values.any { isChanged(it, reader, since) }) add(p.id)
    }
}
@Serializable data class WbRenderInfo(val rev: Long? = null, val at: Long? = null, val current: Boolean = false, val error: String? = null)
@Serializable data class WbRendererStatus(val available: Boolean = false, val reason: String? = null, val installing: WbInstalling? = null)
@Serializable data class WbInstalling(val percent: Double? = null, val message: String = "")
@Serializable data class WbRenderStatus(val available: Boolean = false, val reason: String? = null, val image: WbImageInfo? = null, val error: WbRenderError? = null)
@Serializable data class WbRenderError(val message: String = "", val at: Long = 0, val rev: Long = 0)
@Serializable data class WbImageInfo(
    val rev: Long = 0, val at: Long = 0, val width: Int = WB_CANONICAL_WIDTH, val height: Int = 0,
    val tiles: Int = 1, val tileHeight: Int = 2048, val current: Boolean = false, val origin: WbPoint? = null, val scale: Double? = null,
) {
    fun toCanonical(px: Double, py: Double): WbPoint {
        val s = scale?.takeIf { it > 0 } ?: 1.0
        val o = origin ?: WbPoint()
        return WbPoint(o.x + px / s, o.y + py / s)
    }
    fun toImage(p: WbPoint): WbPoint {
        val s = scale?.takeIf { it > 0 } ?: 1.0
        val o = origin ?: WbPoint()
        return WbPoint((p.x - o.x) * s, (p.y - o.y) * s)
    }
}
object WbOps {
    private const val ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789"
    fun newId(prefix: String, random: Random = Random.Default): String = prefix + (1..12).map { ALPHABET[random.nextInt(ALPHABET.length)] }.joinToString("")
    fun commentAdd(card: String, thread: String, message: String, at: WbPoint, text: String): JsonObject = commentAdd(card, thread, message, pointAnchor(at), text)
    fun commentAdd(card: String, thread: String, message: String, anchor: JsonObject, text: String): JsonObject =
        op("comment.add", card) { put("thread", thread); put("message", message); put("anchor", anchor); put("text", text) }
    fun pointAnchor(at: WbPoint): JsonObject = buildJsonObject {
        put("kind", "point")
        putJsonObject("point") { put("x", round(at.x * 10) / 10); put("y", round(at.y * 10) / 10) }
    }
    fun stickyEdit(card: String, id: String, text: String? = null, color: String? = null): JsonObject = op("sticky.edit", card) {
        put("id", id); text?.let { put("text", it) }; color?.let { put("color", it) }
    }
    fun stickyRm(card: String, id: String): JsonObject = op("sticky.rm", card) { put("id", id) }
    fun commentReply(card: String, thread: String, message: String, text: String): JsonObject = op("comment.reply", card) { put("thread", thread); put("message", message); put("text", text) }
    fun commentEdit(card: String, thread: String, message: String, text: String): JsonObject = op("comment.edit", card) { put("thread", thread); put("message", message); put("text", text) }
    fun commentResolve(card: String, thread: String): JsonObject = op("comment.resolve", card) { put("thread", thread) }
    fun commentReopen(card: String, thread: String): JsonObject = op("comment.reopen", card) { put("thread", thread) }
    fun read(cards: List<String>, rev: Long): JsonObject = buildJsonObject {
        put("op", "read"); putJsonArray("cards") { cards.forEach { add(JsonPrimitive(it)) } }; put("rev", rev)
    }
    fun show(card: String?): JsonObject = buildJsonObject {
        put("op", "show")
        putJsonObject("selection") { if (card == null) put("kind", "grid") else { put("kind", "card"); put("id", card) } }
    }
    private inline fun op(name: String, card: String, body: JsonObjectBuilder.() -> Unit): JsonObject = buildJsonObject { put("op", name); put("card", card); body() }
}
sealed interface WbResult {
    data class Ok(val rev: Long) : WbResult
    data class Invalid(val reason: String) : WbResult
    data object Expired : WbResult
}
data class WbFloor(
    val floor: String, val board: WbBoard? = null, val renderer: WbRendererStatus = WbRendererStatus(),
    val renders: Map<String, WbRenderInfo> = emptyMap(), val pending: Int = 0, val live: Boolean = false,
    val caps: Map<String, String> = emptyMap(), val cards: Map<String, JsonObject> = emptyMap(),
)
class WhiteboardSync(private val send: (String) -> Boolean) {
    private class Pending(var epoch: String, var seq: Int, val ops: List<JsonObject>, val done: (WbResult) -> Unit)
    private class Floor(val id: String) {
        var board: WbBoard? = null; var epoch: String? = null; val seqs = HashMap<String, Int>()
        val pending = mutableListOf<Pending>(); var renderer = WbRendererStatus()
        var renders: Map<String, WbRenderInfo> = emptyMap(); var caps: Map<String, String> = emptyMap()
        var cards: Map<String, JsonObject> = emptyMap(); var live = false; var syncing = false; var stale = false
    }
    private val floors = LinkedHashMap<String, Floor>()
    private var up = false
    var current: String? = null
        private set
    var watching = false
        set(value) { field = value; if (value) floors.values.filter { it.stale && it.live }.forEach(::resync) }
    var onChange: () -> Unit = {}
    fun floor(id: String): WbFloor? = floors[id]?.let { f -> WbFloor(f.id, f.board, f.renderer, f.renders, f.pending.size, f.live, f.caps, f.cards) }
    fun all(): Map<String, WbFloor> = floors.keys.associateWith { floor(it)!! }
    fun status(isUp: Boolean) {
        up = isUp
        floors.values.forEach { it.live = false; it.syncing = false }
        onChange()
    }
    fun welcome(floor: String?) {
        floors.values.forEach { it.epoch = null; it.live = false; it.syncing = false }
        enter(floor)
    }
    fun enter(floor: String?) {
        val was = current
        current = floor
        if (was != null && was != floor) floors[was]?.live = false
        for (f in floors.values) if (f.id != floor && f.pending.isNotEmpty()) requestSync(f)
        onChange()
    }
    fun handle(t: String, o: JsonObject): Boolean {
        when (t) {
            "whiteboard.renderer" -> {
                val status = o["status"]?.let { runCatching { OfficeJson.decodeFromJsonElement<WbRendererStatus>(it) }.getOrNull() } ?: return true
                floors.values.forEach { it.renderer = status }; onChange()
            }
            "whiteboard.rendered" -> {
                val f = floorOf(o.str("floor") ?: return true)
                val card = o.str("card") ?: return true
                val info = o["info"]?.let { runCatching { OfficeJson.decodeFromJsonElement<WbRenderInfo>(it) }.getOrNull() } ?: return true
                f.renders = f.renders + (card to info); onChange()
            }
            "whiteboard" -> update(floorOf(o.str("floor") ?: return true), o)
            else -> return false
        }
        return true
    }
    fun apply(floorId: String, ops: List<JsonObject>, done: (WbResult) -> Unit = {}) {
        if (ops.isEmpty()) return done(WbResult.Ok(floors[floorId]?.board?.rev ?: 0))
        val f = floorOf(floorId)
        val epoch = f.epoch
        if (epoch == null) { f.pending += Pending("", 0, ops, done); requestSync(f) }
        else { val p = Pending(epoch, nextSeq(f, epoch), ops, done); f.pending += p; if (f.live) sendBatch(f, p) }
        onChange()
    }
    fun close() {
        val left = floors.values.flatMap { f -> f.pending.toList().also { f.pending.clear() } }
        floors.clear()
        left.forEach { it.done(WbResult.Expired) }
    }
    fun refresh(floorId: String) = requestSync(floorOf(floorId))
    private fun update(f: Floor, o: JsonObject) {
        val u = o["update"] as? JsonObject ?: return
        val caps = (o["caps"] as? JsonObject)?.mapNotNull { (k, v) -> (v as? JsonPrimitive)?.takeIf { it.isString }?.content?.let { k to it } }?.toMap()
        when (u.str("kind")) {
            "snapshot" -> {
                val raw = u["board"] as? JsonObject ?: return
                val board = runCatching { OfficeJson.decodeFromJsonElement<WbBoard>(raw) }.getOrNull() ?: return
                val epoch = u.str("epoch") ?: return
                f.board = board; f.epoch = epoch
                f.cards = (raw["cards"] as? JsonArray).orEmpty().mapNotNull { c -> (c as? JsonObject)?.let { obj -> obj.str("id")?.let { it to obj } } }.toMap()
                if (caps != null) f.caps = caps
                (o["renderer"] as? JsonObject)?.let { r -> runCatching { OfficeJson.decodeFromJsonElement<WbRendererStatus>(r) }.getOrNull()?.let { f.renderer = it } }
                f.live = current == f.id; f.syncing = false
                for (p in f.pending.toList()) {
                    if (p.epoch.isEmpty()) { p.epoch = epoch; p.seq = nextSeq(f, epoch) }
                    sendBatch(f, p)
                }
                if (f.stale) { f.stale = false; if (watching) resync(f) }
            }
            "patch" -> {
                if (caps != null) f.caps = f.caps + caps
                if (!f.live) return
                val rev = ((u["patch"] as? JsonObject)?.get("rev") as? JsonPrimitive)?.longOrNull ?: return
                if (rev <= (f.board?.rev ?: -1)) return
                f.stale = true; if (watching) resync(f)
            }
            "ack" -> settle(f, u.str("epoch"), u.int("seq"), WbResult.Ok((u["rev"] as? JsonPrimitive)?.longOrNull ?: 0))
            "rejected" -> settle(f, u.str("epoch"), u.int("seq"), if (u.str("reason") == "expired") WbResult.Expired else WbResult.Invalid((u["error"] as? JsonObject)?.str("reason") ?: "The office refused it"))
        }
        onChange()
    }
    private fun resync(f: Floor) { if (f.syncing) { f.stale = true; return }; f.stale = false; requestSync(f) }
    private fun requestSync(f: Floor) { if (up && send(buildJsonObject { put("t", "whiteboard.sync"); put("floor", f.id) }.toString())) f.syncing = true }
    private fun settle(f: Floor, epoch: String?, seq: Int?, r: WbResult) { val i = f.pending.indexOfFirst { it.epoch == epoch && it.seq == seq }; if (i >= 0) f.pending.removeAt(i).done(r) }
    private fun nextSeq(f: Floor, epoch: String): Int = ((f.seqs[epoch] ?: 0) + 1).also { f.seqs[epoch] = it }
    private fun sendBatch(f: Floor, p: Pending) {
        send(buildJsonObject {
            put("t", "whiteboard.apply"); put("floor", f.id)
            putJsonObject("envelope") { put("epoch", p.epoch); put("seq", p.seq); put("ops", JsonArray(p.ops)) }
        }.toString()).let {}
    }
    private fun floorOf(id: String) = floors.getOrPut(id) { Floor(id) }
    private fun JsonObject.str(k: String) = (this[k] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
    private fun JsonObject.int(k: String) = (this[k] as? JsonPrimitive)?.let { it.longOrNull?.toInt() ?: it.contentOrNull?.toDoubleOrNull()?.toInt() }
}
data class WbFilterSpec(val id: String, val label: String)
data class WbNeighbors(val prev: String?, val next: String?, val index: Int, val total: Int)
data class WbTimecode(val label: String, val seconds: Double)
object WhiteboardView {
    val FILTERS: List<WbFilterSpec> = listOf(
        WbFilterSpec("all", "All"), WbFilterSpec("changed", "Changed"), WbFilterSpec("comments", "Open comments"),
        WbFilterSpec("markdown", "Markdown"), WbFilterSpec("video", "Video"), WbFilterSpec("html", "HTML"),
        WbFilterSpec("image", "Images"), WbFilterSpec("canvas", "Canvas"),
    )
    private val TIMECODE = Regex("""(?:^|(?<=\s|\())@(?:(\d{1,2}):(\d{2})(?::(\d{2}))?|(\d+(?:\.\d+)?)s)\b""")
    fun author(a: WbAuthor): String = if (a.isOwner) "You" else a.name?.ifBlank { null } ?: "A worker"
    fun formatBadge(card: WbCard): String = when (card.format) { "canvas" -> "CANVAS"; "markdown" -> "MD"; "video" -> "VIDEO"; "image" -> "IMG"; "app" -> "APP"; else -> "HTML" }
    fun buildLabel(card: WbCard): String? = when (card.link?.app?.build?.state) { "failed" -> "Build failed"; "installing" -> "Installing…"; "building" -> "Building…"; "off" -> "Builds off"; else -> null }
    fun meta(card: WbCard, onWall: Boolean, now: Long): String = listOfNotNull(author(card.author), Workers.ago(card.updatedAt, now), card.link?.let { if (it.status == "ok") "Linked" else "Link broken" }, buildLabel(card), "On the wall".takeIf { onWall }).joinToString(" · ")
    fun threads(card: WbCard): List<WbThread> = card.threads.filter { !it.resolved } + card.threads.filter { it.resolved }
    fun matchesFilter(board: WbBoard, card: WbCard, filter: String, reader: String = WB_OWNER): Boolean = when (filter) {
        "all" -> true; "changed" -> board.changed(card.id, reader); "comments" -> card.threads.any { !it.resolved }
        "canvas" -> card.isCanvas; "markdown" -> card.format == "markdown"; "video" -> card.format == "video"
        "image" -> card.format == "image"; "html" -> card.format == "html" || card.format == "app"; else -> true
    }
    fun filterCards(board: WbBoard, query: String = "", filter: String = "all", reader: String = WB_OWNER): List<WbCard> {
        val q = query.trim().lowercase()
        return board.newestFirst().filter { card -> matchesFilter(board, card, filter, reader) && (q.isEmpty() ||
                card.title.lowercase().contains(q) || card.id.lowercase().contains(q) || author(card.author).lowercase().contains(q) ||
                card.link?.path?.lowercase()?.contains(q) == true || formatBadge(card).lowercase().contains(q) || card.format.contains(q) ||
                card.threads.any { t -> t.messages.any { it.text.lowercase().contains(q) } } || card.stickies.any { it.text.lowercase().contains(q) })
        }
    }
    fun filterCounts(board: WbBoard, reader: String = WB_OWNER): Map<String, Int> = FILTERS.associate { s -> s.id to board.cards.count { matchesFilter(board, it, s.id, reader) } }
    fun neighbors(board: WbBoard, cardId: String): WbNeighbors? {
        val ordered = board.newestFirst()
        val idx = ordered.indexOfFirst { it.id == cardId }.takeIf { it >= 0 } ?: return null
        return WbNeighbors(ordered.getOrNull(idx - 1)?.id, ordered.getOrNull(idx + 1)?.id, idx, ordered.size)
    }
    fun timecodes(text: String): List<WbTimecode> {
        val seen = HashSet<String>()
        return TIMECODE.findAll(text).mapNotNull { m -> val raw = m.value
            if (!seen.add(raw)) return@mapNotNull null
            val secStr = m.groupValues[4]
            val seconds = if (secStr.isNotEmpty()) secStr.toDoubleOrNull() else {
                val a = m.groupValues[1].toIntOrNull() ?: return@mapNotNull null
                val b = m.groupValues[2].toIntOrNull() ?: return@mapNotNull null
                val c = m.groupValues[3].takeIf { it.isNotEmpty() }?.toIntOrNull()
                if (c != null) (a * 3600 + b * 60 + c).toDouble() else (a * 60 + b).toDouble()
            }
            seconds?.takeIf { it >= 0 && it.isFinite() }?.let { WbTimecode(raw, it) }
        }.toList()
    }
    fun stickyColor(name: String): String = when (name) { "pink" -> "#ff9fc6"; "blue" -> "#8fd3ff"; "green" -> "#a6e3a1"; "orange" -> "#ffb070"; "purple" -> "#cdb4ff"; else -> "#ffd866" }
}
sealed interface PingCheck {
    data class Ok(val how: String) : PingCheck
    data class No(val reason: String, val busy: Boolean = false) : PingCheck
}
object WhiteboardPing {
    fun eligibility(w: WorkerInfo): PingCheck {
        val name = w.name.ifBlank { w.id }
        if (w.isCloud) return PingCheck.No("$name runs on a Factory computer, which can't reach this office's Whiteboard yet.")
        if (w.isShell) return PingCheck.No("$name is a plain shell, not an agent.")
        if (w.lost != null) return PingCheck.No("$name's worktree is gone, so it can't start. Rebuild it first.")
        return when (w.state) {
            WorkerStatus.Idle, WorkerStatus.Done -> PingCheck.Ok("type")
            WorkerStatus.Exited, WorkerStatus.Offline -> PingCheck.Ok("resume")
            WorkerStatus.Working -> if (w.kind == "agent") PingCheck.Ok("queue") else PingCheck.No("$name is busy and can't queue a message. Ping it when it's free.", busy = true)
            WorkerStatus.Starting -> PingCheck.No("$name is still starting.")
            WorkerStatus.NeedsInput -> PingCheck.No("$name is waiting on an answer in its terminal. Answer it there first.")
            WorkerStatus.Unknown -> PingCheck.No("$name can't be pinged right now.")
        }
    }
    fun doing(w: WorkerInfo): String = Workers.title(w) ?: w.prompt?.lineSequence()?.map { it.trim() }?.firstOrNull { it.isNotEmpty() } ?: "No task yet"
    fun author(card: WbCard?): String? = card?.author?.takeUnless { it.isOwner }?.id?.ifBlank { null }
    fun order(workers: Collection<WorkerInfo>, author: String? = null): List<Pair<WorkerInfo, PingCheck>> = workers.map { it to eligibility(it) }.sortedWith(compareBy({ (w, c) ->
            when { author != null && w.id == author -> -1; c is PingCheck.Ok -> 0; c is PingCheck.No && c.busy -> 1; else -> 2 }
        }, { it.first.name.lowercase() }))
    fun outcome(name: String, how: String?): String = when (how) {
        "queue" -> "$name will look at the board after its current turn"
        "resume" -> "Woke $name to look at the board"
        else -> "Asked $name to look at the board"
    }
    fun buttonTarget(card: WbCard, workers: Collection<WorkerInfo>): ButtonTarget {
        val by = card.stamps.content?.author
        if (by == null || by.kind != "worker") return ButtonTarget.No("You made this page, so its buttons have no worker to tell.")
        val w = workers.lastOrNull { it.id == by.id } ?: return ButtonTarget.No("${by.name ?: by.id ?: "Its worker"} is no longer on this floor.")
        val name = w.name.ifBlank { w.id }
        if (w.kind != "agent" || w.isCloud) return ButtonTarget.No("$name can't take messages from the Whiteboard.")
        if (w.lost != null) return ButtonTarget.No("$name's worktree is gone. Rebuild it first.")
        return ButtonTarget.To(w.id, name)
    }
    fun sent(button: String, target: ButtonTarget?, w: WorkerInfo?): String {
        if (target !is ButtonTarget.To) return "Sent “$button”."
        val to = "Sent “$button” to ${target.name}"
        if (w == null || w.remote) return "$to."
        return when (w.state) {
            WorkerStatus.Exited, WorkerStatus.Offline -> "$to, waking it up."
            WorkerStatus.NeedsInput -> "$to. It gets it once you answer the question in its terminal."
            WorkerStatus.Starting -> "$to. It gets it once it has started."
            else -> "$to."
        }
    }
}
sealed interface ButtonTarget {
    data class To(val id: String, val name: String) : ButtonTarget
    data class No(val reason: String) : ButtonTarget
}
data class WbPinged(val worker: String, val ok: Boolean, val how: String?, val error: String?) {
    companion object {
        fun of(o: JsonObject): WbPinged? {
            val worker = (o["worker"] as? JsonPrimitive)?.contentOrNull ?: return null
            return WbPinged(worker, (o["ok"] as? JsonPrimitive)?.booleanOrNull ?: false, (o["how"] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull, (o["error"] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull)
        }
        fun ping(worker: String, floor: String, card: String? = null): String = buildJsonObject {
            put("t", "whiteboard.ping"); put("worker", worker)
            if (card != null) put("card", buildJsonObject { put("floor", floor); put("id", card) })
        }.toString()
    }
}
