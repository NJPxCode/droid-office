package ai.factory.droidoffice.session

import ai.factory.droidoffice.core.*
import ai.factory.droidoffice.net.*
import kotlin.io.encoding.Base64
import kotlin.time.Clock
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.*

data class NarrationAudio(val format: VoiceAudioFormat, val sampleRate: Int, val bytes: ByteArray)
data class NarrationPosition(val elapsedMs: Double, val completed: Boolean = false)

/** A sentence at a time. Control and playback callbacks run on the call's dispatcher. */
interface VoiceSpeaker {
    val position: NarrationPosition?
    suspend fun play(audio: NarrationAudio, onAudible: () -> Unit): Boolean
    fun stop()
}

data class VoiceCallState(
    val active: Boolean = false,
    val startedAt: Long? = null,
    val phase: VoiceWorkPhase = VoiceWorkPhase.Idle,
    val work: VoiceWork? = null,
    val workingSince: Long? = null,
    val caption: String? = null,
    val history: List<VoiceHistoryMessage> = emptyList(),
    val expanded: Boolean = true,
    val nudge: Int = 0,
    val error: String? = null,
)

data class VoiceNotice(val text: String, val warn: Boolean)

private fun nowMs() = Clock.System.now().toEpochMilliseconds()

/** One call per app. Android stops local playback offscreen but leaves narration on so missed messages can be replayed. */
class VoiceCall(private val scope: CoroutineScope, private val connection: OfficeConnection, private val speaker: VoiceSpeaker?) {
    private sealed interface Inbound {
        data object Open : Inbound
        data class Msg(val frame: VoiceDown) : Inbound
        data object Dropped : Inbound
    }
    private enum class PlaybackResetReason { Interrupt, Control }

    private class PendingSentence(val sentence: VoiceDown.Sentence) {
        val chunks = mutableListOf<ByteArray>()
        var size = 0
        var format: VoiceAudioFormat? = null
        var sampleRate = 0
        var audio: NarrationAudio? = null

        fun append(frame: VoiceDown.Audio): Boolean {
            if (audio != null || frame.chunkIndex != chunks.size || frame.sampleRate <= 0) return false
            if (format == null) { format = frame.format; sampleRate = frame.sampleRate }
            if (format != frame.format || sampleRate != frame.sampleRate) return false
            val bytes = runCatching { Base64.decode(frame.data) }.getOrNull() ?: return false
            if (bytes.size > MAX_SENTENCE_BYTES - size) return false
            chunks += bytes
            size += bytes.size
            if (frame.finalChunk) {
                if (size == 0) return false
                val joined = ByteArray(size)
                var offset = 0
                for (chunk in chunks) { chunk.copyInto(joined, offset); offset += chunk.size }
                chunks.clear()
                audio = NarrationAudio(frame.format, frame.sampleRate, joined)
            }
            return true
        }
    }

    private val _state = MutableStateFlow(VoiceCallState())
    val state: StateFlow<VoiceCallState> = _state.asStateFlow()
    private val _notices = MutableSharedFlow<VoiceNotice>(extraBufferCapacity = 4)
    val notices: SharedFlow<VoiceNotice> = _notices.asSharedFlow()
    val supported: Boolean get() = speaker != null

    private var foreground = false
    private var socket: OfficeSocket? = null
    private var jobs: Job? = null
    private var officeId: String? = null
    private var generationId: String? = null
    private var awaitingReset: PlaybackResetReason? = null
    private var resetTimeout: Job? = null
    private var turnId: String? = null
    private var messageId: String? = null
    private val missed = mutableSetOf<String>()
    private val seen = mutableSetOf<VoiceSentenceKey>()
    private val pending = linkedMapOf<VoiceSentenceKey, PendingSentence>()
    private var current: VoiceDown.Sentence? = null
    private var playback: Job? = null

    init {
        connection.beforeLeave { from, to -> if (socket != null && officeId == from) finish(officeEndedReason(to, to)) }
    }

    private fun sameOffice(): Boolean {
        val id = officeId ?: return false
        return connection.link.value.officeId == id && connection.data.value.officeId == id
    }

    private fun update(f: (VoiceCallState) -> VoiceCallState) = _state.update(f)
    private fun write(frame: VoiceUp): Boolean = socket?.send(VoiceWire.encode(frame)) == true

    fun expand(on: Boolean) = update { it.copy(expanded = on) }
    fun toggle() = if (socket != null) end() else start()

