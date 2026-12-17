package ai.factory.droidoffice.notify
import ai.factory.droidoffice.*
import ai.factory.droidoffice.core.*
import ai.factory.droidoffice.data.*
import ai.factory.droidoffice.session.*
import android.Manifest
import android.app.*
import android.content.*
import android.content.pm.PackageManager
import androidx.core.app.*
import androidx.core.app.RemoteInput
import androidx.core.content.ContextCompat
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*
data class Banner(val workerId: String, val name: String, val color: String, val needsInput: Boolean, val detail: String?)
class Alerts(private val context: Context, scope: CoroutineScope, private val connection: OfficeConnection, private val store: OfficeStore, private val visibility: AppVisibility) {
    private val manager = NotificationManagerCompat.from(context)
    private val _banners = MutableSharedFlow<Banner>(extraBufferCapacity = 8)
    val banners: SharedFlow<Banner> = _banners.asSharedFlow()
    private var baseline: Pair<String?, String?>? = null
    private val last = HashMap<String, WorkerStatus>()
    private val acked = HashMap<String, Boolean>()
    private val floorWaiting = HashMap<String, Int>()
    private val shown = HashMap<String, String>()
    init {
        createChannels()
        scope.launch { connection.data.collect(::diff) }
        scope.launch { connection.screens.collect { val d = connection.data.value; for (id in shown.keys.toList()) { val w = d.worker(id) ?: continue; if (w.state == WorkerStatus.NeedsInput && shown[id] != signature(w)) alert(w, d, update = true) } } }
    }
    private fun diff(d: OfficeData) {
        if (!d.synced) return
        val key = d.officeId to (if (d.hasBuildingRoster) "__building__" else d.floorId)
        if (baseline != key) {
            baseline = key
            last.clear()
            acked.clear()
            d.askable.forEach { last[it.id] = it.state; acked[it.id] = it.acked }
            d.floors.forEach { floorWaiting[it.id] = it.waiting }
            return
        }
        val settings = store.snapshot.value.settings
        val everyone = d.askable
        for (w in everyone) {
            val prev = last.put(w.id, w.state)
            val wasAcked = acked.put(w.id, w.acked)
            if (prev == null) continue
            if (w.state != prev) {
                when {
                    w.state == WorkerStatus.NeedsInput && settings.notifyNeedsInput -> alert(w, d)
                    w.state == WorkerStatus.Done && prev.busy && settings.notifyDone && !w.isSubagent -> alert(w, d)
                    else -> cancel(w.id)
                }
            } else if (w.acked && wasAcked == false) { cancel(w.id) } else if (w.id in shown && shown[w.id] != signature(w)) { alert(w, d, update = true) }
        }
        for (id in last.keys - everyone.map { it.id }.toSet()) { last.remove(id); acked.remove(id); cancel(id) }
        if (!d.hasBuildingRoster) { for (f in d.floors) { val before = floorWaiting.put(f.id, f.waiting) ?: continue; if (f.id != d.floorId && f.waiting > before && settings.notifyNeedsInput) floorAlert(f.id, f.name, f.waiting) } }
    }
    private fun text(w: WorkerInfo) = Workers.detail(w) ?: if (w.state == WorkerStatus.NeedsInput) "Waiting on an answer" else "Finished its turn"
    private fun menu(w: WorkerInfo): Menu? = if (w.state == WorkerStatus.NeedsInput) Asks.menu(w, connection.screens.value[w.id]) else null
    private fun signature(w: WorkerInfo): String { val m = menu(w) ?: return text(w); return (listOf(m.question.orEmpty()) + m.choices.map { "${it.number}${it.label}" }).joinToString("\u0000") }
    private fun alert(w: WorkerInfo, d: OfficeData, update: Boolean = false) {
        val needs = w.state == WorkerStatus.NeedsInput
        if (update && !showing(notificationId(w.id))) { shown.remove(w.id); return }
        if (visibility.foreground.value && !update) { if (visibility.viewing.value != w.id) _banners.tryEmit(Banner(w.id, w.name, w.color, needs, Workers.detail(w))); return }
        if (!canNotify()) return
        val officeId = d.officeId ?: return
        val officeName = store.snapshot.value.offices.firstOrNull { it.id == officeId }?.displayName
        val title = if (needs) "${w.name} needs you" else "${w.name} is done"
        val menu = menu(w)
        val detail = menu?.question ?: text(w)
        val big = if (menu == null) detail else (listOf(detail, "") + menu.choices.map { c -> "${c.number}. ${c.label}" + (c.description?.let { " · $it" } ?: "") }).joinToString("\n")
        val builder = NotificationCompat.Builder(context, if (needs) CHANNEL_INPUT else CHANNEL_DONE).setSmallIcon(R.drawable.ic_bolt).setColor(ACCENT).setContentTitle(title).setContentText(detail).setStyle(NotificationCompat.BigTextStyle().bigText(big))
            .setSubText(listOfNotNull(officeName, if (w.id == ORCHESTRATOR_ID) "Mission Control" else (d.floorOfWorker(w.id)?.name ?: d.floor?.name?.takeIf { !d.hasBuildingRoster })).joinToString(" · "))
            .setCategory(if (needs) NotificationCompat.CATEGORY_MESSAGE else NotificationCompat.CATEGORY_STATUS).setPriority(if (needs) NotificationCompat.PRIORITY_HIGH else NotificationCompat.PRIORITY_DEFAULT).setAutoCancel(true).setOnlyAlertOnce(update)
            .setGroup("office-$officeId").setAllowSystemGeneratedContextualActions(false).setContentIntent(openWorker(officeId, w.id))
        if (menu?.multiSelect != true) { menu?.choices?.take(2)?.forEach { c -> builder.addAction(choiceAction(officeId, w, menu, c)) }; builder.addAction(replyAction(officeId, w, menu)) }
        post(notificationId(w.id), builder.build())
        shown[w.id] = signature(w)
    }
    private fun floorAlert(floorId: String, floorName: String, waiting: Int) {
        if (visibility.foreground.value || !canNotify()) return
        val officeId = connection.data.value.officeId ?: return
        val intent = Intent(context, MainActivity::class.java).apply {
            action = MainActivity.ACTION_OPEN_FLOOR
            putExtra(MainActivity.EXTRA_OFFICE, officeId)
            putExtra(MainActivity.EXTRA_FLOOR, floorId)
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
        }
        val pending = PendingIntent.getActivity(context, floorId.hashCode(), intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val n = NotificationCompat.Builder(context, CHANNEL_INPUT).setSmallIcon(R.drawable.ic_bolt).setColor(ACCENT).setContentTitle("$floorName: $waiting waiting on you").setContentText("A worker on another floor needs an answer").setAutoCancel(true).setContentIntent(pending).build()
        post(notificationId("floor:$floorId"), n)
    }
    private fun replyIntent(officeId: String, w: WorkerInfo, menu: Menu?) = Intent(context, ReplyReceiver::class.java).apply {
        putExtra(ReplyReceiver.EXTRA_OFFICE, officeId)
        putExtra(ReplyReceiver.EXTRA_WORKER, w.id)
        putExtra(ReplyReceiver.EXTRA_NAME, w.name)
        if (menu != null) {
            putExtra(ReplyReceiver.EXTRA_MENU, ai.factory.droidoffice.core.OfficeJson.encodeToString(Menu.serializer(), menu))
            putExtra(ReplyReceiver.EXTRA_QUESTION, menu.question)
            putStringArrayListExtra(ReplyReceiver.EXTRA_LABELS, ArrayList(menu.choices.map { it.label }))
            putExtra(ReplyReceiver.EXTRA_FREE_TEXT, menu.freeText)
        }
    }
    private fun choiceAction(officeId: String, w: WorkerInfo, menu: Menu, c: Choice): NotificationCompat.Action {
        val intent = replyIntent(officeId, w, menu).putExtra(ReplyReceiver.EXTRA_CHOICE, c.number)
        val pending = PendingIntent.getBroadcast(context, notificationId(w.id) + c.number, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        return NotificationCompat.Action.Builder(R.drawable.ic_bolt, Asks.buttonLabel(c), pending).setSemanticAction(NotificationCompat.Action.SEMANTIC_ACTION_NONE).setShowsUserInterface(false).build()
    }
    private fun replyAction(officeId: String, w: WorkerInfo, menu: Menu?): NotificationCompat.Action {
        val remote = RemoteInput.Builder(ReplyReceiver.KEY_TEXT).setLabel(if (menu != null) "A number, or your own answer" else "Reply to ${w.name}").build()
        val intent = replyIntent(officeId, w, menu)
        val pending = PendingIntent.getBroadcast(context, notificationId(w.id), intent, PendingIntent.FLAG_MUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        return NotificationCompat.Action.Builder(R.drawable.ic_bolt, "Reply", pending).addRemoteInput(remote).setAllowGeneratedReplies(true).setSemanticAction(NotificationCompat.Action.SEMANTIC_ACTION_REPLY).build()
    }
    private fun openWorker(officeId: String, workerId: String): PendingIntent {
        val intent = Intent(context, MainActivity::class.java).apply {
            action = MainActivity.ACTION_OPEN_WORKER
            putExtra(MainActivity.EXTRA_OFFICE, officeId)
            putExtra(MainActivity.EXTRA_WORKER, workerId)
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
        }
        return PendingIntent.getActivity(context, notificationId(workerId), intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }
    fun replied(workerId: String, name: String, text: String, ok: Boolean) {
        shown.remove(workerId)
        if (!canNotify()) return
        val n = NotificationCompat.Builder(context, CHANNEL_INPUT).setSmallIcon(R.drawable.ic_bolt).setColor(ACCENT).setContentTitle(if (ok) "Sent to $name" else "Couldn't reach the office")
            .setContentText(if (ok) text else "Your reply to $name wasn't sent. Open the app to try again.").setSilent(true).setTimeoutAfter(if (ok) 4_000 else 30_000).setContentIntent(openWorker(connection.data.value.officeId.orEmpty(), workerId)).build()
        post(notificationId(workerId), n)
    }
    fun answered(workerId: String, name: String, label: String, result: Answered) {
        shown.remove(workerId)
        if (!canNotify()) return
        val (title, text) = when (result) {
            Answered.Sent -> "Sent to $name" to label
            Answered.Changed -> "$name's question changed" to "Nothing was sent. Open it to see the new question."
            Answered.NeedsThread -> "Answer $name in the app" to "The phone couldn't type that into its question. Nothing was sent."
            Answered.Unreachable -> "Couldn't reach the office" to "Your answer to $name wasn't sent. Open the app to try again."
            Answered.Unconfirmed -> "Answer not confirmed" to "Check $name's terminal before trying again. Your answer was not replayed."
            Answered.Refused -> "Answer refused" to "Open $name in the app and check Raw TTY."
        }
        val n = NotificationCompat.Builder(context, CHANNEL_INPUT).setSmallIcon(R.drawable.ic_bolt).setColor(ACCENT).setContentTitle(title).setContentText(text).setSilent(true).setTimeoutAfter(if (result == Answered.Sent) 4_000 else 30_000)
            .setContentIntent(openWorker(connection.data.value.officeId.orEmpty(), workerId)).build()
        post(notificationId(workerId), n)
    }
    fun cancel(workerId: String) { shown.remove(workerId); manager.cancel(notificationId(workerId)) }
    private fun showing(id: Int) = runCatching { context.getSystemService(NotificationManager::class.java).activeNotifications.any { it.id == id } }.getOrDefault(false)
    private fun post(id: Int, n: Notification) { if (!canNotify()) return; try { manager.notify(id, n) } catch (_: SecurityException) {} }
    fun canNotify(): Boolean { val granted = ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED; return granted && manager.areNotificationsEnabled() }
    private fun createChannels() {
        val nm = context.getSystemService(NotificationManager::class.java)
        nm.createNotificationChannels(
            listOf(
                NotificationChannel(CHANNEL_INPUT, context.getString(R.string.channel_needs_input), NotificationManager.IMPORTANCE_HIGH).apply { description = context.getString(R.string.channel_needs_input_desc) },
                NotificationChannel(CHANNEL_DONE, context.getString(R.string.channel_done), NotificationManager.IMPORTANCE_DEFAULT).apply { description = context.getString(R.string.channel_done_desc) },
                NotificationChannel(CHANNEL_CONNECTION, context.getString(R.string.channel_connection), NotificationManager.IMPORTANCE_MIN).apply { description = context.getString(R.string.channel_connection_desc); setShowBadge(false) },
                NotificationChannel(CHANNEL_CALL, context.getString(R.string.channel_call), NotificationManager.IMPORTANCE_LOW).apply { description = context.getString(R.string.channel_call_desc); setShowBadge(false) },
            ),
        )
    }
    companion object {
        const val CHANNEL_INPUT = "needs_input"
        const val CHANNEL_DONE = "done"
        const val CHANNEL_CONNECTION = "connection"
        const val CHANNEL_CALL = "call"
        const val ACCENT = 0xFFEE6018.toInt()
        fun notificationId(key: String) = 1000 + (key.hashCode() and 0x3fffffff)
    }
}
