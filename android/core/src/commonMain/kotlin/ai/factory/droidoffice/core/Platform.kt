package ai.factory.droidoffice.core
internal class UriParts(val scheme: String?, val host: String?, val port: Int, val rawPath: String?, val rawQuery: String?)
internal expect fun parseUri(text: String): UriParts?
internal expect fun ipv6Bytes(host: String): ByteArray?
internal expect fun formatDecimals(value: Double, decimals: Int): String
internal expect fun lowercaseCodePoint(codePoint: Int): Int
internal expect fun isUppercaseCodePoint(codePoint: Int): Boolean
internal expect fun collate(a: String, b: String): Int
internal expect fun localDateTime(epochMillis: Long): String
