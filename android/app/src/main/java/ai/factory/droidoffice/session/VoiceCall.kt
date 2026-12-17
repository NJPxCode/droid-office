package ai.factory.droidoffice.session
import ai.factory.droidoffice.core.*
import kotlin.concurrent.Volatile
import kotlin.time.Clock
import kotlin.uuid.Uuid
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*
/** The phone's side of a call: Gemini's socket, the microphone, the speaker and the audio route. */
interface VoicePlatform {
    val sockets: LiveSockets
    /** Takes the audio route and focus. */
    fun begin()
    /** The microphone is on: keep the call running with the screen locked. */
    fun recording()
    fun end()
    fun openSpeaker(): VoiceSpeaker
    /** 16 kHz mono PCM16 in 40 ms frames with each frame's level (0 to 1, before muting), on the platform's audio thread. Muted frames are silence. */
    fun openMic(onFrame: (pcm: ByteArray, level: Float) -> Unit): MicOpen
}
/** Plays Gemini's 24 kHz PCM16 back to back and drops it all when the owner barges in. */
interface VoiceSpeaker {
    fun play(pcm: ByteArray)
    /** A soft rising two-note chime for a connected call. It doesn't count as speaking. */
    fun chime()
    val speaking: Boolean
    /** 0 to 1, for the call's orb. */
    val level: Float
    fun interrupt()
    fun close()
}
interface VoiceMic {
    var muted: Boolean
    val level: Float
    fun close()
}
enum class MicProblem(val words: String) {
    Denied("Microphone access is off for Droid Office. Allow it in Android Settings, then call again."),
    Missing("This phone has no microphone the app can use."),
    Failed("The microphone couldn’t start."),
}
sealed interface MicOpen {
    data class Open(val mic: VoiceMic) : MicOpen
    data class Refused(val problem: MicProblem) : MicOpen
}
data class VoiceCallState(
    val active: Boolean = false, val link: VoiceLink = VoiceLink.Connecting, val startedAt: Long = 0, val workingSince: Long = 0,
    val transcript: VoiceTranscript = VoiceTranscript(), val muted: Boolean = false, val mic: Boolean = true, val expanded: Boolean = true,
    /** The call is connected and wants the microphone: the screen asks for the permission, then calls [VoiceCall.micAnswered]. */
    val askMic: Boolean = false,
    /** Gemini is reading out a reply or question the dock already shows: its words don't repeat it in the transcript. */
    val relaying: VoiceReading? = null,
    /** Counts typing refused while a question waits: the dock nudges the question. */
    val nudge: Int = 0,
    /** What TalkBack reads next: replies, warnings, mute and connect, never every phase. */
    val said: VoiceSaid? = null,
    /** Estimated paid-tier cost so far. Null with costKnown false means the model's rates are unknown. */
    val cost: Double? = null, val costKnown: Boolean = false,
)
data class VoiceSaid(val id: Long, val text: String)
data class VoiceNotice(val text: String, val warn: Boolean)
private fun nowMs() = Clock.System.now().toEpochMilliseconds()
/** A call's usage for its office: lengths, not clock times, so the office places it on its own clock. */
private data class VoiceUsage(val office: String, val call: String, val startedAt: Long, val turns: Int, val tokens: VoiceTokens, val endedAt: Long? = null) {
    fun msg() = ClientMsg.voiceUsage(call, nowMs() - startedAt, turns, tokens, endedAt?.let { it - startedAt })
}
/**
 * The voice call with the Orchestrator: Gemini Live hears the owner and relays to it, as the web companion's
 * `src/client/voice/call.ts` does. One per app; it outlives screens so the call survives navigation.
 */
