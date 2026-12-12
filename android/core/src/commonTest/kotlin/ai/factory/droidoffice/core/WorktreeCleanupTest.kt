package ai.factory.droidoffice.core

import kotlin.test.Test
import kotlin.test.assertEquals

class WorktreeCleanupTest {
    @Test
    fun onlyTheShortcutSuggestsDeletingAfterASafeCheck() {
        val keep = WorkerActions.Cleanup("keep", true)
        val delete = WorkerActions.Cleanup("all", true)
        assertEquals(keep, WorkerActions.cleanup(null, null, suggestDelete = true))
        assertEquals(keep, WorkerActions.cleanup(WorktreeState(), null, suggestDelete = false))
        assertEquals(delete, WorkerActions.cleanup(WorktreeState(), null, suggestDelete = true))
        assertEquals(delete, WorkerActions.cleanup(WorktreeState(ahead = 1), null, suggestDelete = true))
        assertEquals(keep, WorkerActions.cleanup(WorktreeState(dirty = 1), null, suggestDelete = true))
        assertEquals(keep, WorkerActions.cleanup(WorktreeState(unpushed = 1), null, suggestDelete = true))
        assertEquals(keep, WorkerActions.cleanup(WorktreeState(error = "timeout"), null, suggestDelete = true))
    }

    @Test
    fun earlyChoicesSurviveInspectionButTheShortcutRequiresASuccessfulCheckToDelete() {
        assertEquals(WorkerActions.Cleanup("keep", true), WorkerActions.cleanup(WorktreeState(), "keep", suggestDelete = true))
        for (choice in listOf("worktree", "all")) {
            val blocked = WorkerActions.Cleanup(choice, false)
            val allowed = WorkerActions.Cleanup(choice, true)
            assertEquals(blocked, WorkerActions.cleanup(null, choice, suggestDelete = true))
            assertEquals(blocked, WorkerActions.cleanup(WorktreeState(error = "timeout"), choice, suggestDelete = true))
            assertEquals(allowed, WorkerActions.cleanup(WorktreeState(dirty = 1), choice, suggestDelete = true))
            assertEquals(allowed, WorkerActions.cleanup(WorktreeState(), choice, suggestDelete = true))
        }
    }
}
