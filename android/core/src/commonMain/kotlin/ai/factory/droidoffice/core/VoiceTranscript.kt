package ai.factory.droidoffice.core
/** What a call is doing right now, as `src/client/voice/call.ts` names it. */
enum class VoicePhase(val words: String) {
    Connecting("Connecting…"), Listening("Listening"), Hearing("Hearing you"), Speaking("Gemini is speaking"),
    Working("Orchestrator is working"), Waiting("Waiting on you"), Reconnecting("Reconnecting…");
    /** The owner could be talking: the phases muting and a missing mic change. */
    val quiet: Boolean get() = this == Listening || this == Hearing
    companion object {
        /** Mic level that counts as the owner talking, how long it must last, and how long hearing lingers after. */
        const val VOICE_LEVEL = 0.04f
        const val VOICE_ONSET_MS = 150L
        const val VOICE_TAIL_MS = 500L
        /** [sinceVoiceMs] is since the mic last heard the owner; [sinceHeardMs] since Gemini last transcribed them. */
        fun of(link: VoiceLink, speaking: Boolean, sinceVoiceMs: Long, sinceHeardMs: Long, muted: Boolean, ownerWaiting: Boolean, relayWorking: Boolean, waiting: Int): VoicePhase = when {
            link == VoiceLink.Connecting -> Connecting
            link == VoiceLink.Reconnecting -> Reconnecting
            speaking -> Speaking
            !muted && (sinceVoiceMs < VOICE_TAIL_MS || sinceHeardMs < VOICE_TAIL_MS) -> Hearing
            ownerWaiting -> Waiting
            relayWorking || waiting > 0 -> Working
            else -> Listening
        }
        /** The phase line under the call's title. */
        fun label(phase: VoicePhase, muted: Boolean, noMic: Boolean, reading: VoiceReading? = null): String = when {
            noMic && phase.quiet -> "Mic off · type to talk"
            muted && phase.quiet -> "Muted"
            phase == Speaking && reading != null -> "Reading the ${reading.words}"
            else -> phase.words
        }
        /** The call clock. */
        fun clock(ms: Long): String { val s = maxOf(0L, ms / 1000); return "${s / 60}:${(s % 60).toString().padStart(2, '0')}" }
        /** Elapsed work in coarse words, so the dock has one ticking clock. */
        fun lasted(ms: Long): String = if (ms < 60_000) "${maxOf(1L, (ms + 500) / 1000)}s" else "${ms / 60_000}m"
    }
}
/** The phase the header shows: it holds each one a moment so short gaps between turns don't flash. */
class VoicePhaseHold {
    private var shown = VoicePhase.Connecting
    private var at = Long.MIN_VALUE / 2
    fun show(next: VoicePhase, now: Long): VoicePhase {
        val urgent = next == VoicePhase.Connecting || next == VoicePhase.Reconnecting || shown == VoicePhase.Connecting || shown == VoicePhase.Reconnecting
        if (next != shown && (urgent || now - at >= HOLD_MS)) { shown = next; at = now }
        return shown
    }
    companion object { const val HOLD_MS = 800L }
}
enum class VoiceLink { Connecting, Live, Reconnecting }
/** What Gemini is reading out that the dock already shows. */
enum class VoiceReading(val words: String) { Reply("reply"), Question("question") }
enum class VoiceWho { You, Gemini, Note, Reply }
enum class VoiceTone { Info, Sent, Warn }
/** One transcript line. A [VoiceWho.Reply] is an Orchestrator reply, folded until tapped. */
data class VoiceLine(val id: Long, val who: VoiceWho, val text: String, val label: String, val tone: VoiceTone = VoiceTone.Info)
/** The Orchestrator's latest reply, the card above the type box. Its transcript line [lineId] stays hidden while it is the card. */
data class VoiceHero(val lineId: Long, val text: String, val update: Boolean) {
    val label: String get() = if (update) "Update" else "Reply"
}
/**
 * The call's words in order: the owner's and Gemini's speech streamed per speaker until their turn ends, relay
 * notes, and each reply, the latest of which is also the [hero] card.
 */
