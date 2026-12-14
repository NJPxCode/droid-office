package ai.factory.droidoffice.core
import kotlinx.serialization.Serializable
object SlashCommands {
    enum class Kind { Thread, Tty, Blocked }
    enum class Source { Skill, Command }
    data class Command(val name: String, val description: String, val kind: Kind, val aliases: List<String> = emptyList(), val midTurn: Boolean = false, val source: Source? = null, val argumentHint: String? = null)
    data class Query(val start: Int, val end: Int, val query: String, val atStart: Boolean)
    data class Applied(val value: String, val cursor: Int)
    private val NAME = Regex("""^/([^\s/]*)(?=\s|$)""")
    private val TOKEN_REST = Regex("""^[a-zA-Z0-9._:-]*$""")
    private val ARGUMENT = Regex("""\s\S""")
    private val COMMAND = Regex("""^/\S+\s*""")
    val ALL = listOf(
        Command("compress", "Compress the session in place. Add instructions to shape the summary", Kind.Thread, listOf("compact")),
        Command("clear", "Clear the conversation, keeping the model", Kind.Thread),
        Command("new", "Start a fresh session with the default model", Kind.Thread),
        Command("handoff", "Start a new session with a summary of this one", Kind.Thread),
        Command("fast", "Turn fast mode on for the current model (/fast off to turn it off)", Kind.Thread),
        Command("favorite", "Pin this session for quick access", Kind.Thread, listOf("pin"), midTurn = true),
        Command("archive", "Archive the session. Continuing it or restoring it from /sessions brings it back", Kind.Thread),
        Command("vim", "Turn vim keys on or off in the input box", Kind.Thread),
        Command("btw", "Ask a side question without adding it to the conversation", Kind.Thread, listOf("side"), midTurn = true),
        Command("readiness-report", "Generate a readiness report for this repository", Kind.Thread),
        Command("readiness-fix", "Apply the readiness report’s fixes", Kind.Thread),
        Command("install-code-review", "Set up Factory code review for this repository", Kind.Thread),
        Command("model", "Choose the model", Kind.Tty, midTurn = true),
        Command("settings", "Change Droid’s settings", Kind.Tty, midTurn = true),
        Command("copy", "Copy a reply, a prompt, a range of turns, the transcript or the session id", Kind.Tty, midTurn = true),
        Command("tree", "Move around the session’s fork tree", Kind.Tty),
        Command("rewind-conversation", "Rewind the conversation to an earlier message", Kind.Tty),
        Command("sessions", "Resume an earlier session", Kind.Tty, listOf("resume"), midTurn = true),
        Command("share", "Share the session with your organization", Kind.Tty),
        Command("review", "Run a code review on the current changes", Kind.Tty, midTurn = true),
        Command("missions", "Open the missions picker", Kind.Tty, listOf("workstreams"), midTurn = true),
        Command("create-skill", "Create a skill from this conversation", Kind.Tty),
        Command("mcp", "Manage MCP servers", Kind.Tty, midTurn = true),
        Command("connectors", "Manage connectors and MCP servers", Kind.Tty, midTurn = true),
        Command("skills", "Manage skills", Kind.Tty, midTurn = true),
        Command("droids", "Manage custom droids", Kind.Tty, midTurn = true),
        Command("commands", "Manage custom slash commands", Kind.Tty, midTurn = true),
        Command("hooks", "Manage tool hooks", Kind.Tty, midTurn = true),
        Command("plugins", "Manage plugins and marketplaces", Kind.Tty, midTurn = true),
        Command("limits", "Manage credit limits and overage", Kind.Tty, midTurn = true),
        Command("diagnostics", "Open the diagnostics menu", Kind.Tty, midTurn = true),
        Command("ide", "Manage IDE integration", Kind.Tty),
        Command("bug", "Report a bug to Factory", Kind.Tty),
        Command("install-slack-app", "Install the Factory Slack app", Kind.Tty),
        Command("setup-incident-response", "Set up incident response for a Slack channel", Kind.Tty),
        Command("statusline", "Set up a custom status line", Kind.Tty),
        Command("themes", "Choose a color theme", Kind.Tty, midTurn = true),
        Command("language", "Change the display language", Kind.Tty, midTurn = true),
        Command("terminal-setup", "Set up keys for multi-line input", Kind.Tty),
        Command("cd", "Change the session’s working directory", Kind.Tty, listOf("cwd")),
        Command("account", "Open your Factory account in the browser", Kind.Tty, midTurn = true),
        Command("billing", "Open Factory billing in the browser", Kind.Tty, midTurn = true),
        Command("login", "Log in to Factory", Kind.Tty),
        Command("logout", "Log out of Factory", Kind.Tty),
        Command("quit", "Ends this worker’s Droid. Use Send home instead", Kind.Blocked, listOf("exit")),
    )
    fun all(live: List<DroidCommand>): List<Command> {
        val taken = ALL.flatMap { listOf(it.name) + it.aliases }.toMutableSet()
        return ALL + live.mapNotNull { c -> val src = when (c.source) { "skill" -> Source.Skill; "command" -> Source.Command; else -> return@mapNotNull null }
            if (c.name.isBlank() || !taken.add(c.name.lowercase())) null else Command(c.name, c.description, Kind.Thread, source = src, argumentHint = c.argumentHint?.takeIf { it.isNotBlank() })
        }
    }
    fun of(draft: String, commands: List<Command> = ALL): Pair<String, Command?>? {
        val name = NAME.find(draft.trimStart())?.groupValues?.get(1)?.lowercase() ?: return null
        return name to commands.firstOrNull { it.name.lowercase() == name || name in it.aliases }
    }
    fun kind(draft: String): Kind = of(draft)?.second?.kind ?: Kind.Thread
    fun nativeCopy(draft: String): Boolean = of(draft)?.second?.name == "copy" && !ARGUMENT.containsMatchIn(draft.trim())
    fun sideQuestion(draft: String): String? = if (of(draft)?.second?.name == "btw") draft.trim().replace(COMMAND, "") else null
    fun canQueue(draft: String): Boolean = of(draft)?.second == null
    fun nativeLimits(draft: String, connected: Boolean): Boolean = connected && of(draft)?.second?.name == "limits"
    fun refusal(draft: String, name: String, busy: Boolean, commands: List<Command> = ALL, queue: Boolean = false): String? {
        val (typed, command) = of(draft, commands) ?: return null
        return when {
            command?.kind == Kind.Blocked -> "/$typed would end $name’s Droid. Send it home instead."
            queue -> if (!canQueue(draft)) "/$typed is a Droid command and can’t be queued." else null
            busy && command?.midTurn != true -> "/$typed runs once $name finishes this turn. Stop it to run it now."
            else -> null
        }
    }
    fun find(value: String, cursor: Int = value.length): Query? {
        if (value.isEmpty()) return null
        val pos = cursor.coerceIn(0, value.length)
        var start = pos; while (start > 0 && !value[start - 1].isWhitespace()) start--
        if (start >= pos || value[start] != '/') return null
        var end = pos; while (end < value.length && !value[end].isWhitespace()) end++
        if (!TOKEN_REST.matches(value.substring(start + 1, end))) return null
        return Query(start, end, value.substring(start + 1, pos), (0 until start).all { value[it].isWhitespace() })
    }
    fun apply(value: String, start: Int, end: Int, name: String): Applied {
        val s = start.coerceIn(0, value.length); val e = end.coerceIn(s, value.length)
        val clean = name.trim().trimStart('/')
        val inserted = if (e < value.length && value[e] == ' ') "/$clean" else "/$clean "
        return Applied(value.substring(0, s) + inserted + value.substring(e), s + 1 + clean.length + 1)
    }
    fun suggestions(draft: String, commands: List<Command> = ALL, cursor: Int = draft.length, inlineOnly: Boolean = false): List<Command> {
        val found = find(draft, cursor) ?: return emptyList()
        val pool = if (!inlineOnly && found.atStart) commands else {
            if (!inlineOnly && of(draft, commands)?.second?.let { it.source != Source.Skill } == true) return emptyList()
            commands.filter { it.source == Source.Skill }
        }
        val typed = found.query.lowercase()
        fun rank(c: Command) = c.name.lowercase().let { n -> when { typed.isNotEmpty() && n == typed -> 0; n.startsWith(typed) -> 1; c.aliases.any { it.lowercase().startsWith(typed) } -> 2; typed in n -> 3; else -> -1 }
        }
        return pool.withIndex().map { Triple(it.value, rank(it.value), it.index) }.filter { it.second >= 0 }.sortedWith(compareBy({ it.second }, { it.third })).map { it.first }
    }
}
@Serializable data class DroidCommand(val name: String, val description: String = "", val source: String = "", val argumentHint: String? = null)
@Serializable data class DroidCommands(val commands: List<DroidCommand> = emptyList())
