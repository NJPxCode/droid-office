package ai.factory.droidoffice.core
import kotlinx.serialization.json.*
sealed interface ModelAvailability {
    data object Ok : ModelAvailability
    data class Exhausted(val until: Long?, val window: String) : ModelAvailability
    data class SignedOut(val provider: String) : ModelAvailability
    data class Disabled(val provider: String) : ModelAvailability
    data class FactoryUnavailable(val reason: String, val until: Long? = null) : ModelAvailability
    data class ProxyDown(val installed: Boolean) : ModelAvailability
    data object NotInCloud : ModelAvailability
}
object Availability {
    private val PROVIDERS = mapOf("claude" to "Claude", "codex" to "ChatGPT", "antigravity" to "Antigravity", "kimi" to "Kimi", "junie" to "Junie", "grok" to "Grok", "copilot" to "GitHub Copilot", "meta" to "Meta")
    fun parse(state: JsonElement?): Map<String, ModelAvailability> {
        val table = (state as? JsonObject)?.get("availability") as? JsonObject ?: return emptyMap()
        return table.mapNotNull { (id, v) -> one(v as? JsonObject)?.let { id to it } }.toMap()
    }
    private fun one(o: JsonObject?): ModelAvailability? = when (o?.str("state")) {
        "ok" -> ModelAvailability.Ok
        "exhausted" -> ModelAvailability.Exhausted((o["until"] as? JsonPrimitive)?.longOrNull, o.str("window").orEmpty())
        "signed-out" -> ModelAvailability.SignedOut(o.str("provider").orEmpty())
        "disabled" -> ModelAvailability.Disabled(o.str("provider").orEmpty())
        "proxy-down" -> ModelAvailability.ProxyDown((o["installed"] as? JsonPrimitive)?.booleanOrNull ?: false)
        else -> null
    }
    private fun JsonObject.str(k: String) = (this[k] as? JsonPrimitive)?.takeIf { it !is JsonNull && it.isString }?.content
    fun cannotRun(a: ModelAvailability?): Boolean = when (a) {
        null, ModelAvailability.Ok -> false
        is ModelAvailability.ProxyDown -> !a.installed
        else -> true
    }
    fun reason(a: ModelAvailability?, now: Long): String? = if (cannotRun(a)) words(a, now).ifEmpty { null } else null
    fun note(a: ModelAvailability?, now: Long): String? = if (a is ModelAvailability.ProxyDown && a.installed) words(a, now) else null
    fun words(a: ModelAvailability?, now: Long): String = when (a) {
        null, ModelAvailability.Ok -> ""
        is ModelAvailability.Exhausted -> if (a.until != null && a.until > now) "Out of quota, back in ${duration(a.until - now)} (${a.window})" else "Out of quota (${a.window})"
        is ModelAvailability.SignedOut -> "No ${PROVIDERS[a.provider] ?: a.provider} account is connected"
        is ModelAvailability.Disabled -> "${PROVIDERS[a.provider] ?: a.provider} is switched off in Subscriptions"
        is ModelAvailability.ProxyDown -> if (a.installed) "DroidProxy isn't running: the office starts it" else "DroidProxy isn't installed"
        ModelAvailability.NotInCloud -> "Your own models can't run on a Factory computer"
        is ModelAvailability.FactoryUnavailable -> "${a.reason}${if (a.until != null && a.until > now) " · Resets in ${duration(a.until - now)}" else ""}"
    }
    fun duration(ms: Long): String {
        val min = maxOf(1L, (ms + 59_999) / 60_000)
        if (min < 60) return "$min min"
        val h = min / 60
        if (h < 48) return if (min % 60 != 0L) "$h h ${min % 60} min" else "$h h"
        val d = h / 24
        return if (h % 24 != 0L) "$d d ${h % 24} h" else "$d d"
    }
}
