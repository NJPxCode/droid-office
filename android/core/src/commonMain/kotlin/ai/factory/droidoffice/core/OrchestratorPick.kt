package ai.factory.droidoffice.core
object OrchestratorPick {
    fun model(pick: String?, choice: OrchestratorChoice, droidDefault: String?): String? = pick ?: choice.model ?: droidDefault
    fun effort(pick: String?, choice: OrchestratorChoice): String? = pick ?: choice.effort
    fun effortNote(effort: String): String = "Reasoning: ${Effort.of(effort)?.label ?: effort}"
}
