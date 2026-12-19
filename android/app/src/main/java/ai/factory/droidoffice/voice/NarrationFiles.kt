package ai.factory.droidoffice.voice

internal enum class PcmSample(val bytes: Int) { Int8(1), Int16(2), Int24(3), Int32(4), Float32(4) }

internal data class WavePcm(val bytes: ByteArray, val sampleRate: Int, val channels: Int, val sample: PcmSample)

internal fun readWavePcm(file: ByteArray): WavePcm {
    require(file.size >= 12 && file.tag(0, "RIFF") && file.tag(8, "WAVE"))
    val end = file.little32(4) + 8
    require(end in 12..file.size.toLong())
    var rate = 0
    var channels = 0
    var sample: PcmSample? = null
    var dataStart = 0
    var dataEnd = 0
    var offset = 12
    while (offset + 8 <= end) {
        val size = file.little32(offset + 4)
        val start = offset + 8
        val next = start + size
        require(next <= end)
        if (file.tag(offset, "fmt ")) {
            require(size >= 16)
            channels = file.little16(start + 2)
            rate = file.little32(start + 4).toInt()
            val bits = file.little16(start + 14)
            val format = file.little16(start).let { code ->
                if (code == 0xfffe) {
                    require(size >= 40 && file.little16(start + 16) >= 22)
                    file.little16(start + 24)
                } else code
            }
            sample = when (format) {
                1 -> PcmSample.entries.firstOrNull { it != PcmSample.Float32 && it.bytes * 8 == bits }
                3 -> PcmSample.Float32.takeIf { bits == 32 }
                else -> null
            }
            require(sample != null && rate > 0 && channels in 1..2 && file.little16(start + 12) == channels * sample.bytes)
        } else if (file.tag(offset, "data") && dataStart == 0) {
            dataStart = start
            dataEnd = next.toInt()
        }
        offset = (next + (size and 1)).toInt()
    }
    require(sample != null && dataEnd > dataStart && (dataEnd - dataStart) % (sample.bytes * channels) == 0)
    return WavePcm(file.copyOfRange(dataStart, dataEnd), rate, channels, sample)
}

internal data class Mp3Frame(val offset: Int, val size: Int, val sampleRate: Int, val channels: Int, val samples: Int)

private val mpeg1Layer3Rates = intArrayOf(0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0)
private val mpeg2Layer3Rates = intArrayOf(0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0)
private val mpegSampleRates = intArrayOf(44_100, 48_000, 32_000)

internal fun mp3Frames(file: ByteArray): Sequence<Mp3Frame> = sequence {
    var offset = 0
    while (offset + 10 <= file.size && file.tag(offset, "ID3")) {
        val size = (offset + 6..offset + 9).fold(0) { n, i ->
            val byte = file.u8(i)
            require(byte < 128)
            (n shl 7) + byte
        }
        val hasFooter = file.u8(offset + 3) == 4 && file.u8(offset + 5) and 16 != 0
        offset += 10 + size + if (hasFooter) 10 else 0
    }
    require(offset <= file.size)
    var first: Mp3Frame? = null
    while (offset <= file.size - 4) {
        if (file.tag(offset, "TAG") || file.tag(offset, "APETAGEX")) break
        val flags = file.u8(offset + 1)
        require(file.u8(offset) == 255 && flags and 0xe0 == 0xe0 && flags and 6 == 2)
        val version = flags shr 3 and 3
        val index = file.u8(offset + 2)
        val rateIndex = index shr 2 and 3
        require(version != 1 && rateIndex < mpegSampleRates.size)
        val mpeg1 = version == 3
        val bitrate = (if (mpeg1) mpeg1Layer3Rates else mpeg2Layer3Rates)[index shr 4]
        require(bitrate > 0)
        val rate = mpegSampleRates[rateIndex] / when (version) { 0 -> 4; 2 -> 2; else -> 1 }
        val channels = if (file.u8(offset + 3) shr 6 == 3) 1 else 2
        val size = (if (mpeg1) 144_000 else 72_000) * bitrate / rate + (index shr 1 and 1)
        require(size in 4..file.size - offset)
        val frame = Mp3Frame(offset, size, rate, channels, if (mpeg1) 1152 else 576)
        val original = first
        if (original == null) first = frame
        else require(original.sampleRate == rate && original.channels == channels)
        yield(frame)
        offset += size
    }
}

private fun ByteArray.u8(offset: Int) = this[offset].toInt() and 255
private fun ByteArray.little16(offset: Int) = u8(offset) or (u8(offset + 1) shl 8)
private fun ByteArray.little32(offset: Int) = little16(offset).toLong() or (little16(offset + 2).toLong() shl 16)
private fun ByteArray.tag(offset: Int, tag: String) =
    offset <= size - tag.length && tag.indices.all { this[offset + it].toInt() == tag[it].code }
