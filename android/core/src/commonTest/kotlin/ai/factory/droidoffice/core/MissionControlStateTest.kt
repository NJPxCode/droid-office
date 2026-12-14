package ai.factory.droidoffice.core
import kotlinx.serialization.decodeFromString
import kotlin.test.Test
import kotlin.test.assertEquals
class MissionControlStateTest {
    @Test
    fun officeDefaultNoteNamesTheResolvedModel() {
        assertEquals("Uses GPT Luna.", MissionControl.officeDefaultNote(OrchestratorChoice("gpt-6-luna"), "GPT Luna"))
        assertEquals("Uses gpt-6-luna.", MissionControl.officeDefaultNote(OrchestratorChoice("gpt-6-luna"), null))
    }
    @Test
    fun droidsOwnDefaultIsNotCalledTheOfficeDefault() {
        assertEquals("Uses Droid's own default model: Opus.", MissionControl.officeDefaultNote(OrchestratorChoice(), "Opus"))
        assertEquals("Uses Droid's own default model.", MissionControl.officeDefaultNote(OrchestratorChoice(), null))
    }
    @Test
    fun choiceIsReadWhenTheServerSendsIt() {
        val state = OfficeJson.decodeFromString<OrchestratorState>("""{"settings":{"on":true},"team":[],"choice":{"model":"gpt-6-luna","effort":"low"}}""")
        assertEquals(OrchestratorChoice("gpt-6-luna", "low"), state.choice)
    }
    @Test
    fun aChoiceWithoutAModelIsDroidsDefault() {
        val state = OfficeJson.decodeFromString<OrchestratorState>("""{"settings":{"on":true},"team":[],"choice":{}}""")
        assertEquals(OrchestratorChoice(), state.choice)
    }
}
