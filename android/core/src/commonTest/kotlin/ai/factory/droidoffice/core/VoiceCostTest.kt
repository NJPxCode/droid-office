package ai.factory.droidoffice.core
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
class VoiceCostTest {
    @Test fun realCaptureMapsToBillableModalitiesAndCost() {
        // Trimmed from a real gemini-live-1 BidiGenerateContent turn on 2026-12-17.
        val first = liveTokens(LiveUsageMetadata(promptTokenCount = 2149, responseTokenCount = 73, totalTokenCount = 2275,
            promptTokensDetails = listOf(ModalityTokenCount("TEXT", 2149)), responseTokensDetails = listOf(ModalityTokenCount("AUDIO", 73)), thoughtsTokenCount = 53))
        assertEquals(VoiceTokens(inText = 2149, outAudio = 73, thoughts = 53), first)
        val prices = LiveModelPrices(input = LiveRates(text = 0.75, audio = 3.0, image = 1.0, video = 1.0),
            cached = LiveRates(text = 0.0375, audio = 0.15, image = 0.05, video = 0.05), output = LiveOutputRates(text = 4.5, audio = 12.0))
        assertEquals(0.00272625, voiceCost(prices, first)!!, 1e-12)
        assertNull(voiceCost(null, first))
    }
    @Test fun cachedAndToolUseTokensKeepTheirOwnRatesWithoutNegativeCounts() {
        val t = liveTokens(LiveUsageMetadata(promptTokenCount = 10_000, toolUsePromptTokenCount = 500, cachedContentTokenCount = 2000,
            promptTokensDetails = listOf(ModalityTokenCount("TEXT", 6000), ModalityTokenCount("AUDIO", 4000)),
            cacheTokensDetails = listOf(ModalityTokenCount("TEXT", 1000), ModalityTokenCount("AUDIO", 1000)),
            toolUsePromptTokensDetails = listOf(ModalityTokenCount("TEXT", 500)),
            responseTokenCount = 800, responseTokensDetails = listOf(ModalityTokenCount("AUDIO", 600)), thoughtsTokenCount = 100))
        assertEquals(VoiceTokens(inText = 5500, inAudio = 3000, cachedText = 1000, cachedAudio = 1000, outText = 200, outAudio = 600, thoughts = 100), t)
        assertEquals(11_400, t.total())
        val malformed = liveTokens(LiveUsageMetadata(promptTokenCount = 2, cachedContentTokenCount = 10,
            promptTokensDetails = listOf(ModalityTokenCount("AUDIO", 20)), responseTokenCount = 1, responseTokensDetails = listOf(ModalityTokenCount("AUDIO", 20))))
        assertEquals(0, malformed.inText)
        assertEquals(1, malformed.outAudio)
    }
    @Test fun latestUsageStandsPerTurnAndTurnsAddUp() {
        val meter = LiveUsageMeter()
        meter.usage(LiveUsageMetadata(promptTokenCount = 100, responseTokenCount = 10))
        meter.usage(LiveUsageMetadata(promptTokenCount = 120, responseTokenCount = 12))
        assertEquals(1, meter.turns)
        assertEquals(120, meter.tokens.inText)
        meter.turnEnded()
        meter.usage(LiveUsageMetadata(promptTokenCount = 200, responseTokenCount = 20))
        meter.turnEnded()
        meter.usage(LiveUsageMetadata(promptTokenCount = 300, responseTokenCount = 30))
        assertEquals(3, meter.turns)
        assertEquals(620, meter.tokens.inText)
        assertEquals(62, meter.tokens.outText)
        assertEquals("≈ $0.004", formatCost(0.0042))
        assertEquals("≈ $0.04", formatCost(0.04))
        assertEquals("cost unknown", formatCost(null))
    }
    @Test fun liveTransportParsesUsageAndTheOfficeRateCard() {
        val message = GeminiLive.parse("""{"serverContent":{"turnComplete":true},"usageMetadata":{"promptTokenCount":2149,"responseTokenCount":73,"promptTokensDetails":[{"modality":"TEXT","tokenCount":2149}],"responseTokensDetails":[{"modality":"AUDIO","tokenCount":73}],"thoughtsTokenCount":53}}""")!!
        assertEquals(2149, message.usage?.promptTokenCount)
        assertEquals(73, message.usage?.responseTokensDetails?.single()?.tokenCount)
        val session = GeminiLive.session("""{"token":"t","setup":{"model":"models/gemini-live-1"},"prices":{"input":{"text":0.75,"audio":3.0,"image":1.0,"video":1.0},"cached":{"text":0.0375,"audio":0.15,"image":0.05,"video":0.05},"output":{"text":4.5,"audio":12.0}}}""")!!
        assertEquals(3.0, session.prices?.input?.audio ?: 0.0, 0.0)
    }
}