    fun start() {
        if (!supported || !foreground) return
        if (socket != null) return expand(true)
        val startedOffice = connection.link.value.officeId
        if (!connection.connected || startedOffice == null) {
            _notices.tryEmit(VoiceNotice("Connect to the office first.", true))
            return
        }
        val inbox = Channel<Inbound>(Channel.UNLIMITED)
        val ws = connection.voiceSocket(startedOffice, object : OfficeSocketListener {
            override fun opened() { inbox.trySend(Inbound.Open) }
            override fun text(text: String) { VoiceWire.parse(text)?.let { inbox.trySend(Inbound.Msg(it)) } }
            override fun closed(code: Int, reason: String) { inbox.trySend(Inbound.Dropped) }
            override fun failed(code: Int?) { inbox.trySend(Inbound.Dropped) }
        })
        if (ws == null) {
            _notices.tryEmit(VoiceNotice("Connect to the office first.", true))
            return
        }
        officeId = startedOffice
        socket = ws
        _state.value = VoiceCallState(active = true)
        connection.hold(HOLD)
        val job = SupervisorJob(scope.coroutineContext[Job])
        jobs = job
        job.invokeOnCompletion { inbox.cancel() }
        val calling = CoroutineScope(scope.coroutineContext + job)
        calling.launch {
            for (event in inbox) {
                if (socket !== ws) break
                when (event) {
                    Inbound.Open -> if (!write(VoiceUp.Start)) finish("Couldn’t start the call.", failed = true)
                    Inbound.Dropped -> finish(
                        if (state.value.startedAt == null) "Couldn’t reach the office to start the call." else "The call dropped.",
                        failed = true,
                    )
                    is Inbound.Msg -> handle(event.frame)
                }
            }
        }
        calling.launch {
            withTimeoutOrNull(10_000) { state.first { it.startedAt != null }; true }
                ?: finish("The office didn’t start the call.", failed = true)
        }
        calling.launch {
            combine(connection.link.map { it.officeId }, connection.data.map { it.officeId }) { link, data -> link to data }
                .distinctUntilChanged()
                .collect { (link, data) -> if (link != startedOffice || data != startedOffice) finish(officeEndedReason(link, data)) }
        }
    }

    fun send(text: String): Boolean {
        val prompt = text.trim()
        if (!foreground || prompt.isEmpty() || state.value.startedAt == null || state.value.caption != null) return false
        if (!sameOffice()) { finish(officeEndedReason()); return false }
        if (connection.data.value.mission?.orchestrator?.agent?.worker?.state == WorkerStatus.NeedsInput) {
            update { it.copy(nudge = it.nudge + 1) }
            return false
        }
        // The office cancels a silent working turn before it submits this prompt.
        return write(VoiceUp.Type(prompt)).also { if (it) update { s -> s.copy(error = null) } }
    }

    fun interrupt() {
        val generation = generationId ?: return
        val sent = write(VoiceUp.Interrupt(generation, turnId, progress(completed = false)))
        discardQueuedMessages()
        cutAndWait(sent, PlaybackResetReason.Interrupt)
    }

    fun stopSpeaking() {
        val generation = generationId ?: return
        reportPartial()
        cutAndWait(write(VoiceUp.StopSpeaking(generation)))
    }

    fun replay(messageId: String? = null) {
        if (!foreground || state.value.startedAt == null) return
        reportPartial()
        val sent = write(VoiceUp.Replay(messageId))
        cutAndWait(sent)
        if (sent) update { it.copy(error = null) }
    }

    fun requestHistory() {
        if (state.value.startedAt != null) write(VoiceUp.History)
    }

    fun setForeground(on: Boolean) {
        if (foreground == on) return
        foreground = on
        if (on) {
            requestHistory()
        } else {
            reportPartial()
            discardQueuedMessages()
            clearPlayback()
        }
    }

    private fun discardQueuedMessages() {
        messageId?.let(missed::add)
        current?.let { missed += it.messageId }
        pending.keys.forEach { missed += it.messageId }
    }

    private fun reportPartial() {
        progress(completed = false)?.let { write(VoiceUp.Progress(it)) }
    }

    private fun progress(completed: Boolean): VoicePlaybackProgress? {
        val sentence = current ?: return null
        val position = speaker?.position
        if (!completed && (position == null || position.elapsedMs <= 0)) return null
        val finished = completed || position?.completed == true
        val words = sentence.words?.takeWhile { finished || it.endMs <= (position?.elapsedMs ?: 0.0) }?.size
        return VoicePlaybackProgress(sentence.key, finished, words)
    }

    private fun cutAndWait(sent: Boolean, reason: PlaybackResetReason = PlaybackResetReason.Control) {
        if (sent) {
            clearResetWait()
            awaitingReset = reason
            val job = jobs
            if (job != null) resetTimeout = CoroutineScope(scope.coroutineContext + job).launch {
                delay(1000)
                awaitingReset = null
                resetTimeout = null
            }
        }
        clearPlayback()
    }

    private fun clearResetWait() {
        resetTimeout?.cancel()
        resetTimeout = null
        awaitingReset = null
    }

