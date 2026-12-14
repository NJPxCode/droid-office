package ai.factory.droidoffice.core
data class ScreenState(val cols: Int, val rows: Int, val lines: List<List<Run>>, val cursorX: Int, val cursorY: Int, val version: Long) {
    fun text(): String = lines.joinToString("\n") { row -> KittyKeys.stripPlaceholders(row.joinToString("") { it.text }).trimEnd() }.trimEnd()
    fun lastLine(): String? = lines.asReversed().firstNotNullOfOrNull { row -> KittyKeys.stripPlaceholders(row.joinToString("") { it.text }).trim().takeIf { it.isNotEmpty() }
    }
    companion object {
        fun apply(prev: ScreenState?, frame: ServerMsg.Screen): ScreenState {
            val cols = frame.cols.coerceIn(1, 1000); val rows = frame.rows.coerceIn(1, 500)
            val fresh = prev == null || frame.full || prev.rows != rows || prev.cols != cols
            val base: MutableList<List<Run>> = if (fresh) MutableList(rows) { emptyList() } else prev.lines.toMutableList()
            for ((y, runs) in frame.lines) if (y in 0 until rows) base[y] = runs
            return ScreenState(cols, rows, base, frame.cursor.first, frame.cursor.second, (prev?.version ?: 0) + 1)
        }
    }
}
object TermPalette { const val BACKGROUND = 0xFF000000.toInt() }
