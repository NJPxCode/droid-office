package ai.factory.droidoffice.core
import org.junit.Assert.*
import org.junit.Test
class EffortDialTest {
    @Test fun droidProxyModelsAreMarkedByTheirGateway() {
        assertTrue(ModelBrand.viaDroidProxy("custom:droidproxy:opus-5-5"))
        assertTrue(ModelBrand.viaDroidProxy("custom:droidproxy-2:gpt-6"))
        assertTrue(ModelBrand.viaDroidProxy("opaque", "DroidProxy: Opus 5.5"))
        assertFalse(ModelBrand.viaDroidProxy("claude-opus-5-5", "Opus 5.5"))
        assertFalse(ModelBrand.viaDroidProxy(null))
    }
}
