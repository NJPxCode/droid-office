package ai.factory.droidoffice.session
import ai.factory.droidoffice.core.*
import ai.factory.droidoffice.net.*
import kotlin.concurrent.Volatile
import kotlin.time.Clock
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.*
/** The phone's side of a call: the microphone, the speaker and the audio route. Everything else runs on the office. */
interface VoicePlatform {
    /** Takes the audio route and focus. */
    fun begin()
    /** The microphone is on: keep the call running with the screen locked. */
    fun recording()
    fun end()
    fun openSpeaker(): VoiceSpeaker
    /** 16 kHz mono PCM16 in 40 ms frames with each frame's level (0 to 1, before muting), on the platform's audio thread. Muted frames are silence. */
    fun openMic(onFrame: (pcm: ByteArray, level: Float) -> Unit): MicOpen
}
/** Plays Gemini's 24 kHz PCM16 back to back and drops it all when the owner barges in. Safe from any thread. */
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
/** What the dock shows. [phase], [reading], [cost] and [work] are the office's; the rest is the phone's own. */
data class VoiceCallState(
    val active: Boolean = false, val phase: VoicePhase = VoicePhase.Connecting, val reading: VoiceReading? = null, val startedAt: Long = 0, val workingSince: Long = 0,
    val transcript: VoiceTranscript = VoiceTranscript(), val muted: Boolean = false, val mic: Boolean = true, val expanded: Boolean = true,
    /** The call is connected and wants the microphone: the screen asks for the permission, then calls [VoiceCall.micAnswered]. */
    val askMic: Boolean = false,
    /** Counts typing refused while a question waits: the dock nudges the question. */
    val nudge: Int = 0,
    /** What TalkBack reads next: replies, warnings, mute and connect, never every phase. */
    val said: VoiceSaid? = null,
    /** Estimated paid-tier cost so far, formatted by the office; null while unknown. */
    val cost: String? = null,
    val work: VoiceWork? = null,
)
data class VoiceSaid(val id: Long, val text: String)
data class VoiceNotice(val text: String, val warn: Boolean)
private fun nowMs() = Clock.System.now().toEpochMilliseconds()
/**
 * The voice call with the Orchestrator. The office hosts it (`/ws/voice`): it holds the Gemini Live session, relays
 * to the Orchestrator and meters the cost. The phone streams its microphone up, plays the speech it gets back and
 * shows what the office says. One per app; it outlives screens so the call survives navigation.
 */
