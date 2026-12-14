package ai.factory.droidoffice.core
import kotlinx.serialization.json.*
object RichPage {
    enum class Kind(val wire: String) { Mermaid("mermaid"), Math("math") }
    enum class MermaidMode { Pending, Drawing, Source }
    fun mermaidMode(block: Markdown.Block.Code, streaming: Boolean, showSource: Boolean, failed: Boolean): MermaidMode = when {
        streaming && (block.open || block.text.isBlank()) -> MermaidMode.Pending
        block.open || showSource || failed -> MermaidMode.Source
        else -> MermaidMode.Drawing
    }
    sealed interface Msg {
        data object Ready : Msg
        data class Drawn(val id: Int, val ok: Boolean, val height: Int, val svg: String?, val error: String?) : Msg
    }
    private val json = Json { ignoreUnknownKeys = true }
    fun decode(raw: String): Msg? {
        val obj = runCatching { json.parseToJsonElement(raw) as? JsonObject }.getOrNull() ?: return null
        return when ((obj["type"] as? JsonPrimitive)?.content) {
            "ready" -> Msg.Ready
            "done" -> {
                val id = (obj["id"] as? JsonPrimitive)?.intOrNull ?: return null
                val ok = (obj["ok"] as? JsonPrimitive)?.booleanOrNull == true
                val height = (obj["height"] as? JsonPrimitive)?.doubleOrNull?.takeIf { it.isFinite() && it >= 0 }?.let { kotlin.math.ceil(it).toInt() } ?: 0
                val markup = (obj["svg"] as? JsonPrimitive)?.takeIf { it.isString }?.content
                val svg = markup?.takeIf { ok && it.startsWith("<svg") }
                Msg.Drawn(id, ok && height > 0 && markup == svg, height, svg, (obj["error"] as? JsonPrimitive)?.takeIf { it.isString }?.content)
            }
            else -> null
        }
    }
    fun draw(id: Int, kind: Kind, source: String, svg: String?, zoom: Boolean): String = "globalThis.richDraw($id, ${JsonPrimitive(kind.wire)}, ${JsonPrimitive(source)}, ${JsonPrimitive(svg)}, $zoom);"
}
