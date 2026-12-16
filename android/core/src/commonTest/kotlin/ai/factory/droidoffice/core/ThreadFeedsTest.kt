package ai.factory.droidoffice.core
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotSame
import kotlin.test.assertSame
import kotlin.test.assertTrue
class ThreadFeedsTest {
    private val entries = listOf(ThreadEntry("a", 1, ThreadRole.Assistant, ThreadKind.Text, text = "a"))
    @Test fun reopeningAThreadKeepsItsLoadedPageAndAsksOnlyForChanges() {
        val feeds = ThreadFeeds()
        val first = feeds.obtain("office/floor/w1", "w1")
        first.receive(ServerMsg.ThreadSnapshot("w1", first.latest(0, "s1")!!, null, "s1", entries, false, null, null, rev = "r1"))
        first.disconnected()
        val again = feeds.obtain("office/floor/w1", "w1")
        assertSame(first, again)
        assertEquals(ThreadPhase.Ready, again.state.phase)
        assertEquals(listOf("a"), again.state.entries.map { it.id })
        assertEquals("r1", again.latestHave("s1"))
        assertTrue(again.receive(ServerMsg.ThreadSnapshot("w1", again.latest(1, "s1")!!, null, "s1", emptyList(), false, null, null, rev = "r1", unchanged = true)))
        assertEquals(listOf("a"), again.state.entries.map { it.id })
    }
    @Test fun onlyTheMostRecentlyOpenedThreadsAreKept() {
        val feeds = ThreadFeeds(limit = 2)
        val one = feeds.obtain("o/f/w1", "w1")
        val two = feeds.obtain("o/f/w2", "w2")
        assertSame(one, feeds.obtain("o/f/w1", "w1"))
        feeds.obtain("o/f/w3", "w3")
        assertSame(one, feeds.obtain("o/f/w1", "w1"), "w1 was opened more recently than w2")
        assertNotSame(two, feeds.obtain("o/f/w2", "w2"), "w2 was let go when w3 opened")
    }
}
