package ai.factory.droidoffice.core
object ModelSearch {
    /** A null [enabled] set means every model, including ones added later. */
    fun visible(models: List<Model>, enabled: Set<String>?, hideNative: Boolean = false): List<Model> = models.filter { (!hideNative || it.custom) && (enabled == null || it.id in enabled) }
    data class Model(val id: String, val name: String, val custom: Boolean = false, val legacy: Boolean = false, val provider: String? = null, val cost: Double? = null, val tags: List<String> = emptyList()) {
        val gateway: String? get() = if (custom) gateway(id) else null
        val group: String get() = gateway ?: if (legacy) "Legacy" else providerLabel(provider)
        val scope: String get() = if (custom) "Yours" else group
        val title: String get() {
            val clean = name.replace(deprecatedRe, "")
            val prefix = gateway ?: return clean.replace(droidProxyRe, "")
            return clean.replace(Regex("^${Regex.escape(prefix)}[\\w.-]*:\\s*", RegexOption.IGNORE_CASE), "")
        }
    }
    data class Section(val key: String, val label: String, val models: List<Model>, val flat: Boolean = false)
    data class Scope(val name: String, val count: Int)
    private val deprecatedRe = Regex("""\s*\[Deprecated]\s*$""", RegexOption.IGNORE_CASE)
    private val droidProxyRe = Regex("""^DroidProxy:\s*""", RegexOption.IGNORE_CASE)
    private val gatewayRe = Regex("""^custom:([^:]+):""")
    private val trailingNumRe = Regex("""-\d+$""")
    private val notLetterOrDigit = Regex("""[^\p{L}\p{N}]+""")
    private val whitespace = Regex("""\s+""")
    private val badCustomIdRe = Regex("""[\s\p{Cc}\p{Cf}]""")
    fun gateway(id: String): String {
        val seg = gatewayRe.find(id)?.groupValues?.get(1) ?: return "Your models"
        return when { seg.startsWith("droidproxy", true) -> "DroidProxy"; seg.equals("openrouter", true) -> "OpenRouter"; else -> seg.replace(trailingNumRe, "").replaceFirstChar { it.titlecase() } }
    }
    fun providerLabel(key: String?): String = when (key?.lowercase()) {
        "anthropic" -> "Anthropic"; "openai" -> "OpenAI"; "google" -> "Google"; "xai" -> "xAI"
        null, "", "factory" -> "Other"; else -> key.replaceFirstChar { it.titlecase() }
    }
    fun scopes(models: List<Model>): List<Scope> = models.groupingBy { it.scope }.eachCount()
        .map { Scope(it.key, it.value) }.sortedBy { when (it.name) { "Yours" -> -1; "Other" -> 1; "Legacy", "Not listed" -> 2; else -> 0 } }
    fun squash(text: String) = text.lowercase().replace(notLetterOrDigit, "")
    private fun words(query: String) = query.lowercase().split(whitespace).filter { it.isNotEmpty() }
    fun score(model: Model, query: String): Int {
        val want = words(query).ifEmpty { return 1 }
        val name = model.title.lowercase()
        val elsewhere = "${model.id} ${model.provider.orEmpty()} ${model.group} ${model.scope}".lowercase()
        var total = 0
        for (word in want) {
            val at = name.indexOf(word); val sq = squash(word)
            total += when {
                at >= 0 -> 6 + if (at == 0) 6 else if (!name[at - 1].isLetterOrDigit()) 4 else 0
                sq.isNotEmpty() && sq in squash(name) -> 4
                word in elsewhere -> 2
                sq.isNotEmpty() && sq in squash(elsewhere) -> 1
                else -> return 0
            }
        }
        return total + if (name == query.trim().lowercase()) 20 else 0
    }
    fun sections(models: List<Model>, query: String, scope: String, recents: List<String>): List<Section> {
        val pool = if (scope.isEmpty()) models else models.filter { it.scope == scope }
        if (query.isNotBlank()) {
            val matches = pool.map { it to score(it, query) }.filter { it.second > 0 }.sortedByDescending { it.second }.map { it.first }
            return if (matches.isEmpty()) emptyList() else listOf(Section("matches", "${matches.size} matches", matches, true))
        }
        val recent = if (scope.isEmpty()) recents.mapNotNull { id -> models.find { it.id == id } } else emptyList()
        val grouped = pool.groupBy { it.group }.map { Section("g:${it.key}", it.key, it.value) }
        val yours = grouped.filter { it.models.first().custom }.sortedByDescending { it.models.size }
        return (if (recent.isEmpty()) emptyList() else listOf(Section("recent", "Recent", recent))) + yours + grouped.filterNot { it.models.first().custom }
    }
    fun highlights(text: String, query: String): List<Pair<Int, Int>> {
        val lower = text.lowercase()
        val out = mutableListOf<Pair<Int, Int>>()
        for (span in words(query).mapNotNull { w -> lower.indexOf(w).takeIf { it >= 0 }?.let { it to it + w.length } }.sortedBy { it.first }) {
            val last = out.lastOrNull()
            if (last != null && span.first <= last.second) out[out.lastIndex] = last.first to maxOf(last.second, span.second) else out += span
        }
        return out
    }
    fun recent(recents: List<String>, id: String) = (listOf(id) + recents.filter { it != id }).take(4)
    fun customId(text: String) = text.isNotEmpty() && text.length <= 256 && !badCustomIdRe.containsMatchIn(text)
    fun multiplier(cost: Double): String = "×" + formatDecimals(cost, 3).trimEnd('0').trimEnd('.')
}