data class VoiceTranscript(
    val lines: List<VoiceLine> = emptyList(), val hero: VoiceHero? = null,
    private val open: Map<VoiceWho, Long> = emptyMap(), private val nextId: Long = 0,
) {
    val empty: Boolean get() = lines.isEmpty() && hero == null
    /** The lines the transcript draws: all but the one the card shows. */
    val shown: List<VoiceLine> get() = hero?.let { h -> lines.filter { it.id != h.lineId } } ?: lines
    fun add(who: VoiceWho, text: String, label: String = NAMES.getValue(who), tone: VoiceTone = VoiceTone.Info): VoiceTranscript =
        copy(lines = (lines + VoiceLine(nextId, who, text, label, tone)).takeLast(MAX), nextId = nextId + 1)
    /** Streams transcription into that speaker's open line, even when a note landed after it. */
    fun stream(who: VoiceWho, chunk: String): VoiceTranscript {
        val id = open[who]
        val at = if (id == null) -1 else lines.indexOfLast { it.id == id }
        if (at >= 0) return copy(lines = lines.toMutableList().also { it[at] = it[at].copy(text = it[at].text + chunk) })
        if (chunk.isBlank()) return this
        return add(who, chunk.trimStart()).let { it.copy(open = open + (who to nextId)) }
    }
    /** The turn ended: the next words start new lines. */
    fun closeTurn(): VoiceTranscript = if (open.isEmpty()) this else copy(open = emptyMap())
    /** The owner typed this: it shows at once, sent or not, and Gemini's sentence in progress carries on. */
    fun typed(text: String): VoiceTranscript = copy(open = open - VoiceWho.You).add(VoiceWho.You, text, "You · typed", VoiceTone.Sent)
    fun note(text: String, tone: VoiceTone = VoiceTone.Info) = add(VoiceWho.Note, text, if (tone == VoiceTone.Sent) "Sent" else "Call", tone)
    /** A reply takes its place in the transcript now, hidden while the card shows it. */
    fun reply(text: String, update: Boolean): VoiceTranscript {
        val said = plain(text)
        val label = if (update) "Orchestrator · Update" else "Orchestrator · Reply"
        val added = closeTurn().add(VoiceWho.Reply, said, label)
        return added.copy(hero = VoiceHero(nextId, said, update))
    }
    fun relay(e: VoiceRelayEvent): VoiceTranscript = when (e) {
        is VoiceRelayEvent.Sent -> if (e.typed) this else note(e.text, VoiceTone.Sent)
        is VoiceRelayEvent.Refused -> note(e.text, VoiceTone.Warn)
        is VoiceRelayEvent.Replied -> reply(e.text, e.update)
        VoiceRelayEvent.Stopped -> note("Stopped the Orchestrator’s turn.", VoiceTone.Warn)
        VoiceRelayEvent.Working, VoiceRelayEvent.Asking -> this
    }
    companion object {
        const val MAX = 80
        private val NAMES = mapOf(VoiceWho.You to "You", VoiceWho.Gemini to "Gemini", VoiceWho.Note to "Call", VoiceWho.Reply to "Orchestrator")
        private val RULES = listOf(
            Regex("```[\\w-]*\\n?") to "", Regex("`([^`\\n]+)`") to "$1", Regex("\\*\\*([^*\\n]+)\\*\\*") to "$1", Regex("(^|\\s)\\*([^*\\n]+)\\*") to "$1$2",
            Regex("^#{1,6}\\s+", RegexOption.MULTILINE) to "", Regex("\\[([^\\]]+)\\]\\([^)]+\\)") to "$1", Regex("\\n{3,}") to "\n\n",
            Regex(":\\n\\n(?=\\s*(?:\\d+\\.|[-*•]) )") to ":\n", Regex("\\n\\n(?=\\s*(?:\\d+\\.|[-*•]) )") to "\n",
        )
        /** Replies are written for the Thread: the dock shows them without markdown punctuation. */
        fun plain(md: String): String = RULES.fold(md) { s, (re, to) -> re.replace(s, to) }.trim()
    }
}
/** What the Orchestrator asks the owner: the dock's loudest card, answered on its screen. */
data class VoiceNeeds(val question: String, val options: String?) {
    companion object {
        fun of(w: WorkerInfo?): VoiceNeeds? {
            val ask = w?.ask
            if (w?.state != WorkerStatus.NeedsInput || ask == null) return null
            if (ask.kind == "permission") return VoiceNeeds("It wants permission to use ${ask.tool.orEmpty()}${ask.command?.takeIf { it.isNotEmpty() }?.let { ": $it" }.orEmpty()}", null)
            val first = ask.questions.firstOrNull()
            val more = ask.questions.size - 1
            return VoiceNeeds("${first?.question ?: "It has a question for you."}${if (more > 0) " (+$more more)" else ""}", first?.options?.takeIf { it.isNotEmpty() }?.joinToString(" · "))
        }
    }
}
/** What the dock's work strip shows: what the Orchestrator is on and the team still at it. */
data class VoiceWork(val label: String, val team: List<MissionTeamMember>, val more: Int, val paused: Boolean = false) {
    companion object {
        private fun names(list: List<String>) = if (list.size < 3) list.joinToString(" and ") else "${list.dropLast(1).joinToString(", ")} and ${list.last()}"
        /** [asked] is whether a request from this call still waits on the Orchestrator. */
        fun of(state: MissionControlState?, busy: Boolean, asked: Boolean): VoiceWork? {
            val team = state?.orchestrator?.team.orEmpty().filter { Voice.active(it.state) }
            if (!busy && team.isEmpty()) return null
            val paused = state?.orchestrator?.agent?.worker?.state == WorkerStatus.NeedsInput
            val label = when {
                paused -> "Paused until you answer"
                busy -> if (asked) "Working on your request" else "Working on an update"
                else -> "${names(team.take(3).map { it.name })}${if (team.size > 3) " and ${team.size - 3} more" else ""} ${if (team.size == 1) "is" else "are"} still working"
            }
            return VoiceWork(label, team.take(4), maxOf(0, team.size - 4), paused)
        }
        /** What a team member is doing, in words: never its raw brief. */
        fun doing(m: MissionTeamMember): String? = Voice.activityWords(m.activity) ?: if (m.state == WorkerStatus.Starting) "Starting" else null
    }
}
