package ai.factory.droidoffice.voice

import ai.factory.droidoffice.core.VoiceAudioFormat
import ai.factory.droidoffice.session.NarrationAudio
import ai.factory.droidoffice.session.NarrationPosition
import ai.factory.droidoffice.session.VoiceSpeaker
import android.media.*
import android.os.SystemClock
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import kotlinx.coroutines.*

class AndroidVoice : VoiceSpeaker {
    private class Playing(val track: AudioTrack, val sampleRate: Int, val totalFrames: Int) {
        val frames: Long get() = track.playbackHeadPosition.toLong() and 0xffffffffL
    }

    private val speech = AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_MEDIA)
        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
        .build()
    private var playing: Playing? = null
    override val position: NarrationPosition? get() = playing?.let {
        val frames = it.frames
        NarrationPosition(frames * 1000.0 / it.sampleRate, frames >= it.totalFrames)
    }

    override suspend fun play(audio: NarrationAudio, onAudible: () -> Unit): Boolean {
        try {
            val pcm = withContext(Dispatchers.IO) { decode(audio) }
            val format = AudioFormat.Builder().setSampleRate(pcm.sampleRate).setEncoding(pcm.encoding)
                .setChannelMask(when (pcm.channels) {
                    1 -> AudioFormat.CHANNEL_OUT_MONO
                    2 -> AudioFormat.CHANNEL_OUT_STEREO
                    else -> return false
                }).build()
            val bytesPerSample = when (pcm.encoding) {
                AudioFormat.ENCODING_PCM_8BIT -> 1
                AudioFormat.ENCODING_PCM_16BIT -> 2
                AudioFormat.ENCODING_PCM_24BIT_PACKED -> 3
                AudioFormat.ENCODING_PCM_32BIT, AudioFormat.ENCODING_PCM_FLOAT -> 4
                else -> return false
            }
            val frameBytes = pcm.channels * bytesPerSample
            if (pcm.bytes.isEmpty() || pcm.bytes.size % frameBytes != 0) return false
            val buffer = AudioTrack.getMinBufferSize(pcm.sampleRate, format.channelMask, pcm.encoding)
            if (buffer <= 0) return false
            val track = AudioTrack.Builder().setAudioAttributes(speech).setAudioFormat(format)
                .setTransferMode(AudioTrack.MODE_STREAM).setBufferSizeInBytes(buffer).build()
            val playback = Playing(track, pcm.sampleRate, pcm.bytes.size / frameBytes)
            playing = playback
            try {
                if (track.state != AudioTrack.STATE_INITIALIZED) return false
                track.setStartThresholdInFrames(1)
                track.play()
                val bytes = ByteBuffer.wrap(pcm.bytes)
                var head = 0L
                var advancedAt = SystemClock.elapsedRealtime()
                while (playing === playback) {
                    val next = playback.frames
                    if (next > head) {
                        if (head == 0L) onAudible()
                        head = next
                        advancedAt = SystemClock.elapsedRealtime()
                    }
                    if (head >= playback.totalFrames) return true
                    if (SystemClock.elapsedRealtime() - advancedAt >= STALL_MS) return false
                    if (bytes.hasRemaining() && track.write(bytes, bytes.remaining(), AudioTrack.WRITE_NON_BLOCKING) < 0) return false
                    delay(10)
                }
                return false
            } finally {
                if (playing === playback) stop()
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            return false
        }
    }

    override fun stop() {
        val track = playing?.track ?: return
        playing = null
        try {
            if (track.state == AudioTrack.STATE_INITIALIZED) {
                track.pause()
                track.flush()
            }
        } finally {
            track.release()
        }
    }

    private data class Pcm(val bytes: ByteArray, val sampleRate: Int, val channels: Int, val encoding: Int)

    // DroidSim exposes MediaCodec, but does not implement MediaExtractor.
    private suspend fun decode(audio: NarrationAudio): Pcm = when (audio.format) {
        VoiceAudioFormat.Mp3 -> decodeMp3(audio.bytes)
        VoiceAudioFormat.Wav -> readWavePcm(audio.bytes).let {
            val encoding = when (it.sample) {
                PcmSample.Int8 -> AudioFormat.ENCODING_PCM_8BIT
                PcmSample.Int16 -> AudioFormat.ENCODING_PCM_16BIT
                PcmSample.Int24 -> AudioFormat.ENCODING_PCM_24BIT_PACKED
                PcmSample.Int32 -> AudioFormat.ENCODING_PCM_32BIT
                PcmSample.Float32 -> AudioFormat.ENCODING_PCM_FLOAT
            }
            Pcm(it.bytes, it.sampleRate, it.channels, encoding)
        }
    }

    private suspend fun decodeMp3(file: ByteArray): Pcm {
        val frames = mp3Frames(file).iterator()
        var frame: Mp3Frame? = frames.next()
        val source = requireNotNull(frame)
        val mime = MediaFormat.MIMETYPE_AUDIO_MPEG
        val codec = MediaCodec.createDecoderByType(mime)
        try {
            val format = MediaFormat.createAudioFormat(mime, source.sampleRate, source.channels)
            format.setInteger(MediaFormat.KEY_PCM_ENCODING, AudioFormat.ENCODING_PCM_16BIT)
            codec.configure(format, null, null, 0)
            codec.start()
            val output = ByteArrayOutputStream()
            val info = MediaCodec.BufferInfo()
            var outputFormat = format
            var samples = 0L
            var eof = false
            var advancedAt = SystemClock.elapsedRealtime()
            while (SystemClock.elapsedRealtime() - advancedAt < STALL_MS) {
                currentCoroutineContext().ensureActive()
                if (!eof) {
                    val slot = codec.dequeueInputBuffer(5_000)
                    if (slot >= 0) {
                        val next = frame
                        val timeUs = samples * 1_000_000 / source.sampleRate
                        if (next == null) {
                            codec.queueInputBuffer(slot, 0, 0, timeUs, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
                            eof = true
                        } else {
                            checkNotNull(codec.getInputBuffer(slot)).put(file, next.offset, next.size)
                            codec.queueInputBuffer(slot, 0, next.size, timeUs, 0)
                            samples += next.samples
                            frame = if (frames.hasNext()) frames.next() else null
                        }
                        advancedAt = SystemClock.elapsedRealtime()
                    }
                }
                val slot = codec.dequeueOutputBuffer(info, 5_000)
                if (slot == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) outputFormat = codec.outputFormat
                if (slot >= 0) {
                    if (info.size > 0) {
                        val buffer = checkNotNull(codec.getOutputBuffer(slot))
                        buffer.position(info.offset)
                        output.append(buffer, info.size)
                    }
                    codec.releaseOutputBuffer(slot, false)
                    if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) return Pcm(
                        output.toByteArray(),
                        outputFormat.getInteger(MediaFormat.KEY_SAMPLE_RATE, source.sampleRate),
                        outputFormat.getInteger(MediaFormat.KEY_CHANNEL_COUNT, source.channels),
                        outputFormat.getInteger(MediaFormat.KEY_PCM_ENCODING, AudioFormat.ENCODING_PCM_16BIT),
                    )
                    advancedAt = SystemClock.elapsedRealtime()
                }
            }
            error("Audio decoder stalled")
        } finally {
            codec.release()
        }
    }

    private fun ByteArrayOutputStream.append(buffer: ByteBuffer, size: Int) {
        check(size <= MAX_PCM_BYTES - this.size())
        val bytes = ByteArray(size)
        buffer.get(bytes)
        write(bytes)
    }

    private companion object {
        const val MAX_PCM_BYTES = 32 * 1024 * 1024
        const val STALL_MS = 3_000L
    }
}
