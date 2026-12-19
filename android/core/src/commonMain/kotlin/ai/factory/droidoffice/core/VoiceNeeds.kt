package ai.factory.droidoffice.core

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
