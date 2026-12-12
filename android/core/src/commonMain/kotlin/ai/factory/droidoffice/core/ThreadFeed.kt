package ai.factory.droidoffice.core

import kotlin.uuid.Uuid
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.longOrNull

enum class ThreadRole(val wire: String) {
    User("user"),
    Assistant("assistant"),
    System("system");

    companion object {
        fun of(wire: String?): ThreadRole? = entries.firstOrNull { it.wire == wire }
    }
}

enum class ThreadKind(val wire: String) {
    Text("text"),
    Tool("tool"),
    Thinking("thinking"),
    Notice("notice"),
    Todo("todo");

    companion object {
        fun of(wire: String?): ThreadKind? = entries.firstOrNull { it.wire == wire }
    }
}

/**
 * A picture in a tool's result or a message (`ThreadImage` in src/shared/worker-thread.ts), fetched by
 * [id] from the office's `/api/thread/image`. [width] and [height] are null when its header didn't say.
 */
data class ThreadImage(val id: String, val type: String, val width: Int? = null, val height: Int? = null) {
    companion object {
        private val TYPES = setOf("image/png", "image/jpeg", "image/gif", "image/webp")

        fun of(e: JsonElement): ThreadImage? {
            val o = e as? JsonObject ?: return null
            val id = (o["id"] as? JsonPrimitive)?.takeIf { it.isString }?.content?.takeIf { it.isNotEmpty() } ?: return null
            val type = (o["type"] as? JsonPrimitive)?.takeIf { it.isString }?.content?.takeIf { it in TYPES } ?: return null
            fun side(k: String) = (o[k] as? JsonPrimitive)?.longOrNull?.takeIf { it in 1..65_535 }?.toInt()
            val width = side("width")
            val height = side("height")
            return if (width != null && height != null) ThreadImage(id, type, width, height) else ThreadImage(id, type)
        }
    }
}

/**
 * One entry of a worker's conversation as the office reads it from the Droid session (`ThreadEntry`
 * in src/shared/protocol.ts). A tool call carries its arguments as pretty JSON in [input] and its
 * result in [output] once there is one; [resultSeq] is the seq the next entry took when that result
 * was read, so a result that only came after later entries can be told apart.
 */
data class ThreadEntry(
    val id: String,
    val seq: Long,
    val role: ThreadRole,
    val kind: ThreadKind,
    val text: String? = null,
    val name: String? = null,
    val input: String? = null,
    val output: String? = null,
    val error: Boolean = false,
    val resultSeq: Long? = null,
    /** Pictures in a tool's result or a message; [output] and [text] still say `[Image attachment]` for each. */
    val images: List<ThreadImage> = emptyList(),
    /** When the session wrote it (epoch ms); null from an office or session that doesn't say. */
    val at: Long? = null,
    /** A tool's: when its result was written. */
    val doneAt: Long? = null,
    /** A thought's: how long the model took on its message ("Thought for 4s"). */
    val tookMs: Long? = null,
    /** A Task call's: the subagent session running it. */
    val child: String? = null,
    /** A nested Script call's: its parent Script entry id (`tool:<outer_tool_use_id>`). */
    val scriptId: String? = null,
    /** A nested Script call's: stable id for the top-level statement cluster it ran under. */
    val stepId: String? = null,
    /** A nested Script call's: the top-level statement label Droid CLI clustered it under. */
    val stepText: String? = null,
) {
    companion object {
        /** An entry with no id, no seq, or a role or kind this app doesn't know is skipped rather than guessed at. */
        fun of(e: JsonElement): ThreadEntry? {
            val o = e as? JsonObject ?: return null
            val id = o.str("id")?.takeIf { it.isNotEmpty() } ?: return null
            val seq = o.long("seq") ?: return null
            val role = ThreadRole.of(o.str("role")) ?: return null
            val kind = ThreadKind.of(o.str("kind")) ?: return null
            return ThreadEntry(
                id = id,
                seq = seq,
                role = role,
                kind = kind,
                text = o.str("text"),
                name = o.str("name"),
                input = o.str("input"),
                output = o.str("output"),
                error = (o["error"] as? JsonPrimitive)?.booleanOrNull ?: false,
                resultSeq = o.long("resultSeq"),
                images = (o["images"] as? JsonArray)?.mapNotNull(ThreadImage::of)?.take(16).orEmpty(),
                at = o.long("at")?.takeIf { it > 0 },
                doneAt = o.long("doneAt")?.takeIf { it > 0 },
                tookMs = o.long("tookMs")?.takeIf { it >= 0 },
                child = o.str("child")?.takeIf { it.isNotEmpty() },
                scriptId = o.str("scriptId")?.takeIf { it.isNotEmpty() },
                stepId = o.str("stepId")?.takeIf { it.isNotEmpty() },
                stepText = o.str("stepText")?.takeIf { it.isNotEmpty() },
            )
        }

        private fun JsonObject.long(k: String) = (this[k] as? JsonPrimitive)?.let { it.longOrNull ?: it.contentOrNull?.toDoubleOrNull()?.toLong() }

        private fun JsonObject.str(k: String) = (this[k] as? JsonPrimitive)?.takeIf { it !is JsonNull && it.isString }?.content
    }
}

