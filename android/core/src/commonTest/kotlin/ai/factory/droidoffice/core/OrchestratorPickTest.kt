package ai.factory.droidoffice.core
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
class OrchestratorPickTest {
    @Test
    fun ownPickNamesTheModel() { assertEquals("glm", OrchestratorPick.model("glm", OrchestratorChoice("gpt"), "droid")) }
    @Test
    fun resolvedOfficeModelIsShownWhenUnset() { assertEquals("gpt", OrchestratorPick.model(null, OrchestratorChoice("gpt"), "droid")) }
    @Test
    fun droidDefaultIsShownWhenTheOfficeNamesNoModel() { assertEquals("droid", OrchestratorPick.model(null, OrchestratorChoice(), "droid")) }
    @Test
    fun effortNoteNamesTheKnownEffort() {
        assertEquals("Reasoning: ${Effort.High.label}", OrchestratorPick.effortNote("high"))
        assertEquals("Reasoning: max-ish", OrchestratorPick.effortNote("max-ish"))
    }
    @Test
    fun ownEffortPickWinsOverTheOffice() { assertEquals("high", OrchestratorPick.effort("high", OrchestratorChoice("gpt", "low"))) }
    @Test
    fun officeEffortShowsWhenUnset() { assertEquals("low", OrchestratorPick.effort(null, OrchestratorChoice("gpt", "low"))) }
    @Test
    fun noEffortWhenNoneIsChosen() { assertNull(OrchestratorPick.effort(null, OrchestratorChoice())) }
}
