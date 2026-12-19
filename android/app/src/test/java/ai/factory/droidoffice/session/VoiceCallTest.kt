package ai.factory.droidoffice.session
import ai.factory.droidoffice.core.*
import ai.factory.droidoffice.data.*
import ai.factory.droidoffice.net.*
import androidx.datastore.preferences.core.PreferenceDataStoreFactory
import java.io.File
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.*
import kotlinx.serialization.json.*
import org.junit.*
import org.junit.Assert.*
import org.junit.rules.TemporaryFolder
class VoiceCallTest {
    @get:Rule val folder = TemporaryFolder()
    /** The phone's end of `/ws/voice`. */
    private class FakeCall(val listener: OfficeSocketListener) : OfficeSocket {
        val sent = mutableListOf<String>()
        var closed = false
        override fun send(text: String): Boolean { sent += text; return true }
        override fun cancel() { closed = true }
    }
    private class FakeSpeaker : VoiceSpeaker {
        data class Playback(val audio: NarrationAudio, val audible: () -> Unit, val complete: CompletableDeferred<Boolean>)
        val played = Channel<Playback>(Channel.UNLIMITED)
        override var position: NarrationPosition? = null
        var stops = 0
        override suspend fun play(audio: NarrationAudio, onAudible: () -> Unit): Boolean {
            position = null
            val result = CompletableDeferred<Boolean>()
            played.send(Playback(audio, { if (!result.isCompleted) position = NarrationPosition(1.0); onAudible() }, result))
            return result.await()
        }
        override fun stop() { position = null; stops++ }
    }    private class FakeOffice(val id: String, val base: String) {
        val sockets = Channel<OfficeSocketListener>(Channel.UNLIMITED)
        val calls = Channel<FakeCall>(Channel.UNLIMITED)
        val allSent = mutableListOf<JsonObject>()
        var callsOpened = 0
    }
    private fun createEnv(scope: CoroutineScope, job: Job, offices: List<FakeOffice>, platform: FakeSpeaker = FakeSpeaker()): Triple<OfficeStore, OfficeConnection, FakeSpeaker> {
        val prefs = AndroidOfficePreferences(PreferenceDataStoreFactory.create(scope = CoroutineScope(job + Dispatchers.IO)) { File(folder.root, "offices.preferences_pb") })
        val vault = object : OfficeVault {
            val keys = mutableMapOf<String, OfficeKey>()
            override fun seal(office: PairedOffice, token: String): String { val h = "h-${office.id}"; keys[h] = OfficeKey(office.id, office.auth, office.bases, token); return h }
            override fun open(office: PairedOffice, sealed: String) = keys[sealed]?.auth(office)
            override fun discard(sealed: String) { keys.remove(sealed) }
        }
        val store = OfficeStore(prefs, scope, vault, Receipts(File(folder.root, "receipts")))
        val byBase = offices.associateBy { it.base }
        val api = OfficeApi(object : OfficeTransport {
            override fun pairingOrigins(bases: List<String>) = iosPairingOrigins(bases, simulator = false)
            override suspend fun execute(request: OfficeRequest): WbFetched {
                val office = byBase.getValue(request.base)
                val path = request.url().removePrefix(request.base)
                val json = when (path) {
                    "/api/mobile/hello" -> """{"ok":true,"deviceId":"${office.id}","office":{"name":"${office.id}"}}"""
                    else -> error("Unexpected request $path on ${office.id}")
                }
                return WbFetched(200, "application/json", emptyMap(), json.encodeToByteArray())
            }
            override fun fetch(request: OfficeRequest): WbFetched = error("Unexpected resource request")
            override fun socket(request: OfficeRequest, listener: OfficeSocketListener): OfficeSocket {
                val office = byBase.getValue(request.base)
                if (request.url().removePrefix(request.base).substringBefore('?') == "/ws/voice") {
                    office.callsOpened++
                    return FakeCall(listener).also { office.calls.trySend(it) }
                }
                office.sockets.trySend(listener)
                return object : OfficeSocket {
                    override fun send(text: String): Boolean { office.allSent += OfficeJson.parseToJsonElement(text).jsonObject; return true }
                    override fun cancel() = Unit
                }
            }
        })
        val network = object : OfficeNetwork { override val state = MutableStateFlow(NetState(true, "wifi", wifi = true, vpn = false)) }
        val connection = OfficeConnection(scope, api, store, network, "Phone")
        return Triple(store, connection, platform)
    }
    private fun welcomeJson(status: String = "idle") = """{"t":"welcome","floor":"home","floors":[{"id":"home"}],"building":[],"missionControl":{"orchestrator":{"settings":{"on":true},"agent":{"worker":{"id":"orchestrator","name":"Orchestrator","status":"$status","createdAt":10,"sessionId":"s1"}}}}}"""
    /** Pairs [offices], connects to the first, and runs [body] with a call on it. */
    private fun withCall(
        vararg offices: FakeOffice, platform: FakeSpeaker = FakeSpeaker(), status: String = "idle",
        body: suspend CoroutineScope.(Env) -> Unit,
    ) = runBlocking {
        val job = SupervisorJob()
        val scope = CoroutineScope(coroutineContext + job)
        val (store, connection, fake) = createEnv(scope, job, offices.toList(), platform)
        val voice = VoiceCall(scope, connection, fake)
        val notices = Channel<VoiceNotice>(Channel.UNLIMITED)
        scope.launch(start = CoroutineStart.UNDISPATCHED) { voice.notices.collect { notices.trySend(it) } }
        try {
            withTimeout(5_000) {
                val first = offices.first()
                for (o in offices.reversed()) store.save(PairedOffice(o.id, o.id, bases = listOf(o.base)), "tok-${o.id}")
                store.snapshot.first { it.activeId == first.id }
                connection.hold("test")
                first.sockets.receive().text(welcomeJson(status))
                connection.link.first { it.phase == Phase.Connected && it.officeId == first.id }
                voice.setForeground(true)
                voice.start()
                val call = first.calls.receive()
                voice.state.first { it.active }
                body(Env(first, store, connection, voice, fake, call, notices))
            }
        } finally {
            voice.end()
            job.cancelAndJoin()
        }
    }
    private data class Env(val office: FakeOffice, val store: OfficeStore, val connection: OfficeConnection, val voice: VoiceCall, val platform: FakeSpeaker, val call: FakeCall, val notices: Channel<VoiceNotice>)
    private suspend fun Env.ready() {
        call.listener.opened()
        call.frame("""{"t":"started","startedAt":1797609600000,"generationId":"g1"}""")
        voice.state.first { it.startedAt != null }
    }
    private fun FakeCall.frame(json: String) = listener.text(json)
    private fun FakeCall.message(g: String, id: String) = frame("""{"t":"message","generationId":"$g","messageId":"$id","replay":false}""")
    private fun FakeCall.sentence(g: String, id: String, index: Int, text: String, words: String = "null") =
        frame("""{"t":"sentence","generationId":"$g","messageId":"$id","sentenceIndex":$index,"text":"$text","words":$words}""")
    private fun FakeCall.audio(g: String, id: String, index: Int, chunk: Int, final: Boolean, data: String, format: String = "wav") =
        frame("""{"t":"audio","generationId":"$g","messageId":"$id","sentenceIndex":$index,"format":"$format","sampleRate":24000,"chunkIndex":$chunk,"final":$final,"data":"$data"}""")
    private fun FakeCall.deliver(g: String, id: String, text: String) {
        message(g, id)
        sentence(g, id, 0, text)
        audio(g, id, 0, 0, true, "AQI=")
    }
    private suspend fun FakeCall.sync(voice: VoiceCall, id: String) {
        frame("""{"t":"history","messages":[{"messageId":"$id","sentences":[{"sentenceIndex":0,"text":"A cached sentence."}]}]}""")
        voice.state.first { it.history.singleOrNull()?.messageId == id }
    }