enum class ThreadPhase {
    /** Asked, and nothing has come back yet. */
    Loading,
    Ready,
    /** The office answered with an error and there is nothing to show. */
    Error,
    /** The office never answered: one from before threads, or it can't read this worker's session. */
    Unavailable,
}

data class ThreadState(
    val phase: ThreadPhase = ThreadPhase.Loading,
    val sessionId: String? = null,
    /** Oldest first, by seq. */
    val entries: List<ThreadEntry> = emptyList(),
    /** How the office presents [entries], oldest first: never built here, only joined from its pages. */
    val rows: List<ThreadRow> = emptyList(),
    /** Whether the last page's presentation could be read. When it couldn't, [rows] has nothing from it. */
    val support: ThreadSupport = ThreadSupport.Supported,
    /** There are entries before the first one here. */
    val hasMore: Boolean = false,
    /** The office's last error for the latest page, shown over what is already here. */
    val error: String? = null,
    val loadingEarlier: Boolean = false,
    val earlierError: String? = null,
    /**
     * Earlier pages pushed the newest entries out of the [ThreadFeed.MAX_ENTRIES] window: the list
     * stops following, and [ThreadFeed.backToLatest] loads the newest page again.
     */
    val newerTrimmed: Boolean = false,
)

/**
 * A worker's thread for one screen: which `thread.read` requests are out, and what their answers add
 * up to. Every request id carries this feed's own random prefix, so an answer meant for another
 * worker, floor, connection or an earlier visit never lands here. Only the newest latest-page request
 * and the one earlier-page request are accepted; anything else is stale and ignored.
 *
 * The latest page is the truth from its first entry on: it replaces whatever was loaded from that
 * seq onward, so an entry the session rewound or rewrote is dropped, while older pages before it stay.
 * When its first entry isn't the one loaded at that seq (a rewrite reaching back past the page, or a
 * gap of more than a page), it replaces everything, as does a new session, a page with no more before
 * it, or an empty one. At most [MAX_ENTRIES] stay loaded: the oldest go as new ones arrive (Load
 * earlier fetches them again), and the newest go when an earlier page needs the room.
 *
 * The rows come from the office and are joined the way the web companion joins them
 * (src/client/thread-history.ts): a latest page's rows replace every held row that ends at or after
 * its first row or entry, keeping the part of an Activity whose entries are still loaded as a clipped
 * prefix, and an earlier page adds its rows and Activity prefixes before the first one held.
 * Whatever clears the entries clears the rows, and trimming the entries drops the rows wholly outside
 * them. A page from an office with no presentation, or one of a version this app doesn't know, adds no
 * rows and sets [ThreadState.support].
 */
