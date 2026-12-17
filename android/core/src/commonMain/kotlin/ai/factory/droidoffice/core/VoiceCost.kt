package ai.factory.droidoffice.core
import kotlinx.serialization.Serializable
/** One `ModalityTokenCount` from the Live API. */
@Serializable data class ModalityTokenCount(val modality: String? = null, val tokenCount: Int? = null)
/** The Live API's `LiveUsageMetadata`, sent with the message that completes a turn. */
@Serializable data class LiveUsageMetadata(
    val promptTokenCount: Int? = null, val cachedContentTokenCount: Int? = null, val responseTokenCount: Int? = null,
    val toolUsePromptTokenCount: Int? = null, val thoughtsTokenCount: Int? = null, val totalTokenCount: Int? = null,
    val promptTokensDetails: List<ModalityTokenCount> = emptyList(), val cacheTokensDetails: List<ModalityTokenCount> = emptyList(),
    val responseTokensDetails: List<ModalityTokenCount> = emptyList(), val toolUsePromptTokensDetails: List<ModalityTokenCount> = emptyList(),
)
/** Paid-tier US dollars per million tokens, supplied by the office from `src/shared/voice-cost.ts`. */
@Serializable data class LiveRates(val text: Double = 0.0, val audio: Double = 0.0, val image: Double = 0.0, val video: Double = 0.0)
@Serializable data class LiveOutputRates(val text: Double = 0.0, val audio: Double = 0.0)
@Serializable data class LiveModelPrices(val input: LiveRates = LiveRates(), val cached: LiveRates = LiveRates(), val output: LiveOutputRates = LiveOutputRates())
/** Tokens by what they bill as. Input excludes cached tokens, which bill at the cached rate. */
@Serializable data class VoiceTokens(
    val inText: Int = 0, val inAudio: Int = 0, val inImage: Int = 0, val inVideo: Int = 0,
    val cachedText: Int = 0, val cachedAudio: Int = 0, val cachedImage: Int = 0, val cachedVideo: Int = 0,
    val outText: Int = 0, val outAudio: Int = 0, val thoughts: Int = 0,
)
private fun count(n: Int?) = n?.takeIf { it > 0 } ?: 0
private fun sum(details: List<ModalityTokenCount>, modality: String) = details.sumOf { if (it.modality == modality) count(it.tokenCount) else 0 }
/** Mirrors `liveTokens` in `src/shared/voice-cost.ts`; inconsistent breakdowns never yield negative counts. */
fun liveTokens(u: LiveUsageMetadata): VoiceTokens {
    val cached = count(u.cachedContentTokenCount)
    fun cachedBy(m: String) = sum(u.cacheTokensDetails, m)
    val cachedAudio = cachedBy("AUDIO"); val cachedImage = cachedBy("IMAGE"); val cachedVideo = cachedBy("VIDEO")
    fun uncached(m: String) = (sum(u.promptTokensDetails, m) - cachedBy(m) + sum(u.toolUsePromptTokensDetails, m)).coerceAtLeast(0)
    val inAudio = uncached("AUDIO"); val inImage = uncached("IMAGE"); val inVideo = uncached("VIDEO")
    val response = count(u.responseTokenCount)
    val outAudio = sum(u.responseTokensDetails, "AUDIO").coerceAtMost(response)
    return VoiceTokens(
        inText = (count(u.promptTokenCount) + count(u.toolUsePromptTokenCount) - cached - inAudio - inImage - inVideo).coerceAtLeast(0),
        inAudio = inAudio, inImage = inImage, inVideo = inVideo,
        cachedText = (cached - cachedAudio - cachedImage - cachedVideo).coerceAtLeast(0), cachedAudio = cachedAudio, cachedImage = cachedImage, cachedVideo = cachedVideo,
        outText = response - outAudio, outAudio = outAudio, thoughts = count(u.thoughtsTokenCount),
    )
}
operator fun VoiceTokens.plus(b: VoiceTokens) = VoiceTokens(
    inText + b.inText, inAudio + b.inAudio, inImage + b.inImage, inVideo + b.inVideo,
    cachedText + b.cachedText, cachedAudio + b.cachedAudio, cachedImage + b.cachedImage, cachedVideo + b.cachedVideo,
    outText + b.outText, outAudio + b.outAudio, thoughts + b.thoughts,
)
fun VoiceTokens.total() = inText + inAudio + inImage + inVideo + cachedText + cachedAudio + cachedImage + cachedVideo + outText + outAudio + thoughts
/** US dollars, or null when this model's rates aren't known. */
fun voiceCost(prices: LiveModelPrices?, t: VoiceTokens): Double? {
    prices ?: return null
    return (t.inText * prices.input.text + t.inAudio * prices.input.audio + t.inImage * prices.input.image + t.inVideo * prices.input.video +
        t.cachedText * prices.cached.text + t.cachedAudio * prices.cached.audio + t.cachedImage * prices.cached.image + t.cachedVideo * prices.cached.video +
        t.outText * prices.output.text + t.outAudio * prices.output.audio + t.thoughts * prices.output.text) / 1_000_000.0
}
/** "≈ $0.04", with a third decimal below a cent so a short call doesn't read as free. */
fun formatCost(usd: Double?): String {
    if (usd == null || !usd.isFinite()) return "cost unknown"
    val digits = if (usd == 0.0 || usd >= 0.01) 2 else 3
    val factor = if (digits == 2) 100L else 1000L
    val scaled = kotlin.math.round(usd * factor).toLong()
    val fraction = (scaled % factor).toString().padStart(digits, '0')
    return "≈ $${scaled / factor}.$fraction"
}
/** Latest report stands within a turn; completed turns add up across the call, including reconnects. */
class LiveUsageMeter {
    private var done = VoiceTokens()
    private var pending: VoiceTokens? = null
    private var ended = 0
    fun usage(u: LiveUsageMetadata) { pending = liveTokens(u) }
    fun turnEnded() { val p = pending ?: return; done += p; pending = null; ended++ }
    val turns: Int get() = ended + if (pending != null) 1 else 0
    val tokens: VoiceTokens get() = pending?.let { done + it } ?: done
}
