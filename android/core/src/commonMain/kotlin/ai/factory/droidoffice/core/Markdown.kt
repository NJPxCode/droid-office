package ai.factory.droidoffice.core
import kotlinx.serialization.json.*
import kotlin.math.abs
import kotlin.math.round
object Markdown {
    data class Span(val text: String, val bold: Boolean = false, val italic: Boolean = false, val code: Boolean = false, val strike: Boolean = false, val link: String? = null, val file: WorkspacePaths.Ref? = null, val math: String? = null)
    sealed interface Block {
        data class Heading(val level: Int, val spans: List<Span>) : Block
        data class Paragraph(val spans: List<Span>) : Block
        data class Item(val marker: String, val depth: Int, val spans: List<Span>, val checked: Boolean? = null) : Block
        data class Quote(val spans: List<Span>) : Block
        data class Alert(val kind: AlertKind, val title: String?, val paragraphs: List<List<Span>>) : Block
        data class Code(val text: String, val language: String? = null, val open: Boolean = false) : Block
        data class Widget(val rawJson: String, val complete: Boolean) : Block
        data class Math(val tex: String, val raw: String) : Block
        data class Image(val alt: String, val src: String) : Block
        data object Rule : Block
        data class Table(val align: List<Align>, val header: List<List<Span>>, val rows: List<List<List<Span>>>, val raw: String = "") : Block
    }
    enum class Align { None, Left, Center, Right }
    enum class AlertKind(val label: String) { Note("Note"), Tip("Tip"), Important("Important"), Warning("Warning"), Caution("Caution") }
    enum class TokenKind { Plain, Keyword, Type, String, Comment, Number }
    data class CodeToken(val text: String, val kind: TokenKind)
    fun unbroken(spans: List<Span>): List<List<Span>> {
        val pieces = ArrayList<List<Span>>()
        var piece = ArrayList<Span>()
        fun end() { if (piece.isNotEmpty()) pieces += piece; piece = ArrayList() }
        for (s in spans) {
            if (s.code || s.math != null) { piece += s; continue }
            var from = 0
            for (i in s.text.indices) {
                val next = s.text.getOrNull(i + 1)
                if (s.text[i].isWhitespace() && next != null && !next.isWhitespace()) { piece += s.copy(text = s.text.substring(from, i + 1)); end(); from = i + 1 }
            }
            if (from < s.text.length) {
                piece += s.copy(text = s.text.substring(from))
                if (s.text.last().isWhitespace()) end()
            }
        }
        end()
        return pieces
    }
    private val heading = Regex("""^(#{1,6})\s+(.*?)\s*#*\s*$""")
    private val bullet = Regex("""^(\s*)[-*+]\s+(.*)$""")
    private val ordered = Regex("""^(\s*)(\d{1,9})[.)]\s+(.*)$""")
    private val task = Regex("""^\[([ xX])]\s+(.*)$""")
    private val rule = Regex("""^\s{0,3}([-*_])(\s*\1){2,}\s*$""")
    private val fence = Regex("""^\s{0,3}(```+|~~~+)\s*([^\s`]*)""")
    private val imageLine = Regex("""^!\[([^\]]*)]\(\s*(<[^>]+>|[^\s)]+)(?:\s+"[^"]*")?\s*\)$""")
    private val urlScheme = Regex("""^[a-zA-Z][a-zA-Z0-9+.-]*:""")
    private val fileUrl = Regex("""^file://(?:localhost)?(?=/)""", RegexOption.IGNORE_CASE)
    private val percentEscape = Regex("""%[0-9a-fA-F]{2}""")
    private val alertMarker = Regex("""^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)]\s*(.*)$""", RegexOption.IGNORE_CASE)
    private val codePathChars = Regex("""^[A-Za-z0-9._@+~ /-]+$""")
    private val codePathExtension = Regex("""\.[A-Za-z0-9_]{1,16}$""")
    private val codePathLines = Regex(""":(\d+)(?::(\d+)|[-–](\d+))?$""")
    private val delimiterCell = Regex("""^:?-+:?$""")
    private const val JSON_RENDER_OPEN = "<json-render>"
    private const val JSON_RENDER_CLOSE = "</json-render>"
    private const val ESCAPABLE = "\\`*_{}[]()#+-.!|~>$"
    private const val MAX_HIGHLIGHT_CHARS = 40_000
    private sealed interface Chunk {
        data class MarkdownText(val text: String) : Chunk
        data class Widget(val rawJson: String, val complete: Boolean) : Chunk
    }
    fun localImagePath(src: String): String? {
        var s = src.trim()
        if (s.startsWith('<') && s.endsWith('>')) s = s.substring(1, s.length - 1).trim()
        val file = fileUrl.find(s)
        if (file != null) s = s.substring(file.range.last + 1)
        else if (urlScheme.containsMatchIn(s) || s.startsWith("//") || s.startsWith('#') || s.startsWith('?')) return null
        if (percentEscape.containsMatchIn(s)) s = UrlDecoder.decodeOrNull(s, plusIsSpace = false) ?: return null
        return s.takeIf { it.isNotEmpty() && '\u0000' !in it }
    }
    fun parse(source: String, breaks: Boolean = false, paths: Boolean = false, math: Boolean = false): List<Block> {
        val normalized = source.replace("\r\n", "\n")
        val out = ArrayList<Block>()
        fun chunk(text: String) = if (math) parseMath(text, breaks) else parseChunk(text, breaks)
        if (JSON_RENDER_OPEN !in normalized) out += chunk(normalized)
        else for (c in splitJsonRenderChunks(normalized)) when (c) {
            is Chunk.MarkdownText -> if (c.text.isNotBlank()) out += chunk(c.text)
            is Chunk.Widget -> out += Block.Widget(c.rawJson, c.complete)
        }
        return if (paths) out.map { mapSpans(it, ::linkPaths) } else out
    }
    private fun parseMath(source: String, breaks: Boolean): List<Block> {
        val found = TexMath.extract(source)
        if (found.segments.isEmpty()) return parseChunk(source, breaks)
        val segs = found.segments.associateBy { it.placeholder }
        val placeholder = Regex(found.segments.joinToString("|") { Regex.escape(it.placeholder) })
        fun restore(s: String) = TexMath.restore(s, found.segments)
        fun spans(list: List<Span>): List<Span> = list.flatMap { s -> if (s.code) return@flatMap listOf(s.copy(text = restore(s.text)))
            val out = ArrayList<Span>()
            var at = 0
            for (m in placeholder.findAll(s.text)) {
                if (m.range.first > at) out += s.copy(text = s.text.substring(at, m.range.first))
                val seg = segs.getValue(m.value)
                out += s.copy(text = seg.raw, math = seg.tex)
                at = m.range.last + 1
            }
            if (at < s.text.length) out += s.copy(text = s.text.substring(at))
            out
        }
        return parseChunk(found.text, breaks).map { b -> val display = (b as? Block.Paragraph)?.spans?.singleOrNull()?.takeIf { !it.code && it.link == null }?.let { segs[it.text.trim()] }?.takeIf { it.display }
            when {
                display != null -> Block.Math(display.tex, display.raw)
                b is Block.Code -> b.copy(text = restore(b.text))
                b is Block.Math -> b.copy(tex = restore(b.tex), raw = restore(b.raw))
                b is Block.Table -> (mapSpans(b, ::spans) as Block.Table).copy(raw = restore(b.raw))
                b is Block.Image -> b.copy(alt = restore(b.alt), src = restore(b.src))
                else -> mapSpans(b, ::spans)
            }
        }
    }
    private fun mapSpans(b: Block, f: (List<Span>) -> List<Span>): Block = when (b) {
        is Block.Heading -> b.copy(spans = f(b.spans))
        is Block.Paragraph -> b.copy(spans = f(b.spans))
        is Block.Item -> b.copy(spans = f(b.spans))
        is Block.Quote -> b.copy(spans = f(b.spans))
        is Block.Alert -> b.copy(paragraphs = b.paragraphs.map(f))
        is Block.Table -> b.copy(header = b.header.map(f), rows = b.rows.map { it.map(f) })
        else -> b
    }
    fun linkPaths(spans: List<Span>): List<Span> = spans.map { s -> if (!s.code || s.link != null || s.file != null || s.math != null) return@map s
        val raw = s.text.trim()
        val ref = codePath(raw) ?: if (raw.none { it.isWhitespace() }) WorkspacePaths.validate(raw, true) else null
        if (ref != null) s.copy(file = ref) else s
    }
    private fun codePath(raw: String): WorkspacePaths.Ref? {
        val text = raw.trim().replace('\\', '/')
        if (text.isEmpty() || text.length > 512 || "  " in text || "://" in text || " /" in text || "/ " in text || text.any { it.isWhitespace() && it != ' ' }) return null
        val suffix = codePathLines.find(text)
        val path = text.substring(0, suffix?.range?.first ?: text.length)
        if (!codePathChars.matches(path) || path.startsWith("//") || path.split('/').any { it == ".." }) return null
        val base = path.substringAfterLast('/')
        val ext = codePathExtension.find(base)?.value
        if (('/' !in path || path.startsWith('@')) && ext == null) return null
        if ('/' !in path && ext != null) {
            val stem = base.removeSuffix(ext)
            if (stem.any { it.isUpperCase() } && stem != stem.uppercase() && stem.any { it.isLowerCase() }) return null
        }
        val line = suffix?.groupValues?.get(1)?.toIntOrNull()
        val end = suffix?.groupValues?.get(3)?.toIntOrNull()?.let { maxOf(it, line ?: it) }
        return WorkspacePaths.Ref(path, line, end)
    }
    private fun parseChunk(source: String, breaks: Boolean): List<Block> {
        val lines = source.split('\n')
        val out = ArrayList<Block>()
        val para = StringBuilder()
        fun flush() { if (para.isNotEmpty()) out += Block.Paragraph(inline(para.toString())); para.setLength(0) }
        var i = 0
        while (i < lines.size) {
            val line = lines[i]
            val f = fence.find(line)
            if (f != null) {
                flush()
                val close = f.groupValues[1]
                val lang = f.groupValues[2].ifBlank { null }
                val body = ArrayList<String>()
                val from = i++
                while (i < lines.size && !lines[i].trimStart().startsWith(close)) body += lines[i++]
                val open = i >= lines.size
                val rawBody = body.joinToString("\n")
                out += if (lang?.equals("math", true) == true && !open && rawBody.isNotBlank()) Block.Math(rawBody.trim(), lines.subList(from, i + 1).joinToString("\n")) else Block.Code(rawBody, lang, open)
                i++; continue
            }
            val tbl = if ('|' in line && i + 1 < lines.size) table(lines, i) else null
            if (tbl != null) { flush(); out += tbl.first; i = tbl.second; continue }
            if (line.trimStart().startsWith("|")) {
                flush()
                val rows = ArrayList<String>()
                while (i < lines.size && lines[i].trimStart().startsWith("|")) rows += lines[i++].trim()
                out += Block.Code(rows.joinToString("\n")); continue
            }
            when {
                line.isBlank() -> flush()
                rule.matches(line) -> { flush(); out += Block.Rule }
                heading.matches(line) -> { flush(); val m = heading.find(line)!!; out += Block.Heading(m.groupValues[1].length, inline(m.groupValues[2])) }
                line.trimStart().startsWith(">") -> {
                    flush()
                    val quoted = ArrayList<String>()
                    while (i < lines.size && lines[i].trimStart().startsWith(">")) quoted += lines[i++].trimStart().removePrefix(">").removePrefix(" ")
                    out += alert(quoted) ?: Block.Quote(inline(quoted.joinToString(" ") { it.trim() }))
                    continue
                }
                bullet.matches(line) -> { flush(); val m = bullet.find(line)!!; out += item("•", m.groupValues[1], m.groupValues[2]) }
                ordered.matches(line) -> { flush(); val m = ordered.find(line)!!; out += item("${m.groupValues[2]}.", m.groupValues[1], m.groupValues[3]) }
                imageLine.matches(line.trim()) -> { flush(); val m = imageLine.find(line.trim())!!; out += Block.Image(m.groupValues[1], m.groupValues[2].removePrefix("<").removeSuffix(">").trim()) }
                else -> { if (para.isNotEmpty()) para.append(if (breaks) '\n' else ' '); para.append(line.trim()) }
            }
            i++
        }
        flush()
        return out
    }
    private data class FenceSpec(val ch: Char, val len: Int)
    private fun skipFencePrefix(src: String, lineStart: Int, lineEnd: Int): Int {
        var i = lineStart
        while (i < lineEnd) {
            var spaces = 0
            while (i < lineEnd && src[i] == ' ' && spaces < 3) { i++; spaces++ }
            if (i < lineEnd && src[i] == '>') { i++; if (i < lineEnd && src[i] == ' ') i++; continue }
            break
        }
        return i
    }
    private fun matchFenceOpen(src: String, lineStart: Int, lineEnd: Int): FenceSpec? {
        var i = skipFencePrefix(src, lineStart, lineEnd)
        val ch = src.getOrNull(i)?.takeIf { i < lineEnd && (it == '`' || it == '~') } ?: return null
        val start = i
        while (i < lineEnd && src[i] == ch) i++
        val len = i - start
        return if (len >= 3 && (ch != '`' || !src.substring(i, lineEnd).contains('`'))) FenceSpec(ch, len) else null
    }
    private fun isFenceClose(src: String, lineStart: Int, lineEnd: Int, active: FenceSpec): Boolean {
        var i = skipFencePrefix(src, lineStart, lineEnd)
        val start = i
        while (i < lineEnd && src[i] == active.ch) i++
        if (i - start < active.len) return false
        while (i < lineEnd && (src[i] == ' ' || src[i] == '\t' || src[i] == '\r')) i++
        return i == lineEnd
    }
    private fun splitJsonRenderChunks(src: String): List<Chunk> {
        val chunks = ArrayList<Chunk>()
        val buf = StringBuilder()
        fun flushText() { if (buf.isNotEmpty()) { chunks += Chunk.MarkdownText(buf.toString()); buf.setLength(0) } }
        var i = 0
        val n = src.length
        var atLineStart = true
        var activeFence: FenceSpec? = null
        while (i < n) {
            if (atLineStart) {
                val nl = src.indexOf('\n', i)
                val lineEnd = if (nl == -1) n else nl
                val nextStart = if (nl == -1) n else nl + 1
                if (activeFence != null) {
                    if (isFenceClose(src, i, lineEnd, activeFence)) activeFence = null
                    buf.append(src, i, nextStart); i = nextStart; continue
                }
                matchFenceOpen(src, i, lineEnd)?.let { activeFence = it; buf.append(src, i, nextStart); i = nextStart; continue }
                atLineStart = false
            }
            val ch = src[i]
            if (ch == '\n') { buf.append('\n'); i++; atLineStart = true; continue }
            if (ch == '`') {
                var ticks = 0
                while (i + ticks < n && src[i + ticks] == '`') ticks++
                var search = i + ticks
                var matchedEnd = -1
                while (search < n) {
                    val nextTick = src.indexOf('`', search).takeIf { it != -1 } ?: break
                    var run = 0
                    while (nextTick + run < n && src[nextTick + run] == '`') run++
                    if (run == ticks) { matchedEnd = nextTick + run; break }
                    search = nextTick + run
                }
                if (matchedEnd != -1) { buf.append(src, i, matchedEnd); atLineStart = src[matchedEnd - 1] == '\n'; i = matchedEnd }
                else { buf.append(src, i, i + ticks); i += ticks }
                continue
            }
            if (ch == '<' && src.startsWith(JSON_RENDER_OPEN, i)) {
                flushText()
                val contentStart = i + JSON_RENDER_OPEN.length
                val closeIdx = src.indexOf(JSON_RENDER_CLOSE, contentStart)
                if (closeIdx == -1) { chunks += Chunk.Widget(src.substring(contentStart), false); return chunks }
                chunks += Chunk.Widget(src.substring(contentStart, closeIdx), true)
                i = closeIdx + JSON_RENDER_CLOSE.length; atLineStart = false; continue
            }
            buf.append(ch); i++
        }
        flushText()
        return chunks
    }
    private fun table(lines: List<String>, at: Int): Pair<Block.Table, Int>? {
        val delimiter = lines[at + 1]
        if ('|' !in delimiter || fence.containsMatchIn(lines[at])) return null
        val marks = cells(delimiter)
        if (marks.isEmpty() || !marks.all { delimiterCell.matches(it.replace(" ", "")) }) return null
        val head = cells(lines[at])
        if (head.size != marks.size) return null
        val align = marks.map {
            val m = it.replace(" ", "")
            when {
                m.startsWith(':') && m.endsWith(':') -> Align.Center
                m.endsWith(':') -> Align.Right
                m.startsWith(':') -> Align.Left
                else -> Align.None
            }
        }
        var i = at + 2
        val body = ArrayList<List<String>>()
        while (i < lines.size && lines[i].isNotBlank() && '|' in lines[i] && fence.find(lines[i]) == null) body += cells(lines[i++])
        val width = maxOf(head.size, body.maxOfOrNull { it.size } ?: 0)
        fun row(cells: List<String>) = List(width) { c -> inline(cells.getOrElse(c) { "" }) }
        return Block.Table(List(width) { align.getOrElse(it) { Align.None } }, row(head), body.map(::row), lines.subList(at, i).joinToString("\n")) to i
    }
    internal fun cells(line: String): List<String> {
        var s = line.trim()
        if (s.startsWith('|')) s = s.substring(1)
        if (s.endsWith('|') && !s.endsWith("\\|")) s = s.dropLast(1)
        val out = ArrayList<String>()
        val cell = StringBuilder()
        var ticks = 0
        var i = 0
        while (i < s.length) {
            val c = s[i]
            when {
                c == '\\' && i + 1 < s.length -> { cell.append(c).append(s[i + 1]); i += 2; continue }
                c == '`' -> {
                    val run = s.substring(i).takeWhile { it == '`' }.length
                    ticks = if (ticks == 0) (if (s.indexOf("`".repeat(run), i + run) > 0) run else 0) else if (run == ticks) 0 else ticks
                    cell.append("`".repeat(run)); i += run; continue
                }
                c == '|' && ticks == 0 -> { out += cell.toString().trim(); cell.setLength(0) }
                else -> cell.append(c)
            }
            i++
        }
        out += cell.toString().trim()
        return out
    }
    private fun alert(quoted: List<String>): Block.Alert? {
        val m = alertMarker.matchEntire(quoted.first().trim()) ?: return null
        val kind = AlertKind.valueOf(m.groupValues[1].lowercase().replaceFirstChar { it.uppercase() })
        val paragraphs = ArrayList<List<Span>>()
        val para = ArrayList<String>()
        for (l in quoted.drop(1) + "") {
            if (l.isNotBlank()) para += l.trim()
            else if (para.isNotEmpty()) { paragraphs += inline(para.joinToString(" ")); para.clear() }
        }
        return Block.Alert(kind, m.groupValues[2].trim().ifEmpty { null }, paragraphs)
    }
    private fun item(marker: String, indent: String, rest: String): Block.Item {
        val depth = indent.replace("\t", "    ").length / 2
        val t = task.find(rest)
        return if (t != null) Block.Item(marker, depth, inline(t.groupValues[2]), checked = t.groupValues[1] != " ") else Block.Item(marker, depth, inline(rest))
    }
    fun inline(s: String): List<Span> = ArrayList<Span>().also { parseInline(s, Span(""), it) }.let(::merge)
    private fun parseInline(s: String, style: Span, out: MutableList<Span>) {
        val buf = StringBuilder()
        fun emit() { if (buf.isNotEmpty()) out += style.copy(text = buf.toString()); buf.setLength(0) }
        var i = 0
        while (i < s.length) {
            val c = s[i]
            if (c == '\\' && i + 1 < s.length && s[i + 1] in ESCAPABLE) { buf.append(s[i + 1]); i += 2; continue }
            if (c == '`') {
                val ticks = s.substring(i).takeWhile { it == '`' }.length
                val end = s.indexOf("`".repeat(ticks), i + ticks)
                if (end > 0) { emit(); out += style.copy(text = s.substring(i + ticks, end).trim(), code = true); i = end + ticks; continue }
            }
            if (c == '!' && s.startsWith("[", i + 1)) {
                val close = s.indexOf("](", i + 2)
                val end = if (close > 0) s.indexOf(')', close + 2) else -1
                if (close > 0 && end > 0 && !s.substring(i + 2, close).contains('[')) { emit(); out += style.copy(text = s.substring(i + 2, close)); i = end + 1; continue }
            }
            if (c == '[') {
                val close = s.indexOf("](", i + 1)
                val end = if (close > 0) s.indexOf(')', close + 2) else -1
                if (close > 0 && end > 0 && !s.substring(i + 1, close).contains('[')) {
                    val url = s.substring(close + 2, end).trim()
                    val web = url.startsWith("http://") || url.startsWith("https://")
                    val file = if (!web && url.startsWith("file://", true)) localImagePath(url)?.let(::codePath) else null
                    if (web || file != null) {
                        emit()
                        parseInline(s.substring(i + 1, close), style.copy(link = if (web) url else null, file = file), out)
                        i = end + 1; continue
                    }
                }
            }
            if ((s.startsWith("http://", i) || s.startsWith("https://", i)) && (i == 0 || !s[i - 1].isLetterOrDigit())) {
                var end = i
                while (end < s.length && !s[end].isWhitespace() && s[end] != '<' && s[end] != '>') end++
                while (end > i && s[end - 1] in ".,;:!?)'\"") end--
                emit()
                val url = s.substring(i, end)
                out += style.copy(text = url, link = style.link ?: url)
                i = end; continue
            }
            val pair = when {
                s.startsWith("**", i) -> "**"
                s.startsWith("__", i) && (i == 0 || !s[i - 1].isLetterOrDigit()) -> "__"
                s.startsWith("~~", i) -> "~~"
                c == '*' -> "*"
                c == '_' && (i == 0 || !s[i - 1].isLetterOrDigit()) -> "_"
                else -> null
            }
            if (pair != null) {
                val end = closing(s, pair, i + pair.length)
                if (end > i + pair.length) {
                    emit()
                    val next = when (pair) {
                        "**", "__" -> style.copy(bold = true)
                        "~~" -> style.copy(strike = true)
                        else -> style.copy(italic = true)
                    }
                    parseInline(s.substring(i + pair.length, end), next, out)
                    i = end + pair.length; continue
                }
            }
            buf.append(c); i++
        }
        emit()
    }
    private fun closing(s: String, pair: String, from: Int): Int {
        if (from >= s.length || s[from].isWhitespace()) return -1
        var j = from
        while (true) {
            val k = s.indexOf(pair, j)
            if (k < 0) return -1
            if (pair.length == 1) {
                var end = k
                while (end < s.length && s[end] == pair[0]) end++
                val okAfter = pair[0] != '_' || end >= s.length || !s[end].isLetterOrDigit()
                if (end - k != 2 && !s[k - 1].isWhitespace() && okAfter) return end - 1
                j = end; continue
            }
            val after = k + pair.length
            val okAfter = pair[0] != '_' || after >= s.length || !s[after].isLetterOrDigit()
            if (!s[k - 1].isWhitespace() && okAfter) return k
            j = k + 1
        }
    }
    private fun merge(spans: List<Span>): List<Span> {
        val out = ArrayList<Span>(spans.size)
        for (s in spans) {
            if (s.text.isEmpty()) continue
            val last = out.lastOrNull()
            if (last != null && last.copy(text = "") == s.copy(text = "")) out[out.size - 1] = last.copy(text = last.text + s.text) else out += s
        }
        return out
    }
    private val plainLanguages = "plain plaintext text txt none raw output".split(' ').toSet()
    private val hashCommentLanguages = "py python py3 python3 sh bash zsh shell shellscript console terminal yml yaml toml rb ruby r pl perl dockerfile docker containerfile makefile mk conf ini env dotenv properties graphql gql".split(' ').toSet()
    private val sqlCommentLanguages = setOf("sql", "lua")
    private val htmlCommentLanguages = "html htm xml svg md mdx markdown".split(' ').toSet()
    private val codeKeywords = (
        "abstract actor as async await break by case catch chan class companion const constructor continue create data def default defer delete do done elif else enum esac except export extends extension false fallthrough fi final finally fn for from fun function go group guard if impl implements import in init inline insert interface internal into is join lambda lateinit let limit local match mod mut namespace new nil none null object open operator order out override package pass private protected protocol pub public raise readonly record ref reified return sealed select self set static struct super suspend switch table then this throw throws trait true try type typealias typeof undefined update use val value values var void when where while with yield None True False SELECT FROM WHERE INSERT UPDATE DELETE JOIN CREATE TABLE INTO VALUES ORDER BY GROUP LIMIT AND OR NOT NULL"
    ).split(' ').toSet()
    fun tokenizeCode(code: String, language: String? = null): List<CodeToken> {
        if (code.isEmpty()) return emptyList()
        val lang = language?.trim()?.substringBefore(' ')?.lowercase().orEmpty()
        if (code.length > MAX_HIGHLIGHT_CHARS || lang in plainLanguages) return listOf(CodeToken(code, TokenKind.Plain))
        val out = ArrayList<CodeToken>()
        fun push(text: String, kind: TokenKind) {
            if (text.isEmpty()) return
            val last = out.lastOrNull()
            if (last != null && last.kind == kind) out[out.size - 1] = CodeToken(last.text + text, kind) else out += CodeToken(text, kind)
        }
        if (lang == "diff" || lang == "patch") {
            val lines = code.split('\n')
            lines.forEachIndexed { idx, line -> val kind = when {
                    line.startsWith("@@") -> TokenKind.Keyword
                    line.startsWith("+") && !line.startsWith("+++") -> TokenKind.String
                    line.startsWith("-") && !line.startsWith("---") -> TokenKind.Number
                    line.startsWith("#") || line.startsWith("index ") || line.startsWith("diff ") -> TokenKind.Comment
                    else -> TokenKind.Plain
                }
                push(if (idx < lines.lastIndex) "$line\n" else line, kind)
            }
            return out
        }
        val hashComments = lang in hashCommentLanguages
        val sqlComments = lang in sqlCommentLanguages
        val htmlComments = lang in htmlCommentLanguages
        val slashComments = !hashComments && !htmlComments && lang != "json"
        val n = code.length
        var i = 0
        while (i < n) {
            val c = code[i]
            val lineEnd = code.indexOf('\n', i).let { if (it == -1) n else it }
            if ((c == '#' && (hashComments || (i == 0 && i + 1 < n && code[i + 1] == '!'))) || (sqlComments && c == '-' && i + 1 < n && code[i + 1] == '-') || (slashComments && c == '/' && i + 1 < n && code[i + 1] == '/')) {
                push(code.substring(i, lineEnd), TokenKind.Comment); i = lineEnd; continue
            }
            if (htmlComments && code.startsWith("<!--", i)) {
                val end = code.indexOf("-->", i + 4).let { if (it == -1) n else it + 3 }
                push(code.substring(i, end), TokenKind.Comment); i = end; continue
            }
            if (slashComments && c == '/' && i + 1 < n && code[i + 1] == '*') {
                val end = code.indexOf("*/", i + 2).let { if (it == -1) n else it + 2 }
                push(code.substring(i, end), TokenKind.Comment); i = end; continue
            }
            if ((c == '"' || c == '\'') && i + 2 < n && code[i + 1] == c && code[i + 2] == c) {
                val close = code.indexOf("$c$c$c", i + 3)
                if (close != -1) { push(code.substring(i, close + 3), TokenKind.String); i = close + 3; continue }
            }
            if (c == '"' || c == '\'' || c == '`') {
                val maxEnd = if (c == '`') n else lineEnd
                var j = i + 1
                var closed = -1
                while (j < maxEnd) {
                    val ch = code[j]
                    if (ch == '\\' && j + 1 < maxEnd) { j += 2; continue }
                    if (ch == c) { closed = j + 1; break }
                    j++
                }
                if (closed != -1) { push(code.substring(i, closed), TokenKind.String); i = closed; continue }
            }
            if (c == '@' && i + 1 < n && (code[i + 1].isLetter() || code[i + 1] == '_')) {
                var j = i + 1
                while (j < n && (code[j].isLetterOrDigit() || code[j] == '_')) j++
                push(code.substring(i, j), TokenKind.Type); i = j; continue
            }
            val prev = if (i > 0) code[i - 1] else '\u0000'
            if (c.isDigit() && !prev.isLetterOrDigit() && prev != '_') {
                var j = i + 1
                if (c == '0' && j < n && code[j] in "xXbB") {
                    j++; while (j < n && (code[j].isLetterOrDigit() || code[j] == '_')) j++
                } else {
                    while (j < n && (code[j].isDigit() || code[j] == '_')) j++
                    if (j + 1 < n && code[j] == '.' && code[j + 1].isDigit()) { j++; while (j < n && (code[j].isDigit() || code[j] == '_')) j++ }
                    if (j < n && code[j] in "eE") {
                        var k = j + 1
                        if (k < n && code[k] in "+-") k++
                        if (k < n && code[k].isDigit()) { j = k + 1; while (j < n && (code[j].isDigit() || code[j] == '_')) j++ }
                    }
                    while (j < n && code[j] in "fFdDlLuU") j++
                }
                push(code.substring(i, j), TokenKind.Number); i = j; continue
            }
            if (c.isLetter() || c == '_' || c == '$') {
                var j = i + 1
                while (j < n && (code[j].isLetterOrDigit() || code[j] == '_' || code[j] == '$')) j++
                val word = code.substring(i, j)
                val kind = when {
                    word in codeKeywords -> TokenKind.Keyword
                    word[0].isUpperCase() && word.any { it.isLowerCase() } -> TokenKind.Type
                    else -> TokenKind.Plain
                }
                push(word, kind); i = j; continue
            }
            push(c.toString(), TokenKind.Plain); i++
        }
        return out
    }
}
object JsonWidget {
    const val MAX_DEPTH = 32
    private const val MAX_NODES = 512
    enum class Direction { Column, Row, ColumnReverse, RowReverse }
    enum class BorderKind { None, Solid, Dashed, Dotted }
    enum class StatusKind { Success, Error, Warning, Info }
    enum class BadgeVariant { Default, Muted, Success, Warning, Danger, Info, Accent }
    enum class Trend { Up, Down, Flat }
    enum class CalloutTone { Info, Success, Warning, Danger }
    enum class TimelineStatus { Done, Active, Error, Pending }
    sealed interface ToneColor {
        data object Accent : ToneColor; data object Success : ToneColor; data object Warning : ToneColor
        data object Danger : ToneColor; data object Info : ToneColor; data object Muted : ToneColor
        data object Purple : ToneColor; data class Hex(val argb: Long) : ToneColor
    }
    data class Bar(val label: String, val value: Double, val valueLabel: String, val fraction: Float, val color: ToneColor?)
    data class ColumnSpec(val header: String, val key: String, val widthDp: Int?)
    data class TimelineItem(val title: String, val description: String?, val status: TimelineStatus)
    sealed interface Node {
        data class Box(val direction: Direction, val paddingDp: Int?, val gapDp: Int?, val border: BorderKind, val children: List<Node>) : Node
        data class Card(val title: String?, val paddingDp: Int?, val children: List<Node>) : Node
        data class Text(val text: String, val bold: Boolean, val color: ToneColor?, val children: List<Node>) : Node
        data class Heading(val text: String, val level: Int, val children: List<Node>) : Node
        data class Divider(val title: String?) : Node
        data object Newline : Node
        data object Spacer : Node
        data class KeyValue(val label: String, val value: String) : Node
        data class StatusLine(val text: String, val status: StatusKind) : Node
        data class Badge(val label: String, val variant: BadgeVariant) : Node
        data class Metric(val label: String?, val value: String?, val trend: Trend?) : Node
        data class ProgressBar(val progress: Float, val percent: Int, val label: String?, val widthDp: Int?) : Node
        data class BarChart(val bars: List<Bar>) : Node
        data class Sparkline(val points: List<Double>, val min: Double, val max: Double, val summary: String, val color: ToneColor?) : Node
        data class Table(val columns: List<ColumnSpec>, val rows: List<List<String>>, val headerColor: ToneColor?) : Node
        data class ListBlock(val items: List<String>, val ordered: Boolean) : Node
        data class Callout(val tone: CalloutTone, val title: String?, val content: String?, val children: List<Node>) : Node
        data class Timeline(val items: List<TimelineItem>) : Node
    }
    private data class RawSpec(val type: String, val props: JsonObject, val children: List<String>)
    fun parse(rawJson: String): Node? {
        var body = rawJson.trim()
        if (body.startsWith("<json-render>")) {
            if (!body.endsWith("</json-render>")) return null
            body = body.removePrefix("<json-render>").removeSuffix("</json-render>").trim()
        }
        val parsed = body.takeIf { it.isNotEmpty() }?.let { runCatching { Json.parseToJsonElement(it) as? JsonObject }.getOrNull() } ?: return null
        val rootId = parsed.string("root")?.trim().orEmpty()
        val rawElements = parsed["elements"] as? JsonObject ?: return null
        if (rootId.isEmpty() || rootId !in rawElements) return null
        val specs = HashMap<String, RawSpec>()
        for ((id, el) in rawElements) {
            val obj = el as? JsonObject ?: continue
            val type = obj.string("type")?.trim()?.takeIf { it.isNotEmpty() } ?: continue
            val props = obj["props"] as? JsonObject ?: JsonObject(emptyMap())
            val children = (obj["children"] as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content?.takeIf(String::isNotEmpty) }.orEmpty()
            specs[id] = RawSpec(type, props, children)
        }
        if (rootId !in specs) return null
        val visited = HashSet<String>()
        var budget = MAX_NODES
        fun build(id: String, depth: Int): Node? {
            if (depth > MAX_DEPTH || budget <= 0 || !visited.add(id)) return null
            val spec = specs[id] ?: return null
            budget--
            return buildNode(spec.type, spec.props, spec.children.mapNotNull { build(it, depth + 1) })
        }
        return build(rootId, 0)
    }
    private fun buildNode(type: String, props: JsonObject, children: List<Node>): Node? = when (type) {
        "Box" -> Node.Box(
            direction = when (props.norm("flexDirection")) { "row" -> Direction.Row; "row-reverse" -> Direction.RowReverse; "column-reverse" -> Direction.ColumnReverse; else -> Direction.Column },
            paddingDp = spaceDp(props["padding"]),
            gapDp = spaceDp(props["gap"]),
            border = when (val b = props.norm("borderStyle")) { null, "", "none" -> BorderKind.None; "dashed" -> BorderKind.Dashed; "dotted" -> BorderKind.Dotted; else -> if (b.isNotEmpty()) BorderKind.Solid else BorderKind.None },
            children = children,
        )
        "Card" -> props.string("title")?.trim()?.ifEmpty { null }.let { if (it == null && children.isEmpty()) null else Node.Card(it, spaceDp(props["padding"]), children) }
        "Text" -> scalar(props["text"]).orEmpty().let { if (it.isEmpty() && children.isEmpty()) null else Node.Text(it, props.bool("bold") == true, toneColor(props["color"]), children) }
        "Heading" -> scalar(props["text"]).orEmpty().let { if (it.isEmpty() && children.isEmpty()) null else Node.Heading(it, (props.number("level")?.toInt() ?: 3).coerceIn(1, 6), children) }
        "Divider" -> Node.Divider(props.string("title")?.trim()?.ifEmpty { null })
        "Newline" -> Node.Newline
        "Spacer" -> Node.Spacer
        "KeyValue" -> scalar(props["label"])?.takeIf { it.isNotBlank() }?.let { Node.KeyValue(it, scalar(props["value"]).orEmpty()) }
        "StatusLine" -> scalar(props["text"])?.takeIf { it.isNotBlank() }?.let {
            Node.StatusLine(it, when (props.norm("status")) { "success" -> StatusKind.Success; "error" -> StatusKind.Error; "warning" -> StatusKind.Warning; else -> StatusKind.Info })
        }
        "Badge" -> (scalar(props["label"]) ?: scalar(props["text"]))?.takeIf { it.isNotBlank() }?.let {
            Node.Badge(it, when (props.norm("variant")) {
                "muted", "secondary" -> BadgeVariant.Muted; "success", "good", "ok" -> BadgeVariant.Success; "warning", "warn" -> BadgeVariant.Warning
                "error", "danger", "bad" -> BadgeVariant.Danger; "info" -> BadgeVariant.Info; "accent", "primary" -> BadgeVariant.Accent; else -> BadgeVariant.Default
            })
        }
        "Metric" -> {
            val label = scalar(props["label"])?.takeIf { it.isNotBlank() }
            val value = scalar(props["value"])?.takeIf { it.isNotBlank() }
            if (label == null && value == null) null else Node.Metric(label, value, when (props.norm("trend")) { "up" -> Trend.Up; "down" -> Trend.Down; "flat", "neutral" -> Trend.Flat; else -> null })
        }
        "ProgressBar" -> props.number("progress")?.let { raw -> val ratio = raw.coerceIn(0.0, 1.0).toFloat()
            Node.ProgressBar(ratio, round(ratio * 100f).toInt(), scalar(props["label"])?.trim()?.ifEmpty { null }, widthDp(props["width"]))
        }
        "BarChart" -> (props["data"] as? JsonArray)?.mapNotNull { el -> val o = el as? JsonObject ?: return@mapNotNull null
            Triple(scalar(o["label"]) ?: return@mapNotNull null, o.number("value") ?: return@mapNotNull null, toneColor(o["color"]))
        }?.takeIf { it.isNotEmpty() }?.let { rawItems -> val max = rawItems.maxOf { it.second.coerceAtLeast(0.0) }
            val total = rawItems.sumOf { it.second.coerceAtLeast(0.0) }
            val showPct = props.bool("showPercentage") == true
            Node.BarChart(rawItems.map { (label, v, color) -> val clamped = v.coerceAtLeast(0.0)
                val fraction = if (max > 0.0) (clamped / max).toFloat().coerceIn(0f, 1f) else 0f
                val sharePct = if (total > 0.0) round((clamped / total) * 100.0).toInt() else 0
                val valueLabel = if (showPct) (if (abs(total - 100.0) < 0.5 || (rawItems.size == 1 && clamped <= 100.0)) "${round(clamped).toInt()}%" else "${formatNum(v)} ($sharePct%)") else formatNum(v)
                Bar(label, v, valueLabel, fraction, color)
            })
        }
        "Sparkline" -> (props["data"] as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.takeIf { p -> !p.isString }?.doubleOrNull?.takeIf(Double::isFinite) }?.takeIf { it.isNotEmpty() }?.let { nums ->
            val min = nums.min(); val max = nums.max()
            Node.Sparkline(nums, min, max, "Sparkline from ${formatNum(nums.first())} to ${formatNum(nums.last())} (min ${formatNum(min)}, max ${formatNum(max)})", toneColor(props["color"]))
        }
        "Table" -> {
            val cols = (props["columns"] as? JsonArray)?.mapNotNull { el -> val o = el as? JsonObject ?: return@mapNotNull null
                val key = o.string("key")?.trim()?.takeIf { it.isNotEmpty() } ?: return@mapNotNull null
                ColumnSpec(scalar(o["header"]) ?: key, key, widthDp(o["width"]))
            }.orEmpty()
            val rawRows = props["rows"] as? JsonArray
            if (cols.isEmpty() || rawRows == null) null else Node.Table(cols, rawRows.mapNotNull { el -> val o = el as? JsonObject ?: return@mapNotNull null
                cols.map { col -> val v = o[col.key]; scalar(v) ?: if (v == null || v is JsonNull) "" else v.toString() }
            }, toneColor(props["headerColor"]))
        }
        "List" -> (props["items"] as? JsonArray)?.mapNotNull(::scalar)?.takeIf { it.isNotEmpty() }?.let { Node.ListBlock(it, props.bool("ordered") == true) }
        "Callout" -> {
            val title = scalar(props["title"])?.takeIf { it.isNotBlank() }
            val content = scalar(props["content"])?.takeIf { it.isNotBlank() }
            if (title == null && content == null && children.isEmpty()) null else Node.Callout(when (props.norm("type")) {
                "tip", "success", "good" -> CalloutTone.Success; "warning", "warn" -> CalloutTone.Warning
                "caution", "error", "danger", "bad" -> CalloutTone.Danger; else -> CalloutTone.Info
            }, title, content, children)
        }
        "Timeline" -> (props["items"] as? JsonArray)?.mapNotNull { el -> val o = el as? JsonObject ?: return@mapNotNull null
            val title = scalar(o["title"])?.takeIf { it.isNotBlank() } ?: return@mapNotNull null
            TimelineItem(title, scalar(o["description"])?.takeIf { it.isNotBlank() }, when (o.norm("status")) {
                "completed", "done", "success" -> TimelineStatus.Done; "in_progress", "active", "working", "current" -> TimelineStatus.Active
                "error", "failed" -> TimelineStatus.Error; else -> TimelineStatus.Pending
            })
        }?.takeIf { it.isNotEmpty() }?.let(Node::Timeline)
        else -> if (children.isNotEmpty()) Node.Box(Direction.Column, null, null, BorderKind.None, children) else null
    }
    private fun JsonObject.string(k: String) = (this[k] as? JsonPrimitive)?.takeIf { it !is JsonNull && it.isString }?.content
    private fun JsonObject.norm(k: String) = string(k)?.trim()?.lowercase()
    private fun JsonObject.bool(k: String) = (this[k] as? JsonPrimitive)?.takeIf { !it.isString }?.booleanOrNull
    private fun JsonObject.number(k: String) = (this[k] as? JsonPrimitive)?.takeIf { !it.isString }?.doubleOrNull?.takeIf(Double::isFinite)
    private fun scalar(el: JsonElement?): String? {
        val p = el as? JsonPrimitive ?: return null
        if (p is JsonNull) return null
        if (p.isString) return p.content
        p.booleanOrNull?.let { return if (it) "true" else "false" }
        val d = p.doubleOrNull?.takeIf(Double::isFinite) ?: return null
        val asLong = d.toLong()
        return if (d == asLong.toDouble()) asLong.toString() else p.content
    }
    private fun formatNum(n: Double): String {
        val asLong = n.toLong()
        return if (n == asLong.toDouble()) asLong.toString() else formatDecimals(n, 2).trimEnd('0').trimEnd('.').ifEmpty { "0" }
    }
    private fun spaceDp(el: JsonElement?): Int? {
        val p = (el as? JsonPrimitive)?.takeUnless { it is JsonNull } ?: return null
        if (p.isString) return when (val s = p.content.trim().lowercase()) {
            "none", "0" -> 0; "xs", "sm", "small" -> 6; "md", "medium" -> 10; "lg", "large", "xl" -> 16
            else -> s.removeSuffix("px").toDoubleOrNull()?.takeIf { it >= 0 }?.let { round(it).toInt().coerceAtMost(64) }
        }
        val n = p.doubleOrNull?.takeIf { it.isFinite() && it >= 0.0 } ?: return null
        return if (n == 0.0) 0 else if (n <= 6.0) round(n * 4.0).toInt() else round(n).toInt().coerceAtMost(64)
    }
    private fun widthDp(el: JsonElement?): Int? {
        val p = (el as? JsonPrimitive)?.takeUnless { it is JsonNull } ?: return null
        if (p.isString) return p.content.trim().lowercase().removeSuffix("px").toDoubleOrNull()?.takeIf { it > 0.0 }?.let { round(it).toInt() }
        return p.intOrNull?.takeIf { it > 0 } ?: p.doubleOrNull?.takeIf { it.isFinite() && it > 0.0 }?.let { round(it).toInt() }
    }
    private fun toneColor(el: JsonElement?): ToneColor? {
        val raw = (el as? JsonPrimitive)?.takeIf { it !is JsonNull && it.isString }?.content?.trim()?.takeIf { it.isNotEmpty() } ?: return null
        return when (raw.lowercase()) {
            "accent", "orange", "brand" -> ToneColor.Accent; "success", "good", "green", "ok" -> ToneColor.Success
            "warning", "warn", "yellow", "amber" -> ToneColor.Warning; "error", "danger", "bad", "red" -> ToneColor.Danger
            "info", "blue", "cyan" -> ToneColor.Info; "muted", "secondary", "gray", "grey" -> ToneColor.Muted
            "purple", "violet" -> ToneColor.Purple; else -> parseHexColor(raw)?.let(ToneColor::Hex)
        }
    }
    private fun parseHexColor(s: String): Long? {
        if (!s.startsWith('#')) return null
        val hex = s.substring(1)
        return when (hex.length) {
            3 -> {
                val r = hex[0].digitToIntOrNull(16) ?: return null
                val g = hex[1].digitToIntOrNull(16) ?: return null
                val b = hex[2].digitToIntOrNull(16) ?: return null
                0xFF000000L or ((r * 17L) shl 16) or ((g * 17L) shl 8) or (b * 17L)
            }
            6 -> hex.toLongOrNull(16)?.let { 0xFF000000L or it }
            8 -> hex.toLongOrNull(16)?.let { ((it and 0xFFL) shl 24) or ((it ushr 8) and 0xFFFFFFL) }
            else -> null
        }
    }
}