    @Test fun startsAfterUpgradeAndTypesDirectlyWhileTheOrchestratorWorks() = withCall(FakeOffice("office-a", "https://office-a.example")) { env ->
        assertFalse(env.voice.send("Too early"))
        assertTrue(env.call.sent.isEmpty())
        env.ready()
        assertEquals(listOf("""{"t":"start"}""", """{"t":"history"}"""), env.call.sent)
        env.call.frame("""{"t":"state","phase":"working","turnId":"turn1","work":{"label":"Fixing the build","paused":false,"timed":true,"team":[{"name":"Byte","floor":"Home","doing":"running tests"}],"more":2}}""")
        val working = env.voice.state.first { it.phase == VoiceWorkPhase.Working }
        assertEquals(VoiceWorker("Byte", "Home", "running tests"), working.work?.team?.single())
        assertNotNull(working.workingSince)
        assertTrue(env.voice.send("  Also bump the version "))
        assertEquals("""{"t":"type","text":"Also bump the version"}""", env.call.sent.last())
        assertTrue(env.office.allSent.none { it.getValue("t").jsonPrimitive.content.startsWith("orchestrator") })
        env.voice.end()
        assertEquals("""{"t":"end"}""", env.call.sent.last())
        assertTrue(env.call.closed)
        assertFalse(env.voice.state.value.active)
        assertTrue(env.notices.receive().text.startsWith("Call ended · "))
    }

