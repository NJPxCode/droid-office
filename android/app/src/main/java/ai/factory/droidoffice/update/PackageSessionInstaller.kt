package ai.factory.droidoffice.update

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import androidx.core.content.IntentCompat
import ai.factory.droidoffice.core.InstallOutcome
import ai.factory.droidoffice.core.MissingUpdateFileException
import ai.factory.droidoffice.core.UpdateInstaller
import ai.factory.droidoffice.graph
import java.io.File
import java.io.IOException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * Installs a verified self-update APK through Android's PackageInstaller session API.
 *
 * We don't pre-emptively bounce to Settings when unknown-app installs aren't permanently allowed:
 * committing the session triggers Android's own STATUS_PENDING_USER_ACTION flow, which shows the
 * inline "Only this time / Always allow / Don't allow" prompt on Android 17 QPR2+ and Android's
 * system install-permission prompt before QPR2. Once permanent install permission is granted,
 * USER_ACTION_NOT_REQUIRED lets self-updates complete without an extra confirmation.
 */
class PackageSessionInstaller(private val context: Context) : UpdateInstaller {
    private val packageInstaller: PackageInstaller get() = context.packageManager.packageInstaller

    override suspend fun install(file: File, onSessionCreated: (Int) -> Unit): Int = withContext(Dispatchers.IO) {
        if (!file.isFile) throw MissingUpdateFileException("The downloaded update is no longer on this phone. Download it again.")
        val length = file.length()
        if (length <= 0L) throw IOException("The downloaded update couldn't be read. Try again.")
        abandonUnsealedSessions()

        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
            setAppPackageName(context.packageName)
            setSize(length)
            setInstallReason(PackageManager.INSTALL_REASON_USER)
            setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
            setPackageSource(PackageInstaller.PACKAGE_SOURCE_OTHER)
        }

        val sessionId = try {
            packageInstaller.createSession(params)
        } catch (e: SecurityException) {
            throw IOException("Your device policy doesn't allow app updates from Droid Office. Download the release from GitHub instead.", e)
        }
        var committed = false
        try {
            packageInstaller.openSession(sessionId).use { session ->
                session.openWrite("base.apk", 0, length).use { output ->
                    file.inputStream().use { input ->
                        input.copyTo(output, 64 * 1024)
                    }
                    session.fsync(output)
                }
                val callbackIntent = Intent(context, UpdateInstallReceiver::class.java)
                    .setAction(UpdateInstallReceiver.ACTION_INSTALL_STATUS)
                val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE
                val statusIntent = PendingIntent.getBroadcast(context, sessionId, callbackIntent, flags)
                onSessionCreated(sessionId)
                session.commit(statusIntent.intentSender)
                committed = true
            }
            sessionId
        } catch (e: SecurityException) {
            throw IOException("Your device policy doesn't allow app updates from Droid Office. Download the release from GitHub instead.", e)
        } finally {
            if (!committed) runCatching { packageInstaller.abandonSession(sessionId) }
        }
    }

    override suspend fun hasSession(sessionId: Int): Boolean = withContext(Dispatchers.IO) {
        runCatching { packageInstaller.getSessionInfo(sessionId) != null }.getOrDefault(false)
    }

    private fun abandonUnsealedSessions() {
        runCatching {
            packageInstaller.mySessions.forEach { info ->
                if (!info.isSealed) runCatching { packageInstaller.abandonSession(info.sessionId) }
            }
        }
    }
}

internal fun mapInstallStatus(status: Int, confirmIntent: Any?): InstallOutcome = when (status) {
    PackageInstaller.STATUS_PENDING_USER_ACTION ->
        if (confirmIntent != null) InstallOutcome.PendingUserAction(confirmIntent)
        else InstallOutcome.Failed("Couldn't open Android's installer. Download the update from GitHub instead.")
    PackageInstaller.STATUS_SUCCESS -> InstallOutcome.Succeeded
    PackageInstaller.STATUS_FAILURE_ABORTED -> InstallOutcome.Aborted
    PackageInstaller.STATUS_FAILURE_STORAGE ->
        InstallOutcome.Failed("Not enough storage space to install the update.")
    PackageInstaller.STATUS_FAILURE_BLOCKED ->
        InstallOutcome.Failed("Android blocked the update. Check your device settings or download it from GitHub instead.")
    PackageInstaller.STATUS_FAILURE_CONFLICT,
    PackageInstaller.STATUS_FAILURE_INCOMPATIBLE,
    -> InstallOutcome.Failed("This update can't be installed over the current build. Download the release from GitHub instead.")
    PackageInstaller.STATUS_FAILURE_INVALID ->
        InstallOutcome.Failed("Android couldn't read the update. Download it from GitHub instead.")
    PackageInstaller.STATUS_FAILURE_TIMEOUT ->
        InstallOutcome.Failed("The update timed out. Try again or download it from GitHub instead.")
    else ->
        InstallOutcome.Failed("Couldn't install the update. Try again or download it from GitHub instead.")
}

class UpdateInstallReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != ACTION_INSTALL_STATUS) return
        val sessionId = intent.getIntExtra(PackageInstaller.EXTRA_SESSION_ID, PackageInstaller.SessionInfo.INVALID_ID)
        val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
        val confirmIntent = if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            IntentCompat.getParcelableExtra(intent, Intent.EXTRA_INTENT, Intent::class.java)
        } else {
            null
        }
        context.graph.updates.onInstallOutcome(sessionId, mapInstallStatus(status, confirmIntent))
    }

    companion object {
        const val ACTION_INSTALL_STATUS = "ai.factory.droidoffice.action.INSTALL_STATUS"
    }
}