class ThreadFeed(val workerId: String, private val prefix: String = Uuid.random().toString().take(8)) {
    var state = ThreadState()
        private set
    var needsFullRefresh = false
        private set

    /** Loading copy while the missing session file is held back for startup. */
    val booting: Boolean
        get() = state.phase == ThreadPhase.Loading && (starting || heldNotReady != null)

    private data class Pending(val request: String, val at: Long, val before: Long? = null)

    private var count = 0
    private var latest: Pending? = null
    private var earlier: Pending? = null
    private var askedSince: Long? = null
    private var answered = false
    private var lastPage: ServerMsg.ThreadSnapshot? = null
    /** The worker is still in `starting`. A missing session file is not a failure yet. */
    private var starting = false
    /** 0 = no grace, [Long.MAX_VALUE] = armed but not clocked, otherwise the deadline. */
    private var startupUntil = 0L
    /** The missing-file error held back while the Droid is starting or inside the grace window. */
    private var heldNotReady: String? = null
    private var loaded = false

    private fun nextId() = "$prefix-${++count}"

    /** Revision token to attach as `have` on the next latest `thread.read` or `thread.watch`, or null when a full snapshot is needed. */
    fun latestHave(sessionId: String? = state.sessionId): String? {
        if (needsFullRefresh || state.newerTrimmed || state.error != null) return null
        if (sessionId != null && state.sessionId != sessionId) return null
        return lastPage?.rev
    }

    /** Whether the last received server page contains entry ([id], [seq]), for reply reveal animations across deltas. */
    fun latestContains(id: String, seq: Long): Boolean =
        (lastPage?.entries ?: state.entries).any { it.id == id && it.seq == seq }

    /** A new request for the latest page, or null while one is still out, or once the office has shown it can't answer. */
    fun latest(now: Long, sessionId: String? = state.sessionId): String? {
        if (sessionId != null && sessionId != state.sessionId) {
            latest = null
            askedSince = null
            lastPage = null
            needsFullRefresh = false
            if (state.phase == ThreadPhase.Unavailable) state = state.copy(phase = ThreadPhase.Loading)
        }
        if (state.phase == ThreadPhase.Unavailable) return null
        latest?.let { if (now - it.at < RESEND_MS) return null }
        val id = nextId()
        latest = Pending(id, now)
        if (askedSince == null) askedSince = now
        armStartup(now)
        return id
    }

    /**
     * The local worker's boot, matching the web companion: while it is `starting`, and for
     * [STARTUP_GRACE_MS] after the first read, "the conversation file is not available yet" stays
     * loading. True when that held error is released into the error state.
     */
    fun startup(isStarting: Boolean, now: Long): Boolean {
        if (isStarting && startupUntil == 0L) startupUntil = Long.MAX_VALUE
        starting = isStarting
        if (!isStarting && startupUntil == Long.MAX_VALUE) startupUntil = now + STARTUP_GRACE_MS
        return releaseStartup(now)
    }

    /** The request and `before` for the page before the first entry here, or null when there is none to ask for. */
    fun earlier(now: Long): Pair<String, Long>? {
        val first = state.entries.firstOrNull() ?: return null
        if (!state.hasMore || earlier != null || state.phase != ThreadPhase.Ready) return null
        val id = nextId()
        earlier = Pending(id, now, first.seq)
        state = state.copy(loadingEarlier = true, earlierError = null)
        return id to first.seq
    }

    /** The request [id] never left the phone (the socket was down): forget it. */
    fun unsent(id: String) {
        if (latest?.request == id) latest = null
        if (earlier?.request == id) {
            earlier = null
            state = state.copy(loadingEarlier = false, earlierError = "Couldn't reach the office.")
        }
    }

    /** Times requests out. True when [state] changed. */
    fun tick(now: Long): Boolean {
        val before = state
        releaseStartup(now)
        val since = askedSince
        if (!answered && since != null && now - since >= UNAVAILABLE_MS && state.phase == ThreadPhase.Loading) {
            state = state.copy(phase = ThreadPhase.Unavailable)
            latest = null
        }
        earlier?.let {
            if (now - it.at >= RESEND_MS) {
                earlier = null
                state = state.copy(loadingEarlier = false, earlierError = "The office didn't send the earlier messages.")
            }
        }
        return state != before
    }

