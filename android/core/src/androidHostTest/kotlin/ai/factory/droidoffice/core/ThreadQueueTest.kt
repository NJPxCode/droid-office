package ai.factory.droidoffice.core
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Test
class ThreadQueueTest {
    @Test
    fun receiptsRestoreWithoutMatchingOneUserMessageTwice() {
        val queue = ThreadQueue()
        queue.sync("session", emptyList())
        queue.sent("same", false)
        queue.sent("same", false)
        val entry = ThreadEntry.of(OfficeJson.parseToJsonElement("""{"id":"u1","seq":1,"role":"user","kind":"text","text":"same"}"""))!!
        queue.sync("session", listOf(entry))
        val restored = ThreadQueue(queue.snapshot())
        restored.sync("session", listOf(entry))
        assertEquals(1, restored.pending.size)
        val next = ThreadEntry.of(OfficeJson.parseToJsonElement("""{"id":"u2","seq":2,"role":"user","kind":"text","text":"same"}"""))!!
        restored.sync("session", listOf(entry, next))
        assertEquals(0, restored.pending.size)
        restored.sent("local receipt", false)
        restored.clear()
        assertEquals(0, restored.pending.size)
        assertEquals(0, ThreadQueue("malformed").pending.size)
    }
    @Test
    fun sameLocalQueueCasesAsTheWeb() {
        val file = javaClass.classLoader!!.getResource("thread-queue-golden.json")!!
        val fixture = OfficeJson.parseToJsonElement(file.readText()).jsonObject
        for (case in fixture.getValue("cases").jsonArray.map { it.jsonObject }) {
            val queue = ThreadQueue()
            for (step in case.getValue("steps").jsonArray.map { it.jsonObject }) {
                queue.sync(step.getValue("session").jsonPrimitive.content, step.getValue("entries").jsonArray.map { ThreadEntry.of(it)!! })
                for (send in step["sends"]?.jsonArray.orEmpty().map { it.jsonObject }) { queue.sent(send.getValue("text").jsonPrimitive.content, send.getValue("hasImage").jsonPrimitive.boolean) }
                assertEquals(case.getValue("name").jsonPrimitive.content, step.getValue("expected").jsonArray.map { it.jsonPrimitive.content }, queue.pending.map { it.text })
            }
        }
    }
    @Test
    fun panelSeparatesSteeringAndQueuedAndAvoidsTheftAndOverflowDoubleCount() {
        val queue = ThreadQueue()
        queue.sync("session", emptyList())
        queue.sent("Steer line one\nline two", false, 0, 1_000L, DroidQueue.Group.Steering)
        queue.sent("Queued line one\nline two", false, 0, 1_100L, DroidQueue.Group.Queued)
        queue.sent("Queued second", false, 0, 1_200L, DroidQueue.Group.Queued)
        val restored = ThreadQueue(queue.snapshot())
        val snap = DroidQueue.PendingSnapshot(
            items = listOf(
                DroidQueue.Pending(DroidQueue.Group.Steering, DroidQueue.Row("Steer line one", cut = false, more = 1)),
                DroidQueue.Pending(DroidQueue.Group.Steering, DroidQueue.Row("Queued line one", cut = true, more = 0)),
                DroidQueue.Pending(DroidQueue.Group.Queued, DroidQueue.Row("Queued line one", cut = false, more = 1)),
                DroidQueue.Pending(DroidQueue.Group.Queued, DroidQueue.Row("Terminal only", cut = true, more = 0)),
            ),
            moreSteering = 0,
            moreQueued = 1,
            reviewActive = false,
        )
        val panel = restored.panel(snap, 2_000L)
        assertEquals(2, panel.steeringTotal)
        assertEquals(3, panel.queuedTotal)
        assertEquals(listOf("Steer line one\nline two", "Queued line one"), panel.steering.map { it.text })
        assertEquals(listOf(false, true), panel.steering.map { it.preview })
        assertEquals(listOf("Queued line one\nline two", "Terminal only"), panel.queued.map { it.text })
        assertEquals(listOf(false, true), panel.queued.map { it.preview })
        restored.removeKey("droid:3:Terminal only")
        restored.promoteKey("droid:3:Terminal only", 2_050L)
        assertEquals(3, restored.pending.size)
        restored.promoteKey(panel.queued[0].key, 2_100L)
        val promoted = restored.panel(null, 2_100L)
        assertEquals(listOf("Steer line one\nline two", "Queued line one\nline two"), promoted.steering.map { it.text })
        assertEquals(listOf("Queued second"), promoted.queued.map { it.text })
        restored.removeKey(panel.steering[0].key)
        val removed = restored.panel(null, 2_200L)
        assertEquals(listOf("Queued line one\nline two"), removed.steering.map { it.text })
        assertEquals(listOf("Queued second"), removed.queued.map { it.text })
    }
}
