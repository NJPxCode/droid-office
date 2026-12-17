package ai.factory.droidoffice.voice
import ai.factory.droidoffice.*
import ai.factory.droidoffice.notify.Alerts
import android.app.*
import android.content.*
import android.content.pm.ServiceInfo
import androidx.core.app.*
import androidx.core.content.ContextCompat
/** Keeps a call's microphone open while the phone is locked or the app is in the background, with Hang up in its notification. */
class VoiceCallService : Service() {
    override fun onBind(intent: Intent?) = null
    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_END) { graph.voice.end(); stopSelf(); return START_NOT_STICKY }
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_IMMUTABLE)
        val hangUp = PendingIntent.getService(this, 1, Intent(this, VoiceCallService::class.java).setAction(ACTION_END), PendingIntent.FLAG_IMMUTABLE)
        val person = androidx.core.app.Person.Builder().setName("Orchestrator").setImportant(true).build()
        val n = NotificationCompat.Builder(this, Alerts.CHANNEL_CALL).setSmallIcon(R.drawable.ic_glyph).setColor(Alerts.ACCENT)
            .setStyle(NotificationCompat.CallStyle.forOngoingCall(person, hangUp)).setContentText("On a call with the Orchestrator").setOngoing(true).setSilent(true)
            .setCategory(NotificationCompat.CATEGORY_CALL).setContentIntent(open).setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE).build()
        try { ServiceCompat.startForeground(this, NOTIFICATION_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE) } catch (_: Exception) { stopSelf() }
        return START_NOT_STICKY
    }
    companion object {
        private const val NOTIFICATION_ID = 9
        private const val ACTION_END = "ai.factory.droidoffice.END_CALL"
        fun start(context: Context) { runCatching { ContextCompat.startForegroundService(context, Intent(context, VoiceCallService::class.java)) } }
        fun stop(context: Context) { context.stopService(Intent(context, VoiceCallService::class.java)) }
    }
}
