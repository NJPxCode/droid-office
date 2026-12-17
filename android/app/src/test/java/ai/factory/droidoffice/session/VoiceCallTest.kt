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
    private class FakeLiveSocket(val listener: LiveSocketListener) : LiveSocket {
        val sent = mutableListOf<String>()
        var closedWith: Int? = null
        override fun send(text: String): Boolean { sent += text; return true }
        override fun close(code: Int, reason: String?) { closedWith = code }
    }
    private class FakeSpeaker : VoiceSpeaker {
        override val speaking = false
        override val level = 0f
        override fun play(pcm: ByteArray) = Unit
        override fun chime() = Unit
        override fun interrupt() = Unit
        override fun close() = Unit
    }
    private class FakePlatform : VoicePlatform {
        val opened = Channel<FakeLiveSocket>(Channel.UNLIMITED)
        override val sockets = LiveSockets { _, listener -> FakeLiveSocket(listener).also { opened.trySend(it) } }
        override fun begin() = Unit
        override fun recording() = Unit
        override fun end() = Unit
        override fun openSpeaker(): VoiceSpeaker = FakeSpeaker()
        override fun openMic(onFrame: (pcm: ByteArray, level: Float) -> Unit): MicOpen = MicOpen.Refused(MicProblem.Denied)
    }
    private class FakeOffice(val id: String, val base: String) {
        val sockets = Channel<OfficeSocketListener>(Channel.UNLIMITED)
        val sent = Channel<JsonObject>(Channel.UNLIMITED)
        val allSent = mutableListOf<JsonObject>()
        val liveSessionRequests = mutableListOf<String>()
        suspend fun nextMessage(skipThreadRead: Boolean = true): JsonObject {
            while (true) {
                val msg = sent.receive()
                if (!skipThreadRead || msg.getValue("t").jsonPrimitive.content != "thread.read") return msg
            }
        }
        fun drainSent(): List<JsonObject> = buildList { while (true) { add(sent.tryReceive().getOrNull() ?: break) } }
    }
    private fun createEnv(scope: CoroutineScope, job: Job, offices: List<FakeOffice>): Triple<OfficeStore, OfficeConnection, FakePlatform> {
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
                val json = when {
                    path == "/api/mobile/hello" -> """{"ok":true,"deviceId":"${office.id}","office":{"name":"${office.id}"}}"""
                    path.startsWith("/api/live/session") -> {
                        office.liveSessionRequests += path
                        """{"token":"tok-${office.id}","setup":{"model":"models/gemini-live-1"}}"""
                    }
                    else -> error("Unexpected request $path on ${office.id}")
                }
                return WbFetched(200, "application/json", emptyMap(), json.encodeToByteArray())
            }
            override fun fetch(request: OfficeRequest): WbFetched = error("Unexpected resource request")
            override fun socket(request: OfficeRequest, listener: OfficeSocketListener): OfficeSocket {
                val office = byBase.getValue(request.base)
                office.sockets.trySend(listener)
                return object : OfficeSocket {
                    override fun send(text: String): Boolean {
                        val obj = OfficeJson.parseToJsonElement(text).jsonObject
                        office.allSent += obj
                        return office.sent.trySend(obj).isSuccess
                    }
                    override fun cancel() = Unit
                }
            }
        })
        val network = object : OfficeNetwork { override val state = MutableStateFlow(NetState(true, "wifi", wifi = true, vpn = false)) }
        val connection = OfficeConnection(scope, api, store, network, "Phone")
        return Triple(store, connection, FakePlatform())
    }
    private fun welcomeJson() = """{"t":"welcome","floor":"home","floors":[{"id":"home"}],"building":[],"missionControl":{"orchestrator":{"settings":{"on":true},"agent":{"worker":{"id":"orchestrator","name":"Orchestrator","status":"idle","createdAt":10,"sessionId":"s1"}}}}}"""
    @Test fun switchingOfficesEndsTheActiveCallWithoutTouchingTheNewOffice() = runBlocking {
        val job = SupervisorJob()
        val scope = CoroutineScope(coroutineContext + job)
        val officeA = FakeOffice("office-a", "https://office-a.example")
        val officeB = FakeOffice("office-b", "https://office-b.example")
        val (store, connection, platform) = createEnv(scope, job, listOf(officeA, officeB))
        val voice = VoiceCall(scope, connection, platform)
        val notices = Channel<VoiceNotice>(Channel.UNLIMITED)
        val noticeJob = scope.launch(start = CoroutineStart.UNDISPATCHED) { voice.notices.collect { notices.trySend(it) } }
        try {
            withTimeout(5_000) {
                store.save(PairedOffice(officeB.id, "Office B", bases = listOf(officeB.base)), "tok-b")
                store.save(PairedOffice(officeA.id, "Office A", bases = listOf(officeA.base)), "tok-a")
                store.snapshot.first { it.activeId == officeA.id }
                connection.hold("test")
                val wsA = officeA.sockets.receive()
                wsA.text(welcomeJson())
                connection.link.first { it.phase == Phase.Connected && it.officeId == officeA.id }
                voice.start()
                val live = platform.opened.receive()
                live.listener.opened()
                live.listener.text("""{"setupComplete":{}}""")
                voice.state.first { it.active && it.link == VoiceLink.Live }
                val voiceOn = officeA.nextMessage()
                assertEquals("orchestrator.voice", voiceOn.getValue("t").jsonPrimitive.content)
                assertTrue(voiceOn.getValue("on").jsonPrimitive.boolean)
                store.setActive(officeB.id)
                // Office A gets the call's final report and its end before the phone leaves it.
                val finalUsage = officeA.nextMessage()
                assertEquals("voice.usage", finalUsage.getValue("t").jsonPrimitive.content)
                assertTrue(finalUsage.containsKey("duration"))
                val voiceOff = officeA.nextMessage()
                assertEquals("orchestrator.voice", voiceOff.getValue("t").jsonPrimitive.content)
                assertFalse(voiceOff.getValue("on").jsonPrimitive.boolean)
                val wsB = officeB.sockets.receive()
                wsB.text(welcomeJson())
                connection.link.first { it.phase == Phase.Connected && it.officeId == officeB.id }
                voice.state.first { !it.active }
                assertEquals(1000, live.closedWith)
                // The office mints no prices here, so the notice leaves the cost out rather than calling it unknown.
                assertEquals(VoiceNotice("Call ended because you switched offices. · 0:00", warn = false), notices.receive())
                assertEquals("Office B never mints a voice session for Office A's call", emptyList<String>(), officeB.liveSessionRequests)
                assertEquals("Office B receives no messages from Office A's call", emptyList<JsonObject>(), officeB.allSent)
            }
        } finally {
            noticeJob.cancel()
            job.cancelAndJoin()
        }
    }
    @Test fun forgettingTheActiveOfficeEndsTheActiveCall() = runBlocking {
        val job = SupervisorJob()
        val scope = CoroutineScope(coroutineContext + job)
        val officeA = FakeOffice("office-a", "https://office-a.example")
        val (store, connection, platform) = createEnv(scope, job, listOf(officeA))
        val voice = VoiceCall(scope, connection, platform)
        val notices = Channel<VoiceNotice>(Channel.UNLIMITED)
        val noticeJob = scope.launch(start = CoroutineStart.UNDISPATCHED) { voice.notices.collect { notices.trySend(it) } }
        try {
            withTimeout(5_000) {
                store.save(PairedOffice(officeA.id, "Office A", bases = listOf(officeA.base)), "tok-a")
                store.snapshot.first { it.activeId == officeA.id }
                connection.hold("test")
                val wsA = officeA.sockets.receive()
                wsA.text(welcomeJson())
                connection.link.first { it.phase == Phase.Connected && it.officeId == officeA.id }
                voice.start()
                val live = platform.opened.receive()
                live.listener.opened()
                live.listener.text("""{"setupComplete":{}}""")
                voice.state.first { it.active && it.link == VoiceLink.Live }
                store.remove(officeA.id)
                voice.state.first { !it.active }
                assertEquals(1000, live.closedWith)
                assertEquals(VoiceNotice("Call ended because this office was removed. · 0:00", warn = false), notices.receive())
            }
        } finally {
            noticeJob.cancel()
            job.cancelAndJoin()
        }
    }
    @Test fun voiceCallUsesOrchestratorVoiceInsteadOfWorkerAttachAcrossScreenAndHangup() = runBlocking {
        val job = SupervisorJob()
        val scope = CoroutineScope(coroutineContext + job)
        val officeA = FakeOffice("office-a", "https://office-a.example")
        val (store, connection, platform) = createEnv(scope, job, listOf(officeA))
        val voice = VoiceCall(scope, connection, platform)
        try {
            withTimeout(5_000) {
                store.save(PairedOffice(officeA.id, "Office A", bases = listOf(officeA.base)), "tok-a")
                store.snapshot.first { it.activeId == officeA.id }
                connection.hold("test")
                val ws1 = officeA.sockets.receive()
                ws1.text(welcomeJson())
                connection.link.first { it.phase == Phase.Connected && it.officeId == officeA.id }
                voice.start()
                val live = platform.opened.receive()
                live.listener.opened()
                live.listener.text("""{"setupComplete":{}}""")
                voice.state.first { it.active && it.link == VoiceLink.Live }
                val onConnect = officeA.nextMessage()
                assertEquals("orchestrator.voice", onConnect.getValue("t").jsonPrimitive.content)
                assertTrue(onConnect.getValue("on").jsonPrimitive.boolean)
                assertTrue("voice call never sends worker.attach", officeA.allSent.none { it.getValue("t").jsonPrimitive.content == "worker.attach" })
                // Opening and leaving the Orchestrator screen only sends its own pane attach/detach, never a voice watch.
                connection.attach(ORCHESTRATOR_ID)
                val screenAttach = officeA.nextMessage()
                assertEquals("worker.attach", screenAttach.getValue("t").jsonPrimitive.content)
                assertNull("pane attach streams normally", screenAttach["stream"])
                connection.detach(ORCHESTRATOR_ID)
                val screenDetach = officeA.nextMessage()
                assertEquals("worker.detach", screenDetach.getValue("t").jsonPrimitive.content)
                // Dropping and reconnecting the same office keeps the call alive and re-announces orchestrator.voice.
                ws1.closed(1006, "dropped")
                val ws2 = officeA.sockets.receive()
                ws2.text(welcomeJson())
                val onReconnect = officeA.nextMessage()
                assertEquals("orchestrator.voice", onReconnect.getValue("t").jsonPrimitive.content)
                assertTrue(onReconnect.getValue("on").jsonPrimitive.boolean)
                val resent = officeA.nextMessage()
                assertEquals("the reconnect resends the live totals", "voice.usage", resent.getValue("t").jsonPrimitive.content)
                assertFalse(resent.containsKey("duration"))
                assertTrue("call survives same-office reconnect", voice.state.value.active)
                // A completed turn reports Gemini's per-turn usage by modality.
                live.listener.text("""{"serverContent":{"turnComplete":true},"usageMetadata":{"promptTokenCount":2149,"responseTokenCount":73,"totalTokenCount":2275,"promptTokensDetails":[{"modality":"TEXT","tokenCount":2149}],"responseTokensDetails":[{"modality":"AUDIO","tokenCount":73}],"thoughtsTokenCount":53}}""")
                val usage = officeA.nextMessage()
                assertEquals("voice.usage", usage.getValue("t").jsonPrimitive.content)
                assertEquals(1, usage.getValue("turns").jsonPrimitive.int)
                assertEquals(73, usage.getValue("tokens").jsonObject.getValue("outAudio").jsonPrimitive.int)
                assertEquals(53, usage.getValue("tokens").jsonObject.getValue("thoughts").jsonPrimitive.int)
                // Hanging up sends its final usage, then orchestrator.voice(false), and no worker.detach.
                voice.end()
                val finalUsage = officeA.nextMessage()
                assertEquals("voice.usage", finalUsage.getValue("t").jsonPrimitive.content)
                assertTrue(finalUsage.getValue("elapsed").jsonPrimitive.long >= finalUsage.getValue("duration").jsonPrimitive.long)
                val onEnd = officeA.nextMessage()
                assertEquals("orchestrator.voice", onEnd.getValue("t").jsonPrimitive.content)
                assertFalse(onEnd.getValue("on").jsonPrimitive.boolean)
                assertEquals(emptyList<JsonObject>(), officeA.drainSent())
            }
        } finally {
            job.cancelAndJoin()
        }
    }
    @Test fun hangingUpWhileTheOfficeIsDownSendsTheFinalReportOnceItIsBack() = runBlocking {
        val job = SupervisorJob()
        val scope = CoroutineScope(coroutineContext + job)
        val officeA = FakeOffice("office-a", "https://office-a.example")
        val (store, connection, platform) = createEnv(scope, job, listOf(officeA))
        val voice = VoiceCall(scope, connection, platform)
        try {
            withTimeout(5_000) {
                store.save(PairedOffice(officeA.id, "Office A", bases = listOf(officeA.base)), "tok-a")
                store.snapshot.first { it.activeId == officeA.id }
                connection.hold("test")
                val ws1 = officeA.sockets.receive()
                ws1.text(welcomeJson())
                connection.link.first { it.phase == Phase.Connected && it.officeId == officeA.id }
                voice.start()
                val live = platform.opened.receive()
                live.listener.opened()
                live.listener.text("""{"setupComplete":{}}""")
                voice.state.first { it.active && it.link == VoiceLink.Live }
                ws1.closed(1006, "dropped")
                connection.link.first { it.phase != Phase.Connected }
                officeA.drainSent()
                voice.end()
                assertEquals("nothing reaches a closed office", emptyList<JsonObject>(), officeA.drainSent())
                val ws2 = officeA.sockets.receive()
                ws2.text(welcomeJson())
                val replayed = officeA.nextMessage()
                assertEquals("voice.usage", replayed.getValue("t").jsonPrimitive.content)
                assertTrue(replayed.containsKey("duration"))
                ws2.closed(1006, "dropped again")
                val ws3 = officeA.sockets.receive()
                ws3.text(welcomeJson())
                connection.link.first { it.phase == Phase.Connected }
                yield()
                assertEquals("a delivered final report is not sent again", emptyList<JsonObject>(), officeA.drainSent().filter { it.getValue("t").jsonPrimitive.content == "voice.usage" })
            }
        } finally {
            job.cancelAndJoin()
        }
    }
    private fun snapshotJson(request: String, sessionId: String, hasMore: Boolean, before: Long?, entriesJson: String) =
        """{"t":"thread.snapshot","workerId":"orchestrator","request":"$request","sessionId":"$sessionId","hasMore":$hasMore${if (before != null) ""","before":$before""" else ""},"entries":[$entriesJson]}"""
    private fun workerStatusJson(status: String, sessionId: String = "s1") =
        """{"t":"worker.update","worker":{"id":"orchestrator","name":"Orchestrator","status":"$status","createdAt":10,"sessionId":"$sessionId"}}"""
    @Test fun settlingALongTurnPagesBackToAfterInOrderAndMatchesTheOwnersRequest() = runBlocking {
        val job = SupervisorJob()
        val scope = CoroutineScope(coroutineContext + job)
        val officeA = FakeOffice("office-a", "https://office-a.example")
        val (store, connection, platform) = createEnv(scope, job, listOf(officeA))
        val voice = VoiceCall(scope, connection, platform)
        try {
            withTimeout(5_000) {
                store.save(PairedOffice(officeA.id, "Office A", bases = listOf(officeA.base)), "tok-a")
                store.snapshot.first { it.activeId == officeA.id }
                connection.hold("test")
                val ws = officeA.sockets.receive()
                ws.text(welcomeJson())
                connection.link.first { it.phase == Phase.Connected && it.officeId == officeA.id }
                voice.start()
                val live = platform.opened.receive()
                live.listener.opened()
                live.listener.text("""{"setupComplete":{}}""")
                // Initial watermark reads only the latest page (hasMore=true must not page back).
                val markRead = officeA.nextMessage(skipThreadRead = false).let { first ->
                    if (first.getValue("t").jsonPrimitive.content == "thread.read") first else officeA.nextMessage(skipThreadRead = false)
                }
                assertEquals("thread.read", markRead.getValue("t").jsonPrimitive.content)
                assertNull("baseline mark asks for latest page only", markRead["before"])
                ws.text(snapshotJson(markRead.getValue("request").jsonPrimitive.content, "s1", hasMore = true, before = null, entriesJson = """{"id":"40","seq":40,"role":"assistant","kind":"text","text":"Previous reply."}"""))
                voice.state.first { it.active && it.link == VoiceLink.Live }
                officeA.drainSent()
                assertTrue(voice.send("Count the files"))
                val promptMsg = officeA.nextMessage()
                assertEquals("orchestrator.prompt", promptMsg.getValue("t").jsonPrimitive.content)
                ws.text("""{"t":"action.result","ok":true,"requestId":${promptMsg.getValue("requestId")}}""")
                ws.text(workerStatusJson("working"))
                connection.data.first { it.orchestrator?.state == WorkerStatus.Working }
                ws.text(workerStatusJson("done"))
                // Settle asks for the latest page first, then pages back with before=43 to reach after=40.
                val settleLatest = officeA.nextMessage(skipThreadRead = false)
                assertEquals("thread.read", settleLatest.getValue("t").jsonPrimitive.content)
                assertNull(settleLatest["before"])
                ws.text(snapshotJson(settleLatest.getValue("request").jsonPrimitive.content, "s1", hasMore = true, before = null, entriesJson = """{"id":"43","seq":43,"role":"assistant","kind":"text","text":"41 files."}"""))
                val settleOlder = officeA.nextMessage(skipThreadRead = false)
                assertEquals("thread.read", settleOlder.getValue("t").jsonPrimitive.content)
                assertEquals(43L, settleOlder.getValue("before").jsonPrimitive.long)
                ws.text(snapshotJson(
                    settleOlder.getValue("request").jsonPrimitive.content, "s1", hasMore = true, before = 43L,
                    entriesJson = """{"id":"41","seq":41,"role":"user","kind":"text","text":"Count the files"},{"id":"42","seq":42,"role":"assistant","kind":"thinking","text":"Checking."}""",
                ))
                val state = voice.state.first { it.transcript.hero?.text == "41 files." }
                assertFalse("owner message on older page claims the answer as a Reply, not an Update", state.transcript.hero!!.update)
                assertEquals(0, voice.waiting)
                assertEquals("stops paging once oldest seq reaches after + 1", emptyList<JsonObject>(), officeA.drainSent())
            }
        } finally {
            job.cancelAndJoin()
        }
    }
    @Test fun pagingAbortsAndRetriesWhenSessionChangesOrPageStalls() = runBlocking {
        val job = SupervisorJob()
        val scope = CoroutineScope(coroutineContext + job)
        val officeA = FakeOffice("office-a", "https://office-a.example")
        val (store, connection, platform) = createEnv(scope, job, listOf(officeA))
        val voice = VoiceCall(scope, connection, platform)
        try {
            withTimeout(10_000) {
                store.save(PairedOffice(officeA.id, "Office A", bases = listOf(officeA.base)), "tok-a")
                store.snapshot.first { it.activeId == officeA.id }
                connection.hold("test")
                val ws = officeA.sockets.receive()
                ws.text(welcomeJson())
                connection.link.first { it.phase == Phase.Connected && it.officeId == officeA.id }
                voice.start()
                val live = platform.opened.receive()
                live.listener.opened()
                live.listener.text("""{"setupComplete":{}}""")
                val markRead = officeA.nextMessage(skipThreadRead = false).let { first ->
                    if (first.getValue("t").jsonPrimitive.content == "thread.read") first else officeA.nextMessage(skipThreadRead = false)
                }
                ws.text(snapshotJson(markRead.getValue("request").jsonPrimitive.content, "s1", hasMore = false, before = null, entriesJson = """{"id":"40","seq":40,"role":"assistant","kind":"text","text":"Old."}"""))
                voice.state.first { it.active && it.link == VoiceLink.Live }
                officeA.drainSent()
                assertTrue(voice.send("Check status"))
                val promptMsg = officeA.nextMessage()
                ws.text("""{"t":"action.result","ok":true,"requestId":${promptMsg.getValue("requestId")}}""")
                ws.text(workerStatusJson("working"))
                connection.data.first { it.orchestrator?.state == WorkerStatus.Working }
                ws.text(workerStatusJson("done"))
                // Attempt 1: sessionId changes mid-paging -> throws rather than mixing sessions.
                val a1Latest = officeA.nextMessage(skipThreadRead = false)
                ws.text(snapshotJson(a1Latest.getValue("request").jsonPrimitive.content, "s1", hasMore = true, before = null, entriesJson = """{"id":"50","seq":50,"role":"assistant","kind":"text","text":"Mixed."}"""))
                val a1Older = officeA.nextMessage(skipThreadRead = false)
                assertEquals(50L, a1Older.getValue("before").jsonPrimitive.long)
                ws.text(snapshotJson(a1Older.getValue("request").jsonPrimitive.content, "s2", hasMore = false, before = 50L, entriesJson = """{"id":"41","seq":41,"role":"user","kind":"text","text":"Check status"}"""))
                // Next turn: page doesn't advance (seq 50 >= before 50) -> throws rather than looping.
                ws.text(workerStatusJson("working"))
                connection.data.first { it.orchestrator?.state == WorkerStatus.Working }
                ws.text(workerStatusJson("done"))
                val a2Latest = officeA.nextMessage(skipThreadRead = false)
                assertNull("aborted attempt 1 without further paging", a2Latest["before"])
                ws.text(snapshotJson(a2Latest.getValue("request").jsonPrimitive.content, "s2", hasMore = true, before = null, entriesJson = """{"id":"50","seq":50,"role":"assistant","kind":"text","text":"Stuck."}"""))
                val a2Older = officeA.nextMessage(skipThreadRead = false)
                assertEquals(50L, a2Older.getValue("before").jsonPrimitive.long)
                ws.text(snapshotJson(a2Older.getValue("request").jsonPrimitive.content, "s2", hasMore = true, before = 50L, entriesJson = """{"id":"50","seq":50,"role":"assistant","kind":"text","text":"Stuck."}"""))
                // Next turn with consistent single page succeeds and nothing from the corrupted attempts leaked.
                ws.text(workerStatusJson("working"))
                connection.data.first { it.orchestrator?.state == WorkerStatus.Working }
                ws.text(workerStatusJson("done"))
                val a3Latest = officeA.nextMessage(skipThreadRead = false)
                assertNull("aborted stalled attempt 2 without looping", a3Latest["before"])
                ws.text(snapshotJson(a3Latest.getValue("request").jsonPrimitive.content, "s2", hasMore = false, before = null, entriesJson = """{"id":"41","seq":41,"role":"user","kind":"text","text":"Check status"},{"id":"42","seq":42,"role":"assistant","kind":"text","text":"All clear."}"""))
                val state = voice.state.first { it.transcript.hero?.text == "All clear." }
                assertFalse(state.transcript.hero!!.update)
                assertEquals(0, voice.waiting)
            }
        } finally {
            job.cancelAndJoin()
        }
    }
}