    @Test fun assemblesChunksAndPlaysSentencesInOrderBeforeReportingCompletion() = withCall(FakeOffice("office-a", "https://office-a.example")) { env ->
        env.ready()
        env.call.message("g1", "m1")
        env.call.sentence("g1", "m1", 0, "First.")
        env.call.audio("g1", "m1", 0, 0, false, "AQI=")
        env.call.sentence("g1", "m1", 1, "Second.")
        env.call.audio("g1", "m1", 1, 0, true, "AwQ=", format = "mp3")
        env.call.sync(env.voice, "waiting-for-first")
        assertTrue(env.platform.played.tryReceive().isFailure)
        env.call.audio("g1", "m1", 0, 1, true, "BQY=")
        val first = env.platform.played.receive()
        assertArrayEquals(byteArrayOf(1, 2, 5, 6), first.audio.bytes)
        assertEquals(VoiceAudioFormat.Wav, first.audio.format)
        assertNull(env.voice.state.value.caption)
        first.audible()
        assertEquals("First.", env.voice.state.value.caption)
        assertFalse(env.voice.send("Not while audible"))
        assertEquals("""{"t":"history"}""", env.call.sent.last())

        env.call.message("g1", "m2")
        env.call.sentence("g1", "m2", 0, "Third.")
        env.call.audio("g1", "m2", 0, 0, true, "Bw==")
        first.complete.complete(true)
        val second = env.platform.played.receive()
        assertEquals("""{"t":"playback-progress","generationId":"g1","messageId":"m1","sentenceIndex":0,"completed":true}""", env.call.sent.last())
        assertEquals(VoiceAudioFormat.Mp3, second.audio.format)
        second.audible()
        assertEquals("Second.", env.voice.state.value.caption)
        second.complete.complete(true)
        val third = env.platform.played.receive()
        third.audible()
        assertEquals("Third.", env.voice.state.value.caption)
    }

    @Test fun interruptReportsOnlyFullyHeardWordsAndCutsOffOldGeneration() = withCall(FakeOffice("office-a", "https://office-a.example")) { env ->
        env.ready()
        env.call.frame("""{"t":"state","phase":"working","turnId":"turn1"}""")
        env.voice.state.first { it.phase == VoiceWorkPhase.Working }
        env.call.sentence("g1", "m1", 0, "One two three.", """[{"text":"One","startMs":0,"endMs":200},{"text":"two","startMs":240,"endMs":500},{"text":"three","startMs":550,"endMs":900}]""")
        env.call.audio("g1", "m1", 0, 0, true, "AQ==")
        val playing = env.platform.played.receive()
        playing.audible()
        env.platform.position = NarrationPosition(499.0)
        env.voice.interrupt()
        assertEquals("""{"t":"interrupt","generationId":"g1","turnId":"turn1","progress":{"generationId":"g1","messageId":"m1","sentenceIndex":0,"completed":false,"wordsHeard":1}}""", env.call.sent.last())
        assertNull(env.voice.state.value.caption)
        playing.audible()
        playing.complete.complete(true)
        assertNull(env.voice.state.value.caption)
        assertTrue(env.voice.send("Change direction"))

        env.call.deliver("g1", "late", "Not before reset.")
        env.call.frame("""{"t":"playback-reset","generationId":"g2"}""")
        env.call.deliver("g1", "still-late", "Not after reset.")
        env.call.deliver("g2", "fresh", "New turn.")
        env.platform.played.receive().audible()
        assertEquals("New turn.", env.voice.state.value.caption)
        assertTrue(env.call.sent.none { it.contains(""""completed":true""") })
    }

    @Test fun aRejectedStaleInterruptDoesNotMuteTheCurrentGeneration() = withCall(FakeOffice("office-a", "https://office-a.example")) { env ->
        env.ready()
        env.call.deliver("g1", "m1", "Old turn.")
        env.platform.played.receive().audible()
        env.voice.interrupt()
        env.call.frame("""{"t":"error","text":"That turn already ended."}""")
        assertEquals("That turn already ended.", env.voice.state.first { it.error != null }.error)
        env.call.deliver("g1", "m2", "Current turn.")
        env.platform.played.receive().audible()
        assertEquals("Current turn.", env.voice.state.value.caption)
    }

