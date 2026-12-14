package ai.factory.droidoffice.core
import java.io.File
import java.io.IOException
import kotlinx.coroutines.*
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
class UpdateControllerTest {
    private val release = AppRelease("0.1.10", 10, UpdateApk("unused", 100, "a".repeat(64)))
    private val file = File("verified.apk")
    private class Source(var found: AppRelease?) : UpdateSource {
        var checks = 0
        var downloads = 0
        var error: Exception? = null
        var wait: CompletableDeferred<Unit>? = null
        var downloading: CompletableDeferred<Unit>? = null
        override suspend fun latest(): AppRelease? {
            checks++
            wait?.await()
            error?.let { throw it }
            return found
        }
        override suspend fun download(release: AppRelease, progress: (Long) -> Unit): File {
            downloads++
            downloading?.complete(Unit)
            if (downloading != null) awaitCancellation()
            progress(50)
            error?.let { throw it }
            progress(100)
            return File("verified.apk")
        }
    }
    private class FakeInstaller : UpdateInstaller {
        var installs = 0
        var nextSessionId = 42
        var activeSessions = mutableSetOf<Int>()
        var error: Exception? = null
        var onCommit: ((Int) -> Unit)? = null
        override suspend fun install(file: File, onSessionCreated: (Int) -> Unit): Int {
            installs++
            error?.let { throw it }
            val id = nextSessionId++
            activeSessions += id
            onSessionCreated(id)
            onCommit?.invoke(id)
            return id
        }
        override suspend fun hasSession(sessionId: Int): Boolean = sessionId in activeSessions
    }
    @Test fun checksAreQuietAndDoNotAutomaticallyDownload() = runTest {
        val source = Source(release)
        val updates = UpdateController(this, source, FakeInstaller())
        updates.check()
        assertTrue(updates.state.value.busy)
        testScheduler.runCurrent()
        assertEquals(release, updates.state.value.release)
        assertTrue(updates.state.value.checked)
        assertEquals(0, source.downloads)
    }
    @Test fun noNewerReleaseMeansUpToDate() = runTest {
        val updates = UpdateController(this, Source(null), FakeInstaller())
        updates.check()
        testScheduler.runCurrent()
        assertTrue(updates.state.value.checked)
        assertNull(updates.state.value.release)
        assertNull(updates.state.value.error)
    }
    @Test fun successIsThrottledForAnHourButManualCheckBypassesIt() = runTest {
        var clock = 1L
        val source = Source(null)
        val updates = UpdateController(this, source, FakeInstaller(), now = { clock })
        updates.check()
        testScheduler.runCurrent()
        updates.check()
        testScheduler.runCurrent()
        assertEquals(1, source.checks)
        updates.check(force = true)
        testScheduler.runCurrent()
        assertEquals(2, source.checks)
        clock += 60 * 60_000
        updates.check()
        testScheduler.runCurrent()
        assertEquals(3, source.checks)
    }
    @Test fun failureIsNotUpToDateAndRetriesAfterFifteenMinutes() = runTest {
        var clock = 1L
        val source = Source(null).apply { error = IOException("offline") }
        val updates = UpdateController(this, source, FakeInstaller(), now = { clock })
        updates.check()
        testScheduler.runCurrent()
        assertFalse(updates.state.value.checked)
        assertNotNull(updates.state.value.error)
        updates.check()
        testScheduler.runCurrent()
        assertEquals(1, source.checks)
        clock += 15 * 60_000
        source.error = null
        updates.check()
        testScheduler.runCurrent()
        assertTrue(updates.state.value.checked)
        assertNull(updates.state.value.error)
    }
    @Test fun failureSaysWhyTheOfficeCouldNotCheck() = runTest {
        val source = Source(null).apply { error = IOException("The office couldn't read the newest release from GitHub: gh isn't logged in on the server — run `gh auth login`") }
        val updates = UpdateController(this, source, FakeInstaller())
        updates.check()
        testScheduler.runCurrent()
        assertEquals(source.error!!.message, updates.state.value.error)
        source.error = IllegalArgumentException("Unexpected JSON token")
        updates.check(force = true)
        testScheduler.runCurrent()
        assertEquals("The office sent a release this app can't read.", updates.state.value.error)
    }
    @Test fun failedRefreshKeepsAKnownAvailableUpdate() = runTest {
        val source = Source(release)
        val updates = UpdateController(this, source, FakeInstaller())
        updates.check()
        testScheduler.runCurrent()
        source.error = IOException("rate limited")
        updates.check(force = true)
        testScheduler.runCurrent()
        assertEquals(release, updates.state.value.release)
        assertNotNull(updates.state.value.error)
    }
    @Test fun concurrentChecksAreCoalesced() = runTest {
        val source = Source(release).apply { wait = CompletableDeferred() }
        val updates = UpdateController(this, source, FakeInstaller())
        updates.check()
        updates.check(force = true)
        updates.download()
        testScheduler.runCurrent()
        assertEquals(1, source.checks)
        assertEquals(0, source.downloads)
        source.wait!!.complete(Unit)
        testScheduler.runCurrent()
    }
    @Test fun explicitDownloadBecomesReadyAndCheckCannotReplaceIt() = runTest {
        val source = Source(release)
        val updates = UpdateController(this, source, FakeInstaller())
        updates.check()
        testScheduler.runCurrent()
        updates.download()
        assertEquals(UpdatePhase.Downloading, updates.state.value.phase)
        updates.download()
        updates.check(force = true)
        testScheduler.runCurrent()
        assertEquals(UpdatePhase.Ready, updates.state.value.phase)
        assertEquals(file, updates.state.value.file)
        assertEquals(100L, updates.state.value.bytes)
        assertEquals(1, source.downloads)
        updates.check(force = true)
        testScheduler.runCurrent()
        assertEquals(1, source.checks)
    }
    @Test fun downloadFailureKeepsRetryAndBrowserFallbackAvailable() = runTest {
        val source = Source(release)
        val updates = UpdateController(this, source, FakeInstaller())
        updates.check()
        testScheduler.runCurrent()
        source.error = IOException("The update download couldn't be verified. Try again.")
        updates.download()
        testScheduler.runCurrent()
        assertEquals(UpdatePhase.Idle, updates.state.value.phase)
        assertNull(updates.state.value.file)
        assertEquals(release, updates.state.value.release)
        assertEquals(source.error!!.message, updates.state.value.error)
        source.error = IOException()
        updates.download()
        testScheduler.runCurrent()
        assertEquals("Couldn't download the update. Try again.", updates.state.value.error)
        source.error = null
        updates.download()
        testScheduler.runCurrent()
        assertEquals(UpdatePhase.Ready, updates.state.value.phase)
    }
    @Test fun cancelDownloadDoesNotTurnCancellationIntoAnError() = runTest {
        val source = Source(release).apply { downloading = CompletableDeferred() }
        val updates = UpdateController(this, source, FakeInstaller())
        updates.check()
        testScheduler.runCurrent()
        updates.download()
        testScheduler.runCurrent()
        source.downloading!!.await()
        updates.cancelDownload()
        testScheduler.runCurrent()
        assertEquals(UpdatePhase.Idle, updates.state.value.phase)
        assertNull(updates.state.value.error)
        assertNull(updates.state.value.file)
        source.downloading = null
        updates.download()
        testScheduler.runCurrent()
        assertEquals(UpdatePhase.Ready, updates.state.value.phase)
    }
    @Test fun browserOnlyReleasesCannotStartADownload() = runTest {
        val source = Source(release.copy(apk = null))
        val updates = UpdateController(this, source, FakeInstaller())
        updates.check()
        testScheduler.runCurrent()
        updates.download()
        testScheduler.runCurrent()
        assertEquals(0, source.downloads)
    }
    @Test fun immediateRetryWaitsForCancelledDownloadsCleanup() = runTest {
        var downloads = 0
        val source = object : UpdateSource {
            override suspend fun latest() = release
            override suspend fun download(release: AppRelease, progress: (Long) -> Unit): File { downloads++; if (downloads == 1) try { awaitCancellation() } finally { withContext(NonCancellable) { delay(1_000) } }; return file }
        }
        val updates = UpdateController(this, source, FakeInstaller())
        updates.check()
        testScheduler.runCurrent()
        updates.download()
        testScheduler.runCurrent()
        updates.cancelDownload()
        updates.download()
        testScheduler.runCurrent()
        assertEquals(1, downloads)
        testScheduler.advanceUntilIdle()
        assertEquals(2, downloads)
        assertEquals(UpdatePhase.Ready, updates.state.value.phase)
    }
    @Test fun installerFailureKeepsTheVerifiedApkForRetry() = runTest {
        val updates = UpdateController(this, Source(release), FakeInstaller())
        updates.check()
        testScheduler.runCurrent()
        updates.download()
        testScheduler.runCurrent()
        updates.installFailed("Couldn't open Android's installer.")
        assertEquals(UpdatePhase.Ready, updates.state.value.phase)
        assertEquals(file, updates.state.value.file)
        assertNotNull(updates.state.value.error)
        updates.clearError()
        assertNull(updates.state.value.error)
        assertEquals(UpdatePhase.Ready, updates.state.value.phase)
    }
    @Test fun installStagesSessionAndBlocksConcurrentWork() = runTest {
        val source = Source(release)
        val installer = FakeInstaller()
        val updates = UpdateController(this, source, installer)
        updates.check()
        testScheduler.runCurrent()
        updates.download()
        testScheduler.runCurrent()
        updates.install()
        assertEquals(UpdatePhase.Installing, updates.state.value.phase)
        assertTrue(updates.state.value.busy)
        updates.install()
        updates.check(force = true)
        updates.download()
        testScheduler.runCurrent()
        assertEquals(1, installer.installs)
        assertEquals(1, source.checks)
        assertEquals(1, source.downloads)
        assertEquals(42, updates.state.value.sessionId)
    }
    @Test fun pendingUserActionDuringCommitPublishesConfirmationIntentWithoutRace() = runTest {
        val installer = FakeInstaller()
        val updates = UpdateController(this, Source(release), installer)
        installer.onCommit = { sessionId -> updates.onInstallOutcome(sessionId, InstallOutcome.PendingUserAction("confirm-intent")) }
        updates.check()
        testScheduler.runCurrent()
        updates.download()
        testScheduler.runCurrent()
        updates.install()
        testScheduler.runCurrent()
        val pending = updates.state.value.pendingAction
        assertNotNull(pending)
        assertEquals(42, pending!!.sessionId)
        assertEquals("confirm-intent", pending.action)
        assertEquals(UpdatePhase.Installing, updates.state.value.phase)
        updates.clearPendingAction(pending.id)
        assertNull(updates.state.value.pendingAction)
        updates.onInstallOutcome(42, InstallOutcome.PendingUserAction("confirm-intent-2"))
        val second = updates.state.value.pendingAction
        assertNotNull(second)
        assertNotEquals(pending.id, second!!.id)
    }
    @Test fun abortedInstallReturnsCleanlyToReadyWithNoError() = runTest {
        val installer = FakeInstaller()
        val updates = UpdateController(this, Source(release), installer)
        updates.check()
        testScheduler.runCurrent()
        updates.download()
        testScheduler.runCurrent()
        updates.install()
        testScheduler.runCurrent()
        updates.onInstallOutcome(999, InstallOutcome.Aborted)
        assertEquals(UpdatePhase.Installing, updates.state.value.phase)
        updates.onInstallOutcome(42, InstallOutcome.Aborted)
        assertEquals(UpdatePhase.Ready, updates.state.value.phase)
        assertEquals(file, updates.state.value.file)
        assertNull(updates.state.value.sessionId)
        assertNull(updates.state.value.error)
    }
    @Test fun failedInstallOutcomeKeepsVerifiedApkForRetryWithError() = runTest {
        val installer = FakeInstaller()
        val updates = UpdateController(this, Source(release), installer)
        updates.check()
        testScheduler.runCurrent()
        updates.download()
        testScheduler.runCurrent()
        updates.install()
        testScheduler.runCurrent()
        updates.onInstallOutcome(42, InstallOutcome.Failed("Not enough storage space to install the update."))
        assertEquals(UpdatePhase.Ready, updates.state.value.phase)
        assertEquals(file, updates.state.value.file)
        assertNull(updates.state.value.sessionId)
        assertEquals("Not enough storage space to install the update.", updates.state.value.error)
    }
    @Test fun missingApkFileResetsToIdleSoOwnerCanRedownload() = runTest {
        val installer = FakeInstaller().apply { error = MissingUpdateFileException("The downloaded update is no longer on this phone. Download it again.") }
        val updates = UpdateController(this, Source(release), installer)
        updates.check()
        testScheduler.runCurrent()
        updates.download()
        testScheduler.runCurrent()
        updates.install()
        testScheduler.runCurrent()
        assertEquals(UpdatePhase.Idle, updates.state.value.phase)
        assertNull(updates.state.value.file)
        assertEquals("The downloaded update is no longer on this phone. Download it again.", updates.state.value.error)
    }
    @OptIn(ExperimentalCoroutinesApi::class) @Test fun cancelledConfirmationRecoversWhenSessionEndsWithoutBroadcast() = runTest {
        val installer = FakeInstaller()
        val updates = UpdateController(this, Source(release), installer, cancelGraceMs = 500L)
        updates.check()
        testScheduler.runCurrent()
        updates.download()
        testScheduler.runCurrent()
        updates.install()
        testScheduler.runCurrent()
        updates.onConfirmationFinished(42, canceled = true)
        testScheduler.advanceTimeBy(600L)
        testScheduler.runCurrent()
        assertEquals(UpdatePhase.Installing, updates.state.value.phase)
        installer.activeSessions.clear()
        updates.onConfirmationFinished(42, canceled = true)
        testScheduler.advanceTimeBy(600L)
        testScheduler.runCurrent()
        assertEquals(UpdatePhase.Ready, updates.state.value.phase)
        assertNull(updates.state.value.error)
    }
    @OptIn(ExperimentalCoroutinesApi::class) @Test fun reconcileInstallWaitsForGraceWindowAndPendingConfirmation() = runTest {
        var clock = 1_000L
        val installer = FakeInstaller()
        val updates = UpdateController(this, Source(release), installer, now = { clock }, cancelGraceMs = 500L)
        updates.check()
        testScheduler.runCurrent()
        updates.download()
        testScheduler.runCurrent()
        updates.install()
        testScheduler.runCurrent()
        updates.onInstallOutcome(42, InstallOutcome.PendingUserAction("confirm"))
        installer.activeSessions.clear()
        updates.reconcileInstall()
        testScheduler.advanceTimeBy(1_000L)
        testScheduler.runCurrent()
        assertEquals(UpdatePhase.Installing, updates.state.value.phase)
        updates.clearPendingAction(updates.state.value.pendingAction!!.id)
        updates.reconcileInstall()
        testScheduler.runCurrent()
        assertEquals(UpdatePhase.Installing, updates.state.value.phase)
        clock += 600L
        testScheduler.advanceTimeBy(600L)
        testScheduler.runCurrent()
        assertEquals(UpdatePhase.Ready, updates.state.value.phase)
    }
    @Test fun succeededInstallClearsInstallingState() = runTest {
        val installer = FakeInstaller()
        val updates = UpdateController(this, Source(release), installer)
        updates.check()
        testScheduler.runCurrent()
        updates.download()
        testScheduler.runCurrent()
        updates.install()
        testScheduler.runCurrent()
        updates.onInstallOutcome(42, InstallOutcome.Succeeded)
        assertEquals(UpdatePhase.Idle, updates.state.value.phase)
        assertTrue(updates.state.value.checked)
        assertNull(updates.state.value.release)
        assertNull(updates.state.value.sessionId)
        assertNull(updates.state.value.file)
    }
    @Test fun cancelledInstallCoroutineResetsBackToReady() = runTest {
        val started = CompletableDeferred<Unit>()
        val installer = object : UpdateInstaller {
            override suspend fun install(file: File, onSessionCreated: (Int) -> Unit): Int { started.complete(Unit); awaitCancellation() }
            override suspend fun hasSession(sessionId: Int) = false
        }
        val childScope = kotlinx.coroutines.CoroutineScope(coroutineContext + kotlinx.coroutines.SupervisorJob())
        val updates = UpdateController(childScope, Source(release), installer)
        updates.check()
        testScheduler.runCurrent()
        updates.download()
        testScheduler.runCurrent()
        updates.install()
        testScheduler.runCurrent()
        started.await()
        childScope.coroutineContext[kotlinx.coroutines.Job]!!.children.forEach { it.cancel() }
        testScheduler.runCurrent()
        assertEquals(UpdatePhase.Ready, updates.state.value.phase)
        assertEquals(file, updates.state.value.file)
        assertNull(updates.state.value.sessionId)
    }
}
