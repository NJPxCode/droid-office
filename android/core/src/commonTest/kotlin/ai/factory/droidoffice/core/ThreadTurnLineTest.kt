package ai.factory.droidoffice.core
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue
class ThreadTurnLineTest {
    private fun live(working: String = "working", label: String? = null, stream: ThreadLive.Stream? = null, tools: List<ThreadLive.Tool> = emptyList(), waiting: ThreadLive.Waiting? = null) = ThreadLive(rev = 1, at = 0, status = ThreadLive.Status.Pondering, working = working, label = label, stream = stream, tools = tools, waiting = waiting)
    private fun tool(name: String, id: String? = null, session: String? = null) = ThreadLive.Tool(id, name, 0, "running", session)
    private fun text(kind: String, text: String) = ThreadLive.Stream(kind, text, 0)
    @Test
    fun genericBusyIsWorkingAndCountsAsPondering() {
        assertEquals(ThreadLive.Phase(ThreadLive.PhaseKind.Working, "Working", 0, line = true), live().phase())
        assertEquals(ThreadLive.Status.Pondering, ThreadLive.liveStatus("working"))
        assertNull(live(working = "idle").phase())
    }
    @Test
    fun backgroundWorkIsActiveButDefersToRetryAndBlockingQuestions() {
        val background = live(working = "awaiting_background_work")
        assertEquals(ThreadLive.Status.Pondering, ThreadLive.liveStatus(background.working))
        assertEquals(ThreadLive.Phase(ThreadLive.PhaseKind.Operation, "Waiting for background work", line = true), background.phase(ThreadLive.Running("Running sleep")))
        assertEquals("Retry 2", background.copy(label = "Retry 2").phase()?.label)
        assertEquals(ThreadLive.PhaseKind.Blocked, background.copy(waiting = ThreadLive.Waiting("question")).phase()?.kind)
    }
    @Test
    fun eachRealPhaseIsNamedOnce() {
        assertEquals(ThreadLive.Phase(ThreadLive.PhaseKind.Thinking, "Thinking", 0, line = false), live("thinking", stream = text("thinking", "Which file?")).phase())
        assertEquals(ThreadLive.Phase(ThreadLive.PhaseKind.Thinking, "Thinking", 0, line = true), live("thinking").phase())
        assertEquals("Reading thread-status.ts", live("executing_tool").phase(ThreadLive.Running("Reading thread-status.ts"))?.label)
        assertEquals(ThreadLive.Phase(ThreadLive.PhaseKind.Working, "Working", 0, line = true), live("streaming_assistant_message").phase())
        val reply = live("streaming_assistant_message", stream = text("text", "The release")).phase()
        assertEquals(ThreadLive.PhaseKind.Reply, reply?.kind)
        assertFalse(reply!!.line, "the growing reply is the activity")
        assertEquals("Creating hello.md", live("streaming_assistant_message").phase(ThreadLive.Running("Creating hello.md"))?.label)
    }
    @Test
    fun aBlockingRequestSetupAndRetriesOwnTheLiveState() {
        val tools = listOf(tool("Execute", id = "tool:x"))
        val busy = ThreadLive.Running("Running npm test")
        assertEquals(ThreadLive.Phase(ThreadLive.PhaseKind.Blocked, "Needs approval", 0, line = false), live("executing_tool", tools = tools, waiting = ThreadLive.Waiting("permission")).phase(busy))
        assertEquals("Waiting for your answer", live("waiting_for_tool_confirmation", tools = tools, waiting = ThreadLive.Waiting("question")).phase()?.label)
        assertEquals("Awaiting review", live("thinking", tools = tools, waiting = ThreadLive.Waiting("spec"), stream = text("text", "Plan")).phase()?.label)
        assertEquals("Needs approval", live("waiting_for_tool_confirmation").phase()?.label)
        assertEquals("Compacting conversation", live("compacting_conversation").phase(busy)?.label)
        assertEquals("Retrying in 4s…", live("thinking", label = "Retrying in 4s…").phase()?.label)
        assertEquals("Working", live("executing_tool", tools = listOf(tool("Read", session = "child"))).phase()?.label)
        assertEquals(ThreadLive.Phase(ThreadLive.PhaseKind.Tool, "Reading a.ts", 2, line = true), live("executing_tool", tools = listOf(tool("Grep"))).phase(ThreadLive.Running("Reading a.ts", 1)))
        assertEquals(ThreadLive.Phase(ThreadLive.PhaseKind.Tool, "Running Web Search", 1, line = true), live("executing_tool", tools = listOf(tool("Grep"), tool("web_search"))).phase())
    }
    @Test
    fun turnTimesReadAsTheWebSaysThem() {
        assertEquals("1s", ThreadTurnLine.duration(0))
        assertEquals("23s", ThreadTurnLine.duration(23_900))
        assertEquals("1m 4s", ThreadTurnLine.duration(64_000))
        assertEquals("1h 5m", ThreadTurnLine.duration(3_900_000))
    }
    private fun action(id: String, state: ActivityState = ActivityState.Complete) = ThreadModelAction(id = id, title = id, category = "edit", state = state, status = "", result = "Result", card = ThreadCardKind.Change)
    private fun activity(id: String, turn: ThreadTurnFold?, live: Boolean = false, vararg actions: ThreadModelAction, stepSegments: List<ThreadSegment> = emptyList()) = ThreadRow.Activity(
        id = id, from = 0, to = 0, sourceIds = listOf(id), label = "Edited", state = ActivityState.Complete, live = live,
        blocks = listOf(ThreadBlock.Tools("tools:$id", "Edited", ActivityState.Complete, live = live, card = ThreadCardKind.Change, actions = actions.toList())),
        stepSegments = stepSegments, turn = turn,
    )
    private val settled = ThreadTurnFold("u1:0", first = true, current = false, outcome = TurnOutcome.Completed, durationMs = 23_000, label = "Worked for 23s", pinned = listOf("tool:x"))
    private val running = ThreadTurnFold("u2:0", first = true, current = true, label = "Work details")
    @Test
    fun settledWorkFoldsUnderItsLineAndRunningWorkShowsItsSteps() {
        val done = activity("activity:a", settled)
        assertTrue(ThreadTurnLine.folds(done, asking = false))
        assertFalse(ThreadTurnLine.folds(done, asking = true))
        assertTrue(ThreadTurnLine.heads(done, asking = true))
        val now = activity("activity:b", running, live = true)
        assertFalse(ThreadTurnLine.folds(now, asking = false))
        assertTrue(ThreadTurnLine.heads(now, asking = false))
        assertFalse(ThreadTurnLine.folds(activity("activity:c", null), asking = false), "an office without turns keeps the old rows")
        assertEquals("Worked for 23s", ThreadTurnLine.label(settled, 5_000))
        assertEquals("Working for 12s", ThreadTurnLine.label(running, 12_400))
        assertEquals("Working", ThreadTurnLine.label(running, null))
        assertEquals("Working", ThreadTurnLine.spoken(running))
        assertTrue(ThreadTurnLine.headed(listOf(now)))
        assertFalse(ThreadTurnLine.headed(listOf(done)))
    }
    @Test
    fun pinnedActionsComeOutInOrder() {
        val row = activity("activity:a", settled, false, action("tool:w"), action("tool:x", state = ActivityState.Failed))
        assertEquals(listOf("tool:x"), ThreadTurnLine.pinned(row).map { it.second.id })
        assertTrue(ThreadTurnLine.pinned(activity("activity:b", settled.copy(pinned = emptyList()), false, action("tool:x"))).isEmpty())
    }
    @Test
    fun theLiveLineGivesWayToCardsAndTheTurnLine() {
        val headed = listOf<ThreadRow>(activity("activity:b", running, live = true))
        val working = live().phase()!!
        assertFalse(ThreadTurnLine.showsLive(working, headed))
        assertTrue(ThreadTurnLine.showsLive(working, emptyList()))
        assertFalse(ThreadTurnLine.showsLive(live(waiting = ThreadLive.Waiting("question")).phase()!!, emptyList()))
        assertTrue(ThreadTurnLine.showsLive(live("streaming_assistant_message", stream = text("text", "Hi")).phase()!!, headed))
        assertTrue(ThreadTurnLine.showsLive(live("executing_tool").phase(ThreadLive.Running("Reading a.ts"))!!, headed))
    }
    @Test
    fun theNewestLiveStretchNamesWhatItRuns() {
        val row = activity("activity:b", running, live = true).copy(running = "Reading a.ts", runningMore = 2)
        assertEquals(ThreadLive.Running("Reading a.ts", 2), ThreadTurnLine.running(listOf(row)))
        assertNull(ThreadTurnLine.running(listOf(row.copy(live = false))))
    }
}
