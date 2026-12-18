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
        val audio = mutableListOf<ByteArray>()
        var closed = false
        override fun send(text: String): Boolean { sent += text; return true }
        override fun send(bytes: ByteArray): Boolean { audio += bytes; return true }
        override fun cancel() { closed = true }
    }
    private class FakeSpeaker : VoiceSpeaker {
        val played = mutableListOf<ByteArray>()
        var chimes = 0
        var interrupts = 0
        var closed = false
        override val speaking = false
        override val level = 0f
        override fun play(pcm: ByteArray) { played += pcm }
        override fun chime() { chimes++ }
        override fun interrupt() { interrupts++ }
        override fun close() { closed = true }
    }
    private class FakeMic : VoiceMic {
        override var muted = false
        override val level = 0f
        var closed = false
        override fun close() { closed = true }
    }
    private class FakePlatform(val micProblem: MicProblem? = null) : VoicePlatform {
        val speakers = mutableListOf<FakeSpeaker>()
        var mic: FakeMic? = null
        var onFrame: ((ByteArray, Float) -> Unit)? = null
        var began = 0
        var ended = 0
        override fun begin() { began++ }
        override fun recording() = Unit
        override fun end() { ended++ }
        override fun openSpeaker(): VoiceSpeaker = FakeSpeaker().also { speakers += it }
        override fun openMic(onFrame: (pcm: ByteArray, level: Float) -> Unit): MicOpen {
            micProblem?.let { return MicOpen.Refused(it) }
            this.onFrame = onFrame
            return MicOpen.Open(FakeMic().also { mic = it })
        }
    }
    private class FakeOffice(val id: String, val base: String) {
        val sockets = Channel<OfficeSocketListener>(Channel.UNLIMITED)
        val calls = Channel<FakeCall>(Channel.UNLIMITED)
        val allSent = mutableListOf<JsonObject>()
        var callsOpened = 0
    }
    private fun createEnv(scope: CoroutineScope, job: Job, offices: List<FakeOffice>, platform: FakePlatform = FakePlatform()): Triple<OfficeStore, OfficeConnection, FakePlatform> {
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
        vararg offices: FakeOffice, platform: FakePlatform = FakePlatform(), status: String = "idle",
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
    private class Env(val office: FakeOffice, val store: OfficeStore, val connection: OfficeConnection, val voice: VoiceCall, val platform: FakePlatform, val call: FakeCall, val notices: Channel<VoiceNotice>)
    private suspend fun Env.ready() {
        call.listener.text("""{"t":"ready","resumed":false}""")
        voice.state.first { it.startedAt != 0L && it.askMic }
    }
    @Test fun theDockShowsWhatTheOfficeSaysAndTheMicGoesUpAsAudio() = withCall(FakeOffice("office-a", "https://office-a.example")) { env ->
        val speaker = env.platform.speakers.single()
        env.ready()
        assertEquals(1, speaker.chimes)
        assertEquals("Call connected. Say what you want done.", env.voice.state.value.said?.text)
        env.voice.micAnswered(true)
        assertFalse(env.voice.state.value.askMic)
        val frame = ByteArray(VoiceWire.MIC_FRAME_BYTES) { 1 }
        env.platform.onFrame!!(frame, 0.5f)
        assertSame("mic frames go up as they are", frame, env.call.audio.single())
        // Gemini's speech plays as it arrives, and a barge-in drops what is queued.
        val speech = ByteArray(480) { 2 }
        env.call.listener.bytes(speech)
        assertSame(speech, speaker.played.single())
        env.call.listener.text("""{"t":"interrupted"}""")
        assertEquals(1, speaker.interrupts)
        env.call.listener.text("""{"t":"state","phase":"working","cost":"≈ $0.01","work":{"label":"Fixing the build","paused":false,"timed":true,"team":[{"name":"Byte","floor":"Home","doing":"running tests"}],"more":2}}""")
        val working = env.voice.state.first { it.phase == VoicePhase.Working }
        assertEquals("≈ $0.01", working.cost)
        assertEquals(VoiceWork("Fixing the build", listOf(VoiceWorker("Byte", "Home", "running tests")), more = 2, timed = true), working.work)
        env.call.listener.text("""{"t":"heard","text":"Fix the"}""")
        env.call.listener.text("""{"t":"heard","text":" build"}""")
        env.call.listener.text("""{"t":"said","text":"On it."}""")
        env.call.listener.text("""{"t":"turn"}""")
        env.call.listener.text("""{"t":"note","text":"Gemini dropped, reconnecting.","tone":"warn"}""")
        env.call.listener.text("""{"t":"reply","text":"**Done.** The build passes.","update":false}""")
        val replied = env.voice.state.first { it.transcript.hero != null }
        assertEquals(listOf("You: Fix the build", "Gemini: On it.", "Call: Gemini dropped, reconnecting."), replied.transcript.shown.map { "${it.label}: ${it.text}" })
        assertEquals(VoiceHero(replied.transcript.lines.last().id, "Done. The build passes.", update = false), replied.transcript.hero)
        assertEquals("Reply from the Orchestrator: Done. The build passes.", replied.said?.text)
        // Typing goes to the office, which relays it to the Orchestrator.
        assertTrue(env.voice.send("  Also bump the version "))
        assertEquals(VoiceWire.type("Also bump the version"), env.call.sent.single())
        assertEquals("nothing about the call travels over the office's main socket", emptyList<JsonObject>(), env.office.allSent.filter { it.getValue("t").jsonPrimitive.content.let { t -> t.startsWith("voice") || t.startsWith("orchestrator") } })
        env.voice.end()
        assertEquals(VoiceWire.HANGUP, env.call.sent.last())
        assertTrue(env.call.closed)
        assertTrue(speaker.closed)
        assertTrue(env.platform.mic!!.closed)
        assertEquals(1, env.platform.ended)
        assertFalse(env.voice.state.value.active)
        assertEquals(VoiceNotice("Call ended · 0:00 · ≈ $0.01. The Orchestrator keeps working on anything you asked.", warn = false), env.notices.receive())
    }
    @Test fun redialNeverPlaysOrInterruptsFromThePreviousSocket() = withCall(FakeOffice("office-a", "https://office-a.example")) { env ->
        env.ready()
        env.voice.end()
        env.voice.start()
        val next = env.office.calls.receive()
        next.listener.bytes(byteArrayOf(1, 2))
        env.call.listener.bytes(byteArrayOf(3, 4))
        env.call.listener.text("""{"t":"interrupted"}""")
        val output = env.platform.speakers.last()
        assertArrayEquals(byteArrayOf(1, 2), output.played.single())
        assertEquals(0, output.interrupts)
    }
    @Test fun theOfficeHasTheLastWordOnHowTheCallEnded() = withCall(FakeOffice("office-a", "https://office-a.example")) { env ->
        env.ready()
        env.call.listener.text("""{"t":"ended","text":"Calls need a Gemini key. Connect one in the office under Settings → Voice calls.","failed":true}""")
        env.voice.state.first { !it.active }
        assertEquals("the office already ended it", emptyList<String>(), env.call.sent)
        assertTrue(env.call.closed)
        assertEquals(VoiceNotice("Calls need a Gemini key. Connect one in the office under Settings → Voice calls.", warn = true), env.notices.receive())
    }
    @Test fun aCallThatNeverConnectsSaysSo() = withCall(FakeOffice("office-a", "https://office-a.example")) { env ->
        env.call.listener.failed(null)
        env.voice.state.first { !it.active }
        assertEquals(VoiceNotice("Couldn’t reach the office to start the call.", warn = true), env.notices.receive())
    }
    // An office from before hosted calls refuses the call socket's path (401); a server that doesn't know it may answer 404.
    @Test fun anOfficeThatRefusesTheCallSocketAsksForAnUpdateOnTheMac() = refusedWith(401)
    @Test fun anOfficeWithoutTheCallPathAsksForAnUpdateOnTheMac() = refusedWith(404)
    private fun refusedWith(code: Int) = withCall(FakeOffice("office-a", "https://office-a.example")) { env ->
        env.call.listener.failed(code)
        env.voice.state.first { !it.active }
        assertEquals(VoiceNotice("Couldn’t start the call. Update Droid Office on the Mac to call the Orchestrator.", warn = true), env.notices.receive())
    }
    @Test fun aDroppedCallSaysSo() = withCall(FakeOffice("office-a", "https://office-a.example")) { env ->
        env.ready()
        env.call.listener.closed(1006, "")
        env.voice.state.first { !it.active }
        assertTrue(env.notices.receive().let { it.warn && it.text.startsWith("The call dropped. · 0:00") })
    }
    @Test fun withoutAMicrophoneTheCallListensAndTakesTyping() = withCall(FakeOffice("office-a", "https://office-a.example"), platform = FakePlatform(MicProblem.Missing)) { env ->
        env.ready()
        env.voice.micAnswered(true)
        val state = env.voice.state.first { !it.mic }
        assertTrue(state.active)
        assertEquals("${MicProblem.Missing.words} You can still listen and type below.", state.transcript.lines.single().text)
        assertTrue(env.voice.send("Status?"))
        assertEquals(listOf(VoiceWire.type("Status?")), env.call.sent)
    }
    @Test fun typingWaitsWhileTheOrchestratorAsksTheOwnerSomething() = withCall(FakeOffice("office-a", "https://office-a.example"), status = "needs_input") { env ->
        env.ready()
        assertFalse(env.voice.send("Ship it"))
        assertEquals(1, env.voice.state.value.nudge)
        assertEquals("Answer the question above first.", env.voice.state.value.said?.text)
        assertEquals(emptyList<String>(), env.call.sent)
    }
    @Test fun typingBeforeTheCallConnectsIsRefused() = withCall(FakeOffice("office-a", "https://office-a.example")) { env ->
        assertFalse(env.voice.send("Too early"))
        assertEquals(emptyList<String>(), env.call.sent)
    }
    @Test fun switchingOfficesEndsTheCallWithoutTouchingTheNewOffice() {
        val officeA = FakeOffice("office-a", "https://office-a.example")
        val officeB = FakeOffice("office-b", "https://office-b.example")
        withCall(officeA, officeB) { env ->
            env.ready()
            env.store.setActive(officeB.id)
            env.voice.state.first { !it.active }
            assertEquals(VoiceWire.HANGUP, env.call.sent.last())
            assertTrue(env.call.closed)
            assertEquals(VoiceNotice("Call ended because you switched offices. · 0:00", warn = false), env.notices.receive())
            officeB.sockets.receive().text(welcomeJson())
            env.connection.link.first { it.phase == Phase.Connected && it.officeId == officeB.id }
            assertEquals("Office B never hosts Office A's call", 0, officeB.callsOpened)
            assertEquals(emptyList<JsonObject>(), officeB.allSent.filter { it.getValue("t").jsonPrimitive.content.startsWith("orchestrator") })
        }
    }
    @Test fun forgettingTheOfficeEndsTheCall() = withCall(FakeOffice("office-a", "https://office-a.example")) { env ->
        env.ready()
        env.store.remove("office-a")
        env.voice.state.first { !it.active }
        assertTrue(env.call.closed)
        assertEquals(VoiceNotice("Call ended because this office was removed. · 0:00", warn = false), env.notices.receive())
    }
    @Test fun aCallNeedsTheOffice() = runBlocking {
        val job = SupervisorJob()
        val scope = CoroutineScope(coroutineContext + job)
        val office = FakeOffice("office-a", "https://office-a.example")
        val (_, connection, platform) = createEnv(scope, job, listOf(office))
        val voice = VoiceCall(scope, connection, platform)
        val notice = scope.async(start = CoroutineStart.UNDISPATCHED) { voice.notices.first() }
        try {
            voice.start()
            assertEquals(VoiceNotice("Connect to the office first.", warn = true), withTimeout(5_000) { notice.await() })
            assertFalse(voice.state.value.active)
            assertEquals(0, office.callsOpened)
        } finally {
            job.cancelAndJoin()
        }
    }
}
