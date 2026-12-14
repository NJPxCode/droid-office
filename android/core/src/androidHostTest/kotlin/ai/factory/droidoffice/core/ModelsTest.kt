package ai.factory.droidoffice.core
import org.junit.Assert.assertEquals
import org.junit.Test
class ModelsTest {
    @Test
    fun groupsYourModelsThenFactoryThenLegacy() {
        data class M(val id: String, val custom: Boolean = false, val legacy: Boolean = false)
        val groups = Models.groups(listOf(M("a"), M("old", legacy = true), M("mine", custom = true), M("b")), { it.custom }, { it.legacy })
        assertEquals(listOf("Your models", "Factory", "Legacy"), groups.map { it.label })
        assertEquals(listOf("a", "b"), groups[1].models.map { it.id })
        assertEquals(listOf("Factory"), Models.groups(listOf(M("a")), { it.custom }, { it.legacy }).map { it.label })
    }
}
