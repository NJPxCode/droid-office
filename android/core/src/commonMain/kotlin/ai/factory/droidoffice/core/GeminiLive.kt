package ai.factory.droidoffice.core
import kotlin.concurrent.Volatile
import kotlin.io.encoding.Base64
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.serialization.json.*
import kotlin.time.Clock
/** A Gemini Live session the office minted (`POST /api/live/session`): a one-use token locked to its setup. */
data class LiveSession(val token: String, val setup: JsonObject, val prices: LiveModelPrices? = null)
class LiveCallError(message: String, val noKey: Boolean = false) : Exception(message)
/** One Gemini Live server message, read the way `src/client/voice/live.ts` reads it. */
data class LiveMessage(
    val setupComplete: Boolean = false, val handle: String? = null, val goAway: Boolean = false,
    val toolCalls: List<VoiceToolCall> = emptyList(), val cancelled: List<String> = emptyList(), val interrupted: Boolean = false,
    /** 24 kHz mono PCM16, little-endian. */
    val audio: List<ByteArray> = emptyList(), val modelTurn: Boolean = false, val heard: String? = null, val said: String? = null, val turnComplete: Boolean = false,
    val usage: LiveUsageMetadata? = null,
)
object GeminiLive {
    private const val ENDPOINT = "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained"
    const val MIC_RATE = 16_000
    const val SPEAKER_RATE = 24_000
    /** 40 ms of mic audio, the frame the web companion sends. */
    const val MIC_FRAME_BYTES = MIC_RATE / 25 * 2
    fun url(token: String) = "$ENDPOINT?access_token=${percent(token)}"
    private fun percent(s: String) = buildString { for (b in s.encodeToByteArray()) { val c = (b.toInt() and 255).toChar(); if (c.isLetterOrDigit() && c.code < 128 || c in "-._~") append(c) else { append('%'); append("0123456789ABCDEF"[(b.toInt() and 255) shr 4]); append("0123456789ABCDEF"[b.toInt() and 15]) } } }
    fun session(body: String): LiveSession? {
        val o = runCatching { OfficeJson.parseToJsonElement(body) as? JsonObject }.getOrNull() ?: return null
        val token = (o["token"] as? JsonPrimitive)?.takeIf { it.isString }?.content?.takeIf { it.isNotEmpty() } ?: return null
        val prices = (o["prices"] as? JsonObject)?.let { runCatching { OfficeJson.decodeFromJsonElement<LiveModelPrices>(it) }.getOrNull() }
        return LiveSession(token, o["setup"] as? JsonObject ?: return null, prices)
    }
    fun setup(session: LiveSession) = buildJsonObject { put("setup", session.setup) }.toString()
    fun audio(pcm: ByteArray) = buildJsonObject { putJsonObject("realtimeInput") { putJsonObject("audio") { put("data", Base64.encode(pcm)); put("mimeType", "audio/pcm;rate=$MIC_RATE") } } }.toString()
    fun text(text: String) = buildJsonObject { putJsonObject("realtimeInput") { put("text", text) } }.toString()
    fun toolResponse(responses: List<VoiceToolResponse>) = buildJsonObject {
        putJsonObject("toolResponse") { putJsonArray("functionResponses") { for (r in responses) addJsonObject { put("id", r.id); put("name", r.name); put("response", r.response) } } }
    }.toString()
    fun parse(text: String): LiveMessage? {
        val m = runCatching { OfficeJson.parseToJsonElement(text) as? JsonObject }.getOrNull() ?: return null
        val resumption = m["sessionResumptionUpdate"] as? JsonObject
        val handle = resumption?.takeIf { (it["resumable"] as? JsonPrimitive)?.booleanOrNull != false }?.str("newHandle")
        val calls = ((m["toolCall"] as? JsonObject)?.get("functionCalls") as? JsonArray).orEmpty().mapNotNull { c -> val o = c as? JsonObject ?: return@mapNotNull null
            VoiceToolCall(o.str("id") ?: return@mapNotNull null, o.str("name") ?: return@mapNotNull null, o["args"] as? JsonObject)
        }
        val cancelled = ((m["toolCallCancellation"] as? JsonObject)?.get("ids") as? JsonArray).orEmpty().mapNotNull { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content }
        val sc = m["serverContent"] as? JsonObject
        val parts = ((sc?.get("modelTurn") as? JsonObject)?.get("parts") as? JsonArray).orEmpty()
        val audio = parts.mapNotNull { p -> val d = (p as? JsonObject)?.get("inlineData") as? JsonObject ?: return@mapNotNull null
            if (d.str("mimeType")?.startsWith("audio/") != true) return@mapNotNull null
            d.str("data")?.takeIf { it.isNotEmpty() }?.let { runCatching { Base64.decode(it) }.getOrNull() }
        }
        return LiveMessage(
            setupComplete = m["setupComplete"] != null, handle = handle, goAway = m["goAway"] != null, toolCalls = calls, cancelled = cancelled,
            interrupted = (sc?.get("interrupted") as? JsonPrimitive)?.booleanOrNull == true, audio = audio, modelTurn = parts.isNotEmpty(),
            heard = (sc?.get("inputTranscription") as? JsonObject)?.str("text")?.takeIf { it.isNotEmpty() },
            said = (sc?.get("outputTranscription") as? JsonObject)?.str("text")?.takeIf { it.isNotEmpty() },
            turnComplete = (sc?.get("turnComplete") as? JsonPrimitive)?.booleanOrNull == true,
            usage = (m["usageMetadata"] as? JsonObject)?.let { runCatching { OfficeJson.decodeFromJsonElement<LiveUsageMetadata>(it) }.getOrNull() },
        )
    }
    private fun JsonObject.str(k: String) = (this[k] as? JsonPrimitive)?.takeIf { it.isString }?.content
}
/** A WebSocket to Gemini. Each platform opens one with its own HTTP stack. */
interface LiveSocket {
    fun send(text: String): Boolean
    fun close(code: Int, reason: String?)
}
interface LiveSocketListener {
    fun opened()
    fun text(text: String)
    fun closed(code: Int, reason: String)
    fun failed()
}
fun interface LiveSockets { fun open(url: String, listener: LiveSocketListener): LiveSocket }
interface LiveEvents {
    fun ready(resumed: Boolean)
    fun audio(pcm: ByteArray)
    /** The owner's words as Gemini heard them, streamed. */
    fun heard(text: String)
    /** Gemini's spoken words, streamed. */
    fun said(text: String)
    /** Gemini finished or was cut off: close the current transcript lines. */
    fun turnEnded(interrupted: Boolean)
    fun interrupted()
    fun toolCall(calls: List<VoiceToolCall>)
    fun toolCancelled(ids: List<String>)
    /** Gemini's usage for the turn in progress; the message completing a turn carries its final report. */
    fun usage(usage: LiveUsageMetadata)
    fun reconnecting()
    /** The call dropped for good. */
    fun ended(error: String?)
    /**
     * The owner is talking right now, by the microphone's level. Gemini transcribes an utterance only once it ends,
     * so a reply handed over mid-utterance would be lost under a new request that Gemini answers instead.
     */
    fun talking(): Boolean = false
}
/**
 * One Gemini Live call, ported from `src/client/voice/live.ts`. It reconnects by itself with the latest
 * resumption handle when Google drains the connection (`goAway`) or it drops, keeping the conversation.
 * Replies and updates wait until Gemini finishes the turn it is in (one sent mid-turn is often never spoken)
 * and survive a reconnect: answers to the old connection's calls go out as spoken updates. Events reach [on]
 * on [scope]'s dispatcher, in the order the socket received them; call everything but [sendAudio] there too.
 */
