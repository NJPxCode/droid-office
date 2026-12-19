package ai.factory.droidoffice.voice

import java.nio.ByteBuffer
import java.nio.ByteOrder
import org.junit.Assert.*
import org.junit.Test

class NarrationFilesTest {
    @Test fun splitsMp3AfterId3IncludingPaddedAndVariableBitrateFrames() {
        val id3 = "ID3".toByteArray() + byteArrayOf(4, 0, 0, 0, 0, 0, 3, 10, 20, 30)
        val first = frame(417, 0xfb, 0x90, 0xc0)
        val second = frame(523, 0xfb, 0xa2, 0xc0)
        assertEquals(
            listOf(Mp3Frame(13, 417, 44_100, 1, 1152), Mp3Frame(430, 523, 44_100, 1, 1152)),
            mp3Frames(id3 + first + second + "TAG".toByteArray() + ByteArray(125)).toList(),
        )
    }

    @Test fun handlesMpeg2AndRejectsTruncatedMp3Frames() {
        val file = frame(192, 0xf3, 0x84, 0x00)
        assertEquals(Mp3Frame(0, 192, 24_000, 2, 576), mp3Frames(file).single())
        assertThrows(IllegalArgumentException::class.java) { mp3Frames(file.copyOf(100)).toList() }
    }

    @Test fun readsWavePcmAndIgnoresOddLengthMetadataChunks() {
        val buffer = ByteBuffer.allocate(58).order(ByteOrder.LITTLE_ENDIAN)
        buffer.tag("RIFF").putInt(50).tag("WAVE")
            .tag("JUNK").putInt(1).put(11).put(0)
            .tag("fmt ").putInt(16).putShort(1).putShort(2)
            .putInt(24_000).putInt(96_000).putShort(4).putShort(16)
            .tag("data").putInt(4).put(byteArrayOf(1, 2, 3, 4))
        val wav = readWavePcm(buffer.array())
        assertEquals(PcmSample.Int16, wav.sample)
        assertEquals(24_000, wav.sampleRate)
        assertEquals(2, wav.channels)
        assertArrayEquals(byteArrayOf(1, 2, 3, 4), wav.bytes)
        assertThrows(IllegalArgumentException::class.java) { readWavePcm(buffer.array().copyOf(57)) }
    }

    private fun frame(size: Int, versionAndLayer: Int, rate: Int, channels: Int) = ByteArray(size).also {
        byteArrayOf((-1).toByte(), versionAndLayer.toByte(), rate.toByte(), channels.toByte()).copyInto(it)
    }

    private fun ByteBuffer.tag(text: String) = put(text.toByteArray())
}