    @Test fun aSilentlyIgnoredInterruptDropsTheCutMessageButLetsTheNewTurnSpeak() = withCall(FakeOffice("office-a", "https://office-a.example")) { env ->
        env.ready()
        env.call.frame("""{"t":"state","phase":"working","turnId":"old"}""")
        env.call.deliver("g1", "m1", "Old turn.")
        env.platform.played.receive().audible()
        env.voice.interrupt()
        env.call.frame("""{"t":"state","phase":"working","turnId":"new"}""")
        env.call.sentence("g1", "m1", 1, "More of the cut message.")
        env.call.audio("g1", "m1", 1, 0, true, "AQ==")
        env.call.deliver("g1", "m2", "Current turn.")
        env.platform.played.receive().audible()
        assertEquals("Current turn.", env.voice.state.value.caption)
    }

    @Test fun ignoredStopSpeakingDoesNotHoldTheCurrentGenerationForever() = withCall(FakeOffice("office-a", "https://office-a.example")) { env ->
        env.ready()
        env.call.deliver("g1", "m1", "Cut this sentence.")
        env.platform.played.receive().audible()
        env.voice.stopSpeaking()
        assertNull(env.voice.state.value.caption)
        delay(1_100)
        env.call.deliver("g1", "m2", "Narration recovered.")
        withTimeout(2_000) { env.platform.played.receive().audible() }
        assertEquals("Narration recovered.", env.voice.state.value.caption)
    }

    @Test fun stopsSpeakingWithoutInterruptingAndReplaysLastOrAnEarlierMessage() = withCall(FakeOffice("office-a", "https://office-a.example")) { env ->
        env.ready()
        env.call.deliver("g1", "m1", "First.")
        env.platform.played.receive().audible()
        env.voice.stopSpeaking()
        assertEquals(listOf(
            """{"t":"playback-progress","generationId":"g1","messageId":"m1","sentenceIndex":0,"completed":false}""",
            """{"t":"stop-speaking","generationId":"g1"}""",
        ), env.call.sent.takeLast(2))
        assertNull(env.voice.state.value.caption)

        env.call.frame("""{"t":"playback-reset","generationId":"g2"}""")
        env.call.sync(env.voice, "m1")
        env.call.frame("""{"t":"history","append":true,"messages":[{"messageId":"m2","sentences":[{"sentenceIndex":0,"text":"Latest."}]}]}""")
        env.call.frame("""{"t":"history","append":true,"messages":[{"messageId":"m1","sentences":[{"sentenceIndex":0,"text":"First."}]}]}""")
        val history = env.voice.state.first { it.history.firstOrNull()?.sentences?.singleOrNull()?.text == "First." }.history
        assertEquals(listOf("m1", "m2"), history.map { it.messageId })
        env.voice.requestHistory()
        assertEquals("""{"t":"history"}""", env.call.sent.last())
        env.voice.replay()
        assertEquals("""{"t":"replay"}""", env.call.sent.last())
        env.call.frame("""{"t":"playback-reset","generationId":"g3"}""")
        env.call.deliver("g3", "m2", "Latest.")
        val replay = env.platform.played.receive()
        replay.audible()
        assertEquals("Latest.", env.voice.state.value.caption)
        replay.complete.complete(true)
        env.voice.state.first { it.caption == null }
        env.voice.replay("m1")
        assertEquals("""{"t":"replay","messageId":"m1"}""", env.call.sent.last())
        env.call.frame("""{"t":"playback-reset","generationId":"g4"}""")
        env.call.deliver("g4", "m1", "First.")
        env.platform.played.receive().audible()
        assertEquals("First.", env.voice.state.value.caption)
    }

