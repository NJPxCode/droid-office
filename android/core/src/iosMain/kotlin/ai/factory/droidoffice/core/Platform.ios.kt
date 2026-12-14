package ai.factory.droidoffice.core
import kotlinx.cinterop.*
import platform.Foundation.*
import platform.posix.*
internal actual fun parseUri(text: String): UriParts? = NSURLComponents.componentsWithString(text)?.let {
    UriParts(it.scheme, it.percentEncodedHost, it.port?.intValue ?: -1, it.percentEncodedPath, it.percentEncodedQuery)
}
@OptIn(ExperimentalForeignApi::class)
internal actual fun ipv6Bytes(host: String): ByteArray? = memScoped {
    val hints = cValue<addrinfo> { ai_family = AF_INET6; ai_socktype = SOCK_STREAM; ai_flags = AI_NUMERICHOST }
    val result = alloc<CPointerVar<addrinfo>>()
    if (getaddrinfo(host, null, hints, result.ptr) != 0) return@memScoped null
    val info = result.value ?: return@memScoped null
    try {
        val bytes = info.pointed.ai_addr!!.reinterpret<sockaddr_in6>().pointed.sin6_addr.ptr.reinterpret<ByteVar>().readBytes(16)
        if ((0 until 10).all { bytes[it].toInt() == 0 } && bytes[10].toInt() == -1 && bytes[11].toInt() == -1) bytes.copyOfRange(12, 16) else bytes
    } finally { freeaddrinfo(info) }
}
private val decimalFormatters = Array(4, ::decimalFormatter)
private fun decimalFormatter(decimals: Int) = NSNumberFormatter().apply {
    locale = NSLocale(localeIdentifier = "en_US_POSIX"); numberStyle = NSNumberFormatterDecimalStyle
    usesGroupingSeparator = false; roundingMode = NSNumberFormatterRoundHalfUp
    minimumIntegerDigits = 1u; minimumFractionDigits = decimals.toULong(); maximumFractionDigits = decimals.toULong()
}
internal actual fun formatDecimals(value: Double, decimals: Int): String = (decimalFormatters.getOrNull(decimals) ?: decimalFormatter(decimals)).stringFromNumber(NSNumber(double = value)) ?: value.toString()
internal actual fun lowercaseCodePoint(codePoint: Int): Int {
    if (codePoint !in 0..0x10FFFF) return codePoint
    if (codePoint < 0x10000) return codePoint.toChar().lowercaseChar().code
    val lower = CodePoints.toString(codePoint).lowercase()
    return if (CodePoints.count(lower, 0, lower.length) == 1) CodePoints.at(lower, 0) else codePoint
}
internal actual fun isUppercaseCodePoint(codePoint: Int): Boolean {
    if (codePoint !in 0..0x10FFFF) return false
    if (codePoint < 0x10000) return codePoint.toChar().isUpperCase()
    val text = CodePoints.toString(codePoint)
    return text.lowercase() != text && text.uppercase() == text
}
private val rootLocale = NSLocale(localeIdentifier = "")
@OptIn(BetaInteropApi::class, ExperimentalForeignApi::class)
internal actual fun collate(a: String, b: String): Int = NSString.create(string = a).let { it.compare(b, options = 0u, range = NSMakeRange(0u, it.length), locale = rootLocale).toInt() }
private val dateTimeFormatter = NSDateFormatter().apply {
    locale = NSLocale.autoupdatingCurrentLocale; timeZone = NSTimeZone.localTimeZone
    dateStyle = NSDateFormatterMediumStyle; timeStyle = NSDateFormatterShortStyle
}
internal actual fun localDateTime(epochMillis: Long): String = dateTimeFormatter.stringFromDate(NSDate.dateWithTimeIntervalSince1970(epochMillis / 1000.0))