    private fun clearPlayback() {
        playback?.cancel()
        playback = null
        current = null
        pending.clear()
        speaker?.stop()
        if (state.value.caption != null) update { it.copy(caption = null) }
    }

    private fun reset(generation: String) {
        clearPlayback()
        generationId = generation
        clearResetWait()
        messageId = null
        missed.clear()
        seen.clear()
    }

    private fun accept(key: VoiceSentenceKey): Boolean =
        key.generationId == generationId && awaitingReset == null && foreground && key.messageId !in missed

    private fun handle(frame: VoiceDown) {
        when (frame) {
            is VoiceDown.Started -> {
                reset(frame.generationId)
                update { it.copy(startedAt = frame.startedAt) }
                requestHistory()
            }
            is VoiceDown.State -> {
                val newTurn = turnId != frame.turnId
                // An accepted interrupt resets playback before advancing the turn; a stale one has no acknowledgment.
                if (newTurn && awaitingReset == PlaybackResetReason.Interrupt) clearResetWait()
                turnId = frame.turnId
                update {
                    it.copy(
                        phase = frame.phase, work = frame.work,
                        workingSince = if (frame.work?.timed == true) it.workingSince?.takeUnless { newTurn } ?: nowMs() else null,
                    )
                }
            }
            is VoiceDown.PlaybackReset -> reset(frame.generationId)
            is VoiceDown.Message -> if (frame.generationId == generationId && awaitingReset == null) {
                messageId = frame.messageId
                if (!foreground) missed += frame.messageId
            }
            is VoiceDown.Sentence -> {
                if (!foreground && frame.generationId == generationId) missed += frame.messageId
                if (accept(frame.key) && seen.add(frame.key)) pending[frame.key] = PendingSentence(frame)
            }
            is VoiceDown.Audio -> {
                if (!foreground && frame.generationId == generationId) missed += frame.messageId
                if (!accept(frame.key)) return
                val sentence = pending[frame.key] ?: return
                if (sentence.audio != null) return
                if (!sentence.append(frame)) {
                    pending.remove(frame.key)
                    update { it.copy(error = "Couldn’t play a narration sentence.") }
                }
                playNext()
            }
            is VoiceDown.History -> update {
                val history = if (frame.append) {
                    (it.history + frame.messages).associateBy { message -> message.messageId }.values.toList()
                } else frame.messages
                it.copy(history = history)
            }
            is VoiceDown.Error -> {
                clearResetWait()
                update { it.copy(error = frame.text) }
            }
            is VoiceDown.Ended -> finish(frame.text, frame.failed, remote = true)
        }
    }

    private fun playNext() {
        val output = speaker ?: return
        val scopeJob = jobs ?: return
        if (current != null || !foreground || awaitingReset != null) return
        val next = pending.values.firstOrNull() ?: return
        val audio = next.audio ?: return
        val sentence = next.sentence
        pending.remove(sentence.key)
        current = sentence
        // Assign the job before a platform implementation has a chance to complete playback synchronously.
        playback = CoroutineScope(scope.coroutineContext + scopeJob).launch(start = CoroutineStart.LAZY) {
            val played = output.play(audio) { if (current === sentence) update { it.copy(caption = sentence.text) } }
            if (current !== sentence) return@launch
            if (played) progress(completed = true)?.let { write(VoiceUp.Progress(it)) }
            else update { it.copy(error = "Couldn’t play a narration sentence.") }
            current = null
            playback = null
            update { it.copy(caption = null) }
            playNext()
        }
        playback?.start()
    }

    private fun officeEndedReason(
        link: String? = connection.link.value.officeId,
        data: String? = connection.data.value.officeId,
    ): String = if (link == null || data == null) "Call ended because this office was removed." else "Call ended because you switched offices."

    fun end() = finish(null)

    private fun finish(reason: String?, failed: Boolean = false, remote: Boolean = false) {
        val ws = socket ?: return
        val started = state.value.startedAt
        if (!remote) write(VoiceUp.End)
        socket = null
        ws.close()
        jobs?.cancel()
        jobs = null
        clearPlayback()
        officeId = null
        generationId = null
        turnId = null
        messageId = null
        clearResetWait()
        missed.clear()
        seen.clear()
        connection.release(HOLD)
        _state.value = VoiceCallState()
        val notice = reason ?: started?.let { "Call ended · ${voiceClock(nowMs() - it)}" }
        if (notice != null) _notices.tryEmit(VoiceNotice(notice, failed))
    }

    private companion object {
        const val HOLD = "voice"
        const val MAX_SENTENCE_BYTES = 16 * 1024 * 1024
    }
}

internal fun voiceClock(ms: Long): String {
    val seconds = maxOf(0L, ms / 1000)
    return "${seconds / 60}:${(seconds % 60).toString().padStart(2, '0')}"
}