class VoiceCall(private val scope: CoroutineScope, private val connection: OfficeConnection, private val platform: VoicePlatform?) {
    private val _state = MutableStateFlow(VoiceCallState())
    val state: StateFlow<VoiceCallState> = _state.asStateFlow()
    private val _notices = MutableSharedFlow<VoiceNotice>(extraBufferCapacity = 4)
    val notices: SharedFlow<VoiceNotice> = _notices.asSharedFlow()
    val supported: Boolean get() = platform != null
    @Volatile private var call: LiveCall? = null
    private var relay: VoiceRelay? = null
    private var speaker: VoiceSpeaker? = null
    private var mic: VoiceMic? = null
    private var jobs: Job? = null
    /** The office this call started on: switching offices ends the call rather than routing prompts elsewhere. */
    private var officeId: String? = null
    private var callId = ""
    private var meter = LiveUsageMeter()
    private var prices: LiveModelPrices? = null
    private var heardAt = Long.MIN_VALUE / 2
    /** When the mic last heard the owner talking, and since when it has been loud (audio thread). */
    @Volatile private var voiceAt = Long.MIN_VALUE / 2
    @Volatile private var loudFrom = 0L
    private var micDecided = false
    /** When the owner last spoke or typed: Gemini may only send what they asked for since the last reply. */
    private var ownerAt = 0L
    /** A reply or question is on its way to Gemini (since when): its reading starts once the transport hands it over. */
    private var relayDue: Pair<VoiceReading, Long>? = null
    private fun sameOffice(): Boolean {
        val id = officeId ?: return false
        return connection.link.value.officeId == id && connection.data.value.officeId == id
    }
    private val waitingOnOwner: Boolean get() = sameOffice() && connection.data.value.mission?.orchestrator?.agent?.worker?.state == WorkerStatus.NeedsInput
    private fun update(f: (VoiceCallState) -> VoiceCallState) = _state.update(f)
    private fun transcript(f: (VoiceTranscript) -> VoiceTranscript) = update { it.copy(transcript = f(it.transcript)) }
    private fun announce(text: String) = update { it.copy(said = VoiceSaid((it.said?.id ?: 0) + 1, text)) }
    private fun note(text: String, warn: Boolean = false) { transcript { it.note(text, if (warn) VoiceTone.Warn else VoiceTone.Info) }; if (warn) announce(text) }
    private fun updateCost() = update { it.copy(cost = voiceCost(prices, meter.tokens), costKnown = prices != null) }
    /** Hung-up calls' final reports that may not have reached their office: sent again when the phone next connects to it. */
    private val unsent = MutableStateFlow<List<VoiceUsage>>(emptyList())
    /** The office the phone is leaving: its connection closes right after the call's last messages, which can drop them. */
    private var leavingOffice: String? = null
    init {
        connection.beforeLeave { from, to ->
            if (call == null || officeId != from) return@beforeLeave
            leavingOffice = from
            try { stop(officeEndedReason(from, to)) } finally { leavingOffice = null }
        }
        scope.launch { connection.link.filter { it.phase == Phase.Connected }.collect { link -> link.officeId?.let(::sendUnsent) } }
    }
    private fun usage(endedAt: Long? = null): VoiceUsage? {
        val office = officeId ?: return null
        val startedAt = _state.value.startedAt
        if (callId.isEmpty() || startedAt == 0L) return null
        return VoiceUsage(office, callId, startedAt, meter.turns, meter.tokens, endedAt)
    }
    private fun reportUsage() { val u = usage() ?: return; if (sameOffice()) connection.send(u.msg()) }
    private fun reportFinal() {
        val u = usage(nowMs()) ?: return
        val sent = sameOffice() && connection.send(u.msg())
        if (!sent || leavingOffice != null) unsent.update { (it + u).takeLast(MAX_UNSENT) }
    }
    private fun sendUnsent(office: String) {
        val due = unsent.value.filter { it.office == office }
        if (due.isEmpty()) return
        val sent = due.filter { connection.send(it.msg()) }.toSet()
        unsent.update { it - sent }
    }
    fun phase(now: Long = nowMs()): VoicePhase {
        val s = _state.value
        return VoicePhase.of(s.link, speaker?.speaking == true, now - voiceAt, now - heardAt, s.muted || !s.mic, waitingOnOwner, relay?.working == true, relay?.waiting ?: 0)
    }
    /** The Orchestrator is on a request from this call, or in a turn. */
    val busy: Boolean get() = relay?.let { it.working || it.waiting > 0 } == true
    /** Requests from this call the Orchestrator hasn't answered. */
    val waiting: Int get() = relay?.waiting ?: 0
    /** How loud the call is right now, 0 to 1: Gemini while it speaks, otherwise the owner. */
    fun level(): Float { val s = speaker; return if (s?.speaking == true) s.level else if (_state.value.muted) 0f else mic?.level ?: 0f }
    fun expand(on: Boolean) = update { it.copy(expanded = on) }
    fun setMuted(on: Boolean) { val m = mic ?: return; m.muted = on; update { it.copy(muted = on) }; announce(if (on) "Muted" else "Unmuted") }
    /** The owner typed this: it goes to the Orchestrator as written, and its reply is read aloud as an update. */
    fun send(text: String): Boolean {
        val t = text.trim()
        val r = relay ?: return false
        if (t.isEmpty()) return false
        if (!sameOffice()) { stop(officeEndedReason()); return false }
        // The Orchestrator takes nothing else until its question is answered: keep the text and point at the question.
        if (waitingOnOwner) { update { it.copy(nudge = it.nudge + 1) }; announce("Answer the question above first."); return false }
        ownerAt = nowMs()
        update { it.copy(transcript = it.transcript.typed(t)) }
        r.typed(t)
        return true
    }
    private fun officeEndedReason(
        linkOffice: String? = connection.link.value.officeId,
        dataOffice: String? = connection.data.value.officeId,
    ): String = if (linkOffice == null || dataOffice == null) "Call ended because this office was removed." else "Call ended because you switched offices."
    private suspend fun readPage(before: Long? = null): ServerMsg.ThreadSnapshot = coroutineScope {
        if (!sameOffice()) error("Switched offices.")
        val request = "voice-${Uuid.random()}"
        val reply = async(start = CoroutineStart.UNDISPATCHED) { withTimeout(10_000) { connection.threads.filterIsInstance<ServerMsg.ThreadSnapshot>().first { it.workerId == ORCHESTRATOR_ID && it.request == request } } }
        if (!sameOffice() || !connection.send(ClientMsg.threadRead(ORCHESTRATOR_ID, request, before = before))) { reply.cancel(); error("Disconnected from the office.") }
        val page = reply.await()
        if (!sameOffice()) error("Switched offices.")
        page.error?.let { error(it) }
        page
    }
    private val host = object : VoiceRelayHost {
        // Typed text keeps the office's guard against typing into an open dialog, with no voice source context.
        override suspend fun prompt(text: String, typed: Boolean): String? {
            if (!sameOffice()) return "Switched offices."
            val id = Uuid.random().toString()
            return refusal(connection.actionConfirmed(id, ClientMsg.orchestratorPrompt(text, voice = true, typed = typed, requestId = id)))
        }
        override suspend fun interrupt(): String? {
            if (!sameOffice()) return "Switched offices."
            val id = Uuid.random().toString()
            return refusal(connection.actionConfirmed(id, ClientMsg.orchestratorInterrupt(id)))
        }
        override suspend fun readThread(after: Long?): List<ThreadEntry> {
            val live = call
            var page = readPage()
            if (after == null) return page.entries
            val pages = mutableListOf(page.entries)
            val session = page.sessionId
            while (live === call && page.hasMore && page.entries.isNotEmpty() && page.entries.first().seq - 1 > after) {
                val before = page.entries.first().seq
                page = readPage(before)
                if (page.sessionId != session || (page.entries.lastOrNull()?.seq ?: Long.MAX_VALUE) >= before) error("The Orchestrator’s conversation changed.")
                pages += page.entries
            }
            return pages.asReversed().flatten()
        }
        override fun mission() = if (sameOffice()) connection.data.value.mission else null
        override fun respond(responses: List<VoiceToolResponse>) { call?.respond(responses) }
        override fun update(text: String) { call?.sendText(text) }
        override fun ownerInputAt() = ownerAt
        override fun handedAt() = call?.handedAt
        override fun now() = nowMs()
        override fun event(e: VoiceRelayEvent) {
            transcript { it.relay(e) }
            when (e) {
                is VoiceRelayEvent.Working -> update { it.copy(workingSince = nowMs()) }
                is VoiceRelayEvent.Replied -> { relayDue = VoiceReading.Reply to nowMs(); announce("${if (e.update) "Update" else "Reply"} from the Orchestrator: ${VoiceTranscript.plain(e.text).take(280)}") }
                is VoiceRelayEvent.Refused -> announce(e.text)
                VoiceRelayEvent.Asking -> relayDue = VoiceReading.Question to nowMs()
                VoiceRelayEvent.Stopped -> announce("Stopped the Orchestrator’s turn.")
                is VoiceRelayEvent.Sent -> {}
            }
        }
    }
    private fun refusal(r: ServerMsg.ActionResult?): String? = when {
        r == null -> "The office didn’t confirm it. Check the Orchestrator before asking again."
        r.ok -> null
        else -> r.error ?: "The office refused it."
    }
    fun toggle() = if (call != null) end() else start()
    /** Starts a call. It connects first and only then asks for the microphone, so a call that can't start never prompts for it. */
    fun start() {
        val platform = platform ?: return
        if (call != null) return expand(true)
        val startedOffice = connection.link.value.officeId ?: connection.data.value.officeId
        if (!connection.connected || startedOffice == null) { _notices.tryEmit(VoiceNotice("Connect to the office first.", true)); return }
        val o = connection.data.value.mission?.orchestrator
        if (o != null && !o.settings.on) { _notices.tryEmit(VoiceNotice("The Orchestrator is off. Turn it on in Settings → Orchestrator to call it.", true)); return }
        heardAt = Long.MIN_VALUE / 2; voiceAt = Long.MIN_VALUE / 2; loudFrom = 0
        ownerAt = 0
        relayDue = null
        micDecided = false
        callId = "call-${Uuid.random()}"
        meter = LiveUsageMeter()
        prices = null
        officeId = startedOffice
        _state.value = VoiceCallState(active = true)
        connection.hold(HOLD)
        speaker = platform.openSpeaker()
        val live = LiveCall(scope, { handle -> connection.liveSession(handle, startedOffice).getOrThrow().also { prices = it.prices; updateCost() } }, platform.sockets, object : LiveEvents {
            override fun ready(resumed: Boolean) {
                if (!sameOffice()) return stop(officeEndedReason())
                relay?.reconnected()
                update { it.copy(link = VoiceLink.Live, startedAt = if (resumed) it.startedAt else nowMs()) }
                if (resumed) return note("Reconnected. The conversation carries on.")
                tellOffice(true)
                speaker?.chime()
                announce("Call connected. Say what you want done.")
                relay?.started()
                update { it.copy(askMic = true) }
            }
            override fun audio(pcm: ByteArray) { speaker?.play(pcm) }
            override fun heard(text: String) { heardAt = nowMs(); ownerAt = heardAt; transcript { it.stream(VoiceWho.You, text) } }
            // While Gemini reads out a reply or question the dock shows, its words would only repeat it: the whole turn
            // that starts once the transport hands it over.
            override fun said(text: String) {
                val due = relayDue
                if (due != null && (call?.handedAt ?: 0L) >= due.second) { relayDue = null; update { it.copy(relaying = due.first) } }
                if (_state.value.relaying == null) transcript { it.stream(VoiceWho.Gemini, text) }
            }
            override fun turnEnded(interrupted: Boolean) {
                meter.turnEnded()
                reportUsage()
                update { it.copy(relaying = null, transcript = it.transcript.closeTurn()) }
            }
            override fun interrupted() {
                speaker?.interrupt()
                // A barge-in before Gemini read a word sends the reply again: only that re-send is its reading.
                val due = relayDue
                if (due != null && _state.value.relaying == null) relayDue = due.first to nowMs() + 1
            }
            override fun toolCall(calls: List<VoiceToolCall>) { relay?.toolCall(calls) }
            override fun toolCancelled(ids: List<String>) { relay?.cancelled(ids) }
            override fun usage(usage: LiveUsageMetadata) { meter.usage(usage); updateCost() }
            // The mic's own voice detection: Gemini's transcript of the owner arrives only once they finish.
            override fun talking() = !_state.value.muted && nowMs() - voiceAt < TALKING_MS
            override fun reconnecting() { update { it.copy(link = VoiceLink.Reconnecting) }; announce("Reconnecting the call…") }
            override fun ended(error: String?) = stop(error ?: "The call ended.", failed = true)
        })
        call = live
        relay = VoiceRelay(host, scope)
        val job = SupervisorJob()
        jobs = job
        val calling = CoroutineScope(scope.coroutineContext + job)
        platform.begin()
        calling.launch {
            combine(connection.link.map { it.officeId }, connection.data.map { it.officeId }) { linkOffice, dataOffice -> linkOffice to dataOffice }
                .distinctUntilChanged()
                .collect { (linkOffice, dataOffice) ->
                    if (linkOffice != startedOffice || dataOffice != startedOffice) stop(officeEndedReason(linkOffice, dataOffice))
                }
        }
        calling.launch { connection.data.map { it.mission }.distinctUntilChanged().collect { if (sameOffice()) relay?.missionChanged() } }
        // A dropped connection clears the server's call flag: tell the office again once it is back.
        calling.launch { connection.link.map { it.phase == Phase.Connected && it.officeId == startedOffice }.distinctUntilChanged().collect { if (it && _state.value.startedAt != 0L && sameOffice()) { tellOffice(true); reportUsage() } } }
        calling.launch {
            try { live.start() } catch (e: CancellationException) { throw e } catch (e: Exception) {
                if (call !== live) return@launch
                if (!sameOffice()) return@launch stop(officeEndedReason())
                val noKey = e is LiveCallError && e.noKey
                stop(if (noKey) "Calls need a Gemini API key. Add one in the office under Settings → Connections → Gemini API." else e.message ?: "The call couldn’t start.", failed = true)
            }
        }
    }
    /** The owner answered the microphone prompt (or already had): open it, or go on listen-and-type. */
    fun micAnswered(granted: Boolean) {
        val platform = platform ?: return
        if (call == null || micDecided) return
        micDecided = true
        update { it.copy(askMic = false) }
        val opened = if (granted) platform.openMic { pcm, level -> heard(level); call?.sendAudio(pcm) } else MicOpen.Refused(MicProblem.Denied)
        when (opened) {
            is MicOpen.Open -> { mic = opened.mic; platform.recording() }
            is MicOpen.Refused -> {
                update { it.copy(mic = false) }
                note("${opened.problem.words} You can still listen and type below.", warn = true)
                // Gemini closes a call that hears nothing for a while: send 100 ms of silence every 30 seconds.
                jobs?.let { CoroutineScope(scope.coroutineContext + it) }?.launch { while (true) { delay(30_000); call?.sendAudio(ByteArray(GeminiLive.MIC_RATE / 10 * 2)) } }
            }
        }
    }
    /** The mic's level for one frame (audio thread): sustained speech is the owner talking, before Gemini transcribes it. */
    private fun heard(level: Float) {
        val now = nowMs()
        if (level <= VoicePhase.VOICE_LEVEL) { loudFrom = 0; return }
        if (loudFrom == 0L) loudFrom = now
        if (now - loudFrom < VoicePhase.VOICE_ONSET_MS) return
        voiceAt = now
    }
    /** Tells the office a call is live, so the Orchestrator asks its questions in its replies and counts them as read. */
    private fun tellOffice(on: Boolean) { if (sameOffice()) connection.send(ClientMsg.orchestratorVoice(on)) }
    /** Hangs up. The Orchestrator keeps working on anything it was asked. */
    fun end() = stop(null)
    private fun stop(why: String?, failed: Boolean = false) {
        if (call == null) return
        val wasLive = _state.value.startedAt != 0L
        val duration = if (wasLive) VoicePhase.clock(nowMs() - _state.value.startedAt) else null
        if (wasLive) {
            // The latest report also stands for a turn cut short by hanging up.
            meter.turnEnded()
            reportFinal()
            updateCost()
        }
        val cost = if (wasLive) voiceCost(prices, meter.tokens)?.let(::formatCost) else null
        val told = if (wasLive) " · $duration${cost?.let { " · $it" } ?: ""}" else ""
        if (wasLive && connection.connected) tellOffice(false)
        jobs?.cancel()
        relay?.close(); call?.close(); mic?.close(); speaker?.close()
        call = null; mic = null; speaker = null; relay = null; jobs = null; officeId = null; callId = ""; prices = null
        platform?.end()
        connection.release(HOLD)
        _state.value = VoiceCallState()
        when {
            why != null -> _notices.tryEmit(VoiceNotice("$why$told", failed))
            wasLive -> _notices.tryEmit(VoiceNotice("Call ended$told. The Orchestrator keeps working on anything you asked.", false))
        }
    }
    private companion object {
        const val HOLD = "voice"
        /** Final reports kept for offices the phone can't reach. */
        const val MAX_UNSENT = 20
        /** How long after the mic last heard the owner they still count as talking. */
        const val TALKING_MS = 1_200L
    }
}