    /** The connection went down: whatever was asked on it won't be answered. What's loaded stays. */
    fun disconnected() {
        latest = null
        askedSince = null
        if (earlier != null) {
            earlier = null
            state = state.copy(loadingEarlier = false)
        }
    }

    /** Leaves older history for the newest page, after earlier pages pushed it out. */
    fun backToLatest() {
        latest = null
        earlier = null
        lastPage = null
        needsFullRefresh = false
        state = state.copy(phase = ThreadPhase.Loading, entries = emptyList(), rows = emptyList(), hasMore = false, error = null, loadingEarlier = false, earlierError = null, newerTrimmed = false)
    }

    /** Ask again after an error or no answer. */
    fun retry() {
        latest = null
        askedSince = null
        state = state.copy(
            phase = if (state.entries.isEmpty()) ThreadPhase.Loading else ThreadPhase.Ready,
            error = null,
            earlierError = null,
        )
    }

    /** Applies an answer when it is to a request still out from this feed, or a pushed latest snapshot/delta. True when it was. */
    fun receive(msg: ServerMsg.ThreadMsg, now: Long = 0): Boolean {
        if (msg.workerId != workerId) return false
        val isLatest = msg.before == null && latest?.request == msg.request
        val isPush = msg.push && msg.before == null && state.phase != ThreadPhase.Unavailable
        if (msg is ServerMsg.ThreadDelta) {
            if (!isLatest && !isPush) return false
            answered = true
            latest = null
            if (msg.error != null) return applyReadError(msg.error, now)
            val base = lastPage
            val rebuilt = if (base != null && base.rev == msg.baseRev) ThreadDeltaCodec.applyPageDelta(base, msg) else null
            if (rebuilt == null) {
                lastPage = null
                needsFullRefresh = true
                return true
            }
            return applySnapshot(rebuilt)
        }
        val snap = msg as ServerMsg.ThreadSnapshot
        val isEarlier = earlier?.let { it.request == snap.request && it.before == snap.before } == true
        if (!isLatest && !isPush && !isEarlier) return false
        answered = true
        if (isEarlier) {
            val before = earlier?.before
            earlier = null
            state = when {
                snap.error != null -> state.copy(loadingEarlier = false, earlierError = snap.error)
                // The session moved on, or the list's first entry changed, while this page was out: it
                // no longer joins onto what is shown.
                snap.sessionId != state.sessionId || state.entries.firstOrNull()?.seq != before -> state.copy(loadingEarlier = false)
                else -> older(snap, before ?: Long.MAX_VALUE)
            }
            return true
        }
        latest = null
        if (snap.error != null) return applyReadError(snap.error, now)
        if (snap.unchanged) {
            val base = lastPage
            if (snap.sessionId != state.sessionId || base == null) {
                lastPage = null
                needsFullRefresh = true
                return true
            }
            lastPage = base.copy(rev = snap.rev ?: base.rev, hasMore = snap.hasMore)
            needsFullRefresh = false
            state = state.copy(phase = ThreadPhase.Ready, error = null)
            return true
        }
        return applySnapshot(snap)
    }

    private fun armStartup(now: Long) {
        if (startupUntil == Long.MAX_VALUE) startupUntil = now + STARTUP_GRACE_MS
    }

    /** The web companion hides this one reply while a local Droid is booting (`threadSnapshotError`). */
    private fun holdNotReady(error: String, now: Long): Boolean {
        if (loaded || error != SESSION_NOT_READY) return false
        if (starting) return true
        return startupUntil != 0L && now < startupUntil
    }

    private fun releaseStartup(now: Long): Boolean {
        val held = heldNotReady ?: return false
        if (holdNotReady(held, now)) return false
        heldNotReady = null
        state = state.copy(phase = if (state.entries.isEmpty()) ThreadPhase.Error else ThreadPhase.Ready, error = held)
        return true
    }