class LiveCall(
    private val scope: CoroutineScope, private val mint: suspend (handle: String?) -> LiveSession, private val sockets: LiveSockets, private val on: LiveEvents,
    private val now: () -> Long = { Clock.System.now().toEpochMilliseconds() },
) {
    private sealed interface Event {
        data object Opened : Event
        data class Text(val text: String) : Event
        data class Closed(val code: Int?, val reason: String) : Event
    }
    private sealed interface Outgoing {
        data class Tool(val responses: List<VoiceToolResponse>) : Outgoing
        data class Text(val text: String) : Outgoing
    }
    @Volatile private var ws: LiveSocket? = null
    private var inbox: Channel<Event>? = null
    @Volatile private var ready = false
    @Volatile private var closed = false
    private var handle: String? = null
    /** Gemini is in a turn: it called a tool or is speaking, and hasn't completed it. */
    private var busy = false
    private val calls = mutableSetOf<String>()
    private var outbox = listOf<Outgoing>()
    /** When the current hold for the owner's talking began. */
    private var talkingSince = 0L
    /** Settles a connection still setting up, so hanging up mid-setup ends it at once. */
    private var setup: CompletableDeferred<Unit>? = null
    /** When a reply or update last actually reached Gemini (ms). */
    var handedAt = 0L
        private set
    /** When the owner's words were last heard: a reply handed over mid-sentence is lost under them. */
    private var heardAt = Long.MIN_VALUE / 2
    /** The owner spoke and Gemini hasn't answered yet: its answer may be the owner's request, which goes before any reply. */
    private var unanswered = false
    private var hearing: Job? = null
    /** What was last handed over and not yet heard spoken: a barge-in before Gemini says a word re-sends it. */
    private var unspoken = listOf<String>()
    suspend fun start() = connect(false)
    private suspend fun connect(resuming: Boolean) {
        val session = mint(if (resuming) handle else null)
        if (closed) return
        val events = Channel<Event>(Channel.UNLIMITED)
        val socket = sockets.open(GeminiLive.url(session.token), object : LiveSocketListener {
            override fun opened() { events.trySend(Event.Opened) }
            override fun text(text: String) { events.trySend(Event.Text(text)) }
            override fun closed(code: Int, reason: String) { events.trySend(Event.Closed(code, reason)) }
            override fun failed() { events.trySend(Event.Closed(null, "")) }
        })
        ws = socket
        inbox = events
        ready = false
        busy = false
        calls.clear()
        val started = CompletableDeferred<Unit>()
        setup = started
        scope.launch {
            for (e in events) {
                if (ws !== socket) break
                when (e) {
                    Event.Opened -> socket.send(GeminiLive.setup(session))
                    is Event.Text -> {
                        val m = GeminiLive.parse(e.text) ?: continue
                        if (m.setupComplete && !started.isCompleted) { ready = true; started.complete(Unit); on.ready(resuming); flush() } else message(m, socket)
                    }
                    is Event.Closed -> {
                        if (!started.isCompleted) started.completeExceptionally(LiveCallError(if (e.code == null) "Couldn’t connect to Gemini." else if (e.reason.isNotEmpty()) "Gemini closed the call: ${e.reason}" else "Gemini closed the call before it started."))
                        else dropped(e.code, e.reason)
                        break
                    }
                }
            }
        }
        // A failed attempt is dropped whole: its close event must not start another resume.
        fun drop() { if (ws === socket) ws = null; events.close(); socket.close(1000, null) }
        val done = try { withTimeoutOrNull(SETUP_MS) { started.await() } } catch (e: CancellationException) { drop(); throw e } catch (e: Exception) { drop(); throw e } finally { if (setup === started) setup = null }
        if (done == null) { drop(); throw LiveCallError("Gemini didn’t answer. Try calling again.") }
    }
    private fun message(m: LiveMessage, socket: LiveSocket) {
        m.handle?.let { handle = it }
        // Usage rides on the message that completes the turn, so read it before closing that turn.
        m.usage?.let(on::usage)
        if (m.goAway) { scope.launch(start = CoroutineStart.UNDISPATCHED) { resume(socket) }; return }
        if (m.toolCalls.isNotEmpty()) {
            calls += m.toolCalls.map { it.id }
            // Gemini acknowledges a call out loud next: a reply sent before that ends would be dropped.
            busy = true
            unanswered = false
            on.toolCall(m.toolCalls)
        }
        if (m.cancelled.isNotEmpty()) {
            // A reply waiting in the outbox for a cancelled call is spoken as an update instead.
            calls -= m.cancelled.toSet()
            on.toolCancelled(m.cancelled)
        }
        if (m.interrupted) on.interrupted()
        if (m.modelTurn || m.said != null) { busy = true; unspoken = emptyList(); unanswered = false }
        if (m.heard != null) { heardAt = now(); unanswered = true }
        if (m.turnComplete) unanswered = false
        if (m.interrupted && unspoken.isNotEmpty()) { outbox = unspoken.map { Outgoing.Text(it) } + outbox; unspoken = emptyList() }
        for (pcm in m.audio) on.audio(pcm)
        m.heard?.let(on::heard)
        m.said?.let(on::said)
        if (m.turnComplete || m.interrupted) { busy = false; on.turnEnded(m.interrupted); flush() }
    }
    private fun dropped(code: Int?, reason: String) {
        if (closed) return
        if (handle != null) { scope.launch(start = CoroutineStart.UNDISPATCHED) { resume(null) }; return }
        end(if (code == 1008) "The call timed out." else if (reason.isNotEmpty()) "The call dropped: $reason" else "The call dropped.")
    }
    private suspend fun resume(old: LiveSocket?) {
        if (closed) return
        on.reconnecting()
        val prev = old ?: ws
        ws = null
        ready = false
        inbox?.close()
        prev?.close(1000, null)
        var error = "The call dropped."
        for (attempt in 0 until 3) {
            if (closed) return
            if (attempt > 0) delay(1000L * attempt)
            if (closed) return
            try { return connect(true) } catch (e: CancellationException) { throw e } catch (e: Exception) {
                error = e.message ?: error
                if (e is LiveCallError && e.noKey) break
            }
        }
        end(error)
    }
    private fun flush() {
        val socket = ws
        if (!ready || busy || socket == null || outbox.isEmpty()) return
        // The owner is mid-sentence: wait until they pause (by the mic, capped, then by Gemini's transcript). Then until
        // Gemini answers them (capped), so a request in their words reaches the relay before this reply does.
        if (!on.talking()) talkingSince = 0
        else {
            if (talkingSince == 0L) talkingSince = now()
            if (now() - talkingSince < TALKING_CAP_MS) { hearing?.cancel(); hearing = scope.launch { delay(250); flush() }; return }
        }
        val talking = maxOf(heardAt + HEARING_MS, if (unanswered) heardAt + ANSWER_MS else Long.MIN_VALUE) - now()
        if (talking > 0) { hearing?.cancel(); hearing = scope.launch { delay(talking); flush() }; return }
        val out = outbox
        outbox = emptyList()
        talkingSince = 0
        val sent = mutableListOf<String>()
        for (o in out) when (o) {
            is Outgoing.Text -> { socket.send(GeminiLive.text(o.text)); sent += o.text }
            is Outgoing.Tool -> {
                val here = o.responses.filter { it.id in calls }
                if (here.isNotEmpty()) socket.send(GeminiLive.toolResponse(here))
                // Answers to calls from before a reconnect or a barge-in are spoken as updates; silent ones are dropped.
                for (r in o.responses) if (r.id !in calls) asUpdate(r)?.let { socket.send(GeminiLive.text(it)) }
                // Should Gemini be cut off before saying a word, these go again as updates.
                sent += o.responses.mapNotNull(::asUpdate)
                calls -= o.responses.map { it.id }.toSet()
            }
        }
        // Only replies and updates carry others' words: status results, silent answers and the relay's own errors don't.
        if (sent.isNotEmpty()) handedAt = now()
        unspoken = sent
    }
    /** 16 kHz mono PCM16. Safe from any thread. */
    fun sendAudio(pcm: ByteArray) { if (ready) ws?.send(GeminiLive.audio(pcm)) }
    /** Text for Gemini, sent when it is free to take it. */
    fun sendText(text: String) = queue(Outgoing.Text(text))
    fun respond(responses: List<VoiceToolResponse>) = queue(Outgoing.Tool(responses))
    private fun queue(o: Outgoing) { outbox = outbox + o; flush() }
    val connected: Boolean get() = ready && ws != null
    /** Ends the call from our side. */
    fun close() {
        if (closed) return
        closed = true
        outbox = emptyList()
        hearing?.cancel()
        setup?.completeExceptionally(LiveCallError("The call ended."))
        val socket = ws
        ws = null
        inbox?.close()
        socket?.close(1000, "Call ended")
    }
    private fun end(error: String?) {
        if (closed) return
        close()
        on.ended(error)
    }
    private companion object {
        const val SETUP_MS = 15_000L
        /** How long after the owner's last heard word they may still be talking: replies wait that long. */
        const val HEARING_MS = 1_200L
        /** How long a reply waits for Gemini to answer what the owner just said, so the owner's request goes first. */
        const val ANSWER_MS = 5_000L
        /** Longest a reply waits on the microphone saying the owner talks (background noise must not hold it forever). */
        const val TALKING_CAP_MS = 10_000L
        /** What Gemini should say for an Orchestrator reply it can no longer answer as a call. The relay's own errors aren't the Orchestrator's words. */
        fun asUpdate(r: VoiceToolResponse): String? {
            if ((r.response["scheduling"] as? JsonPrimitive)?.content == "SILENT") return null
            val said = r.response["result"] as? JsonPrimitive
            return if (said?.isString == true) "${Voice.UPDATE_PREFIX} ${said.content}" else null
        }
    }
}
