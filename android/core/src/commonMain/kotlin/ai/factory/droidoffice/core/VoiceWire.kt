package ai.factory.droidoffice.core
import kotlinx.serialization.json.*
/**
 * The office-hosted voice call (`/ws/voice`, `src/shared/voice-wire.ts`). The office holds the Gemini Live session and
 * the relay to the Orchestrator; the phone streams its microphone up as binary frames, plays the speech it gets back
 * and shows what the office says.
 */
object VoiceWire {
    const val PATH = "ws/voice"
    /** 16 kHz mono PCM16 up. */
    const val MIC_RATE = 16_000
    /** 24 kHz mono PCM16 down. */
    const val SPEAKER_RATE = 24_000
    /** 40 ms of mic audio per frame. */
    const val MIC_FRAME_BYTES = MIC_RATE / 25 * 2
    const val HANGUP = """{"t":"hangup"}"""
    /** Text the owner typed, for the Orchestrator as written. */
    fun type(text: String) = buildJsonObject { put("t", "type"); put("text", text) }.toString()
}
/** One member of the Orchestrator's team the work strip lists. */
data class VoiceWorker(val name: String, val floor: String, val doing: String? = null)
/** What the dock's work strip shows: what the Orchestrator is on and the team still at it. [timed] while a turn from this call runs. */
data class VoiceWork(val label: String, val team: List<VoiceWorker> = emptyList(), val more: Int = 0, val paused: Boolean = false, val timed: Boolean = false)
/** What the office tells the phone about its call. */
sealed interface VoiceDown {
    data class Ready(val resumed: Boolean) : VoiceDown
    data class State(val phase: VoicePhase, val reading: VoiceReading? = null, val cost: String? = null, val work: VoiceWork? = null) : VoiceDown
    data class Heard(val text: String) : VoiceDown
    data class Said(val text: String) : VoiceDown
    data object Turn : VoiceDown
    data object Interrupted : VoiceDown
    data object Working : VoiceDown
    data class Note(val text: String, val tone: VoiceTone) : VoiceDown
    data class Reply(val text: String, val update: Boolean) : VoiceDown
    data class Ended(val text: String, val failed: Boolean) : VoiceDown
    companion object {
        private fun JsonObject.str(k: String) = (this[k] as? JsonPrimitive)?.takeIf { it.isString }?.content
        private fun JsonObject.bool(k: String) = (this[k] as? JsonPrimitive)?.booleanOrNull == true
        private fun work(o: JsonObject?): VoiceWork? {
            o ?: return null
            val team = (o["team"] as? JsonArray).orEmpty().mapNotNull { m -> (m as? JsonObject)?.let { VoiceWorker(it.str("name") ?: return@mapNotNull null, it.str("floor").orEmpty(), it.str("doing")) } }
            return VoiceWork(o.str("label") ?: return null, team, (o["more"] as? JsonPrimitive)?.intOrNull ?: 0, o.bool("paused"), o.bool("timed"))
        }
        /** Null for anything this app doesn't know, so a newer office never breaks the call. */
        fun parse(text: String): VoiceDown? {
            val m = runCatching { OfficeJson.parseToJsonElement(text) as? JsonObject }.getOrNull() ?: return null
            return when (m.str("t")) {
                "ready" -> Ready(m.bool("resumed"))
                "state" -> State(VoicePhase.of(m.str("phase")) ?: return null, VoiceReading.of(m.str("reading")), m.str("cost"), work(m["work"] as? JsonObject))
                "heard" -> Heard(m.str("text") ?: return null)
                "said" -> Said(m.str("text") ?: return null)
                "turn" -> Turn
                "interrupted" -> Interrupted
                "working" -> Working
                "note" -> Note(m.str("text") ?: return null, VoiceTone.of(m.str("tone")))
                "reply" -> Reply(m.str("text") ?: return null, m.bool("update"))
                "ended" -> Ended(m.str("text") ?: "The call ended.", m.bool("failed"))
                else -> null
            }
        }
    }
}
