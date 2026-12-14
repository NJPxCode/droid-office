package ai.factory.droidoffice.core
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.*
@Serializable data class FactoryConnection(val connected: Boolean = false, val rejected: String? = null)
@Serializable data class FactoryComputer(val id: String = "", val name: String = "", val providerType: String = "", val status: String = "active", val remoteUser: String? = null)
@Serializable data class FactoryComputers(val items: List<FactoryComputer> = emptyList())
@Serializable data class FactoryEnvRepo(val url: String = "")
@Serializable data class FactoryEnvSource(val unavailable: Boolean = false)
@Serializable data class FactoryEnvBuild(val status: String = "queued")
@Serializable data class FactoryEnvironment(val id: String = "", val name: String = "", val isDefault: Boolean = false, val status: String = "building", val repositories: List<FactoryEnvRepo> = emptyList(), val source: FactoryEnvSource? = null, val latestBuild: FactoryEnvBuild? = null, val lastSuccessfulBuildAt: Double? = null)
@Serializable data class FactoryEnvironments(val items: List<FactoryEnvironment> = emptyList())
@Serializable data class FactoryState(val connection: FactoryConnection = FactoryConnection(), val computers: FactoryComputers = FactoryComputers(), val environments: FactoryEnvironments = FactoryEnvironments(), val limits: FactoryLimitsState = FactoryLimitsState())
data class CloudHire(val computerId: String? = null, val environmentId: String? = null, val cwd: String? = null)
sealed interface RunsOn {
    val key: String; val label: String; val title: String; val detail: String
    data object ThisMachine : RunsOn {
        override val key = ""; override val label = "💻 This machine"; override val title = "This machine"
        override val detail = "The office's own computer, with a terminal here"
    }
    data class Environment(val env: FactoryEnvironment) : RunsOn {
        override val key = "env:${env.id}"; override val label = "⧉ ${env.name}${if (env.isDefault) " (default)" else ""}"
        override val title = env.name; override val detail = "${if (env.isDefault) "Default Environment · " else ""}A fresh computer of its own"
    }
    data class Computer(val computer: FactoryComputer) : RunsOn {
        override val key = computer.id; override val label = "☁ ${computer.name} · ${computer.providerType}"; override val title = computer.name
        override val detail = when (computer.providerType) { "byom" -> "Your own machine, through Factory"; "e2b" -> "A Factory computer"; else -> computer.providerType }
    }
}
object FactoryCloud {
    private val IN_FLIGHT = setOf("queued", "building", "validating")
    fun parse(value: JsonElement?): FactoryState? = (value as? JsonObject)?.let { runCatching { OfficeJson.decodeFromJsonElement<FactoryState>(it) }.getOrNull() }
    private fun usable(s: FactoryState?) = s != null && s.connection.connected && s.connection.rejected == null
    fun canHost(c: FactoryComputer) = c.status == "active"
    fun canStartFrom(e: FactoryEnvironment): Boolean = e.source?.unavailable != true && e.lastSuccessfulBuildAt != null && (e.latestBuild?.status in IN_FLIGHT || e.latestBuild?.status == "failed" || e.status != "failed")
    fun computers(s: FactoryState?): List<FactoryComputer> = if (usable(s)) s!!.computers.items.filter(::canHost) else emptyList()
    fun environments(s: FactoryState?): List<FactoryEnvironment> = if (usable(s)) s!!.environments.items.filter(::canStartFrom).sortedWith(compareByDescending<FactoryEnvironment> { it.isDefault }.thenBy { it.name }) else emptyList()
    fun choices(s: FactoryState?): List<RunsOn> = listOf(RunsOn.ThisMachine) + environments(s).map(RunsOn::Environment) + computers(s).map(RunsOn::Computer)
    fun computerHome(c: FactoryComputer): String? = c.remoteUser?.takeIf { c.providerType != "byom" && it.isNotEmpty() && Regex("""^[\w.-]+$""").matches(it) }?.let { "/home/$it" }
    fun repoName(repo: String?): String? = repo?.replace(Regex("""\.git/*$|/+$"""), "")?.split('/')?.filter { it.isNotEmpty() }?.lastOrNull()?.lowercase()
    fun folderPlaceholder(choice: RunsOn, floorRepo: String?): String? = when (choice) {
        RunsOn.ThisMachine -> null
        is RunsOn.Environment -> {
            val repo = floorRepo?.split('/')?.lastOrNull(); val repos = choice.env.repositories
            val clone = repos.firstOrNull { repo != null && repoName(it.url) == repoName(repo) } ?: repos.singleOrNull()
            if (clone != null) "Empty for its clone of ${clone.url.removeSuffix(".git").split('/').last()}, or ~/…" else "Empty for its home folder (/home/factory-user), or ~/…"
        }
        is RunsOn.Computer -> computerHome(choice.computer)?.let { "Empty for its home folder ($it), or ~/repo" } ?: "Empty for its home folder, or a full path on ${choice.computer.name}"
    }
    fun note(choice: RunsOn, ssh: Boolean = false): String? = when (choice) {
        RunsOn.ThisMachine -> null
        is RunsOn.Environment -> if (ssh) "A computer of its own starts from ${choice.env.name}, and is deleted when it goes home. Droid CLI opens in Raw TTY with office hooks and MCP. Its folder is used as-is: no worktree, Thread or pictures."
            else "A computer of its own starts from ${choice.env.name} with everything installed (about 10 seconds), and is deleted when it goes home. Its Droid session runs in auto mode through Factory: no worktree or terminal here."
        is RunsOn.Computer -> if (ssh) "Droid CLI opens on ${choice.computer.name} in Raw TTY, with live office hooks and MCP over a private SSH reverse tunnel. Its folder is used as-is: no worktree, Thread or pictures."
            else "Its Droid session runs on ${choice.computer.name}, in auto mode, through Factory: no worktree or terminal here. Clone the repository there first if it isn't."
    }
    fun hire(choice: RunsOn, cwd: String): CloudHire? = cwd.trim().ifEmpty { null }.let { folder ->
        when (choice) { RunsOn.ThisMachine -> null; is RunsOn.Environment -> CloudHire(environmentId = choice.env.id, cwd = folder); is RunsOn.Computer -> CloudHire(computerId = choice.computer.id, cwd = folder) }
    }
    fun sendHome(w: WorkerInfo): String {
        w.ssh?.let { ssh -> val where = ssh.computerName.ifBlank { "its computer" }
            return if (ssh.instance) "${w.name} leaves the desk, and the computer the office started for it from ${ssh.environmentName?.ifBlank { null } ?: "its Environment"} ($where) is deleted."
            else "This stops ${w.name}'s remote Droid CLI on $where and frees the desk. Its checkout and Droid session stay there."
        }
        val c = w.cloud ?: return ""
        val where = c.computerName.ifBlank { "Factory" }
        if (c.instance) return "${w.name} leaves the desk, and the computer the office started for it from ${c.environmentName?.ifBlank { null } ?: "its Environment"} ($where) is deleted. Its session stays archived in Factory unless you delete it."
        val busy = w.state == WorkerStatus.Working || w.state == WorkerStatus.Starting
        return "${w.name} leaves the desk${if (busy) ", and its session on $where is stopped" else ""}. The session stays in Factory unless you delete it."
    }
    fun runsInCloud(modelId: String?) = modelId == null || !modelId.startsWith("custom:")
}
