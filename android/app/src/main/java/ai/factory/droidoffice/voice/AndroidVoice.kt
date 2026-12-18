package ai.factory.droidoffice.voice
import ai.factory.droidoffice.core.*
import ai.factory.droidoffice.session.*
import android.Manifest
import android.app.Application
import android.content.pm.PackageManager
import android.media.*
import android.media.audiofx.*
import android.os.Process
import androidx.core.content.ContextCompat
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlin.concurrent.thread
import kotlin.math.PI
import kotlin.math.sin
import kotlin.math.sqrt
/** RMS of little-endian PCM16, scaled as the web companion's `level()` is. */
internal fun pcmLevel(pcm: ByteArray, from: Int = 0, to: Int = pcm.size): Float {
    var sum = 0.0
    var n = 0
    var i = from
    while (i + 1 < to) { val v = ((pcm[i].toInt() and 255) or (pcm[i + 1].toInt() shl 8)).toShort() / 32768.0; sum += v * v; n++; i += 2 }
    return if (n == 0) 0f else minOf(1f, (sqrt(sum / n) * 4).toFloat())
}
/** Calls on Android: `AudioRecord` and `AudioTrack` on the voice-call path, and a microphone service. The office hosts the call itself. */
class AndroidVoice(private val app: Application) : VoicePlatform {
    private val audio = app.getSystemService(AudioManager::class.java)
    private val speech = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build()
    private var focus: AudioFocusRequest? = null
    override fun begin() {
        runCatching { focus = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT).setAudioAttributes(speech).build().also { audio.requestAudioFocus(it) } }
        runCatching {
            audio.mode = AudioManager.MODE_IN_COMMUNICATION
            // A headset when one is connected, else the loudspeaker: the owner is looking at the screen, not holding it to an ear.
            val devices = audio.availableCommunicationDevices
            val preferred = listOf(AudioDeviceInfo.TYPE_BLE_HEADSET, AudioDeviceInfo.TYPE_BLUETOOTH_SCO, AudioDeviceInfo.TYPE_WIRED_HEADSET, AudioDeviceInfo.TYPE_USB_HEADSET, AudioDeviceInfo.TYPE_BUILTIN_SPEAKER)
            preferred.firstNotNullOfOrNull { type -> devices.firstOrNull { it.type == type } }?.let(audio::setCommunicationDevice)
        }
    }
    override fun recording() = VoiceCallService.start(app)
    override fun end() {
        VoiceCallService.stop(app)
        runCatching { audio.clearCommunicationDevice(); audio.mode = AudioManager.MODE_NORMAL }
        focus?.let { f -> runCatching { audio.abandonAudioFocusRequest(f) } }
        focus = null
    }
    override fun openSpeaker(): VoiceSpeaker = TrackSpeaker(speech)
    override fun openMic(onFrame: (pcm: ByteArray, level: Float) -> Unit): MicOpen {
        if (ContextCompat.checkSelfPermission(app, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) return MicOpen.Refused(MicProblem.Denied)
        if (!app.packageManager.hasSystemFeature(PackageManager.FEATURE_MICROPHONE)) return MicOpen.Refused(MicProblem.Missing)
        val min = AudioRecord.getMinBufferSize(VoiceWire.MIC_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
        if (min <= 0) return MicOpen.Refused(MicProblem.Failed)
        val record = try {
            AudioRecord.Builder().setAudioSource(MediaRecorder.AudioSource.VOICE_COMMUNICATION)
                .setAudioFormat(AudioFormat.Builder().setSampleRate(VoiceWire.MIC_RATE).setChannelMask(AudioFormat.CHANNEL_IN_MONO).setEncoding(AudioFormat.ENCODING_PCM_16BIT).build())
                .setBufferSizeInBytes(maxOf(min, VoiceWire.MIC_FRAME_BYTES * 4)).build()
        } catch (_: Exception) { return MicOpen.Refused(MicProblem.Failed) }
        if (record.state != AudioRecord.STATE_INITIALIZED) { record.release(); return MicOpen.Refused(MicProblem.Failed) }
        return MicOpen.Open(RecordMic(record, onFrame))
    }
}
private class RecordMic(private val record: AudioRecord, onFrame: (pcm: ByteArray, level: Float) -> Unit) : VoiceMic {
    @Volatile override var muted = false
    @Volatile override var level = 0f
        private set
    @Volatile private var running = true
    // The voice-call source usually cancels echo already; these make sure Gemini doesn't hear itself.
    private val effects = listOfNotNull(
        if (AcousticEchoCanceler.isAvailable()) AcousticEchoCanceler.create(record.audioSessionId) else null,
        if (NoiseSuppressor.isAvailable()) NoiseSuppressor.create(record.audioSessionId) else null,
    ).onEach { runCatching { it.enabled = true } }
    init {
        thread(name = "voice-mic") {
            Process.setThreadPriority(Process.THREAD_PRIORITY_URGENT_AUDIO)
            try {
                record.startRecording()
                val frame = ByteArray(VoiceWire.MIC_FRAME_BYTES)
                while (running) {
                    var n = 0
                    while (n < frame.size && running) { val r = record.read(frame, n, frame.size - n); if (r < 0) { running = false; break }; n += r }
                    if (!running) break
                    val now = pcmLevel(frame)
                    level = level * 0.6f + now * 0.4f
                    // Muted keeps sending silence: Gemini closes a call that hears nothing for two minutes.
                    if (muted) frame.fill(0)
                    onFrame(frame.copyOf(), now)
                }
            } catch (_: Exception) {
            } finally {
                runCatching { record.stop() }
                effects.forEach { runCatching { it.release() } }
                record.release()
            }
        }
    }
    override fun close() { running = false; runCatching { record.stop() } }
}
private class TrackSpeaker(attributes: AudioAttributes) : VoiceSpeaker {
    /** A [cue] is the app's own sound, such as the connect chime: it plays but isn't Gemini speaking. */
    private class Chunk(val pcm: ByteArray, val epoch: Int, val cue: Boolean = false)
    private val track: AudioTrack = AudioTrack.Builder().setAudioAttributes(attributes)
        .setAudioFormat(AudioFormat.Builder().setSampleRate(VoiceWire.SPEAKER_RATE).setChannelMask(AudioFormat.CHANNEL_OUT_MONO).setEncoding(AudioFormat.ENCODING_PCM_16BIT).build())
        .setTransferMode(AudioTrack.MODE_STREAM)
        .setBufferSizeInBytes(maxOf(AudioTrack.getMinBufferSize(VoiceWire.SPEAKER_RATE, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT), VoiceWire.SPEAKER_RATE / 5 * 2)).build()
    private val queue = LinkedBlockingQueue<Chunk>()
    private val epoch = AtomicInteger()
    /** Frames handed to the track, in its playback head's count. */
    @Volatile private var written = 0L
    /** Where the last of Gemini's speech handed to the track ends. */
    @Volatile private var spoken = 0L
    /** Where each written slice ends and how loud it is, to light the orb as it plays. */
    private val marks = ArrayDeque<Pair<Long, Float>>()
    @Volatile private var running = true
    private val writer = thread(name = "voice-speaker") {
        Process.setThreadPriority(Process.THREAD_PRIORITY_URGENT_AUDIO)
        while (running) {
            val chunk = try { queue.poll(250, TimeUnit.MILLISECONDS) } catch (_: InterruptedException) { null } ?: continue
            var at = 0
            // 20 ms slices, so a barge-in drops what's left of a long reply right away.
            while (at < chunk.pcm.size && running && chunk.epoch == epoch.get()) {
                val end = minOf(chunk.pcm.size, at + SLICE)
                val wrote = track.write(chunk.pcm, at, end - at, AudioTrack.WRITE_BLOCKING)
                if (wrote <= 0) break
                if (chunk.epoch == epoch.get()) synchronized(marks) {
                    written += wrote / 2
                    if (!chunk.cue) spoken = written
                    marks.addLast(written to if (chunk.cue) 0f else pcmLevel(chunk.pcm, at, at + wrote)); while (marks.size > 64) marks.removeFirst()
                }
                at += wrote
            }
        }
    }
    init { track.play() }
    private val head: Long get() = track.playbackHeadPosition.toLong() and 0xFFFFFFFFL
    override fun play(pcm: ByteArray) { if (pcm.isNotEmpty() && running) queue.offer(Chunk(pcm, epoch.get())) }
    override fun chime() { if (running) queue.offer(Chunk(CHIME, epoch.get(), cue = true)) }
    override val speaking: Boolean get() = running && (queue.any { !it.cue } || head < spoken)
    override val level: Float get() {
        val at = head
        return synchronized(marks) { while (marks.isNotEmpty() && marks.first().first <= at) marks.removeFirst(); marks.firstOrNull()?.second ?: 0f }
    }
    override fun interrupt() {
        epoch.incrementAndGet()
        queue.clear()
        runCatching { track.pause(); track.flush() }
        synchronized(marks) { marks.clear(); written = head; spoken = written }
        runCatching { track.play() }
    }
    override fun close() {
        running = false
        interrupt()
        runCatching { track.pause() }
        writer.join(300)
        track.release()
    }
    private companion object {
        const val SLICE = VoiceWire.SPEAKER_RATE / 50 * 2
        /** The web companion's chime: 660 Hz then 880 Hz 110 ms later, each a 15 ms rise and a 220 ms fade. */
        val CHIME: ByteArray = run {
            val rate = VoiceWire.SPEAKER_RATE
            val out = FloatArray((rate * 0.36).toInt())
            for ((n, hz) in listOf(660.0, 880.0).withIndex()) {
                val from = (rate * 0.11 * n).toInt()
                for (i in 0 until (rate * 0.24).toInt()) {
                    val t = i.toDouble() / rate
                    val gain = if (t < 0.015) 0.09 * t / 0.015 else 0.09 * Math.pow(0.0001 / 0.09, minOf(1.0, (t - 0.015) / 0.205))
                    if (from + i < out.size) out[from + i] += (gain * sin(2 * PI * hz * t)).toFloat()
                }
            }
            ByteArray(out.size * 2).also { b -> out.forEachIndexed { i, v -> val s = (v.coerceIn(-1f, 1f) * 32767).toInt(); b[2 * i] = s.toByte(); b[2 * i + 1] = (s shr 8).toByte() } }
        }
    }
}
