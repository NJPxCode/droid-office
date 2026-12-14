package ai.factory.droidoffice.core
import kotlinx.serialization.json.*
object WorkspacePaths {
    data class Ref(val path: String, val line: Int? = null, val endLine: Int? = null) {
        val label: String get() = when { line == null -> path; endLine != null -> "$path:$line-$endLine"; else -> "$path:$line" }
    }
    data class Match(val raw: String, val start: Int, val end: Int, val ref: Ref)
    data class Preview(val path: String, val content: String, val lines: List<String>, val binary: Boolean, val truncated: Boolean, val size: Long? = null, val totalLines: Int? = null, val error: String? = null)
    private val knownExtensions = "ts tsx mts cts js jsx mjs cjs json jsonc py pyi kt kts java rs go c h cc cpp cxx hpp hh m mm swift cs rb php lua r scala clj dart zig nim sql graphql gql proto sh bash zsh fish ps1 yml yaml toml ini cfg conf env properties gradle xml plist html htm css scss sass less svg md mdx rst txt tex patch diff lock vue svelte astro prisma dockerfile mk cmake glsl wgsl metal entitlements".split(' ').toSet()
    private val knownExtensionless = "Dockerfile Containerfile Makefile GNUmakefile Procfile Gemfile Podfile Fastfile Brewfile LICENSE CODEOWNERS".split(' ').toSet()
    private val knownRootFiles = "README.md AGENTS.md CLAUDE.md CHANGELOG.md CONTRIBUTING.md SECURITY.md LICENSE Makefile Dockerfile package.json package-lock.json biome.jsonc .oxlintrc.json .env.example .droid-office.json vite.config.ts vite.config.js electron-builder.yml firebase.json tsconfig.json tsconfig.base.json tsconfig.server.json tsconfig.client.json tsconfig.desktop.json tsconfig.desktop-page.json Cargo.toml Cargo.lock pyproject.toml go.mod go.sum build.gradle.kts settings.gradle.kts".split(' ').toSet()
    private val domainTld = Regex("""^[a-z0-9-]+(?:\.[a-z0-9-]+)+\.(?:com|org|net|io|ai|dev|app|co|gg|sh|rs|py|js|ts|edu|gov|mil|me|tv|xyz|info|biz|tech|cloud|site|online|page|link|so|to|fm|uk|de|fr|jp|ca|au|in|ch|nl|se|no|es|it|br|us|eu)(?::\d+)?$""", RegexOption.IGNORE_CASE)
    private val hostPortOrIp = Regex("""^(?:localhost(?::\d+)?|\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?)$""", RegexOption.IGNORE_CASE)
    private val candidate = Regex("""(?:\./)?[A-Za-z0-9_.][A-Za-z0-9_./-]*[A-Za-z0-9_](?:(?::\d+(?:-\d+|:\d+)?)|(?:#L\d+(?:-L?\d+)?))?""")
    private val hashLine = Regex("""#L(\d+)(?:-L?(\d+))?$""", RegexOption.IGNORE_CASE)
    private val colonLine = Regex(""":(\d+)(?:-(\d+)|:(\d+))?$""")
    private val scheme = Regex("""[a-z][a-z0-9+.-]*:$""")
    private fun asciiAlnum(c: Char) = c in 'a'..'z' || c in 'A'..'Z' || c in '0'..'9'
    private fun validLeaf(base: String): Boolean {
        if (base.isEmpty() || base == "." || base == "..") return false
        if (base in knownExtensionless || base in knownRootFiles || base.startsWith(".env.")) return true
        val dot = base.lastIndexOf('.')
        return dot in 1 until base.length - 1 && base.substring(dot + 1).lowercase() in knownExtensions
    }
    fun validate(raw: String, allowBareRootFile: Boolean): Ref? {
        var work = raw; var line: Long? = null; var endLine: Long? = null
        (hashLine.find(work) ?: colonLine.find(work))?.let { s -> line = s.groupValues[1].toLongOrNull()
            s.groupValues[2].takeIf { it.isNotEmpty() }?.toLongOrNull()?.let { endLine = maxOf(line ?: 0, it) }
            work = work.substring(0, s.range.first)
        }
        if (line != null && (line < 1 || line > Int.MAX_VALUE)) return null
        val dotSlash = work.startsWith("./")
        val path = if (dotSlash) work.substring(2) else work
        if (path.isEmpty() || path.startsWith('/') || path.endsWith('/') || "//" in path) return null
        val parts = path.split('/')
        if (parts.any { it.isEmpty() || it == "." || it == ".." }) return null
        if (parts.size == 1) {
            if (path !in knownRootFiles || (!dotSlash && line == null && !allowBareRootFile)) return null
        } else if (hostPortOrIp.matches(parts[0]) || domainTld.matches(parts[0]) || !validLeaf(parts.last())) return null
        return Ref(path, line?.toInt(), endLine?.takeIf { it >= (line ?: 1) && it <= Int.MAX_VALUE }?.toInt())
    }
    fun find(text: String): List<Match> {
        if (text.isEmpty()) return emptyList()
        return candidate.findAll(text).mapNotNull { m -> val start = m.range.first; val raw = m.value; val end = start + raw.length
            if (start > 0) {
                val prev = text[start - 1]
                if (prev in "@/~$#" || asciiAlnum(prev)) return@mapNotNull null
                if (prev == ':' && scheme.containsMatchIn(text.substring(maxOf(0, start - 12), start).lowercase())) return@mapNotNull null
            }
            if (end < text.length && (text[end] == '@' || asciiAlnum(text[end]) || text.startsWith("://", end))) return@mapNotNull null
            validate(raw, false)?.let { Match(raw, start, end, it) }
        }.toList()
    }
    private fun splitLines(content: String) = if (content.isEmpty()) emptyList() else content.replace("\r\n", "\n").removeSuffix("\n").split('\n')
    private fun JsonObject.str(k: String) = (this[k] as? JsonPrimitive)?.takeIf { it.isString }?.content
    private fun JsonObject.num(k: String) = (this[k] as? JsonPrimitive)?.takeIf { !it.isString }?.doubleOrNull
    private fun JsonObject.flag(k: String) = (this[k] as? JsonPrimitive)?.takeIf { !it.isString }?.booleanOrNull
    fun preview(payload: JsonElement?, fallbackPath: String = ""): Preview {
        val obj = payload as? JsonObject ?: return Preview(fallbackPath, "", emptyList(), false, false, error = "Unexpected response from the office.")
        val binary = obj.flag("binary") ?: obj.flag("isBinary") ?: false
        val content = obj.str("content") ?: obj.str("text") ?: ""
        return Preview(
            obj.str("path")?.takeIf { it.isNotEmpty() } ?: fallbackPath, content, if (binary) emptyList() else splitLines(content),
            binary, obj.flag("truncated") ?: obj.flag("isTruncated") ?: false,
            (obj.num("size") ?: obj.num("totalBytes"))?.toLong(), obj.num("totalLines")?.toInt(), obj.str("error")?.trim()?.takeIf { it.isNotEmpty() },
        )
    }
    fun formatBytes(bytes: Long?): String = when {
        bytes == null || bytes < 0 -> ""
        bytes < 1024 -> "$bytes B"
        bytes < 1024 * 1024 -> formatDecimals(bytes / 1024.0, if (bytes < 10_240) 1 else 0) + " KB"
        else -> formatDecimals(bytes / (1024.0 * 1024.0), 1) + " MB"
    }
    fun lineLabel(line: Int?, endLine: Int?): String = when {
        line == null || line < 1 -> ""
        endLine != null && endLine > line -> "Lines $line–$endLine"
        else -> "Line $line"
    }
}
