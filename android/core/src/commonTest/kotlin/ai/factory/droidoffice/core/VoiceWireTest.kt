package ai.factory.droidoffice.core

import kotlin.test.*
import kotlinx.serialization.json.*

class VoiceWireTest {
    @Test fun parsesEveryNarrationFrame() {
        val cases = listOf(
            """{"t":"started","startedAt":1797609600000,"generationId":"g1","extra":42}""" to VoiceDown.Started(1797609600000, "g1"),
            """{"t":"state","phase":"idle"}""" to VoiceDown.State(VoiceWorkPhase.Idle),
            """{"t":"state","phase":"waiting","turnId":"turn","work":{"label":"Review","paused":true,"timed":true,"team":[{"name":"Pixel","floor":"Home","doing":"Testing"}],"more":1}}""" to
                VoiceDown.State(VoiceWorkPhase.Waiting, "turn", VoiceWork("Review", true, true, listOf(VoiceWorker("Pixel", "Home", "Testing")), 1)),
            """{"t":"playback-reset","generationId":"g2"}""" to VoiceDown.PlaybackReset("g2"),
            """{"t":"message","generationId":"g2","messageId":"m","replay":true}""" to VoiceDown.Message("g2", "m", true),
            """{"t":"sentence","generationId":"g2","messageId":"m","sentenceIndex":1,"text":"Still working.","words":[{"text":"Still","startMs":10.5,"endMs":60}]}""" to
                VoiceDown.Sentence("g2", "m", 1, "Still working.", listOf(VoiceWordTiming("Still", 10.5, 60.0))),
            """{"t":"audio","generationId":"g2","messageId":"m","sentenceIndex":1,"format":"mp3","sampleRate":44100,"chunkIndex":2,"final":false,"data":"BAg="}""" to
                VoiceDown.Audio("g2", "m", 1, VoiceAudioFormat.Mp3, 44100, 2, false, "BAg="),
            """{"t":"audio","generationId":"g2","messageId":"m","sentenceIndex":1,"format":"wav","sampleRate":24000,"chunkIndex":0,"final":true,"data":"BAg="}""" to
                VoiceDown.Audio("g2", "m", 1, VoiceAudioFormat.Wav, 24000, 0, true, "BAg="),
            """{"t":"history","messages":[{"messageId":"m","sentences":[{"sentenceIndex":1,"text":"Still working."}]}]}""" to
                VoiceDown.History(listOf(VoiceHistoryMessage("m", listOf(VoiceHistorySentence(1, "Still working."))))),
            """{"t":"error","text":"Replay unavailable"}""" to VoiceDown.Error("Replay unavailable"),
            """{"t":"ended","text":"Call ended","failed":false}""" to VoiceDown.Ended("Call ended", false),
        )
        cases.forEach { (json, expected) -> assertEquals(expected, VoiceWire.parse(json), json) }
    }

    @Test fun ignoresUnknownAndMalformedFrames() {
        for (wire in listOf("""{"t":"unknown"}""", """{"t":"state","phase":"speaking"}""", """{"t":"sentence"}""", """{"t":"ready","resumed":false}""", "not json", "[1]")) {
            assertNull(VoiceWire.parse(wire), wire)
        }
    }

    @Test fun serializesEveryClientFrame() {
        val progress = VoicePlaybackProgress("g", "m", 1, false, 3)
        val cases = listOf(
            VoiceUp.Start to """{"t":"start"}""",
            VoiceUp.End to """{"t":"end"}""",
            VoiceUp.Type("Say \"hi\"") to """{"t":"type","text":"Say \"hi\""}""",
            VoiceUp.Progress(progress) to """{"t":"playback-progress","generationId":"g","messageId":"m","sentenceIndex":1,"completed":false,"wordsHeard":3}""",
            VoiceUp.Interrupt("g", "turn", progress) to """{"t":"interrupt","generationId":"g","turnId":"turn","progress":{"generationId":"g","messageId":"m","sentenceIndex":1,"completed":false,"wordsHeard":3}}""",
            VoiceUp.Interrupt("g") to """{"t":"interrupt","generationId":"g"}""",
            VoiceUp.StopSpeaking("g") to """{"t":"stop-speaking","generationId":"g"}""",
            VoiceUp.Replay() to """{"t":"replay"}""",
            VoiceUp.Replay("m") to """{"t":"replay","messageId":"m"}""",
            VoiceUp.History to """{"t":"history"}""",
        )
        cases.forEach { (frame, expected) -> assertEquals(Json.parseToJsonElement(expected), Json.parseToJsonElement(VoiceWire.encode(frame))) }
    }
}