class VoiceCall(private val scope: CoroutineScope, private val connection: OfficeConnection, private val platform: VoicePlatform?) {
    private sealed interface Inbound {
        data class Msg(val m: VoiceDown) : Inbound
        data object Dropped : Inbound
        /** The office refused the call socket: an office from before hosted calls answers its path 401 or 404. */
        data object Refused : Inbound
    }
    private val _state = MutableStateFlow(VoiceCallState())
    val state: StateFlow<VoiceCallState> = _state.asStateFlow()
    private val _notices = MutableSharedFlow<VoiceNotice>(extraBufferCapacity = 4)
    val notices: SharedFlow<VoiceNotice> = _notices.asSharedFlow()
    val supported: Boolean get() = platform != null
    @Volatile private var socket: OfficeSocket? = null
    @Volatile private var speaker: VoiceSpeaker? = null
    private var mic: VoiceMic? = null
    private var jobs: Job? = null
    /** The office this call started on: switching offices ends the call rather than talking to another one. */
    private var officeId: String? = null
    private var micDecided = false
    private fun sameOffice(): Boolean {
        val id = officeId ?: return false
        return connection.link.value.officeId == id && connection.data.value.officeId == id
    }
    private val waitingOnOwner: Boolean get() = sameOffice() && connection.data.value.mission?.orchestrator?.agent?.worker?.state == WorkerStatus.NeedsInput
    private fun update(f: (VoiceCallState) -> VoiceCallState) = _state.update(f)
    private fun transcript(f: (VoiceTranscript) -> VoiceTranscript) = update { it.copy(transcript = f(it.transcript)) }
    private fun announce(text: String) = update { it.copy(said = VoiceSaid((it.said?.id ?: 0) + 1, text)) }
    private fun note(text: String, warn: Boolean = false) { transcript { it.note(text, if (warn) VoiceTone.Warn else VoiceTone.Info) }; if (warn) announce(text) }
    init {
        connection.beforeLeave { from, to -> if (socket != null && officeId == from) stop(officeEndedReason(from, to)) }
    }
    /** How loud the call is right now, 0 to 1: Gemini while it speaks, otherwise the owner. */
    fun level(): Float { val s = speaker; return if (s?.speaking == true) s.level else if (_state.value.muted) 0f else mic?.level ?: 0f }
    fun expand(on: Boolean) = update { it.copy(expanded = on) }
    fun setMuted(on: Boolean) { val m = mic ?: return; m.muted = on; update { it.copy(muted = on) }; announce(if (on) "Muted" else "Unmuted") }
    /** The owner typed this: it goes to the Orchestrator as written, and its reply is read aloud as an update. */
    fun send(text: String): Boolean {
        val t = text.trim()
        val ws = socket ?: return false
        if (t.isEmpty() || _state.value.startedAt == 0L) return false
        if (!sameOffice()) { stop(officeEndedReason()); return false }
        // The Orchestrator takes nothing else until its question is answered: keep the text and point at the question.
        if (waitingOnOwner) { update { it.copy(nudge = it.nudge + 1) }; announce("Answer the question above first."); return false }
        if (!ws.send(VoiceWire.type(t))) return false
        update { it.copy(transcript = it.transcript.typed(t)) }
        return true
    }
    private fun officeEndedReason(
        linkOffice: String? = connection.link.value.officeId,
        dataOffice: String? = connection.data.value.officeId,
    ): String = if (linkOffice == null || dataOffice == null) "Call ended because this office was removed." else "Call ended because you switched offices."
    fun toggle() = if (socket != null) end() else start()
    /** Starts a call. It connects first and only then asks for the microphone, so a call that can't start never prompts for it. */
    fun start() {
        val platform = platform ?: return
        if (socket != null) return expand(true)
        val startedOffice = connection.link.value.officeId ?: connection.data.value.officeId
        if (!connection.connected || startedOffice == null) { _notices.tryEmit(VoiceNotice("Connect to the office first.", true)); return }
        val inbox = Channel<Inbound>(Channel.UNLIMITED)
        // The last socket can still deliver audio after a quick redial, even on a different office.
        val output = platform.openSpeaker()
        val ws = connection.voiceSocket(startedOffice, object : OfficeSocketListener {
            // Audio and barge-ins are handled on the socket's thread, in the order they arrive, so speech after a barge-in plays.
            override fun text(text: String) {
                val m = VoiceDown.parse(text) ?: return
                if (m is VoiceDown.Interrupted && speaker === output) output.interrupt()
                inbox.trySend(Inbound.Msg(m))
            }
            override fun bytes(bytes: ByteArray) { if (speaker === output) output.play(bytes) }
            override fun closed(code: Int, reason: String) { inbox.trySend(Inbound.Dropped) }
            override fun failed(code: Int?) { inbox.trySend(if (code == 401 || code == 404) Inbound.Refused else Inbound.Dropped) }
        })
        if (ws == null) { output.close(); _notices.tryEmit(VoiceNotice("Connect to the office first.", true)); return }
        micDecided = false
        officeId = startedOffice
        _state.value = VoiceCallState(active = true)
        connection.hold(HOLD)
        speaker = output
        socket = ws
        platform.begin()
        val job = SupervisorJob()
        jobs = job
        val calling = CoroutineScope(scope.coroutineContext + job)
        calling.launch { for (m in inbox) if (socket === ws) handle(m) }
        calling.launch {
            combine(connection.link.map { it.officeId }, connection.data.map { it.officeId }) { linkOffice, dataOffice -> linkOffice to dataOffice }
                .distinctUntilChanged()
                .collect { (linkOffice, dataOffice) -> if (linkOffice != startedOffice || dataOffice != startedOffice) stop(officeEndedReason(linkOffice, dataOffice)) }
        }
    }
    private fun handle(i: Inbound) {
        val m = when (i) {
            Inbound.Dropped -> return stop(if (_state.value.startedAt == 0L) "Couldn’t reach the office to start the call." else "The call dropped.", failed = true)
            // The phone's office connection is live, so its token is good: the office just doesn't host calls.
            Inbound.Refused -> return stop("Couldn’t start the call. Update Droid Office on the Mac to call the Orchestrator.", failed = true)
            is Inbound.Msg -> i.m
        }
        when (m) {
            is VoiceDown.Ready -> {
                if (m.resumed) return
                update { it.copy(startedAt = nowMs(), askMic = true) }
                speaker?.chime()
                announce("Call connected. Say what you want done.")
            }
            is VoiceDown.State -> update { it.copy(phase = m.phase, reading = m.reading, cost = m.cost, work = m.work) }
            is VoiceDown.Heard -> transcript { it.stream(VoiceWho.You, m.text) }
            is VoiceDown.Said -> transcript { it.stream(VoiceWho.Gemini, m.text) }
            VoiceDown.Turn -> transcript { it.closeTurn() }
            VoiceDown.Interrupted -> {}
            VoiceDown.Working -> update { it.copy(workingSince = nowMs()) }
            is VoiceDown.Note -> { transcript { it.note(m.text, m.tone) }; if (m.tone == VoiceTone.Warn) announce(m.text) }
            is VoiceDown.Reply -> {
                transcript { it.reply(m.text, m.update) }
                announce("${if (m.update) "Update" else "Reply"} from the Orchestrator: ${VoiceTranscript.plain(m.text).take(280)}")
            }
            is VoiceDown.Ended -> stop(m.text, m.failed, said = true)
        }
    }
    /** The owner answered the microphone prompt (or already had): open it, or go on listen-and-type. */
    fun micAnswered(granted: Boolean) {
        val platform = platform ?: return
        val ws = socket ?: return
        if (micDecided) return
        micDecided = true
        update { it.copy(askMic = false) }
        val opened = if (granted) platform.openMic { pcm, _ -> ws.send(pcm) } else MicOpen.Refused(MicProblem.Denied)
        when (opened) {
            is MicOpen.Open -> { mic = opened.mic; platform.recording() }
            // The office keeps a call without a microphone alive.
            is MicOpen.Refused -> { update { it.copy(mic = false) }; note("${opened.problem.words} You can still listen and type below.", warn = true) }
        }
    }
    /** Hangs up. The Orchestrator keeps working on anything it was asked. */
    fun end() = stop(null)
    /** [said] when [why] is the office's own word on how the call ended, its length and cost included. */
    private fun stop(why: String?, failed: Boolean = false, said: Boolean = false) {
        val ws = socket ?: return
        val s = _state.value
        val wasLive = s.startedAt != 0L
        val told = if (wasLive) " · ${VoicePhase.clock(nowMs() - s.startedAt)}${s.cost?.let { " · $it" }.orEmpty()}" else ""
        socket = null
        if (!said) ws.send(VoiceWire.HANGUP)
        ws.close()
        jobs?.cancel()
        mic?.close(); speaker?.close()
        mic = null; speaker = null; jobs = null; officeId = null
        platform?.end()
        connection.release(HOLD)
        _state.value = VoiceCallState()
        when {
            said -> _notices.tryEmit(VoiceNotice(why.orEmpty(), failed))
            why != null -> _notices.tryEmit(VoiceNotice("$why$told", failed))
            wasLive -> _notices.tryEmit(VoiceNotice("Call ended$told. The Orchestrator keeps working on anything you asked.", false))
        }
    }
    private companion object { const val HOLD = "voice" }
}
