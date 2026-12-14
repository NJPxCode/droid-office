package ai.factory.droidoffice.core
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
class ModelEffortTest {
    private val supported = listOf("low", "high", "max")
    @Test
    fun pickedStopWinsWhenTheModelTakesIt() { assertEquals("low", ModelEffort.shown("low", supported, "high")) }
    @Test
    fun unsupportedPickFallsBackToTheOwnDefault() { assertEquals("high", ModelEffort.shown("xhigh", supported, "high")) }
    @Test
    fun noPickShowsTheOwnDefault() { assertEquals("high", ModelEffort.shown(null, supported, "high")) }
    @Test
    fun unsupportedOwnDefaultShowsNothing() { assertNull(ModelEffort.shown(null, supported, "medium")) }
    @Test
    fun modelTakingNoEffortShowsNothing() { assertNull(ModelEffort.shown("high", emptyList(), "high")) }
    @Test
    fun droidDefaultWinsForTheDroidModel() { assertEquals("max", ModelEffort.defaultOf("glm", "low", "glm", "max")) }
    @Test
    fun ownDefaultStandsWhenDroidHasNoDefault() { assertEquals("low", ModelEffort.defaultOf("glm", "low", "glm", null)) }
    @Test
    fun otherModelKeepsItsOwnDefault() { assertEquals("low", ModelEffort.defaultOf("other", "low", "glm", "max")) }
    @Test
    fun droidDefaultAppliesToTheDroidModelWithoutOwnDefault() { assertEquals("max", ModelEffort.defaultOf("glm", null, "glm", "max")) }
    @Test
    fun droidDefaultDoesNotApplyToAnotherModel() { assertNull(ModelEffort.defaultOf("other", null, "glm", "max")) }
    @Test
    fun noModelHasNoDefault() { assertNull(ModelEffort.defaultOf(null, null, null, "max")) }
}
