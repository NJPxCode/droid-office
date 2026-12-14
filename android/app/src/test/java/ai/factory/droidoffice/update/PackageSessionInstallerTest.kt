package ai.factory.droidoffice.update
import android.content.pm.PackageInstaller
import ai.factory.droidoffice.core.InstallOutcome
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
class PackageSessionInstallerTest {
    @Test fun mapsPendingUserActionWithAndWithoutIntent() { val action = "confirm-intent"; assertEquals(InstallOutcome.PendingUserAction(action), mapInstallStatus(PackageInstaller.STATUS_PENDING_USER_ACTION, action)); assertTrue(mapInstallStatus(PackageInstaller.STATUS_PENDING_USER_ACTION, null) is InstallOutcome.Failed) }
    @Test fun mapsSuccessAbortedAndFailures() {
        assertEquals(InstallOutcome.Succeeded, mapInstallStatus(PackageInstaller.STATUS_SUCCESS, null))
        assertEquals(InstallOutcome.Aborted, mapInstallStatus(PackageInstaller.STATUS_FAILURE_ABORTED, null))
        val storage = mapInstallStatus(PackageInstaller.STATUS_FAILURE_STORAGE, null) as InstallOutcome.Failed
        assertTrue(storage.message.contains("storage", ignoreCase = true))
        val blocked = mapInstallStatus(PackageInstaller.STATUS_FAILURE_BLOCKED, null) as InstallOutcome.Failed
        assertTrue(blocked.message.contains("blocked", ignoreCase = true))
        val incompatible = mapInstallStatus(PackageInstaller.STATUS_FAILURE_INCOMPATIBLE, null) as InstallOutcome.Failed
        assertTrue(incompatible.message.contains("current build", ignoreCase = true))
        val conflict = mapInstallStatus(PackageInstaller.STATUS_FAILURE_CONFLICT, null) as InstallOutcome.Failed
        assertEquals(incompatible.message, conflict.message)
        val invalid = mapInstallStatus(PackageInstaller.STATUS_FAILURE_INVALID, null) as InstallOutcome.Failed
        assertTrue(invalid.message.contains("couldn't read", ignoreCase = true))
        val timeout = mapInstallStatus(PackageInstaller.STATUS_FAILURE_TIMEOUT, null) as InstallOutcome.Failed
        assertTrue(timeout.message.contains("timed out", ignoreCase = true))
        val generic = mapInstallStatus(PackageInstaller.STATUS_FAILURE, null) as InstallOutcome.Failed
        assertTrue(generic.message.contains("GitHub", ignoreCase = false))
    }
}
