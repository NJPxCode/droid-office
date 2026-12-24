package ai.factory.droidoffice.core
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue
class ProtocolTest {
    @Test
    fun hireReceiptIdentifiesTheRequestedWorker() {
        val spawn = ClientMsg.spawn("auto", null, true, "shell", null, null, requestId = "hire-2")
        assertEquals("hire-2", Json.parseToJsonElement(spawn).jsonObject["requestId"]?.jsonPrimitive?.content)
        val receipt = Protocol.decode("""{"t":"action.result","requestId":"hire-2","ok":true,"workerId":"w2"}""")
        assertEquals(ServerMsg.ActionResult("hire-2", true, null, "w2"), receipt)
    }
    @Test
    fun orchestratorMessagesCarryTheirReceipts() {
        assertEquals("""{"t":"orchestrator.prompt","prompt":"Fix CI","requestId":"r1"}""", ClientMsg.orchestratorPrompt("Fix CI", requestId = "r1"))
        assertEquals("""{"t":"orchestrator.prompt","prompt":"Fix CI"}""", ClientMsg.orchestratorPrompt("Fix CI"))
        assertEquals("""{"t":"orchestrator.interrupt","requestId":"r2"}""", ClientMsg.orchestratorInterrupt("r2"))
        assertEquals("""{"t":"worker.attach","workerId":"orchestrator","stream":false,"requestId":"r3"}""", ClientMsg.watch(ORCHESTRATOR_ID, "r3"))
    }
    @Test
    fun worktreeSetupOffersAnExplicitFloorScopedPlanAndHire() {
        val state = (Protocol.decode("""{"t":"worktreeSetup","state":{"floor":"f1","branch":"trunk","revision":"r1","git":true,"warning":"missing","resolved":{"copy":["/.env"]},"suggestion":{"setup":"(cd ./cli && uv sync)","from":["cli/uv.lock"]},"task":"Test setup"}}""") as ServerMsg.WorktreeSetup).state
        assertEquals("(cd ./cli && uv sync)", state.command)
        assertTrue(state.preview.contains("Suggested: (cd ./cli && uv sync)"))
        assertTrue(state.preview.contains("cli/uv.lock"))
        assertEquals(listOf("/.env"), state.resolved.copy)
        assertNull(state.resolved.setup)
        assertNull(state.copy(warning = null, override = SetupPlan(setup = "")).command)
        val automatic = Json.parseToJsonElement(ClientMsg.worktreeSetupSet(state, "id", SetupChange.Automatic)).jsonObject
        assertEquals("automatic", automatic["setup"]?.jsonPrimitive?.content)
        assertEquals("r1", automatic["revision"]?.jsonPrimitive?.content)
        assertEquals("f1", automatic["requestFloor"]?.jsonPrimitive?.content)
        assertEquals("id", automatic["requestId"]?.jsonPrimitive?.content)
        val custom = Json.parseToJsonElement(ClientMsg.worktreeSetupSet(state, "id", SetupChange.Custom(" build ", "/local\n # skip\n/local"))).jsonObject
        assertEquals(Json.parseToJsonElement("""{"setup":"build","copy":["/local"]}"""), custom["setup"])
        assertEquals("null", Json.parseToJsonElement(ClientMsg.worktreeSetupSet(state, "id", SetupChange.Reset)).jsonObject.getValue("setup").toString())
        val hire = Json.parseToJsonElement(ClientMsg.spawn("auto", state.task, true, "agent", null, null, requestId = "hire", setup = state)).jsonObject
        assertEquals("true", hire["worktree"]?.jsonPrimitive?.content)
        assertEquals("r1", hire["setupRevision"]?.jsonPrimitive?.content)
        assertEquals("f1", hire["requestFloor"]?.jsonPrimitive?.content)
        assertEquals("Test setup", hire["prompt"]?.jsonPrimitive?.content)
    }
    @Test
    fun liveContextAndRetryAreTransientAndValidated() {
        fun decode(fields: String) = (Protocol.decode("""{"t":"thread.live","workerId":"w","sessionId":"session","live":{"rev":2,"at":1000,"working":"thinking","status":"pondering",$fields}}""") as ServerMsg.ThreadLiveUpdate).live
        val retry = decode(""""label":"Retry 2 · Rate limited","context":{"used":12345,"limit":200000}""")
        assertEquals("Retry 2 · Rate limited", retry.phase()?.label)
        assertEquals("Context: ~12345 / 200000 tokens", retry.contextLabel())
        assertEquals("Context: 0%", decode(""""contextPercent":0""").contextLabel())
        assertNull(decode(""""contextPercent":101,"context":{"used":12,"limit":0}""").contextLabel())
        assertNull(decode(""""context":{"used":"12","limit":100}""").contextLabel())
        assertNull(decode(""""context":{"used":-1,"limit":100}""").contextLabel())
        assertEquals("Compacting conversation", retry.copy(working = "compacting_conversation").phase()?.label)
        assertEquals("Waiting for your answer", retry.copy(waiting = ThreadLive.Waiting("question")).phase()?.label)
    }
    @Test
    fun workerContextDistinguishesZeroFromMissing() {
        fun read(fields: String) = (Protocol.decode("""{"t":"worker.update","worker":{"id":"w"$fields}}""") as ServerMsg.WorkerUpdate).worker.contextPercent
        assertNull(read(""))
        assertEquals(0, read(""","contextPercent":0"""))
    }
    @Test
    fun externalWorkersAreNotLocalTerminals() {
        val local = Protocol.decode("""{"t":"worker.update","worker":{"id":"local"}}""") as ServerMsg.WorkerUpdate
        val remote = Protocol.decode("""{"t":"worker.update","worker":{"id":"remote","remote":true}}""") as ServerMsg.WorkerUpdate
        assertFalse(local.worker.remote)
        assertTrue(remote.worker.remote)
    }
    @Test
    fun crewUpdatesDistinguishGeneratedLabelsFromLocalPreviews() {
        assertFalse((Protocol.decode(welcome) as ServerMsg.Welcome).labelsOn)
        val enabled = welcome.replace(""""pulls":""", """"workerLabels":{"settings":{"on":true}},"pulls":""")
        assertTrue((Protocol.decode(enabled) as ServerMsg.Welcome).labelsOn)
        assertFalse((Protocol.decode("""{"t":"workerLabels","state":{"settings":{"on":false}}}""") as ServerMsg.WorkerLabels).on)
        val local = """{"t":"worker.update","worker":{"id":"worker","task":{"name":"Task","summary":"Current work"}}}"""
        assertFalse((Protocol.decode(local) as ServerMsg.WorkerUpdate).worker.task!!.generated)
        assertTrue((Protocol.decode(local.replace("\"name\":", "\"generated\":true,\"name\":")) as ServerMsg.WorkerUpdate).worker.task!!.generated)
    }
    @Test
    fun checkboxAnswersRequireAnExplicitWelcomeCapabilityNotAVersionGuess() {
        assertFalse((Protocol.decode(welcome) as ServerMsg.Welcome).workerAnswerMultiSelect)
        val supported = welcome.replace(""""pulls":""", """"workerAnswerMultiSelect":true,"pulls":""")
        assertTrue((Protocol.decode(supported) as ServerMsg.Welcome).workerAnswerMultiSelect)
        val unsupported = welcome.replace(""""pulls":""", """"workerAnswerMultiSelect":false,"pulls":""")
        assertFalse((Protocol.decode(unsupported) as ServerMsg.Welcome).workerAnswerMultiSelect)
    }
    @Test
    fun enabledModelsArriveOnWelcomeAndLiveUpdatesWithOldOfficesShowingAll() {
        val initial = Protocol.decode(welcome) as ServerMsg.Welcome
        assertNull(initial.enabledModels)
        assertFalse(initial.hideNativeModels)
        val updated = welcome.replace(""""pulls":""", """"enabledModels":["gpt-6.1-sol","gpt-6.1-sol"],"hideNativeModels":true,"pulls":""")
        val decodedUpdated = Protocol.decode(updated) as ServerMsg.Welcome
        assertEquals(setOf("gpt-6.1-sol"), decodedUpdated.enabledModels)
        assertTrue(decodedUpdated.hideNativeModels)
        val live = Protocol.decode("""{"t":"models.enabled","ids":["gpt-6.1-sol",null,5],"hideNative":true}""") as ServerMsg.EnabledModels
        assertEquals(setOf("gpt-6.1-sol"), live.ids)
        assertTrue(live.hideNative)
        val cleared = Protocol.decode("""{"t":"models.enabled","ids":[]}""") as ServerMsg.EnabledModels
        assertEquals(emptySet(), cleared.ids)
        assertNull((Protocol.decode("""{"t":"models.enabled","ids":null}""") as ServerMsg.EnabledModels).ids)
        assertFalse(cleared.hideNative)
    }
    @Test
    fun floorReorderingNamesOneFloorAndANullableInsertionPoint() {
        val before = Json.parseToJsonElement(ClientMsg.floorReorder("home", "droid-office")).jsonObject
        assertEquals("floor.reorder", before.getValue("t").jsonPrimitive.content)
        assertEquals("home", before.getValue("floor").jsonPrimitive.content)
        assertEquals("droid-office", before.getValue("before").jsonPrimitive.content)
        val last = Json.parseToJsonElement(ClientMsg.floorReorder("home", null)).jsonObject
        assertEquals(kotlinx.serialization.json.JsonNull, last["before"])
    }
    @Test
    fun readsThreadLiveChildSnapshotsAndRewindResults() {
        val live = Protocol.decode(
            """{"t":"thread.live","workerId":"w1","sessionId":"s1","live":{"rev":4,"at":1000,"status":"responding","working":"streaming_assistant_message","after":"a1:text","stream":{"kind":"text","text":"Working","since":900},"tools":[{"id":"tool:c1","name":"Execute","startedAt":800,"phase":"running","output":"tick"}],"settings":{"model":"claude-haiku-5-5","interactionMode":"spec"},"rewind":{"entryId":"u1:text","since":700}}}""",
        ) as ServerMsg.ThreadLiveUpdate
        assertEquals("w1", live.workerId)
        assertEquals(4L, live.live.rev)
        assertEquals(ThreadLive.Status.Responding, live.live.status)
        assertEquals("Working", live.live.stream?.text)
        assertEquals("tick", live.live.tools.single().output)
        assertEquals("spec", live.live.settings?.interactionMode)
        assertEquals("u1:text", live.live.rewind?.entryId)
        val child = Protocol.decode("""{"t":"thread.snapshot","workerId":"w1","request":"push","child":"s2","entries":[],"hasMore":false}""") as ServerMsg.ThreadSnapshot
        assertEquals("s2", child.child)
        val rewound = Protocol.decode("""{"t":"worker.rewound","workerId":"w1","entryId":"u1:text","ok":true,"sessionId":"s3","text":"Try again"}""") as ServerMsg.WorkerRewound
        assertTrue(rewound.ok)
        assertEquals("s3", rewound.sessionId)
        assertEquals("Try again", rewound.text)
    }
    @Test
    fun writesChildWatchesQueueActionsAndRewinds() {
        val watch = Json.parseToJsonElement(ClientMsg.threadWatch("w1", true, "s2")).jsonObject
        assertEquals("s2", watch.getValue("child").jsonPrimitive.content)
        val read = Json.parseToJsonElement(ClientMsg.threadRead("w1", "r1", 4, "s2")).jsonObject
        assertEquals("s2", read.getValue("child").jsonPrimitive.content)
        val queue = Json.parseToJsonElement(ClientMsg.queueAction("w1", "delete", 2, "queued", "Later")).jsonObject
        assertEquals("worker.queue", queue.getValue("t").jsonPrimitive.content)
        assertEquals(2, queue.getValue("index").jsonPrimitive.content.toInt())
        assertEquals("queued", queue.getValue("group").jsonPrimitive.content)
        val rewind = Json.parseToJsonElement(ClientMsg.rewind("w1", "u1:text", "conversation")).jsonObject
        assertEquals("worker.rewind", rewind.getValue("t").jsonPrimitive.content)
        assertEquals("conversation", rewind.getValue("restore").jsonPrimitive.content)
        assertNull(rewind["files"])
        assertEquals("files", Json.parseToJsonElement(ClientMsg.rewind("w1", "u1:text", "files")).jsonObject.getValue("restore").jsonPrimitive.content)
        val choose = Json.parseToJsonElement(ClientMsg.rewind("w1", "u1:text", "choose", listOf("src/a.ts"))).jsonObject
        assertEquals("choose", choose.getValue("restore").jsonPrimitive.content)
        assertEquals(listOf("src/a.ts"), choose.getValue("files").jsonArray.map { it.jsonPrimitive.content })
        val side = Json.parseToJsonElement(ClientMsg.closeSide("w1")).jsonObject
        assertEquals("worker.side", side.getValue("t").jsonPrimitive.content)
        assertEquals(true, side.getValue("close").jsonPrimitive.content.toBoolean())
    }
    @Test
    fun threadActionsNeedTheWelcomeCapabilityAndRewindsCarryNotes() {
        assertFalse((Protocol.decode(welcome) as ServerMsg.Welcome).threadActions)
        assertTrue((Protocol.decode(welcome.replace(""""pulls":""", """"threadActions":true,"pulls":""")) as ServerMsg.Welcome).threadActions)
        val rewound = Protocol.decode("""{"t":"worker.rewound","workerId":"w1","entryId":"u1:text","ok":true,"note":"This action was not confirmed"}""") as ServerMsg.WorkerRewound
        assertEquals("This action was not confirmed", rewound.note)
        val live = Protocol.decode("""{"t":"thread.live","workerId":"w1","sessionId":"s1","live":{"rev":1,"at":1,"status":"idle","side":{"text":"Side answer"}}}""") as ServerMsg.ThreadLiveUpdate
        assertEquals("Side answer", live.live.side)
    }
    private val welcome = """
        {"t":"welcome","connection":"c1","arrival":{"floor":"home","via":"start"},"version":"0.9.120",
         "floors":[{"id":"home","name":"droid-office","dir":"/x","palette":0,"local":true,"home":true,"workers":2,"busy":1,"waiting":1,"lastVisitedAt":1763000000000,"lastWorkerAt":1762999000000,"hires":14}],
         "floor":"home","project":{"name":"droid-office","dir":"/x","branch":"main","forge":"github"},
         "you":{"id":"c1"},"world":{"desks":[]},
         "workers":[
           {"id":"w1","kind":"agent","model":"claude-opus-4","deskId":"desk-1","name":"Atlas","color":"#ee6018","status":"needs_input","acked":false,
            "waitingSince":1000,"createdBy":"Nik","createdAt":10,"cols":120,"rows":40,"open":true,"activity":"Allow running npm test?","futureField":{"a":1}},
           {"id":"w2","kind":"shell","deskId":"desk-2","name":"Bolt","color":"#3ccf91","status":"exited","createdBy":"📱 Pixel","createdAt":11,"cols":80,"rows":24,"open":false}
         ],
         "pulls":{"items":[{"number":7,"title":"t","state":"OPEN","isDraft":false,"url":"https://x/7","headRefName":"droid/atlas","checks":"pass"}],"loading":false},
         "pipelines":{"runs":[],"workflows":[],"fetchedAt":0,"loading":false}}
    """.trimIndent()
    @Test
    fun readsTheWelcome() {
        val m = Protocol.decode(welcome) as ServerMsg.Welcome
        assertEquals("0.9.120", m.version)
        assertEquals("home", m.view.floor)
        assertEquals(1, m.floors.single().waiting)
        assertEquals(1763000000000L, m.floors.single().lastVisitedAt)
        assertEquals(1762999000000L, m.floors.single().lastWorkerAt)
        assertEquals(14, m.floors.single().hires)
        assertEquals("main", m.view.project?.branch)
        val (atlas, bolt) = m.view.workers
        assertEquals(WorkerStatus.NeedsInput, atlas.state)
        assertFalse(atlas.acked)
        assertEquals("Allow running npm test?", atlas.activity)
        assertTrue(bolt.isShell)
        assertTrue(bolt.state.asleep)
        assertEquals(7, m.view.pulls.items.single().number)
    }
    @Test
    fun readsWhichSubscriptionModelsCanRunFromTheWelcomeAndTheMessage() {
        assertTrue((Protocol.decode(welcome) as ServerMsg.Welcome).availability.isEmpty())
        val withSubs = welcome.replace(""""pulls":""", """"subscriptions":{"availability":{"custom:droidproxy:gpt-6.1-sol":{"state":"signed-out","provider":"codex"}}},"pulls":""")
        assertEquals(mapOf("custom:droidproxy:gpt-6.1-sol" to ModelAvailability.SignedOut("codex")), (Protocol.decode(withSubs) as ServerMsg.Welcome).availability)
        val msg = Protocol.decode("""{"t":"subscriptions","state":{"availability":{"custom:droidproxy:gpt-6.1-sol":{"state":"ok"}}}}""") as ServerMsg.Subscriptions
        assertEquals(mapOf("custom:droidproxy:gpt-6.1-sol" to ModelAvailability.Ok), msg.availability)
    }
    @Test
    fun readsAndEncodesLimitAutoContinueSettings() {
        val withLimit = welcome.replace(
            """"pulls":""",
            """"limitAutoContinue":{"on":true,"droidCoreFallback":"block","resumeOn":"standard","by":"Nik","at":1763000000000},"pulls":""",
        )
        val w = Protocol.decode(withLimit) as ServerMsg.Welcome
        assertEquals(LimitAutoContinueState(on = true, droidCoreFallback = "block", resumeOn = "standard", by = "Nik", at = 1763000000000L), w.limitAutoContinue)
        val update = Protocol.decode("""{"t":"limitAutoContinue","state":{"on":false,"droidCoreFallback":"allow","resumeOn":"either"}}""") as ServerMsg.LimitAutoContinue
        assertEquals(LimitAutoContinueState(on = false, droidCoreFallback = "allow", resumeOn = "either"), update.state)
        val encoded = OfficeJson.parseToJsonElement(ClientMsg.limitAutoContinueSet(on = true, droidCoreFallback = "block", resumeOn = "standard", requestId = "r1")).jsonObject
        assertEquals("limitAutoContinue.set", encoded["t"]?.jsonPrimitive?.content)
        assertEquals("r1", encoded["requestId"]?.jsonPrimitive?.content)
        val settings = encoded["settings"]!!.jsonObject
        assertEquals(true, settings["on"]?.jsonPrimitive?.booleanOrNull)
        assertEquals("block", settings["droidCoreFallback"]?.jsonPrimitive?.content)
        assertEquals("standard", settings["resumeOn"]?.jsonPrimitive?.content)
    }
    @Test
    fun readsACloudWorker() {
        val m = Protocol.decode(
            """{"t":"worker.update","worker":{"id":"w3","kind":"cloud","status":"working","sessionId":"s1",
               "cloud":{"computerId":"c1","computerName":"orb","provider":"e2b","autonomy":"high"}}}""",
        ) as ServerMsg.WorkerUpdate
        assertTrue(m.worker.isCloud)
        assertFalse(m.worker.isShell)
        assertEquals("orb", m.worker.cloud?.computerName)
        assertEquals(WorkerStatus.Working, m.worker.state)
    }
    @Test
    fun readsAnSshWorker() {
        val w = (Protocol.decode(
            """{"t":"worker.update","worker":{"id":"w-ssh","kind":"agent","status":"idle","sessionId":"remote-session","ssh":{"computerId":"c1","computerName":"orb","provider":"e2b","cwd":"/srv/project","remoteUser":"factory-user","environmentId":"e1","environmentName":"web","instance":true}}}""",
        ) as ServerMsg.WorkerUpdate).worker
        assertTrue(w.isSsh)
        assertFalse(w.isCloud)
        assertEquals("orb", w.ssh?.computerName)
        assertEquals("web", w.ssh?.where)
        assertEquals("/srv/project", w.ssh?.cwd)
        assertEquals(true, w.ssh?.instance)
    }
    @Test
    fun knowsASubagentByItsLeadOrItsTeam() {
        fun decode(json: String) = (Protocol.decode("""{"t":"worker.update","worker":$json}""") as ServerMsg.WorkerUpdate).worker
        assertFalse(decode("""{"id":"w1","team":{"id":"w1","role":"lead","accent":"#fff","emblem":"star","leadName":"Ada"}}""").isSubagent)
        assertTrue(decode("""{"id":"w2","lead":"w1"}""").isSubagent)
        assertTrue(decode("""{"id":"w3","team":{"id":"w1","role":"member","accent":"#fff","emblem":"star","leadName":"Ada"}}""").isSubagent)
        assertFalse(decode("""{"id":"w4"}""").isSubagent)
    }
    @Test
    fun readsWhatAWorkerIsAskedFromItsHooks() {
        fun decode(json: String) = (Protocol.decode("""{"t":"worker.update","worker":$json}""") as ServerMsg.WorkerUpdate).worker
        val q = decode("""{"id":"w1","status":"needs_input","ask":{"kind":"question","questions":[{"question":"Which size?","topic":"Size","options":["Short","Long"],"multiSelect":false}]}}""").ask!!
        assertEquals(listOf(AskedQuestion("Which size?", "Size", listOf("Short", "Long"), false)), q.questions)
        assertFalse(q.isPermission)
        val p = decode("""{"id":"w1","ask":{"kind":"permission","tool":"Execute","command":"git push","risk":"medium","sub":true}}""").ask!!
        assertTrue(p.isPermission)
        assertTrue(p.sub)
        assertNull(decode("""{"id":"w1"}""").ask)
    }
    @Test
    fun readsATodoListsProgress() {
        fun decode(json: String) = (Protocol.decode("""{"t":"worker.update","worker":$json}""") as ServerMsg.WorkerUpdate).worker
        assertEquals(TodoProgress(1, 3, "beta"), decode("""{"id":"w1","status":"working","todos":{"done":1,"total":3,"current":"beta"}}""").todos)
        assertEquals(TodoProgress(3, 3, null), decode("""{"id":"w1","todos":{"done":3,"total":3}}""").todos)
        assertNull(decode("""{"id":"w1"}""").todos)
    }
    @Test
    fun anUnknownStatusIsUnknownNotACrash() {
        val m = Protocol.decode("""{"t":"worker.update","worker":{"id":"w9","status":"daydreaming"}}""") as ServerMsg.WorkerUpdate
        assertEquals(WorkerStatus.Unknown, m.worker.state)
    }
    @Test
    fun readsScreenFrames() {
        val m = Protocol.decode(
            """{"t":"screen","workerId":"w1","cols":10,"rows":3,"full":false,"cursor":[4,2],
               "placements":[{"imageId":7,"col":0,"row":0,"cols":4,"rows":2,"srcCol":0,"srcRow":0,"totalCols":4,"totalRows":2,"z":0}],
               "images":[{"id":7,"format":100,"width":2,"height":2,"data":"AAAA"}],
               "lines":{"0":[["hi ",-1,-1,0],["there",1,-1,1]],"1":[["界𠮷",1,-1,8,4,2],["🇯🇵",1,-1,8,2]],"2":[["${'$'} ",16777215,-1,2],["👩‍💻",-1,-1,40,4]]}}""",
        ) as ServerMsg.Screen
        assertEquals(10, m.cols)
        assertEquals(4 to 2, m.cursor)
        assertFalse(m.full)
        assertEquals(Run("there", 1, -1, 1), m.lines.getValue(0)[1])
        assertEquals(Run("👩‍💻", -1, -1, 40), m.lines.getValue(2)[1])
        assertEquals(listOf(Run("界𠮷", 1, -1, 8), Run("🇯🇵", 1, -1, 8)), m.lines.getValue(1))
        assertEquals("界𠮷🇯🇵", m.lines.getValue(1).joinToString("") { it.text })
        assertEquals(setOf(0, 1, 2), m.lines.keys)
    }
    @Test
    fun readsTheTerminalStream() {
        assertEquals(
            ServerMsg.TermSnapshot("w1", TermEvent.Snapshot("\u001b[1mhi\u001b[?1006h", 120, 40)),
            Protocol.decode("""{"t":"term.snapshot","workerId":"w1","data":"\u001b[1mhi\u001b[?1006h","cols":120,"rows":40}"""),
        )
        assertEquals(ServerMsg.TermData("w1", TermEvent.Data("more")), Protocol.decode("""{"t":"term.data","workerId":"w1","data":"more"}"""))
        assertEquals(ServerMsg.TermGeometry("w1", TermEvent.Resize(TermSize(47, 42))), Protocol.decode("""{"t":"term.geometry","workerId":"w1","cols":47,"rows":42}"""))
    }
    @Test
    fun readsTheCheckpointAndItsContinuation() {
        val continuation = """{"state":"csi","sequence":"\u001b[38;","oversized":false,"stPending":false,"kittyLimit":0}"""
        val message = Protocol.decode(
            """{"t":"term.snapshot","workerId":"w1","format":"ghostty-v1","data":"YWJj","cols":120,"rows":40,"graphics":"{}","continuation":$continuation}""",
        ) as ServerMsg.TermSnapshot
        assertEquals("w1", message.workerId)
        assertEquals("ghostty-v1", message.event.format)
        assertEquals("YWJj", message.event.data)
        assertEquals("{}", message.event.graphics)
        assertEquals(OfficeJson.parseToJsonElement(continuation).jsonObject, message.event.continuation)
    }
    @Test
    fun skipsWhatItDoesntKnow() {
        assertEquals(ServerMsg.Ignored("future.update"), Protocol.decode("""{"t":"future.update","x":1}"""))
        assertEquals(ServerMsg.Ignored("queue"), Protocol.decode("""{"t":"queue","state":{"tasks":[],"maxWorkers":3}}"""))
        assertNull(Protocol.decode("not json"))
        assertNull(Protocol.decode("""{"no":"type"}"""))
        assertEquals(ServerMsg.Ignored("worker.update"), Protocol.decode("""{"t":"worker.update","worker":"nope"}"""))
    }
    @Test
    fun readsThreadPagesAndSkipsEntriesItCantPlace() {
        val msg = Protocol.decode(
            """{"t":"thread.snapshot","workerId":"w1","request":"ab-3","before":40,"sessionId":"s1","hasMore":true,"future":1,"entries":[
              {"id":"u1","seq":1,"role":"user","kind":"text","text":"Fix the build"},
              {"id":"t1","seq":2,"role":"assistant","kind":"tool","name":"Execute","input":"{\n  \"command\": \"npm test\"\n}","output":"ok","error":false,"resultSeq":3},
              {"id":"x1","seq":3,"role":"assistant","kind":"image"},
              {"id":"x2","seq":4,"role":"robot","kind":"text"},
              {"seq":5,"role":"user","kind":"text"},
              {"id":"n1","seq":6.0,"role":"system","kind":"notice","text":"Turn ended","error":true}
            ]}""",
        ) as ServerMsg.ThreadSnapshot
        assertEquals("w1", msg.workerId)
        assertEquals("ab-3", msg.request)
        assertEquals(40L, msg.before)
        assertEquals("s1", msg.sessionId)
        assertTrue(msg.hasMore)
        assertNull(msg.error)
        assertEquals(listOf("u1", "t1", "n1"), msg.entries.map { it.id })
        assertEquals(ThreadEntry("t1", 2, ThreadRole.Assistant, ThreadKind.Tool, name = "Execute", input = "{\n  \"command\": \"npm test\"\n}", output = "ok", resultSeq = 3), msg.entries[1])
        assertNull(msg.entries[0].resultSeq)
        assertEquals(6L, msg.entries[2].seq)
        assertTrue(msg.entries[2].error)
        val failed = Protocol.decode("""{"t":"thread.snapshot","workerId":"w1","request":"ab-4","entries":[],"hasMore":false,"error":"No Droid session"}""") as ServerMsg.ThreadSnapshot
        assertEquals("No Droid session", failed.error)
        assertNull(failed.before)
        assertNull(failed.sessionId)
        assertEquals(ServerMsg.Ignored("thread.snapshot"), Protocol.decode("""{"t":"thread.snapshot","workerId":"w1","entries":[]}"""))
    }
    @Test
    fun readsThePresentationAndOnlyRowsOfAVersionItKnows() {
        val msg = Protocol.decode(
            """{"t":"thread.snapshot","workerId":"w1","request":"ab-5","sessionId":"s1","hasMore":false,"entries":[],
              "presentation":{"version":1,"future":true,"rows":[
                {"kind":"message","id":"u1","from":1,"to":1,"role":"user","startsTurn":false,"extra":1},
                {"kind":"notice","id":"n1","from":2,"to":2,"role":"system","text":"Turn cancelled","tone":"quiet"},
                {"kind":"activity","id":"activity:t1","from":3,"to":5,"sourceIds":["t1","th","t2"],"label":"Ran a command","state":"failed","live":false,"open":false,
                 "status":"1 failed","failed":[{"id":"t2","title":"Read a.ts","preview":"ENOENT"}],"cancelled":0,"noResult":0,"blocks":[
                   {"kind":"thought","id":"th","preview":"Checking","live":false,"open":false},
                   {"kind":"tools","id":"tools:t1","label":"Ran a command","state":"failed","live":false,"open":false,"plan":[{"done":true,"active":false,"text":"Look"}],"actions":[
                     {"id":"t1","title":"Ran the tests","category":"command","state":"complete","status":"","arguments":{"label":"Command","field":"command"},"result":"Result","open":false}
                   ]}
                 ]},
                {"kind":"timeline","id":"z","from":6,"to":6}
              ]}}""",
        ) as ServerMsg.ThreadSnapshot
        val p = msg.presentation!!
        assertEquals(1, p.version)
        assertEquals(listOf("u1", "n1", "activity:t1"), p.rows.map { it.id })
        assertEquals(ThreadRow.Message("u1", 1, 1, ThreadRole.User, false), p.rows[0])
        assertEquals(ThreadRow.Notice("n1", 2, 2, ThreadRole.System, "Turn cancelled", NoticeTone.Quiet), p.rows[1])
        val a = p.rows[2] as ThreadRow.Activity
        assertEquals(listOf("t1", "th", "t2"), a.sourceIds)
        assertEquals("1 failed", a.status)
        assertNull(a.running)
        assertEquals(listOf(ThreadFailure("t2", "Read a.ts", "ENOENT")), a.failed)
        assertEquals(ThreadBlock.Thought("th", "Checking", live = false), a.blocks[0])
        val run = a.blocks[1] as ThreadBlock.Tools
        assertEquals(ThreadArgumentsRef("Command", "command"), run.actions.single().arguments)
        assertNull(run.actions.single().detail)
        val old = Protocol.decode("""{"t":"thread.snapshot","workerId":"w1","request":"ab-6","entries":[],"hasMore":false}""") as ServerMsg.ThreadSnapshot
        assertNull(old.presentation)
        val newer = Protocol.decode("""{"t":"thread.snapshot","workerId":"w1","request":"ab-7","entries":[],"hasMore":false,"presentation":{"version":2,"rows":[{"kind":"message","id":"u1","from":1,"to":1,"role":"user","startsTurn":false}]}}""") as ServerMsg.ThreadSnapshot
        assertEquals(ThreadPresentation(2, emptyList()), newer.presentation)
    }
    @Test
    fun asksForThreadPages() {
        val latest = json(ClientMsg.threadRead("w1", "ab-1"))
        assertEquals("thread.read", latest.getValue("t").jsonPrimitive.content)
        assertEquals("w1", latest.getValue("workerId").jsonPrimitive.content)
        assertEquals("ab-1", latest.getValue("request").jsonPrimitive.content)
        assertFalse(latest.containsKey("before"))
        assertEquals(12L, json(ClientMsg.threadRead("w1", "ab-2", 12)).getValue("before").jsonPrimitive.content.toLong())
    }
    @Test
    fun watchesThreadAndReadsPushedSnapshots() {
        val watchOn = json(ClientMsg.threadWatch("w1", true))
        assertEquals("thread.watch", watchOn.getValue("t").jsonPrimitive.content)
        assertEquals("w1", watchOn.getValue("workerId").jsonPrimitive.content)
        assertEquals("true", watchOn.getValue("on").jsonPrimitive.content)
        val watchOff = json(ClientMsg.threadWatch("w1", false))
        assertEquals("false", watchOff.getValue("on").jsonPrimitive.content)
        val pushed = Protocol.decode("""{"t":"thread.snapshot","workerId":"w1","request":"push","push":true,"entries":[],"hasMore":false}""") as ServerMsg.ThreadSnapshot
        assertTrue(pushed.push)
        val polled = Protocol.decode("""{"t":"thread.snapshot","workerId":"w1","request":"ab-1","entries":[],"hasMore":false,"rev":"r1","unchanged":true}""") as ServerMsg.ThreadSnapshot
        assertFalse(polled.push)
        assertEquals("r1", polled.rev)
        assertTrue(polled.unchanged)
        val readWithHave = json(ClientMsg.threadRead("w1", "ab-3", have = "r1"))
        assertEquals("r1", readWithHave.getValue("have").jsonPrimitive.content)
        assertFalse(json(ClientMsg.threadRead("w1", "ab-4", before = 10, have = "r1")).containsKey("have"))
        val watchWithState = json(ClientMsg.threadWatch("w1", true, have = "r1"))
        assertEquals("r1", watchWithState.getValue("have").jsonPrimitive.content)
        val pageDelta = Protocol.decode("""
            {"t":"thread.delta","workerId":"w1","request":"push","push":true,"baseRev":"r1","rev":"r2","sessionId":"s1","hasMore":true,
             "dropBeforeSeq":2,
             "addedEntries":[{"id":"e3","seq":3,"role":"assistant","kind":"text","text":"Hi"}],
             "presentationMode":"patch","presentationVersion":1,"keepRows":1,
             "rowsTail":[{"op":"keep","prevIndex":2,"count":2},{"op":"row","row":{"kind":"message","id":"e3","from":3,"to":3,"role":"assistant","startsTurn":false}}]}
        """.trimIndent()) as ServerMsg.ThreadDelta
        assertTrue(pageDelta.push)
        assertEquals("r1", pageDelta.baseRev)
        assertEquals("r2", pageDelta.rev)
        assertEquals(2L, pageDelta.dropBeforeSeq)
        assertEquals("e3", pageDelta.addedEntries.single().id)
        assertEquals(2, pageDelta.rowsTail.size)
    }
    @Test
    fun readsToastsAndWorktrees() {
        assertEquals(ServerMsg.Toast("Nik sent Atlas home", "info", null), Protocol.decode("""{"t":"toast","text":"Nik sent Atlas home","level":"info"}"""))
        val wt = Protocol.decode("""{"t":"worker.worktree","workerId":"w1","inspectionId":"check2","state":{"exists":true,"dirty":2,"ahead":1,"unpushed":1}}""") as ServerMsg.Worktree
        assertEquals("check2", wt.inspectionId)
        assertEquals("check2", json(ClientMsg.worktree("w1", wt.inspectionId))["inspectionId"]?.jsonPrimitive?.content)
        assertEquals(2, wt.state.dirty)
    }
    private fun json(s: String) = Json.parseToJsonElement(s).jsonObject
    @Test
    fun readsTheFactoryStateFromTheWelcomeAndItsMessage() {
        assertNull((Protocol.decode(welcome) as ServerMsg.Welcome).factory)
        val withFactory = welcome.replace(""""pulls":""", """"factory":{"connection":{"connected":true,"capabilities":[]},"computers":{"items":[{"id":"c1","name":"orb","providerType":"e2b","status":"active"}]},"environments":{"items":[]}},"pulls":""")
        assertEquals("orb", (Protocol.decode(withFactory) as ServerMsg.Welcome).factory?.computers?.items?.single()?.name)
        val msg = Protocol.decode("""{"t":"factory","state":{"connection":{"connected":false,"capabilities":[]},"future":1}}""") as ServerMsg.Factory
        assertFalse(msg.state.connection.connected)
        assertTrue(Protocol.decode("""{"t":"factory"}""") is ServerMsg.Ignored)
    }
    @Test
    fun readsWhereACloudWorkerRuns() {
        val w = (Protocol.decode("""{"t":"worker.update","worker":{"id":"w4","kind":"cloud","cloud":{"computerId":"","computerName":"web-1a2b3c4d","environmentId":"e1","environmentName":"web","instance":true,"autonomy":"high","error":"Its session is gone"}}}""") as ServerMsg.WorkerUpdate).worker
        assertEquals("web", w.cloud?.where)
        assertEquals("Its session is gone", w.cloud?.error)
        assertEquals("orb", CloudRef(computerName = "orb").where)
    }
    @Test
    fun interruptNamesTheWorker() {
        assertEquals(json("""{"t":"worker.interrupt","workerId":"w1"}"""), json(ClientMsg.interrupt("w1")))
    }
    @Test
    fun aShellHireLeavesOutTheModel() {
        val o = json(ClientMsg.spawn("auto", null, worktree = true, kind = "shell", model = "m", effort = "high"))
        assertEquals("worker.spawn", o["t"]!!.jsonPrimitive.content)
        assertEquals("auto", o["deskId"]!!.jsonPrimitive.content)
        assertFalse("model" in o || "effort" in o || "prompt" in o)
    }
    @Test
    fun anAgentHireCarriesItsTask() {
        val o = json(ClientMsg.spawn("desk-3", "fix it", worktree = false, kind = "agent", model = "m", effort = "high"))
        assertEquals("fix it", o["prompt"]!!.jsonPrimitive.content)
        assertEquals("high", o["effort"]!!.jsonPrimitive.content)
        assertEquals("false", o["worktree"]!!.jsonPrimitive.content)
    }
    @Test
    fun anAgentInItsOwnWorktreeCarriesItsOtherProjects() {
        val o = json(ClientMsg.spawn("auto", "fix it", worktree = true, kind = "agent", model = "m", effort = null, repos = listOf("atlas", "sabre", "atlas")))
        assertEquals(listOf("atlas", "sabre"), o["repos"]!!.jsonArray.map { it.jsonPrimitive.content })
        assertFalse("repos" in json(ClientMsg.spawn("auto", "fix it", worktree = false, kind = "agent", model = "m", effort = null, repos = listOf("atlas"))))
        assertFalse("repos" in json(ClientMsg.spawn("auto", "fix it", worktree = true, kind = "agent", model = "m", effort = null)))
    }
    @Test
    fun aRemoteHireUsesItsSelectedInterfaceAndNoWorktree() {
        val remote = CloudHire(computerId = "c1", cwd = "~/proj")
        val session = json(ClientMsg.spawn("auto", "fix it", worktree = true, kind = "agent", model = "m", effort = null, cloud = remote))
        assertEquals("c1", session["cloud"]!!.jsonObject["computerId"]!!.jsonPrimitive.content)
        assertFalse("ssh" in session)
        assertEquals("false", session["worktree"]!!.jsonPrimitive.content)
        val ssh = json(ClientMsg.spawn("auto", "fix it", worktree = true, kind = "agent", model = "m", effort = null, cloud = remote, ssh = true))
        assertEquals("~/proj", ssh["ssh"]!!.jsonObject["cwd"]!!.jsonPrimitive.content)
        assertFalse("cloud" in ssh || "repos" in ssh)
        assertEquals("false", ssh["worktree"]!!.jsonPrimitive.content)
        assertFailsWith<IllegalArgumentException> { ClientMsg.spawn("auto", "fix it", worktree = false, kind = "agent", model = "m", effort = null, cloud = null, ssh = true) }
        assertFailsWith<IllegalArgumentException> { ClientMsg.spawn("auto", "fix it", worktree = false, kind = "shell", model = null, effort = null, cloud = remote, ssh = true) }
    }
    @Test
    fun aPromptCarriesItsPictures() {
        assertFalse("images" in json(ClientMsg.prompt("w1", "hi")))
        val o: JsonObject = json(ClientMsg.prompt("w1", "", listOf("0123456789abcdef")))
        assertEquals("0123456789abcdef", o["images"]!!.jsonArray.single().jsonPrimitive.content)
    }
    @Test
    fun aQueuedPromptSaysSoAndAPlainOneLeavesItOut() {
        assertFalse("queue" in json(ClientMsg.prompt("w1", "hi")))
        assertEquals(json("""{"t":"worker.prompt","workerId":"w1","prompt":"later","queue":true}"""), json(ClientMsg.prompt("w1", "later", queue = true)))
    }
    @Test
    fun aResizeCarriesTheWorkersActualGridDimensions() {
        assertEquals(json("""{"t":"term.resize","workerId":"w1","cols":47,"rows":42}"""), json(ClientMsg.termResize("w1", 47, 42)))
    }
    @Test
    fun killSendsTheCleanupOnlyWhenChosen() {
        assertFalse("cleanup" in json(ClientMsg.kill("w1", null)))
        assertEquals("all", json(ClientMsg.kill("w1", "all"))["cleanup"]!!.jsonPrimitive.content)
    }
    @Test
    fun whiteboardMessagesGoToTheSync() {
        for (t in listOf("whiteboard", "whiteboard.rendered", "whiteboard.renderer")) {
            val m = Protocol.decode("""{"t":"$t","floor":"home"}""") as ServerMsg.Whiteboard
            assertEquals(t, m.t)
            assertEquals("home", m.obj["floor"]!!.jsonPrimitive.content)
        }
        val p = Protocol.decode("""{"t":"whiteboard.pinged","worker":"w1","ok":true,"how":"resume"}""") as ServerMsg.Pinged
        assertEquals("resume", p.result.how)
        assertTrue(Protocol.decode("""{"t":"whiteboard.pinged","ok":true}""") is ServerMsg.Ignored)
        assertEquals("""{"t":"whiteboard.ping","worker":"w1","card":{"floor":"home","id":"draft"}}""", WbPinged.ping("w1", "home", "draft"))
    }
    @Test
    fun readsALostWorktree() {
        val m = Protocol.decode("""{"t":"worker.update","worker":{"id":"w1","status":"idle","lost":{"branch":"droid/atlas"}}}""") as ServerMsg.WorkerUpdate
        assertEquals("droid/atlas", m.worker.lost!!["branch"]!!.jsonPrimitive.content)
    }
    @Test
    fun readsBuildingRosterAndCrossFloorMessages() {
        assertNull((Protocol.decode(welcome) as ServerMsg.Welcome).building)
        val withBuilding = welcome.replace(
            """"pulls":""",
            """"building":[{"floor":"home","workers":[{"id":"w1","name":"Atlas","repos":[{"floor":"api","name":"api","repo":"nikships/api","branch":"feat/x"}]}],"pulls":[{"number":7,"title":"t","state":"OPEN","url":"https://x/7","headRefName":"feat/x"}]}],"pulls":""",
        )
        val m = Protocol.decode(withBuilding) as ServerMsg.Welcome
        val roster = m.building!!.single()
        assertEquals("home", roster.floor)
        assertEquals("Atlas", roster.workers.single().name)
        assertEquals("nikships/api", roster.workers.single().repos.single().repo)
        assertEquals(7, roster.pulls.single().number)
        val bw = Protocol.decode("""{"t":"building.worker","floor":"api","worker":{"id":"w9","name":"Nova","status":"working"}}""") as ServerMsg.BuildingWorker
        assertEquals("api", bw.floor)
        assertEquals("Nova", bw.worker.name)
        val br = Protocol.decode("""{"t":"building.remove","floor":"api","workerId":"w9"}""") as ServerMsg.BuildingRemove
        assertEquals("api", br.floor)
        assertEquals("w9", br.workerId)
        val bp = Protocol.decode("""{"t":"building.pulls","floor":"api","pulls":[{"number":12,"title":"PR","state":"MERGED","url":"https://x/12","headRefName":"feat/y"}]}""") as ServerMsg.BuildingPulls
        assertEquals("api", bp.floor)
        assertEquals(12, bp.pulls.single().number)
        assertTrue(Protocol.decode("""{"t":"building.worker","floor":"","worker":{"id":"w9"}}""") is ServerMsg.Ignored)
        assertTrue(Protocol.decode("""{"t":"building.remove","floor":"api","workerId":""}""") is ServerMsg.Ignored)
    }
}
