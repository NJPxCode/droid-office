package ai.factory.droidoffice.core
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue
class TermPageTest {
    @Test
    fun inputRequiresAVisibleLiveTerminal() {
        for (live in listOf(false, true)) for (drawn in listOf(false, true)) for (unavailable in listOf(false, true)) { assertEquals(live && drawn && !unavailable, TermPage.acceptsInput(live, drawn, unavailable)) }
    }
    @Test
    fun readsWhatThePageSays() {
        assertEquals(PageMsg.Ready, TermPage.decode("""{"t":"ready"}"""))
        assertEquals(PageMsg.Drawn, TermPage.decode("""{"t":"drawn"}"""))
        assertEquals(PageMsg.Input("\u001b[<64;5;7M"), TermPage.decode("""{"t":"input","data":"\u001b[<64;5;7M"}"""))
        assertEquals(PageMsg.Fit(TermSize(45, 36), 400, 700), TermPage.decode("""{"t":"fit","cols":45,"rows":36,"width":400,"height":700}"""))
        assertEquals(PageMsg.Bottom(false), TermPage.decode("""{"t":"bottom","at":false}"""))
        assertEquals(PageMsg.Kitty(1), TermPage.decode("""{"t":"kitty","flags":1}"""))
        assertEquals(PageMsg.Kitty(31), TermPage.decode("""{"t":"kitty","flags":63}"""))
        assertEquals(PageMsg.Image(640, 360, "iVBORw0KGgo="), TermPage.decode("""{"t":"image","width":640,"height":360,"data":"iVBORw0KGgo="}"""))
    }
    @Test
    fun closingFindWaitsForTheMeasurementOfTheRestoredPane() {
        val find = PageMsg.Fit(TermSize(51, 11), 404, 240)
        val normal = PageMsg.Fit(TermSize(51, 30), 404, 598)
        assertEquals(find.size, find.forPane(708, 420, 1.75f))
        assertNull(find.forPane(708, 1047, 1.75f))
        assertEquals(normal.size, normal.forPane(708, 1047, 1.75f))
    }
    @Test
    fun ignoresWhatItDoesntUnderstand() {
        for (bad in listOf(
            "nope",
            "[]",
            """{"t":"later"}""",
            """{"t":"input","data":""}""",
            """{"t":"fit","cols":0,"rows":3}""",
            """{"t":"fit","cols":"x"}""",
            """{"t":"bottom"}""",
            """{"t":"matches","count":3,"active":3}""",
            """{"t":"matches","count":10001,"active":-1}""",
            """{"t":"prompts","available":"yes"}""",
            """{"t":"image","width":0,"height":10,"data":"abc"}""",
            """{"t":"image","width":10,"height":10,"data":""}""",
        )) { assertNull(TermPage.decode(bad), bad) }
    }
    @Test
    fun localNavigationNeverTypesIntoThePty() {
        assertEquals(PageMsg.Unavailable, TermPage.decode("""{"t":"unavailable"}"""))
        assertEquals(PageMsg.Matches(-1, 0, true, false, 2), TermPage.decode("""{"t":"matches","count":0,"active":-1,"searching":true,"request":2}"""))
        assertEquals(PageMsg.Matches(2, 10_000, false, true, 4), TermPage.decode("""{"t":"matches","count":10000,"active":2,"limited":true,"request":4}"""))
        assertNull(TermPage.decode("""{"t":"matches","count":12,"active":1}"""))
        assertEquals(PageMsg.SearchClosed(5), TermPage.decode("""{"t":"searchClosed","request":5}"""))
        assertEquals(PageMsg.Prompts(false), TermPage.decode("""{"t":"prompts","available":false}"""))
        assertEquals(Json.parseToJsonElement("""{"t":"search","query":"a\"b","request":8}"""), message(TermPage.search("a\"b", 8)))
        assertEquals(Json.parseToJsonElement("""{"t":"match","direction":1}"""), message(TermPage.navigate(false, true)))
        assertEquals(Json.parseToJsonElement("""{"t":"prompt","direction":-1}"""), message(TermPage.navigate(true, false)))
    }
    @Test
    fun zoomsAndClampsFullscreenPictures() {
        assertEquals(400f to 200f, PictureZoom.fittedSize(800, 400, 400f, 600f))
        val zoomed = PictureZoom.doubleTap(PictureTransform(), 300f, 300f, 800, 400, 400f, 600f)
        assertEquals(2.5f, zoomed.zoom, 0.001f)
        assertTrue(zoomed.panX < 0f && zoomed.panX >= -300f)
        assertEquals(0f, zoomed.panY, 0.001f)
        val reset = PictureZoom.doubleTap(zoomed, 200f, 300f, 800, 400, 400f, 600f)
        assertEquals(PictureTransform(), reset)
        val pinchedOut = PictureZoom.step(zoomed, 0.1f, 50f, 50f, 200f, 300f, 800, 400, 400f, 600f)
        assertEquals(PictureTransform(), pinchedOut)
    }
    @Test
    fun clipboardAuthorityIsOnlyCarriedByLiveWritableData() {
        val data = TermEvent.Data("\u001b]52;c;eA==\u0007")
        assertNull(message(TermPage.event(data))["writable"])
        assertNull(message(TermPage.event(data.copy(replayed = true), writable = true))["writable"])
        assertNull(message(TermPage.event(TermEvent.Snapshot(data.data, 80, 24), writable = true))["writable"])
        assertEquals("true", message(TermPage.event(data, writable = true))["writable"].toString())
        assertEquals(PageMsg.ClipboardWrite("x"), TermPage.decode("""{"t":"clipboardWrite","text":"x"}"""))
        assertNull(TermPage.decode("""{"t":"clipboardRead"}"""))
        assertNull(TermPage.decode("""{"t":"clipboardWrite","text":"${"é".repeat(32_769)}"}"""))
    }
    private fun message(script: String): JsonObject {
        val prefix = "window.office&&office.receive("
        assertTrue(script.startsWith(prefix) && script.endsWith(")"))
        return Json.parseToJsonElement(script.removePrefix(prefix).removeSuffix(")")).jsonObject
    }
    @Test
    fun glassPreservesThemeRgbAlongsidePaneAlpha() {
        val theme = message(TermPage.colors("#ffffff", "#ffaa22", "#12121200", "#444444"))["theme"]!!.jsonObject
        assertEquals("\"#12121200\"", theme["background"].toString())
        assertNull(message(TermPage.colors(null, null, null, null))["theme"])
    }
    @Test
    fun sendsThePageItsStreamAndView() {
        assertEquals(
            Json.parseToJsonElement("""{"t":"snapshot","data":"a\"b\u2028c","cols":120,"rows":40}"""),
            message(TermPage.event(TermEvent.Snapshot("a\"b\u2028c", 120, 40))),
        )
        assertEquals(Json.parseToJsonElement("""{"t":"data","data":"x"}"""), message(TermPage.event(TermEvent.Data("x"))))
        assertEquals(Json.parseToJsonElement("""{"t":"size","cols":45,"rows":30}"""), message(TermPage.event(TermEvent.Resize(TermSize(45, 30)))))
        assertEquals(Json.parseToJsonElement("""{"t":"view","view":"phone"}"""), message(TermPage.view(TermView.Phone)))
        assertEquals(Json.parseToJsonElement("""{"t":"config","fontScale":1.5,"view":"desktop"}"""), message(TermPage.config(1.5f, TermView.Desktop)))
        assertEquals(Json.parseToJsonElement("""{"t":"bottom"}"""), message(TermPage.scrollToBottom()))
    }
    @Test
    fun checkpointPreservesTheWirePayloadWithoutClipboardAuthority() {
        val continuation = Json.parseToJsonElement("""{"state":"csi","sequence":"\u001b[38","oversized":false,"stPending":false,"kittyLimit":0}""").jsonObject
        val checkpoint = TermEvent.Snapshot("R0hPU1RTTlA=", 80, 24, "ghostty-v1", """{"placements":[]}""", continuation)
        val sent = message(TermPage.event(checkpoint, writable = true))
        assertEquals(JsonPrimitive("ghostty-v1"), sent["format"])
        assertEquals(JsonPrimitive("R0hPU1RTTlA="), sent["data"])
        assertEquals(continuation, sent["continuation"])
        assertEquals(JsonPrimitive("""{"placements":[]}"""), sent["graphics"])
        assertNull(sent["writable"])
    }
}
