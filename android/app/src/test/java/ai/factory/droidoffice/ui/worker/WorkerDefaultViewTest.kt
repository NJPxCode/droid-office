package ai.factory.droidoffice.ui.worker
import ai.factory.droidoffice.core.WorkerLinkView
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
class WorkerDefaultViewTest {
    @Test fun threadableLocalDroidDefaultsToThreadView() { val choice = initialWorkerTtyChoice(isShell = false, isSsh = false, draft = null, initialView = null); assertNull(choice); assertFalse(resolveWorkerTty(isShell = false, isSsh = false, isCloud = false, ttyChoice = choice)) }
    @Test fun explicitViewChoiceAndFallbackDraftAreRespected() {
        assertTrue(resolveWorkerTty(isShell = false, isSsh = false, isCloud = false, ttyChoice = initialWorkerTtyChoice(isShell = false, isSsh = false, draft = null, initialView = WorkerLinkView.Tty)))
        assertFalse(resolveWorkerTty(isShell = false, isSsh = false, isCloud = false, ttyChoice = initialWorkerTtyChoice(isShell = false, isSsh = false, draft = null, initialView = WorkerLinkView.Thread)))
        assertTrue(resolveWorkerTty(isShell = false, isSsh = false, isCloud = false, ttyChoice = initialWorkerTtyChoice(isShell = false, isSsh = false, draft = "", initialView = null)))
        assertTrue(resolveWorkerTty(isShell = false, isSsh = false, isCloud = false, ttyChoice = true))
        assertFalse(resolveWorkerTty(isShell = false, isSsh = false, isCloud = false, ttyChoice = false))
    }
    @Test fun shellAndSshAlwaysOpenInRawTty() {
        assertEquals(true, initialWorkerTtyChoice(isShell = true, isSsh = false, draft = null, initialView = WorkerLinkView.Thread))
        assertEquals(true, initialWorkerTtyChoice(isShell = false, isSsh = true, draft = null, initialView = WorkerLinkView.Thread))
        assertTrue(resolveWorkerTty(isShell = true, isSsh = false, isCloud = false, ttyChoice = false))
        assertTrue(resolveWorkerTty(isShell = false, isSsh = true, isCloud = false, ttyChoice = false))
    }
    @Test fun cloudWorkerAlwaysOpensInThread() { assertFalse(resolveWorkerTty(isShell = false, isSsh = false, isCloud = true, ttyChoice = true)); assertFalse(resolveWorkerTty(isShell = false, isSsh = false, isCloud = true, ttyChoice = null)) }
}