    private fun applyReadError(error: String, now: Long): Boolean {
        if (holdNotReady(error, now)) {
            armStartup(now)
            heldNotReady = error
            state = state.copy(phase = if (state.entries.isEmpty()) ThreadPhase.Loading else ThreadPhase.Ready, error = null)
            return true
        }
        heldNotReady = null
        state = state.copy(phase = if (state.entries.isEmpty()) ThreadPhase.Error else ThreadPhase.Ready, error = error)
        return true
    }

    private fun applySnapshot(msg: ServerMsg.ThreadSnapshot): Boolean {
        needsFullRefresh = false
        loaded = true
        heldNotReady = null
        val page = msg.entries.sortedBy { it.seq }.distinctBy { it.id }
        val support = ThreadSupport.of(msg.presentation)
        val incoming = incoming(msg, support)
        val newSession = msg.sessionId != state.sessionId && (state.sessionId != null || state.entries.isNotEmpty())
        val base = if (newSession) emptyList() else state.entries
        val first = page.firstOrNull()
        val anchored = first != null && base.any { it.id == first.id && it.seq == first.seq }
        val rewritten = page.any { e -> base.any { it.seq == e.seq && it.id != e.id } }
        if (state.newerTrimmed && !newSession && page.isNotEmpty() && !rewritten) {
            // Reading older history: keep the window where it is and only update what's in it.
            val byId = page.associateBy { it.id }
            val rowsById = incoming.associateBy { it.id }
            lastPage = if (msg.rev != null) msg else null
            state = state.copy(phase = ThreadPhase.Ready, entries = base.map { byId[it.id] ?: it }, rows = state.rows.map { rowsById[it.id] ?: it }, support = support, error = null)
            return true
        }
        val (entries, hasMore, reset) = when {
            page.isEmpty() -> Triple(emptyList(), msg.hasMore, true)
            !msg.hasMore -> Triple(page, false, true)
            base.isEmpty() -> Triple(page, true, newSession)
            anchored -> page.first().let { f -> Triple(base.filter { it.seq < f.seq } + page, f.seq <= base.first().seq || state.hasMore, false) }
            else -> Triple(page, true, true)
        }
        val kept = if (entries.size > MAX_ENTRIES) entries.takeLast(MAX_ENTRIES) else entries
        val held = if (reset || base.isEmpty()) emptyList() else state.rows
        val cut = minOf(incoming.firstOrNull()?.from ?: Long.MAX_VALUE, page.firstOrNull()?.seq ?: Long.MAX_VALUE)
        val rows = if (page.isEmpty()) emptyList() else rowsBefore(held, cut, kept) + incoming
        if (reset || kept.size < entries.size) earlier = null
        lastPage = if (msg.rev != null) msg else null
        state = state.copy(
            phase = ThreadPhase.Ready,
            sessionId = msg.sessionId,
            entries = kept,
            rows = if (kept.size < entries.size) within(rows, kept) else rows,
            support = support,
            hasMore = hasMore || kept.size < entries.size,
            error = null,
            loadingEarlier = if (reset || kept.size < entries.size) false else state.loadingEarlier,
            earlierError = if (reset) null else state.earlierError,
            newerTrimmed = false,
        )
        return true
    }

    /** An earlier page joined in front of what's loaded; past [MAX_ENTRIES], the newest entries make room. */
    private fun older(msg: ServerMsg.ThreadSnapshot, before: Long): ThreadState {
        val loaded = state.entries.mapTo(HashSet()) { it.id }
        val page = msg.entries.filter { it.seq < before && it.id !in loaded }.sortedBy { it.seq }.distinctBy { it.id }
        val all = page + state.entries
        val kept = if (all.size > MAX_ENTRIES) all.take(MAX_ENTRIES) else all
        val support = ThreadSupport.of(msg.presentation)
        val heldFrom = state.rows.firstOrNull()?.from ?: Long.MAX_VALUE
        val rows = rowsBefore(incoming(msg, support), heldFrom, kept) + state.rows
        return state.copy(
            entries = kept,
            rows = if (kept.size < all.size) within(rows, kept) else rows,
            support = support,
            hasMore = msg.hasMore,
            loadingEarlier = false,
            earlierError = null,
            newerTrimmed = state.newerTrimmed || kept.size < all.size,
        )
    }

