package ai.factory.droidoffice.core
import kotlinx.serialization.json.*
data class PendingAsk(val worker: WorkerInfo, val menu: Menu?)
object Asks {
    private val GENERIC = Regex("""\bis asking the user\b|\basking (you|the user) \d+ question""", RegexOption.IGNORE_CASE)
    private val ASK_TOOLS = setOf("AskUser", "AskUserQuestion", "request_user_input")
    private val QUESTION_LINE = Regex("""^\s*(?:\d+[.)]\s*)?\[question]\s*(.+)$""")
    private val OPTION_LINE = Regex("""^\s*\[option]\s*(.+)$""")
    private val MULTI = Regex("""\s*\(multi\)\s*$""", RegexOption.IGNORE_CASE)
    private val TRAILING_WORD = Regex("""\s+\S*$""")
    private val WHITESPACE = Regex("""\s+""")
    private val REVIEW_ANSWER = Regex("""^→\s*(.*)$""")
    private val RISK = Regex("^(low|medium|high)$")
    private const val STEP_LABEL = 28
    data class Asked(val question: String, val options: List<String>, val multiSelect: Boolean = false, val topic: String? = null)
    enum class StepState { Done, Current, Upcoming }
    data class Step(val label: String, val state: StepState, val answer: String? = null, val review: Boolean = false)
    fun queue(workers: Collection<WorkerInfo>, screens: Map<String, ScreenState>): List<PendingAsk> = workers.filter { it.state == WorkerStatus.NeedsInput }
            .sortedWith(compareBy<WorkerInfo> { it.waitingSince ?: Long.MAX_VALUE }.thenBy { it.createdAt }.thenBy { it.id })
            .map { PendingAsk(it, menu(it, screens[it.id])) }
    fun menu(w: WorkerInfo, screen: ScreenState?): Menu? = when {
        w.isCloud -> w.cloud?.menu
        w.isShell || screen == null -> null
        else -> Choices.read(screen)
    }
    fun canAnswer(w: WorkerInfo, screen: ScreenState?): Boolean = w.state == WorkerStatus.NeedsInput && !w.isShell && menu(w, screen) != null
    fun context(w: WorkerInfo): String? = (Workers.title(w) ?: w.prompt?.lineSequence()?.firstOrNull { it.isNotBlank() })?.trim()?.take(140)?.takeIf { it.isNotBlank() }
    fun question(ask: PendingAsk, entries: List<ThreadEntry> = emptyList()): String = ask.worker.ask?.takeIf { it.isPermission }?.let(::permissionLine)
            ?: matching(pending(ask.worker.ask, entries), ask.menu)?.question
            ?: ask.menu?.question
            ?: Workers.detail(ask.worker)?.takeUnless(::generic)
            ?: "${ask.worker.name.ifBlank { "It" }} is waiting on an answer"
    fun generic(text: String): Boolean = GENERIC.containsMatchIn(text)
    fun questions(entries: List<ThreadEntry>): List<Asked> {
        val call = entries.lastOrNull { it.kind == ThreadKind.Tool && it.name in ASK_TOOLS }?.takeIf { it.output == null } ?: return emptyList()
        val o = call.input?.trim()?.takeIf { it.startsWith("{") }?.let { runCatching { OfficeJson.parseToJsonElement(it) as? JsonObject }.getOrNull() } ?: return emptyList()
        (o["questionnaire"] as? JsonPrimitive)?.takeIf { it.isString }?.content?.let { text -> val out = ArrayList<Asked>()
            var q: String? = null; val opts = ArrayList<String>(); var lastOpt = false; var cont = false; var multi = false; var topic: String? = null
            fun flush() { q?.let { out += Asked(it.trim(), opts.map(String::trim), multi, topic) }; q = null; opts.clear(); multi = false; topic = null }
            for (line in text.lines()) {
                QUESTION_LINE.matchEntire(line)?.let {
                    flush(); multi = MULTI.containsMatchIn(it.groupValues[1]); q = it.groupValues[1].replace(MULTI, "").trim(); lastOpt = false; cont = true
                } ?: OPTION_LINE.matchEntire(line)?.let {
                    if (q != null) opts += it.groupValues[1].trim(); lastOpt = true
                } ?: run {
                    val trimmed = line.trimStart()
                    if (trimmed.startsWith("[topic]")) {
                        if (q != null) trimmed.removePrefix("[topic]").trim().takeIf { it.isNotEmpty() }?.let { topic = it }
                        lastOpt = false; cont = false
                    } else if (q != null) {
                        if (lastOpt && opts.isNotEmpty()) opts[opts.lastIndex] += "\n$line"
                        else if (cont) { if (MULTI.containsMatchIn(line)) multi = true; q += "\n${line.replace(MULTI, "")}" }
                    }
                }
            }
            flush()
            return out.filter { it.question.isNotEmpty() }
        }
        return (o["questions"] as? JsonArray).orEmpty().mapNotNull { q -> val qo = q as? JsonObject ?: return@mapNotNull null
            val text = (qo["question"] as? JsonPrimitive)?.takeIf { it.isString }?.content?.trim()?.ifEmpty { null } ?: return@mapNotNull null
            val opts = (qo["options"] as? JsonArray).orEmpty().mapNotNull { opt ->
                when (opt) { is JsonPrimitive -> opt.takeIf { it.isString }?.content; is JsonObject -> (opt["label"] as? JsonPrimitive)?.takeIf { it.isString }?.content; else -> null }?.trim()
            }
            val topic = listOf("header", "topic").firstNotNullOfOrNull { k -> (qo[k] as? JsonPrimitive)?.takeIf { it.isString }?.content?.trim()?.ifEmpty { null } }
            Asked(text, opts, (qo["multiSelect"] as? JsonPrimitive)?.booleanOrNull == true || (qo["multi_select"] as? JsonPrimitive)?.booleanOrNull == true, topic)
        }
    }
    fun asked(entries: List<ThreadEntry>, menu: Menu?): String? = matching(questions(entries), menu)?.question
    fun pending(ask: WorkerAsk?, entries: List<ThreadEntry>): List<Asked> = ask?.takeIf { it.kind == "question" && it.questions.isNotEmpty() }?.questions?.filter { it.question.isNotBlank() }
            ?.map { Asked(it.question.trim(), it.options.map(String::trim), it.multiSelect, it.topic?.trim()?.ifEmpty { null }) }
            ?: questions(entries)
    private fun stepLabel(asked: Asked): String {
        asked.topic?.trim()?.takeIf { it.isNotEmpty() }?.let { return it }
        val first = asked.question.lineSequence().first().trim()
        if (first.length <= STEP_LABEL) return first
        val cut = first.take(STEP_LABEL - 1)
        return cut.replace(TRAILING_WORD, "").ifEmpty { cut } + "…"
    }
    fun reviewAnswers(review: List<String>): List<Pair<String, String>> {
        val pairs = ArrayList<Pair<String, String>>(); val q = ArrayList<String>()
        for (raw in review) {
            val line = raw.trim()
            val ans = REVIEW_ANSWER.matchEntire(line)?.groupValues?.get(1)?.trim()
            when {
                ans != null && q.isEmpty() && pairs.isNotEmpty() -> if (ans.isNotEmpty()) pairs[pairs.lastIndex] = pairs.last().let { (qq, p) -> qq to if (p.isEmpty()) ans else "$p, $ans" }
                ans != null -> { pairs += q.joinToString(" ") to ans; q.clear() }
                line.isNotEmpty() -> q += line
            }
        }
        if (q.isNotEmpty()) pairs += q.joinToString(" ") to ""
        return pairs
    }
    fun steps(menu: Menu, entries: List<ThreadEntry>, ask: WorkerAsk?, answers: Map<Int, String> = emptyMap(), hasReview: Boolean = true): List<Step> {
        if (ask?.isPermission == true) return emptyList()
        val all = pending(ask, entries)
        if (all.isEmpty() || (all.size < 2 && menu.review == null)) return emptyList()
        val at = if (menu.review != null) all.size + 1 else matching(all, menu)?.let { all.indexOf(it) + 1 } ?: return emptyList()
        val reviewed = menu.review?.let(::reviewAnswers).orEmpty()
        val questionSteps = all.mapIndexed { i, asked -> val st = when { i + 1 < at -> StepState.Done; i + 1 == at -> StepState.Current; else -> StepState.Upcoming }
            val ans = if (st != StepState.Done) null else if (reviewed.size == all.size && reviewed[i].second.isNotEmpty()) reviewed[i].second else answers[i + 1]?.ifEmpty { null }
            Step(stepLabel(asked), st, ans)
        }
        return if (!hasReview && menu.review == null) questionSteps else questionSteps + Step("Review", if (menu.review != null) StepState.Current else StepState.Upcoming, review = true)
    }
    fun replySummary(display: Menu, choice: Int?, choices: List<Int>?, text: String?): String {
        fun label(n: Int) = display.choices.firstOrNull { it.number == n }?.label?.lineSequence()?.first()?.trim() ?: n.toString()
        val typed = text?.replace(WHITESPACE, " ")?.trim()?.ifEmpty { null }
        return if (choices != null) listOfNotNull(choices.joinToString(", ") { label(it) }.ifEmpty { null }, typed).joinToString(" + ") else typed ?: choice?.let(::label).orEmpty()
    }
    fun permissionLine(ask: WorkerAsk): String {
        val risk = ask.risk?.takeIf { RISK.matches(it) }?.let { "$it-risk " }.orEmpty()
        val what = if (ask.tool == "Execute") "command" else ask.tool.orEmpty()
        val detail = (ask.command ?: ask.file ?: ask.summary)?.let { ": $it" }.orEmpty()
        return "Approve $risk$what$detail"
    }
    private fun norm(s: String) = s.lowercase().replace(WHITESPACE, " ").trim().trimEnd('…', '.')
    private fun matching(all: List<Asked>, menu: Menu?): Asked? {
        if (all.isEmpty()) return null
        if (menu == null) return all.singleOrNull()
        val candidates = all.filter { a -> a.multiSelect == menu.multiSelect && a.options.size == menu.choices.size && menu.choices.all { c ->
                val label = norm(c.label)
                label.isNotEmpty() && a.options.getOrNull(c.number - 1)?.let(::norm).orEmpty().startsWith(label)
            }
        }
        if (candidates.size == 1) return candidates.single()
        return candidates.filter { a -> val q = menu.question?.let(::norm) ?: return@filter false
            val full = norm(a.question)
            full == q || full.endsWith(q)
        }.singleOrNull()
    }
    fun display(menu: Menu, entries: List<ThreadEntry>, ask: WorkerAsk? = null): Menu {
        if (menu.review != null) return menu
        if (ask?.isPermission == true) return menu.copy(question = permissionLine(ask))
        val asked = matching(pending(ask, entries), menu) ?: return menu
        return menu.copy(question = asked.question, choices = menu.choices.map { c -> val full = asked.options.getOrNull(c.number - 1)?.trim() ?: c.label; c.copy(label = full, description = c.description.takeIf { c.label == full }) })
    }
    fun liveLine(screen: ScreenState?): String? = screen?.lines
        ?.map { row -> row.joinToString("") { it.text }.trim('│', '┃', '║', '|', '╭', '╮', '╰', '╯', '─', ' ', '\u00A0') }
        ?.lastOrNull { it.isNotBlank() && it.any(Char::isLetterOrDigit) }
    fun buttonLabel(choice: Choice, max: Int = 22): String = "${choice.number} · ${if (choice.label.length <= max) choice.label else choice.label.take(max - 1).trimEnd() + "…"}"
    fun replyKeys(menu: Menu?, text: String): String? {
        val t = text.trim()
        if (menu == null || menu.multiSelect || t.isEmpty()) return null
        t.toIntOrNull()?.let { n -> menu.choices.firstOrNull { it.number == n }?.let { return Choices.keys(menu, it) } }
        return Choices.textKeys(menu, t)
    }
}
