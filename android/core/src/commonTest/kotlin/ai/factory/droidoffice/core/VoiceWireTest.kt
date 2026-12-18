package ai.factory.droidoffice.core
import kotlin.test.*
class VoiceWireTest {
    @Test fun parsesWhatTheOfficeSaysAboutTheCall() {
        assertEquals(VoiceDown.Ready(resumed = true), VoiceDown.parse("""{"t":"ready","resumed":true}"""))
        assertEquals(
            VoiceDown.State(VoicePhase.Speaking, VoiceReading.Reply, "≈ $0.02", VoiceWork("Reviewing PR", listOf(VoiceWorker("Pixel", "Home")), more = 1, paused = true)),
            VoiceDown.parse("""{"t":"state","phase":"speaking","reading":"reply","cost":"≈ $0.02","work":{"label":"Reviewing PR","paused":true,"timed":false,"team":[{"name":"Pixel","floor":"Home"},{"floor":"no name"}],"more":1}}"""),
        )
        assertEquals(VoiceDown.State(VoicePhase.Listening), VoiceDown.parse("""{"t":"state","phase":"listening"}"""))
        assertEquals(VoiceDown.Heard("hi"), VoiceDown.parse("""{"t":"heard","text":"hi"}"""))
        assertEquals(VoiceDown.Said("hello"), VoiceDown.parse("""{"t":"said","text":"hello"}"""))
        assertEquals(VoiceDown.Turn, VoiceDown.parse("""{"t":"turn"}"""))
        assertEquals(VoiceDown.Interrupted, VoiceDown.parse("""{"t":"interrupted"}"""))
        assertEquals(VoiceDown.Working, VoiceDown.parse("""{"t":"working"}"""))
        assertEquals(VoiceDown.Note("Sent to the Orchestrator", VoiceTone.Sent), VoiceDown.parse("""{"t":"note","text":"Sent to the Orchestrator","tone":"sent"}"""))
        assertEquals(VoiceDown.Note("odd", VoiceTone.Info), VoiceDown.parse("""{"t":"note","text":"odd","tone":"loud"}"""))
        assertEquals(VoiceDown.Reply("Done.", update = true), VoiceDown.parse("""{"t":"reply","text":"Done.","update":true}"""))
        assertEquals(VoiceDown.Ended("Call ended · 1:02", failed = false), VoiceDown.parse("""{"t":"ended","text":"Call ended · 1:02","failed":false}"""))
    }
    @Test fun ignoresWhatItDoesNotKnow() {
        assertNull(VoiceDown.parse("""{"t":"hologram"}"""))
        assertNull(VoiceDown.parse("""{"t":"state","phase":"dancing"}"""))
        assertNull(VoiceDown.parse("""{"t":"heard"}"""))
        assertNull(VoiceDown.parse("not json"))
        assertNull(VoiceDown.parse("[1]"))
    }
    @Test fun writesWhatThePhoneSends() {
        assertEquals("""{"t":"type","text":"Say \"hi\""}""", VoiceWire.type("Say \"hi\""))
        assertEquals("""{"t":"hangup"}""", VoiceWire.HANGUP)
        assertEquals(1280, VoiceWire.MIC_FRAME_BYTES)
    }
}