    private fun incoming(msg: ServerMsg.ThreadSnapshot, support: ThreadSupport) =
        if (support == ThreadSupport.Supported) msg.presentation?.rows.orEmpty() else emptyList()

    /**
     * The rows that end before [cut], and the loaded prefix of an Activity that crosses it. Used for
     * held rows when the office's read window slides forward, and incoming rows when an earlier page
     * overlaps the first row held. Its summary is rebuilt from the actions it holds: the office's
     * label, status and state describe the whole run, which the row after the cut carries now.
     */
    private fun rowsBefore(held: List<ThreadRow>, cut: Long, entries: List<ThreadEntry>): List<ThreadRow> {
        val seq = entries.associate { it.id to it.seq }
        fun held(id: String) = (seq[id] ?: Long.MAX_VALUE) <= cut - 1
        fun state(actions: List<ThreadModelAction>): ActivityState {
            fun count(state: ActivityState) = actions.count { it.state == state && it.causedBy == null }
            return when {
                count(ActivityState.Failed) > 0 -> ActivityState.Failed
                count(ActivityState.Incomplete) > 0 -> ActivityState.Incomplete
                count(ActivityState.Cancelled) > 0 -> ActivityState.Cancelled
                else -> ActivityState.Complete
            }
        }
        val rows = mutableListOf<ThreadRow>()
        for (row in held) {
            if (row.to < cut) {
                rows += row
                continue
            }
            if (row !is ThreadRow.Activity || row.from >= cut) continue
            val sourceIds = row.sourceIds.filter(::held)
            val blocks = row.blocks.mapNotNull { block ->
                when (block) {
                    is ThreadBlock.Thought -> block.takeIf { held(block.id) }
                    is ThreadBlock.Tools -> block.actions.filter { held(it.id) }.takeIf { it.isNotEmpty() }?.let { actions ->
                        if (actions.size == block.actions.size) block
                        else block.copy(label = "Earlier tools", state = state(actions), live = false, card = block.card, actions = actions)
                    }
                }
            }
            if (sourceIds.isEmpty() || blocks.isEmpty()) continue
            val actions = blocks.flatMap { if (it is ThreadBlock.Tools) it.actions else emptyList() }
            rows += row.copy(
                to = cut - 1,
                sourceIds = sourceIds,
                label = "Earlier activity",
                state = state(actions),
                live = false,
                status = null,
                running = null,
                failed = row.failed.filter { held(it.id) },
                blocks = blocks,
                stepSegments = emptyList(),
            )
        }
        return rows
    }
    /** The rows that stand for any of [entries]' seq range. */
    private fun within(rows: List<ThreadRow>, entries: List<ThreadEntry>): List<ThreadRow> {
        val from = entries.firstOrNull()?.seq ?: return emptyList()
        val to = entries.last().seq
        return rows.filter { it.to >= from && it.from <= to }
    }

    companion object {
        /** The most entries kept loaded: twenty pages. */
        const val MAX_ENTRIES = 2_000
        /** A latest-page request unanswered this long is asked again. */
        const val RESEND_MS = 5_000L
        /** No answer at all for this long means the office can't show threads. */
        const val UNAVAILABLE_MS = 6_000L

        /** How long a missing session file stays loading after the first read, once the Droid is no longer starting. Matches the web companion. */
        const val STARTUP_GRACE_MS = 8_000L

        /** What the office says before a local session file exists (`worker-thread.ts`). */
        const val SESSION_NOT_READY = "The local conversation file is not available yet."
    }
}
