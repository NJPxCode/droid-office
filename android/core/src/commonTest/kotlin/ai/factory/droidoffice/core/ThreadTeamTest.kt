package ai.factory.droidoffice.core

import kotlinx.serialization.json.JsonObject
import kotlin.test.*

class ThreadTeamTest {
    private val child = WorkerInfo("one", lead = "lead", name = "Basil", status = "working", activity = " Checking\n tests ", createdAt = 2)

    @Test fun onlyDirectActiveWorkers() {
        val workers = listOf(
            child, child.copy(id = "lead"), child.copy(id = "nested", lead = "one"),
            child.copy(id = "peer", lead = null, team = TeamBadge(id = "lead", role = "member")),
            child.copy(id = "lost", lost = JsonObject(emptyMap())), child.copy(id = "remote", remote = true),
            child.copy(id = "shell", kind = "shell"), child.copy(id = "cloud", kind = "cloud"),
            child.copy(id = "two", name = "Finch", status = "starting", createdAt = 1),
            child.copy(id = "three", name = "Wren", status = "needs_input", createdAt = 1),
        )
        assertEquals(listOf(
            ActiveTeammate("three", "Wren", "Needs you"),
            ActiveTeammate("two", "Finch", "Starting"),
            ActiveTeammate("one", "Basil", "Checking tests"),
        ), ThreadTeam.active("lead", workers))
        for (status in listOf("done", "idle", "exited", "offline"))
            assertEquals(emptyList(), ThreadTeam.active("lead", listOf(child.copy(status = status))))
    }

    @Test fun desklessOrchestratorAndConciseActivity() {
        val worker = child.copy(lead = ORCHESTRATOR_ID, activity = null, prompt = "private prompt", task = WorkerTask("Review", "full brief"))
        fun rows(w: WorkerInfo) = ThreadTeam.active(ORCHESTRATOR_ID, listOf(w, child))
        assertEquals("Review", rows(worker).single().activity)
        assertEquals("Working", rows(worker.copy(task = null)).single().activity)
        assertEquals(96, rows(worker.copy(activity = "a".repeat(200))).single().activity.length)
        assertEquals(emptyList(), rows(worker.copy(lead = null)))
    }

    @Test fun teamSurvivesRestButYieldsToHigherPriorityPhases() {
        fun phase(working: String, label: String? = null) = ThreadLive(1, 1, ThreadLive.Status.Pondering, working, label).phase()
        assertTrue(ThreadTeam.visible(true, false, null))
        assertTrue(ThreadTeam.visible(true, false, phase("idle")))
        assertTrue(ThreadTeam.visible(true, false, phase("working")))
        assertTrue(ThreadTeam.visible(true, false, phase("awaiting_background_work")))
        assertFalse(ThreadTeam.visible(false, false, null))
        assertFalse(ThreadTeam.visible(true, true, null))
        assertFalse(ThreadTeam.visible(true, false, phase("waiting_for_tool_confirmation")))
        assertFalse(ThreadTeam.visible(true, false, phase("compacting_conversation")))
        assertFalse(ThreadTeam.visible(true, false, phase("working", "Retrying")))
    }
}