    @Test fun backgroundingDropsCurrentAndMissedAudioButHistoryCanReplayIt() = withCall(FakeOffice("office-a", "https://office-a.example")) { env ->
        env.ready()
        env.call.deliver("g1", "m1", "Being heard.")
        val active = env.platform.played.receive()
        active.audible()
        env.call.sentence("g1", "m1", 1, "Partly received.")
        env.call.audio("g1", "m1", 1, 0, false, "Ag==")
        env.call.sync(env.voice, "m1")
        val stopped = env.platform.stops
        env.voice.setForeground(false)
        assertTrue(env.platform.stops > stopped)
        assertNull(env.voice.state.value.caption)
        assertTrue(env.voice.state.value.active)
        active.complete.complete(true)
        env.call.deliver("g1", "m2", "Missed while away.")
        env.call.sync(env.voice, "m2")
        assertTrue(env.platform.played.tryReceive().isFailure)
        assertTrue(env.call.sent.none { it.contains("stop-speaking") || it == """{"t":"end"}""" })

        env.voice.setForeground(true)
        assertEquals("""{"t":"history"}""", env.call.sent.last())
        env.call.audio("g1", "m1", 1, 1, true, "Ag==")
        env.call.sentence("g1", "m2", 1, "Tail of a missed message.")
        env.call.audio("g1", "m2", 1, 0, true, "Aw==")
        env.call.sync(env.voice, "m2-full")
        assertTrue(env.platform.played.tryReceive().isFailure)
        assertEquals("m2-full", env.voice.state.value.history.single().messageId)
        env.voice.replay("m2")
        env.call.frame("""{"t":"playback-reset","generationId":"g2"}""")
        env.call.deliver("g2", "m2", "Missed while away.")
        env.platform.played.receive().audible()
        assertEquals("Missed while away.", env.voice.state.value.caption)
    }

    @Test fun malformedAudioDoesNotBlockTheFollowingSentence() = withCall(FakeOffice("office-a", "https://office-a.example")) { env ->
        env.ready()
        env.call.sentence("g1", "m1", 0, "Invalid chunks.")
        env.call.audio("g1", "m1", 0, 1, true, "AQ==")
        env.call.deliver("g1", "m2", "Valid.")
        env.platform.played.receive().audible()
        assertEquals("Valid.", env.voice.state.value.caption)
        assertNotNull(env.voice.state.value.error)
    }

    @Test fun redialIgnoresFramesFromThePreviousSocketEvenIfTheGenerationMatches() = withCall(FakeOffice("office-a", "https://office-a.example")) { env ->
        env.ready()
        env.voice.end()
        env.voice.start()
        val next = env.office.calls.receive()
        env.copy(call = next).ready()
        env.call.deliver("g1", "old", "Previous socket.")
        env.call.frame("""{"t":"ended","text":"Old error","failed":true}""")
        next.deliver("g1", "new", "Current socket.")
        env.platform.played.receive().audible()
        assertEquals("Current socket.", env.voice.state.value.caption)
    }

    @Test fun theOfficeHasTheLastWordOnHowTheCallEnded() = withCall(FakeOffice("office-a", "https://office-a.example")) { env ->
        env.ready()
        env.call.frame("""{"t":"ended","text":"Narration is unavailable.","failed":true}""")
        env.voice.state.first { !it.active }
        assertTrue(env.call.sent.none { it == """{"t":"end"}""" })
        assertTrue(env.call.closed)
        assertEquals(VoiceNotice("Narration is unavailable.", warn = true), env.notices.receive())
    }

    @Test fun aCallThatNeverConnectsSaysSo() = withCall(FakeOffice("office-a", "https://office-a.example")) { env ->
        env.call.listener.failed(null)
        env.voice.state.first { !it.active }
        assertEquals(VoiceNotice("Couldn’t reach the office to start the call.", warn = true), env.notices.receive())
    }

    @Test fun typingWaitsWhileTheOrchestratorAsksTheOwnerSomething() = withCall(FakeOffice("office-a", "https://office-a.example"), status = "needs_input") { env ->
        env.ready()
        assertFalse(env.voice.send("Ship it"))
        assertEquals(1, env.voice.state.value.nudge)
        assertEquals("""{"t":"history"}""", env.call.sent.last())
    }

    @Test fun switchingOfficesEndsTheCallWithoutTouchingTheNewOffice() {
        val officeA = FakeOffice("office-a", "https://office-a.example")
        val officeB = FakeOffice("office-b", "https://office-b.example")
        withCall(officeA, officeB) { env ->
            env.ready()
            env.store.setActive(officeB.id)
            env.voice.state.first { !it.active }
            assertEquals("""{"t":"end"}""", env.call.sent.last())
            assertTrue(env.call.closed)
            assertEquals(VoiceNotice("Call ended because you switched offices.", warn = false), env.notices.receive())
            officeB.sockets.receive().text(welcomeJson())
            env.connection.link.first { it.phase == Phase.Connected && it.officeId == officeB.id }
            assertEquals(0, officeB.callsOpened)
        }
    }
}
