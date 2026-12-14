package ai.factory.droidoffice.core
object Models {
    private val PROXY = Regex("""(?:^|:)droidproxy[\w.-]*:""", RegexOption.IGNORE_CASE)
    private val CUSTOM = Regex("""^custom:(?:[^:]+:)?""")
    private val DATE = Regex("""[-_]\d{8}$""")
    private val SEP = Regex("""[-_]+""")
    private val DIGITS = Regex("""(\d) (?=\d)""")
    private val WORD_START = Regex("""\b\w""")
    private val CAPITALS = Regex("""\b(?:gpt|glm)\b""", RegexOption.IGNORE_CASE)
    private val PROXY_PREFIX = Regex("""^DroidProxy:\s*""", RegexOption.IGNORE_CASE)
    fun displayName(id: String, known: String? = null): String {
        known?.takeIf { it.isNotBlank() && it != id }?.let { return it }
        val proxy = PROXY.find(id)
        val bare = if (proxy != null) id.substring(proxy.range.last + 1) else id.replace(CUSTOM, "")
        val name = bare.removePrefix("claude-").replace(DATE, "").replace(SEP, " ").replace(DIGITS, "$1.")
            .replace(WORD_START) { it.value.uppercase() }.replace(CAPITALS) { it.value.uppercase() }
        return if (proxy != null) "DroidProxy: $name" else name
    }
    fun plainName(name: String): String = name.replace(PROXY_PREFIX, "")
    data class Group<T>(val label: String, val models: List<T>)
    fun <T> groups(models: List<T>, custom: (T) -> Boolean, legacy: (T) -> Boolean): List<Group<T>> = listOf(Group("Your models", models.filter(custom)), Group("Factory", models.filter { !custom(it) && !legacy(it) }), Group("Legacy", models.filter { !custom(it) && legacy(it) })).filter { it.models.isNotEmpty() }
}
