package ai.factory.droidoffice.core
internal object UrlDecoder {
    fun decodeOrNull(s: String, plusIsSpace: Boolean = true): String? {
        val out = StringBuilder(s.length); var i = 0
        while (i < s.length) {
            val c = s[i]
            if (c != '%') { out.append(if (c == '+' && plusIsSpace) ' ' else c); i++; continue }
            val bytes = ByteArray((s.length - i) / 3); var n = 0
            while (i < s.length && s[i] == '%') {
                if (i + 2 >= s.length) return null
                val hi = s[i + 1].digitToIntOrNull(16) ?: return null
                val lo = s[i + 2].digitToIntOrNull(16) ?: return null
                bytes[n++] = (hi * 16 + lo).toByte(); i += 3
            }
            out.append(bytes.decodeToString(0, n))
        }
        return out.toString()
    }
}
