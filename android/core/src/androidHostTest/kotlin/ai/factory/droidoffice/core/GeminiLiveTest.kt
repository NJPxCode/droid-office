package ai.factory.droidoffice.core
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
@OptIn(ExperimentalCoroutinesApi::class)
class GeminiLiveTest {
    private class FakeSocket(val url: String, val listener: LiveSocketListener) : LiveSocket {
        val sent = mutableListOf<String>()
        var closedWith: Int? = null
        override fun send(text: String): Boolean { sent += text; return true }
        override fun close(code: Int, reason: String?) { closedWith = code }
    }
    private open class Log : LiveEvents {
        val events = mutableListOf<String>()
        override fun ready(resumed: Boolean) { events += "ready:$resumed" }
        override fun audio(pcm: ByteArray) { events += "audio:${pcm.size}" }
        override fun heard(text: String) { events += "heard:$text" }
        override fun said(text: String) { events += "said:$text" }
        override fun turnEnded(interrupted: Boolean) { events += "turnEnded:$interrupted" }
        override fun interrupted() { events += "interrupted" }
        override fun toolCall(calls: List<VoiceToolCall>) { events += "tool:${calls.joinToString { it.name }}" }
        override fun toolCancelled(ids: List<String>) { events += "cancelled:${ids.joinToString()}" }
        override fun usage(usage: LiveUsageMetadata) { events += "usage:${usage.totalTokenCount}" }
        override fun reconnecting() { events += "reconnecting" }
        override fun ended(error: String?) { events += "ended:$error" }
    }
    private val setup = buildJsonObject { put("model", "models/gemini-live-1") }
    @Test fun aGoAwayResumesOnTheNewestHandleAndKeepsTheCall() = runTest {
        val minted = mutableListOf<String?>()
        val sockets = mutableListOf<FakeSocket>()
        val log = Log()
        val call = LiveCall(backgroundScope, { handle -> minted += handle; LiveSession("tok/${minted.size}", setup) }, { url, l -> FakeSocket(url, l).also(sockets::add) }, log)
        launch { call.start() }
        runCurrent()
        val first = sockets.single()
        assertTrue("the token rides in the URL, escaped", first.url.endsWith("?access_token=tok%2F1"))
        first.listener.opened(); runCurrent()
        assertEquals("""{"setup":{"model":"models/gemini-live-1"}}""", first.sent.single())
        first.listener.text("""{"setupComplete":{}}"""); runCurrent()
        first.listener.text("""{"sessionResumptionUpdate":{"newHandle":"h1","resumable":true}}""")
        first.listener.text("""{"sessionResumptionUpdate":{"newHandle":"h-stale","resumable":false}}""")
        first.listener.text("""{"goAway":{"timeLeft":"10s"}}"""); runCurrent()
        assertEquals(listOf(null, "h1"), minted)
        assertEquals(1000, first.closedWith)
        val second = sockets[1]
        call.sendText("hello")
        assertFalse("nothing goes out while the new connection sets up", call.connected)
        second.listener.opened(); second.listener.text("""{"setupComplete":{}}"""); runCurrent()
        assertEquals("text queued across the reconnect goes out once it's ready", GeminiLive.text("hello"), second.sent.last())
        // The old socket's late close is not a drop.
        first.listener.closed(1000, ""); runCurrent()
        assertEquals(listOf("ready:false", "reconnecting", "ready:true"), log.events)
    }
    private fun TestScope.live(log: Log = Log(), sockets: MutableList<FakeSocket> = mutableListOf()): Pair<LiveCall, MutableList<FakeSocket>> {
        val call = LiveCall(backgroundScope, { LiveSession("t", setup) }, { url, l -> FakeSocket(url, l).also(sockets::add) }, log, { testScheduler.currentTime })
        launch { call.start() }
        runCurrent()
        return call to sockets
    }
    private fun FakeSocket.serve(json: String) = listener.text(json)
    @Test fun aReplyHeldWhileGeminiSpeaksForACallTheOwnerBargedOverIsSpokenAsAnUpdate() = runTest {
        val (call, sockets) = live()
        val s = sockets.single()
        s.serve("""{"setupComplete":{}}""")
        s.serve("""{"toolCall":{"functionCalls":[{"id":"c1","name":"ask_orchestrator","args":{"request":"Merge it"}}]}}""")
        s.serve("""{"serverContent":{"outputTranscription":{"text":"Passing that on."}}}"""); runCurrent()
        call.respond(listOf(answer("c1", "Merged PR 412.")))
        assertEquals("nothing goes out while Gemini speaks", emptyList<String>(), s.sent)
        s.serve("""{"toolCallCancellation":{"ids":["c1"]}}""")
        s.serve("""{"serverContent":{"interrupted":true}}"""); runCurrent()
        assertEquals(listOf(GeminiLive.text("${Voice.UPDATE_PREFIX} Merged PR 412.")), s.sent)
    }
    @Test fun aResumeAttemptThatFailsRetriesLeavingOneSessionOpen() = runTest {
        val log = Log()
        var mints = 0
        val sockets = mutableListOf<FakeSocket>()
        val call = LiveCall(backgroundScope, { mints++; LiveSession("t$mints", setup) }, { url, l -> FakeSocket(url, l).also(sockets::add) }, log, { testScheduler.currentTime })
        launch { call.start() }
        runCurrent()
        sockets[0].serve("""{"setupComplete":{}}""")
        sockets[0].serve("""{"sessionResumptionUpdate":{"resumable":true,"newHandle":"h1"}}""")
        sockets[0].serve("""{"goAway":{}}"""); runCurrent()
        sockets[1].listener.failed(); runCurrent()
        // The retry waits a second before minting again.
        advanceTimeBy(1_001); runCurrent()
        sockets[2].serve("""{"setupComplete":{}}"""); runCurrent()
        assertEquals(listOf("ready:false", "reconnecting", "ready:true"), log.events)
        assertEquals(3, mints)
        assertEquals("only the live session stays open", listOf(1000, 1000, null), sockets.map { it.closedWith })
        assertTrue(call.connected)
    }
    @Test fun hangingUpWhileTheCallSetsUpEndsItAtOnce() = runTest {
        val sockets = mutableListOf<FakeSocket>()
        val call = LiveCall(backgroundScope, { LiveSession("t", setup) }, { url, l -> FakeSocket(url, l).also(sockets::add) }, Log())
        val failure = async { runCatching { call.start() }.exceptionOrNull() }
        runCurrent()
        call.close(); runCurrent()
        assertTrue("the setup timer does not hold the call open", failure.isCompleted)
        assertEquals(1000, sockets.single().closedWith)
    }
    @Test fun aReplyArrivingWhileTheOwnerTalksWaitsUntilTheyPause() = runTest {
        val (call, sockets) = live()
        val s = sockets.single()
        s.serve("""{"setupComplete":{}}""")
        s.serve("""{"toolCall":{"functionCalls":[{"id":"c1","name":"ask_orchestrator","args":{"request":"Which license?"}}]}}""")
        s.serve("""{"serverContent":{"turnComplete":true}}""")
        s.serve("""{"serverContent":{"inputTranscription":{"text":"Also, what branch"}}}"""); runCurrent()
        call.respond(listOf(answer("c1", "MIT.")))
        assertEquals("held while the owner is mid-sentence", emptyList<String>(), s.sent)
        s.serve("""{"serverContent":{"outputTranscription":{"text":"On it."}}}""")
        s.serve("""{"serverContent":{"turnComplete":true}}"""); runCurrent()
        advanceTimeBy(1_300); runCurrent()
        assertEquals(listOf(GeminiLive.toolResponse(listOf(answer("c1", "MIT.")))), s.sent)
    }
    @Test fun aReplyGeminiWasCutOffFromBeforeSayingAWordGoesAgainAsAnUpdate() = runTest {
        val (call, sockets) = live()
        val s = sockets.single()
        s.serve("""{"setupComplete":{}}""")
        s.serve("""{"toolCall":{"functionCalls":[{"id":"c1","name":"ask_orchestrator","args":{"request":"Which license?"}}]}}""")
        s.serve("""{"serverContent":{"turnComplete":true}}"""); runCurrent()
        call.respond(listOf(answer("c1", "MIT.")))
        assertEquals(1, s.sent.size)
        // The owner barges in before any of the answer is spoken.
        s.serve("""{"serverContent":{"inputTranscription":{"text":"Wait"}}}""")
        s.serve("""{"serverContent":{"interrupted":true}}""")
        s.serve("""{"serverContent":{"outputTranscription":{"text":"Sure."}}}""")
        s.serve("""{"serverContent":{"turnComplete":true}}"""); runCurrent()
        advanceTimeBy(1_300); runCurrent()
        assertEquals(GeminiLive.text("${Voice.UPDATE_PREFIX} MIT."), s.sent.last())
    }
    @Test fun aReplyWaitsForGeminiToAnswerWhatTheOwnerJustSaidForAtMostAFewSeconds() = runTest {
        val (call, sockets) = live()
        val s = sockets.single()
        s.serve("""{"setupComplete":{}}""")
        s.serve("""{"toolCall":{"functionCalls":[{"id":"c1","name":"ask_orchestrator","args":{"request":"Which license?"}}]}}""")
        s.serve("""{"serverContent":{"turnComplete":true}}""")
        s.serve("""{"serverContent":{"inputTranscription":{"text":"And stop the tests"}}}"""); runCurrent()
        call.respond(listOf(answer("c1", "MIT.")))
        advanceTimeBy(2_000); runCurrent()
        assertEquals("the owner paused, but Gemini has not acted on their words yet", emptyList<String>(), s.sent)
        advanceTimeBy(3_300); runCurrent()
        assertEquals(listOf(GeminiLive.toolResponse(listOf(answer("c1", "MIT.")))), s.sent)
    }
    @Test fun anErrorForACallGeminiAlreadyDroppedIsNotSpokenAsAnUpdate() = runTest {
        val (call, sockets) = live()
        val s = sockets.single()
        s.serve("""{"setupComplete":{}}""")
        s.serve("""{"toolCall":{"functionCalls":[{"id":"c1","name":"stop_orchestrator","args":{}}]}}""")
        s.serve("""{"toolCallCancellation":{"ids":["c1"]}}""")
        s.serve("""{"serverContent":{"turnComplete":true}}"""); runCurrent()
        val before = s.sent.size
        call.respond(listOf(VoiceToolResponse("c1", Voice.STOP, buildJsonObject { put("error", "Nothing was stopped."); put("scheduling", "INTERRUPT") })))
        advanceTimeBy(2_000); runCurrent()
        assertEquals(before, s.sent.size)
    }
    @Test fun aReplyWaitsWhileTheMicrophoneHearsTheOwnerBeforeGeminiHasTranscribedAWord() = runTest {
        var talking = true
        val (call, sockets) = live(object : Log() { override fun talking() = talking })
        val s = sockets.single()
        s.serve("""{"setupComplete":{}}""")
        s.serve("""{"toolCall":{"functionCalls":[{"id":"c1","name":"ask_orchestrator","args":{"request":"How many files?"}}]}}""")
        s.serve("""{"serverContent":{"turnComplete":true}}"""); runCurrent()
        call.respond(listOf(answer("c1", "19 files.")))
        advanceTimeBy(600); runCurrent()
        assertEquals("held mid-utterance", emptyList<String>(), s.sent)
        talking = false
        advanceTimeBy(400); runCurrent()
        assertEquals(listOf(GeminiLive.toolResponse(listOf(answer("c1", "19 files.")))), s.sent)
    }
    @Test fun handingGeminiAStatusResultDoesNotCountAsHandingItOthersWords() = runTest {
        val (call, sockets) = live()
        val s = sockets.single()
        s.serve("""{"setupComplete":{}}""")
        s.serve("""{"toolCall":{"functionCalls":[{"id":"s","name":"orchestrator_status","args":{}}]}}""")
        s.serve("""{"serverContent":{"turnComplete":true}}"""); runCurrent()
        advanceTimeBy(10); runCurrent()
        call.respond(listOf(VoiceToolResponse("s", Voice.STATUS, buildJsonObject { put("result", buildJsonObject { put("orchestrator", "resting") }); put("scheduling", "INTERRUPT") })))
        assertEquals(1, s.sent.size)
        assertEquals(0L, call.handedAt)
        call.sendText("${Voice.UPDATE_PREFIX} Done.")
        assertTrue(call.handedAt > 0)
    }
    @Test fun aRelayErrorOrSilentResponseDoesNotAdvanceHandedAt() = runTest {
        val (call, sockets) = live()
        val s = sockets.single()
        s.serve("""{"setupComplete":{}}""")
        s.serve("""{"toolCall":{"functionCalls":[{"id":"s1","name":"stop_orchestrator","args":{}},{"id":"a1","name":"ask_orchestrator","args":{"request":""}},{"id":"a0","name":"ask_orchestrator","args":{"request":"old"}}]}}""")
        s.serve("""{"serverContent":{"turnComplete":true}}"""); runCurrent()
        advanceTimeBy(10); runCurrent()
        call.respond(listOf(
            VoiceToolResponse("s1", Voice.STOP, buildJsonObject { put("error", "Nothing was stopped."); put("scheduling", "INTERRUPT") }),
            VoiceToolResponse("a1", Voice.ASK, buildJsonObject { put("error", "The request was empty."); put("scheduling", "INTERRUPT") }),
            answer("a0", "The Orchestrator answered this together with the newer request.", scheduling = "SILENT"),
        ))
        assertEquals(1, s.sent.size)
        assertEquals("errors and silent answers never advance handedAt", 0L, call.handedAt)
        s.serve("""{"toolCall":{"functionCalls":[{"id":"a2","name":"ask_orchestrator","args":{"request":"Status?"}}]}}""")
        s.serve("""{"serverContent":{"turnComplete":true}}"""); runCurrent()
        advanceTimeBy(10); runCurrent()
        call.respond(listOf(answer("a2", "All green.")))
        assertTrue("a delivered reply advances handedAt", call.handedAt > 0)
    }
    @Test fun aRefusedToolInOneUtteranceDoesNotMakeTheNextToolLookUnprompted() = runTest {
        var ownerAt = 0L
        val prompts = mutableListOf<String>()
        lateinit var relay: VoiceRelay
        val sockets = mutableListOf<FakeSocket>()
        val call = LiveCall(backgroundScope, { LiveSession("t", setup) }, { url, l -> FakeSocket(url, l).also(sockets::add) }, object : Log() {
            override fun heard(text: String) { ownerAt = testScheduler.currentTime }
            override fun toolCall(calls: List<VoiceToolCall>) { relay.toolCall(calls) }
        }, { testScheduler.currentTime })
        relay = VoiceRelay(object : VoiceRelayHost {
            override suspend fun prompt(text: String, typed: Boolean): String? { prompts += text; return null }
            override suspend fun interrupt(): String? = null
            override suspend fun readThread(after: Long?): List<ThreadEntry> = emptyList()
            override fun mission() = MissionControlState(OrchestratorState(OrchestratorSettings(on = true), agent = MissionAgent(WorkerInfo(id = ORCHESTRATOR_ID, name = ORCHESTRATOR_NAME, status = WorkerStatus.Done.wire, createdAt = 1))))
            override fun respond(responses: List<VoiceToolResponse>) { call.respond(responses) }
            override fun update(text: String) { call.sendText(text) }
            override fun ownerInputAt() = ownerAt
            override fun handedAt() = call.handedAt
            override fun now() = testScheduler.currentTime
        }, backgroundScope)
        launch { call.start() }
        runCurrent()
        val s = sockets.single()
        s.serve("""{"setupComplete":{}}"""); runCurrent()
        advanceTimeBy(1_000)
        s.serve("""{"serverContent":{"inputTranscription":{"text":"Stop it and list the floors"}}}""")
        s.serve("""{"toolCall":{"functionCalls":[{"id":"s1","name":"stop_orchestrator","args":{}}]}}""")
        s.serve("""{"serverContent":{"turnComplete":true}}"""); runCurrent()
        advanceTimeBy(1_500); runCurrent()
        assertEquals("the refusal tool response was delivered", 1, s.sent.size)
        assertEquals("refusal did not advance handedAt", 0L, call.handedAt)
        s.serve("""{"toolCall":{"functionCalls":[{"id":"a1","name":"ask_orchestrator","args":{"request":"List the floors"}}]}}""")
        s.serve("""{"serverContent":{"turnComplete":true}}"""); runCurrent()
        assertEquals(listOf("List the floors"), prompts)
    }
    @Test fun theTalkingCapCountsFromWhenTheHoldBeganNotFromWhenTheReplyWasQueued() = runTest {
        var talking = false
        val (call, sockets) = live(object : Log() { override fun talking() = talking })
        val s = sockets.single()
        s.serve("""{"setupComplete":{}}""")
        s.serve("""{"toolCall":{"functionCalls":[{"id":"c1","name":"ask_orchestrator","args":{"request":"Count"}}]}}""")
        s.serve("""{"serverContent":{"outputTranscription":{"text":"On it."}}}"""); runCurrent()
        call.sendText("${Voice.UPDATE_PREFIX} Done.")
        // Gemini stays busy past the cap, then the owner starts talking.
        advanceTimeBy(11_000); runCurrent()
        talking = true
        s.serve("""{"serverContent":{"turnComplete":true}}"""); runCurrent()
        advanceTimeBy(300); runCurrent()
        assertEquals("held while the owner talks", emptyList<String>(), s.sent)
    }
    @Test fun noiseThatNeverStopsHoldsAReplyForAtMostTenSeconds() = runTest {
        val (call, sockets) = live(object : Log() { override fun talking() = true })
        val s = sockets.single()
        s.serve("""{"setupComplete":{}}""")
        s.serve("""{"toolCall":{"functionCalls":[{"id":"c1","name":"ask_orchestrator","args":{"request":"How many files?"}}]}}""")
        s.serve("""{"serverContent":{"turnComplete":true}}"""); runCurrent()
        call.respond(listOf(answer("c1", "19 files.")))
        advanceTimeBy(9_800); runCurrent()
        assertEquals(emptyList<String>(), s.sent)
        advanceTimeBy(500); runCurrent()
        assertEquals(listOf(GeminiLive.toolResponse(listOf(answer("c1", "19 files.")))), s.sent)
    }
    private fun answer(id: String, text: String, scheduling: String = "INTERRUPT") = VoiceToolResponse(id, Voice.ASK, buildJsonObject { put("result", text); put("scheduling", scheduling) })
    @Test fun aReplyWaitsUntilGeminiFinishesItsTurn() = runTest {
        val (call, sockets) = live()
        val s = sockets.single()
        s.listener.text("""{"setupComplete":{}}""")
        s.listener.text("""{"toolCall":{"functionCalls":[{"id":"c1","name":"ask_orchestrator","args":{"request":"Fix CI"}}]}}""")
        s.listener.text("""{"serverContent":{"outputTranscription":{"text":"Asking it now."}}}"""); runCurrent()
        call.respond(listOf(answer("c1", "CI is green.")))
        call.sendText("later")
        assertEquals("nothing is sent mid-turn", emptyList<String>(), s.sent)
        s.listener.text("""{"serverContent":{"turnComplete":true}}"""); runCurrent()
        assertEquals(listOf(GeminiLive.toolResponse(listOf(answer("c1", "CI is green."))), GeminiLive.text("later")), s.sent)
    }
    @Test fun answersToTheOldConnectionsCallsAreSpokenAsUpdates() = runTest {
        val (call, sockets) = live()
        sockets[0].listener.text("""{"setupComplete":{}}""")
        sockets[0].listener.text("""{"toolCall":{"functionCalls":[{"id":"c1","name":"ask_orchestrator"},{"id":"c0","name":"ask_orchestrator"}]}}""")
        sockets[0].listener.text("""{"sessionResumptionUpdate":{"newHandle":"h1"}}""")
        sockets[0].listener.closed(1006, ""); runCurrent()
        sockets[1].listener.text("""{"setupComplete":{}}"""); runCurrent()
        call.respond(listOf(answer("c1", "Merged."), answer("c0", "Answered together.", "SILENT")))
        assertEquals(listOf(GeminiLive.text("${Voice.UPDATE_PREFIX} Merged.")), sockets[1].sent)
    }
    @Test fun aSetupGeminiNeverAnswersFailsTheCall() = runTest {
        val sockets = mutableListOf<FakeSocket>()
        val call = LiveCall(backgroundScope, { LiveSession("t", setup) }, { url, l -> FakeSocket(url, l).also(sockets::add) }, Log())
        val failure = async { runCatching { call.start() }.exceptionOrNull() }
        runCurrent()
        sockets.single().listener.opened()
        advanceTimeBy(15_001)
        assertEquals("Gemini didn’t answer. Try calling again.", failure.await()?.message)
        assertEquals(1000, sockets.single().closedWith)
    }
    @Test fun aDropWithNoHandleEndsTheCall() = runTest {
        val sockets = mutableListOf<FakeSocket>()
        val log = Log()
        val call = LiveCall(backgroundScope, { LiveSession("t", setup) }, { url, l -> FakeSocket(url, l).also(sockets::add) }, log)
        launch { call.start() }
        runCurrent()
        sockets[0].listener.text("""{"setupComplete":{}}""")
        sockets[0].listener.closed(1008, "")
        runCurrent()
        assertEquals(listOf("ready:false", "ended:The call timed out."), log.events)
        assertEquals(1, sockets.size)
    }
    @Test fun readsServerContentInTheWebOrder() {
        val m = GeminiLive.parse("""{"serverContent":{"interrupted":true,"modelTurn":{"parts":[{"inlineData":{"mimeType":"audio/pcm;rate=24000","data":"AAABAA=="}},{"inlineData":{"mimeType":"image/png","data":"AA=="}}]},"inputTranscription":{"text":"hi"},"outputTranscription":{"text":"Hello"}},"toolCall":{"functionCalls":[{"id":"c1","name":"ask_orchestrator","args":{"request":"Fix CI"}}]},"toolCallCancellation":{"ids":["c0"]}}""")!!
        assertEquals(listOf(4), m.audio.map { it.size })
        assertEquals("hi" to "Hello", m.heard to m.said)
        assertEquals(VoiceToolCall("c1", Voice.ASK, buildJsonObject { put("request", "Fix CI") }), m.toolCalls.single())
        assertEquals(listOf("c0"), m.cancelled)
        assertTrue(m.interrupted)
    }
    @Test fun writesToolResponsesAndAudioAsGeminiExpects() {
        val r = OfficeJson.parseToJsonElement(GeminiLive.toolResponse(listOf(VoiceToolResponse("c1", Voice.ASK, buildJsonObject { put("result", "ok"); put("scheduling", "INTERRUPT") })))).jsonObject
        assertEquals("""[{"id":"c1","name":"ask_orchestrator","response":{"result":"ok","scheduling":"INTERRUPT"}}]""", r["toolResponse"]!!.jsonObject["functionResponses"].toString())
        assertEquals("""{"realtimeInput":{"audio":{"data":"AAEC","mimeType":"audio/pcm;rate=16000"}}}""", GeminiLive.audio(byteArrayOf(0, 1, 2)))
    }
}
