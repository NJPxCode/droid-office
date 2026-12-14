package ai.factory.droidoffice.core
import kotlinx.serialization.json.*
object ThreadView {
    const val WORKING = "Working · "
    const val NO_RESULT = "No result recorded in this session."
    const val NOT_LOADED = "Load earlier messages to see what this call was given and returned."
    const val IMAGE_PLACEHOLDER = "[Image attachment]"
    const val DIFF_CLAMP_LINES = 80
    private val planLine = Regex("""^\d+\.\s*\[(completed|in progress|in_progress|pending)]\s*(.*)$""")
    private val todoLine = Regex("""^\s*\d+[.)]\s*\[\s*([a-z _-]+?)\s*]\s*(.*)$""", RegexOption.IGNORE_CASE)
    private val hunkStart = Regex("""^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@""")
    private val worktreePath = Regex("""^.*?/\.droid-office/worktrees/[^/]+/(.+)$""")
    private val insideRepoInternals = Regex("""(^|/)\.(git|droid-office)(/|$)""")
    private val parentStep = Regex("""(^|/)\.\.(/|$)""")
    private val DELIVERABLE_EXTENSIONS = setOf("md", "markdown", "html", "htm", "png", "jpg", "jpeg", "gif", "webp", "svg")
    private const val STEP_LIMIT = 50
    private const val STEP_CHARS = 200
    sealed interface Segment {
        data class Exploration(val key: String, val tagId: String, val label: String, val live: Boolean, val status: String?, val running: String?, val blocks: List<ThreadBlock>, val sourceIds: List<String>) : Segment
        data class Card(val kind: ThreadCardKind, val block: ThreadBlock.Tools) : Segment
    }
    fun segments(a: ThreadRow.Activity): List<Segment> {
        if (a.blocks.isEmpty()) return emptyList()
        val firstId = a.id.removePrefix("activity:")
        if (a.blocks.none { it is ThreadBlock.Tools && it.card != null }) { return listOf(Segment.Exploration(a.id, firstId, a.label, a.live, a.status, running(a), a.blocks, a.sourceIds)) }
        val out = ArrayList<Segment>()
        val pending = ArrayList<ThreadBlock>()
        var explorationCount = 0
        fun flush() {
            if (pending.isEmpty()) return
            val slice = pending.toList(); pending.clear()
            val index = explorationCount++
            val firstBlockId = when (val first = slice.first()) { is ThreadBlock.Thought -> first.id; is ThreadBlock.Tools -> first.id.removePrefix("tools:") }
            val toolsBlocks = slice.filterIsInstance<ThreadBlock.Tools>()
            val actions = toolsBlocks.flatMap { it.actions }
            val label = when (toolsBlocks.size) {
                0 -> "Thought"; 1 -> toolsBlocks.single().label
                else -> toolsBlocks.flatMap { it.label.split(" · ") }.map { it.trim() }.filter { it.isNotEmpty() }.distinct().take(3).joinToString(" · ").ifEmpty { "Thought" }
            }
            val live = slice.any { it.live }
            val cancelled = actions.count { it.state == ActivityState.Cancelled && it.causedBy == null }
            val noResult = actions.count { it.state == ActivityState.Incomplete }
            val status = listOfNotNull(if (cancelled > 0) "$cancelled cancelled" else null, if (noResult > 0) "$noResult no result" else null).joinToString(" · ").ifEmpty { null }
            val runningTitle = if (live) actions.lastOrNull { it.state == ActivityState.Working }?.title?.takeIf { it != label } else null
            val ids = slice.flatMap { when (it) { is ThreadBlock.Thought -> listOf(it.id); is ThreadBlock.Tools -> it.actions.map { act -> act.id } } }
            out += Segment.Exploration(if (index == 0) a.id else "activity:$firstBlockId", if (index == 0) firstId else firstBlockId, label, live, status, runningTitle, slice, ids)
        }
        for (b in a.blocks) {
            val card = (b as? ThreadBlock.Tools)?.card
            if (card != null) { flush(); out += Segment.Card(card, b) } else pending += b
        }
        flush()
        return out
    }
    sealed interface Item {
        data class One(val segment: Segment) : Item
        data class Group(val group: ThreadToolGroup, val segments: List<Segment>) : Item
    }
    private fun Segment.firstBlockId(): String = when (this) { is Segment.Card -> block.id; is Segment.Exploration -> blocks.first().id }
    fun items(a: ThreadRow.Activity, segments: List<Segment>): List<Item> {
        if (a.groups.isEmpty()) return segments.map(Item::One)
        val groupOf = buildMap { for (g in a.groups) for (id in g.blockIds) put(id, g) }
        val out = ArrayList<Item>()
        for (seg in segments) {
            val group = groupOf[seg.firstBlockId()]
            val last = out.lastOrNull()
            when {
                group == null -> out += Item.One(seg)
                last is Item.Group && last.group.id == group.id -> out[out.lastIndex] = last.copy(segments = last.segments + seg)
                else -> out += Item.Group(group, listOf(seg))
            }
        }
        return out
    }
    fun deliverable(path: String): Boolean = path.trim().substringAfterLast('/').substringAfterLast('.', "").lowercase() in DELIVERABLE_EXTENSIONS
    fun numbered(change: ThreadFileChange): Boolean = change.lines.any { it.oldLine != null || it.newLine != null }
    fun targetLine(change: ThreadFileChange): Int? {
        change.lines.firstOrNull { it.newLine != null || it.oldLine != null }?.let { return it.newLine ?: it.oldLine }
        for (line in change.lines) {
            if (line.kind != DiffLineKind.Hunk) continue
            val m = hunkStart.find(line.text) ?: continue
            val new = m.groupValues[2].toInt(); val old = m.groupValues[1].toInt()
            if (new > 0) return new; if (old > 0) return old
        }
        return null
    }
    fun workspacePath(raw: String, floorDir: String?): String? {
        val norm = raw.trim().replace('\\', '/')
        if (norm.isEmpty()) return null
        val candidate = worktreePath.find(norm)?.groupValues?.get(1) ?: run {
            if (!norm.startsWith("/")) return@run norm
            val floor = floorDir?.trim()?.replace('\\', '/')?.trimEnd('/')
            if (floor.isNullOrEmpty() || !norm.startsWith("$floor/")) return null
            norm.substring(floor.length + 1)
        }
        val rel = candidate.removePrefix("./").trimEnd('/')
        if (rel.isEmpty() || rel.startsWith("/") || Regex("^[a-zA-Z]:").containsMatchIn(rel)) return null
        if (parentStep.containsMatchIn(rel) || insideRepoInternals.containsMatchIn(rel)) return null
        return rel
    }
    fun latestPlan(entries: List<ThreadEntry>, busy: Boolean): ActivePlan? {
        var steps: List<PlanStep>? = null; var planSeq = -1L
        for (i in entries.indices.reversed()) {
            val e = entries[i]
            if (e.kind == ThreadKind.Todo) { steps = parseThreadPlan(e.text.orEmpty()); planSeq = e.seq; break }
            if (e.kind == ThreadKind.Tool && !e.error && toolLeaf(e.name) in setOf("todowrite", "todo_write", "update_plan")) {
                val rawTodos = parseObject(e.input)?.get("todos") ?: continue
                steps = parseTodoItems(rawTodos); planSeq = e.seq; break
            }
        }
        val list = steps?.takeIf { it.isNotEmpty() } ?: return null
        val done = list.count { it.done }
        val allDone = done == list.size
        val stale = allDone && !busy && entries.any { it.seq > planSeq && it.kind == ThreadKind.Text && it.role == ThreadRole.User }
        return ActivePlan(list, done, list.size, list.firstOrNull { it.active }?.text, allDone, stale)
    }
    fun fallbackPlan(todos: TodoProgress?): ActivePlan? {
        val t = todos?.takeIf { it.total > 0 && it.done in 0 until it.total } ?: return null
        val current = t.current?.trim()?.takeIf { it.isNotEmpty() }
        val steps = buildList {
            if (t.done > 0) add(PlanStep(true, false, if (t.done == 1) "1 completed item" else "${t.done} completed items"))
            if (current != null) add(PlanStep(false, true, current))
            val rem = t.total - t.done - (if (current != null) 1 else 0)
            if (rem > 0) add(PlanStep(false, false, if (rem == 1) "1 pending item" else "$rem pending items"))
        }
        return ActivePlan(steps, t.done, t.total, current, false, false)
    }
    private fun parseThreadPlan(text: String) = text.split('\n').mapNotNull { raw -> val m = planLine.matchEntire(raw.trim()) ?: return@mapNotNull null
        val st = m.groupValues[1]
        PlanStep(st == "completed", st.replace('_', ' ') == "in progress", m.groupValues[2].trim())
    }
    private fun parseTodoItems(rawTodos: JsonElement): List<PlanStep> {
        fun statusOf(raw: String?) = when (raw?.trim()?.lowercase()?.replace(Regex("[\\s-]+"), "_")) { "completed" -> "completed"; "in_progress" -> "in_progress"; else -> "pending" }
        val parsed = when {
            rawTodos is JsonArray -> rawTodos.mapNotNull { el -> val obj = el as? JsonObject ?: return@mapNotNull null
                val content = (obj["content"] as? JsonPrimitive)?.takeIf { it.isString }?.content?.trim().orEmpty()
                if (content.isEmpty()) null else statusOf((obj["status"] as? JsonPrimitive)?.contentOrNull) to content
            }
            rawTodos is JsonPrimitive && rawTodos.isString -> rawTodos.content.split('\n').mapNotNull { line -> val m = todoLine.matchEntire(line) ?: return@mapNotNull null
                val content = m.groupValues[2].trim()
                if (content.isEmpty()) null else statusOf(m.groupValues[1]) to content
            }
            else -> emptyList()
        }
        return parsed.take(STEP_LIMIT).map { (st, c) -> PlanStep(st == "completed", st == "in_progress", if (c.length > STEP_CHARS) "${c.take(STEP_CHARS - 1).trimEnd()}…" else c) }
    }
    private fun parseObject(raw: String?) = raw?.takeIf { it.isNotBlank() }?.let { runCatching { Json.parseToJsonElement(it) as? JsonObject }.getOrNull() }
    private fun toolLeaf(raw: String?): String {
        val name = raw.orEmpty()
        val afterMcp = Regex("^mcp__[^_]+(?:_[^_]+)*?__(.+)$").find(name)?.groupValues?.get(1) ?: name.split(Regex("__+")).lastOrNull() ?: name
        return afterMcp.split('.', ':', '/').lastOrNull().orEmpty().lowercase()
    }
    fun outputText(entry: ThreadEntry, pictures: Boolean = true): String? {
        val output = entry.output ?: return null
        return if (!pictures || entry.images.isEmpty()) output else output.split('\n').filter { it != IMAGE_PLACEHOLDER }.joinToString("\n").trim()
    }
    fun rowOf(rows: List<ThreadRow>, entryId: String): Int = rows.indexOfFirst { it.id == entryId || entryId in it.sourceIds }
    fun showJump(follow: Boolean, stuck: Boolean, canScrollForward: Boolean): Boolean = canScrollForward && (!follow || stuck)
    fun shouldFoldActivity(segments: List<ThreadSegment>, groupToolSteps: Boolean): Boolean = groupToolSteps && segments.size > 1
    fun line(a: ThreadRow.Activity, asking: Boolean): String = if (a.live && !asking) WORKING + a.label else a.label
    fun running(a: ThreadRow.Activity): String? = a.running?.takeIf { a.live && it != a.label }
    sealed interface Detail {
        data object NotLoaded : Detail
        data class Shown(val arguments: Pair<String, String>?, val result: String, val output: String, val recorded: Boolean, val images: List<ThreadImage> = emptyList()) : Detail
    }
    fun detail(action: ThreadModelAction, entry: ThreadEntry?, pictures: Boolean = true): Detail =
        if (entry == null) Detail.NotLoaded else Detail.Shown(action.arguments?.let { it.label to it.text(entry.input) }, action.result, outputText(entry, pictures) ?: NO_RESULT, entry.output != null, if (pictures) entry.images else emptyList())
    fun thought(block: ThreadBlock.Thought, entry: ThreadEntry?): String = entry?.text ?: block.preview
    object Open {
        private const val SOURCE = "source:"
        private fun isSourceOpen(sourceIds: List<String>, choices: Map<String, Boolean>) = sourceIds.any { choices[SOURCE + it] == true }
        private fun flip(key: String, sourceIds: List<String>, next: Boolean) = buildMap { put(key, next); for (id in sourceIds) put(SOURCE + id, next) }
        fun activity(a: ThreadRow.Activity, choices: Map<String, Boolean>): Boolean = choices[a.id] ?: (isSourceOpen(a.sourceIds, choices) || a.open)
        fun block(b: ThreadBlock, choices: Map<String, Boolean>): Boolean = choices[b.id] ?: b.open
        fun action(a: ThreadModelAction, choices: Map<String, Boolean>): Boolean = choices[a.id] ?: a.open
        fun change(key: String, change: ThreadFileChange, choices: Map<String, Boolean>): Boolean = choices[key] ?: change.open ?: !change.generated
        fun group(g: ThreadToolGroup, choices: Map<String, Boolean>): Boolean = choices[g.id] ?: g.open
        fun command(a: ThreadModelAction, choices: Map<String, Boolean>): Boolean = choices[a.id] ?: (a.state == ActivityState.Failed || a.open)
        fun exploration(seg: Segment.Exploration, defaultOpen: Boolean, choices: Map<String, Boolean>): Boolean = choices[seg.key] ?: (isSourceOpen(seg.sourceIds, choices) || defaultOpen)
        fun toggleExploration(seg: Segment.Exploration, defaultOpen: Boolean, choices: Map<String, Boolean>): Map<String, Boolean> = flip(seg.key, seg.sourceIds, !exploration(seg, defaultOpen, choices))
        fun foldedActivity(a: ThreadRow.Activity, segments: List<ThreadSegment>, hasPending: Boolean, asking: Boolean, choices: Map<String, Boolean>): Boolean = choices[a.id] ?: when {
                a.sourceIds.any { choices[SOURCE + it] == true } -> true
                a.sourceIds.any { choices[SOURCE + it] == false } -> false
                segments.any { choices[it.id] == true } -> true
                else -> (a.open || hasPending) && !asking
            }
        fun toggleFolded(a: ThreadRow.Activity, currentOpen: Boolean): Map<String, Boolean> = flip(a.id, a.sourceIds, !currentOpen)
        fun toggle(a: ThreadRow.Activity, choices: Map<String, Boolean>): Map<String, Boolean> = flip(a.id, a.sourceIds, !activity(a, choices))
    }
}
