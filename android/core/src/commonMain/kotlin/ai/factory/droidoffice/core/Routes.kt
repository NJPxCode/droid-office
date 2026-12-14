package ai.factory.droidoffice.core
enum class RouteKind(val rank: Int, val label: String) { Lan(0, "Wi-Fi"), Tailscale(1, "Tailscale"), Remote(2, "Internet") }
object Routes {
    fun host(base: String): String = base.substringAfter("://").substringBefore('/').let { if (it.startsWith("[")) it.substringBefore(']').removePrefix("[") else it.substringBefore(':') }
    fun better(bases: List<String>, current: String): List<String> = kindOf(current).rank.let { rank -> bases.distinct().filter { it != current && kindOf(it).rank < rank } }
    fun kindOf(base: String): RouteKind {
        val host = host(base).lowercase()
        if (isTailscaleHost(host)) return RouteKind.Tailscale
        parseIpv4(host)?.let { return if (isPrivateV4(it)) RouteKind.Lan else RouteKind.Remote }
        if (':' in host) return if (ipv6Bytes(host)?.let(::isPrivate) == true) RouteKind.Lan else RouteKind.Remote
        return if (isLocalName(host)) RouteKind.Lan else RouteKind.Remote
    }
    fun isTailscaleHost(host: String): Boolean {
        val h = host.lowercase().trimEnd('.')
        return h.endsWith(".ts.net") || parseIpv4(h)?.let(::isCgnat) == true || h.startsWith("fd7a:115c:a1e0:")
    }
    fun isLocalName(host: String): Boolean {
        val h = host.lowercase().trimEnd('.')
        return h == "localhost" || '.' !in h || h.endsWith(".local") || h.endsWith(".lan") || h.endsWith(".home.arpa") || h.endsWith(".internal")
    }
    fun isPrivate(address: ByteArray): Boolean = when (address.size) { 4 -> isPrivateV4(address); 16 -> isPrivateV6(address); else -> false }
    private fun isPrivateV6(b: ByteArray): Boolean {
        val a0 = b[0].toInt() and 0xff; val a1 = b[1].toInt() and 0xff
        return ((0 until 15).all { b[it].toInt() == 0 } && b[15].toInt() == 1) || (a0 == 0xfe && a1 >= 0x80) || (a0 and 0xfe) == 0xfc
    }
    fun isPrivateV4(b: ByteArray): Boolean {
        val a0 = b[0].toInt() and 0xff; val a1 = b[1].toInt() and 0xff
        return a0 == 10 || a0 == 127 || (a0 == 172 && a1 in 16..31) || (a0 == 192 && a1 == 168) || (a0 == 169 && a1 == 254) || isCgnat(b)
    }
    private fun isCgnat(b: ByteArray) = (b[0].toInt() and 0xff) == 100 && (b[1].toInt() and 0xff) in 64..127
    fun parseIpv4(host: String): ByteArray? {
        val parts = host.split('.'); if (parts.size != 4) return null
        val out = ByteArray(4)
        for ((i, p) in parts.withIndex()) {
            if (p.isEmpty() || p.length > 3 || !p.all(Char::isDigit)) return null
            val n = p.toInt(); if (n > 255) return null
            out[i] = n.toByte()
        }
        return out
    }
}
