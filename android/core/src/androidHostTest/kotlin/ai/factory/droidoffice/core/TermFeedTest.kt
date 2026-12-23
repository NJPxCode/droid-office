package ai.factory.droidoffice.core
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
class TermFeedTest {
    private val snap = TermEvent.Snapshot("history", 120, 40)
    @Test
    fun onlyRawViewsRequireAStreamIncludingOnReconnect() {
        val thread = TermViews().update("detail", false)!!
        assertEquals("""{"t":"worker.attach","workerId":"w","stream":false}""", thread.attach("w"))
        val raw = thread.update("detail", true)!!.update("other", true)!!
        assertEquals(ClientMsg.attach("w"), raw.attach("w"))
        val mixed = raw.update("detail", false)!!
        assertEquals(ClientMsg.attach("w"), mixed.attach("w"))
        val back = mixed.update("other", null)!!
        assertEquals(thread.attach("w"), back.attach("w"))
        assertTrue(back.update("detail", false) === back)
        assertEquals(null, back.update("detail", null))
    }
    @Test
    fun readyCanWaitForTheCurrentRequestButNotAnEarlierPageOrConnection() {
        val feed = TermFeed()
        val events = mutableListOf<TermEvent>()
        val page: (TermEvent) -> Unit = { events += it }
        feed.requested(true)
        assertFalse(feed.listen(page))
        val first = requireNotNull(feed.pendingRequest(page))
        feed.requested(true)
        assertTrue(feed.waitingListener === page)
        assertTrue(first !== feed.pendingRequest(page))
        feed.unlisten(page)
        assertEquals(null, feed.waitingListener)
        assertEquals(null, feed.pendingRequest(page))
        assertFalse(feed.listen(page))
        feed.push(TermEvent.Data("old connection"))
        feed.push(snap)
        assertEquals(null, feed.pendingRequest(page))
        feed.requested(true)
        assertEquals(null, feed.waitingListener)
        feed.push(TermEvent.Data("live"))
        assertEquals(listOf(snap, TermEvent.Data("live")), events)
        feed.requested(false)
        assertEquals(null, feed.pendingRequest(page))
    }
    @Test
    fun whatArrivesBeforeThePageIsReadyIsReplayedInOrder() {
        val feed = TermFeed()
        feed.push(TermEvent.Data("before any snapshot"))
        feed.push(snap)
        feed.push(TermEvent.Data("a"))
        feed.push(TermEvent.Resize(TermSize(45, 30)))
        feed.push(TermEvent.Data("b"))
        val got = mutableListOf<TermEvent>()
        assertTrue(feed.listen { got += it })
        feed.push(TermEvent.Data("c"))
        assertEquals(listOf(snap, TermEvent.Data("a", replayed = true), TermEvent.Resize(TermSize(45, 30)), TermEvent.Data("b", replayed = true), TermEvent.Data("c")), got)
    }
    @Test
    fun aNewSnapshotReplacesWhatWasKept() {
        val feed = TermFeed()
        feed.push(snap)
        feed.push(TermEvent.Data("old"))
        val fresh = TermEvent.Snapshot("fresh", 80, 24)
        feed.push(fresh)
        val got = mutableListOf<TermEvent>()
        feed.listen { got += it }
        assertEquals(listOf<TermEvent>(fresh), got)
    }
    @Test
    fun aSecondPageNeedsAFreshSnapshot() {
        val feed = TermFeed()
        feed.push(snap)
        val first: (TermEvent) -> Unit = {}
        assertTrue(feed.listen(first))
        feed.unlisten(first)
        feed.push(TermEvent.Data("missed"))
        val got = mutableListOf<TermEvent>()
        assertFalse(feed.listen { got += it })
        assertTrue(got.isEmpty())
        feed.push(snap)
        assertEquals(listOf<TermEvent>(snap), got)
    }
    @Test
    fun tooMuchOutputForAPageThatIsNotReadyStartsOverFromASnapshot() {
        val feed = TermFeed(maxPendingChars = 10)
        feed.push(snap)
        feed.push(TermEvent.Data("12345"))
        feed.push(TermEvent.Data("123456"))
        assertFalse(feed.listen {})
    }
    @Test
    fun unlisteningSomeoneElseLeavesTheListenerAlone() {
        val feed = TermFeed()
        val got = mutableListOf<TermEvent>()
        feed.listen { got += it }
        feed.unlisten {}
        feed.push(TermEvent.Data("x"))
        assertEquals(listOf<TermEvent>(TermEvent.Data("x")), got)
    }
}
