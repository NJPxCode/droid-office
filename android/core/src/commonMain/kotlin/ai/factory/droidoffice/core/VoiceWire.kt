package ai.factory.droidoffice.core

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/** JSON frames on the authenticated `/ws/voice` socket, matching `src/shared/voice-wire.ts`. */
object VoiceWire {
    const val PATH = "ws/voice"
    private val json = Json { classDiscriminator = "t"; ignoreUnknownKeys = true }
    fun encode(message: VoiceUp): String = json.encodeToString(message)
    fun parse(frame: String): VoiceDown? = runCatching { json.decodeFromString<VoiceDown>(frame) }.getOrNull()
}

@Serializable
enum class VoiceAudioFormat {
    @SerialName("mp3") Mp3,
    @SerialName("wav") Wav,
}

@Serializable
enum class VoiceWorkPhase(val label: String) {
    @SerialName("idle") Idle("Ready"),
    @SerialName("working") Working("Orchestrator is working"),
    @SerialName("waiting") Waiting("Waiting on you"),
}

data class VoiceSentenceKey(val generationId: String, val messageId: String, val sentenceIndex: Int)

@Serializable
data class VoiceWordTiming(val text: String, val startMs: Double, val endMs: Double)

@Serializable
data class VoicePlaybackProgress(
    val generationId: String,
    val messageId: String,
    val sentenceIndex: Int,
    val completed: Boolean,
    val wordsHeard: Int? = null,
) {
    constructor(key: VoiceSentenceKey, completed: Boolean, wordsHeard: Int?) :
        this(key.generationId, key.messageId, key.sentenceIndex, completed, wordsHeard)
}

@Serializable
data class VoiceHistorySentence(val sentenceIndex: Int, val text: String)

@Serializable
data class VoiceHistoryMessage(val messageId: String, val sentences: List<VoiceHistorySentence>)

@Serializable
data class VoiceWorker(val name: String, val floor: String, val doing: String? = null)

@Serializable
data class VoiceWork(
    val label: String,
    val paused: Boolean,
    val timed: Boolean,
    val team: List<VoiceWorker>,
    val more: Int,
)

@Serializable
sealed interface VoiceUp {
    @Serializable @SerialName("start") data object Start : VoiceUp
    @Serializable @SerialName("end") data object End : VoiceUp
    @Serializable @SerialName("type") data class Type(val text: String) : VoiceUp
    @Serializable @SerialName("playback-progress")
    data class Progress(
        val generationId: String,
        val messageId: String,
        val sentenceIndex: Int,
        val completed: Boolean,
        val wordsHeard: Int? = null,
    ) : VoiceUp {
        constructor(progress: VoicePlaybackProgress) :
            this(progress.generationId, progress.messageId, progress.sentenceIndex, progress.completed, progress.wordsHeard)
    }
    @Serializable @SerialName("interrupt")
    data class Interrupt(val generationId: String, val turnId: String? = null, val progress: VoicePlaybackProgress? = null) : VoiceUp
    @Serializable @SerialName("stop-speaking") data class StopSpeaking(val generationId: String) : VoiceUp
    @Serializable @SerialName("replay") data class Replay(val messageId: String? = null) : VoiceUp
    @Serializable @SerialName("history") data object History : VoiceUp
}

@Serializable
sealed interface VoiceDown {
    @Serializable @SerialName("started") data class Started(val startedAt: Long, val generationId: String) : VoiceDown
    @Serializable @SerialName("state") data class State(val phase: VoiceWorkPhase, val turnId: String? = null, val work: VoiceWork? = null) : VoiceDown
    @Serializable @SerialName("playback-reset") data class PlaybackReset(val generationId: String) : VoiceDown
    @Serializable @SerialName("message") data class Message(val generationId: String, val messageId: String, val replay: Boolean) : VoiceDown
    @Serializable @SerialName("sentence")
    data class Sentence(
        val generationId: String,
        val messageId: String,
        val sentenceIndex: Int,
        val text: String,
        val words: List<VoiceWordTiming>? = null,
    ) : VoiceDown {
        val key: VoiceSentenceKey get() = VoiceSentenceKey(generationId, messageId, sentenceIndex)
    }
    @Serializable @SerialName("audio")
    data class Audio(
        val generationId: String,
        val messageId: String,
        val sentenceIndex: Int,
        val format: VoiceAudioFormat,
        val sampleRate: Int,
        val chunkIndex: Int,
        @SerialName("final") val finalChunk: Boolean,
        val data: String,
    ) : VoiceDown {
        val key: VoiceSentenceKey get() = VoiceSentenceKey(generationId, messageId, sentenceIndex)
    }
    @Serializable @SerialName("history") data class History(val messages: List<VoiceHistoryMessage>, val append: Boolean = false) : VoiceDown
    @Serializable @SerialName("error") data class Error(val text: String) : VoiceDown
    @Serializable @SerialName("ended") data class Ended(val text: String, val failed: Boolean) : VoiceDown
}
