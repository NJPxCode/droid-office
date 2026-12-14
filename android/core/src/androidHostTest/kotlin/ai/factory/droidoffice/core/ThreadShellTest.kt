package ai.factory.droidoffice.core
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test
class ThreadScrollTest {
}
class ThreadLiveTest {
    @Test
    fun liveUpdatesMustMatchTheWorkersCurrentSessionEvenWhenMissing() {
        val state = ThreadLiveState()
        val live = ThreadLive(rev = 5, at = 0, status = ThreadLive.Status.Pondering, working = "thinking")
        assertTrue(state.receive("s1", live, expectedSession = "s1"))
        assertFalse(state.receive(null, live.copy(rev = 6), expectedSession = "s1"))
        assertFalse(state.receive("old", live.copy(rev = 99), expectedSession = "s1"))
        assertFalse(state.receive("s1", live.copy(rev = 99), expectedSession = "s2"))
        assertEquals("s1", state.session)
        assertEquals(5L, state.live?.rev)
        assertTrue(state.receive("s2", live.copy(rev = 1), expectedSession = "s2"))
        assertFalse(state.receive("s1", live.copy(rev = 100), expectedSession = "s2"))
        assertFalse(state.receive("s2", live.copy(rev = 2), expectedSession = null))
        assertTrue(state.receive(null, live.copy(rev = 1), expectedSession = null))
        assertEquals(null, state.session)
    }
    @Test
    fun readsTheOfficesLiveTurn() {
        val json = """{"rev":4,"at":1000,"status":"pondering","working":"executing_tool","label":"Planning 8 actions","turnStartedAt":900,"phaseSince":950,
            "after":"e9","stream":{"kind":"thinking","text":"Hmm","since":960},
            "tools":[{"id":"tool:a","name":"Execute","startedAt":970,"phase":"running","output":"ok\n","more":3},{"phase":"running"}],
            "waiting":{"kind":"permission","toolId":"tool:a"},
            "settings":{"model":"claude-opus-5-5","modelName":"Opus 5.5","reasoningEffort":"high","interactionMode":"spec","autonomyLevel":"medium"}}"""
        val live = ThreadLive.of(OfficeJson.parseToJsonElement(json))!!
        assertEquals(4L, live.rev)
        assertEquals(ThreadLive.Status.Pondering, live.status)
        assertEquals("Planning 8 actions", live.label)
        assertEquals(ThreadLive.Stream("thinking", "Hmm", 960), live.stream)
        assertEquals(1, live.tools.size)
        assertEquals(3, live.tools.single().more)
        assertEquals(ThreadLive.Waiting("permission", "tool:a"), live.waiting)
        val s = live.settings!!
        assertEquals("spec", s.interactionMode)
        assertEquals("Opus 5.5", s.modelName)
    }
    @Test
    fun skipsWhatItCantReadAndKeepsTheNewestRev() {
        assertEquals(null, ThreadLive.of(OfficeJson.parseToJsonElement("""{"rev":1,"at":2,"status":"dancing"}""")))
        assertEquals(null, ThreadLive.of(OfficeJson.parseToJsonElement("""{"at":2,"status":"idle"}""")))
        val state = ThreadLiveState()
        val a = ThreadLive(rev = 5, at = 0, status = ThreadLive.Status.Pondering, working = "thinking")
        assertTrue(state.receive("s1", a))
        assertFalse(state.receive("s1", a.copy(rev = 5, status = ThreadLive.Status.Idle)))
        assertFalse(state.receive("s1", a.copy(rev = 4)))
        assertTrue(state.receive("s1", a.copy(rev = 6)))
        assertTrue(state.receive("s2", a.copy(rev = 1)))
        assertEquals("s2", state.session)
    }
    @Test
    fun entriesCarryTheirTimes() {
        val e = ThreadEntry.of(OfficeJson.parseToJsonElement("""{"id":"t1","seq":3,"role":"assistant","kind":"thinking","text":"x","at":1700000000000,"tookMs":4200,"child":"c1"}"""))!!
        assertEquals(1_700_000_000_000L, e.at)
        assertEquals(4200L, e.tookMs)
        assertEquals("c1", e.child)
        assertEquals(null, e.doneAt)
    }
}
