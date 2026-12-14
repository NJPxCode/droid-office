package ai.factory.droidoffice.core
data class QuickKey(val label: String, val spoken: String, val bytes: String) { val id: String get() = spoken.lowercase().replace(' ', '_') }
object QuickKeys {
    val all: List<QuickKey> = listOf(
        QuickKey("Esc", "Escape", Keys.ESC), QuickKey("^C", "Control C", Keys.CTRL_C),
        QuickKey("^D", "Control D", Keys.CTRL_D), QuickKey("^X", "Control X", Keys.CTRL_X),
        QuickKey("⌥↑", "Option Up", Keys.OPT_UP), QuickKey("⌥↓", "Option Down", Keys.OPT_DOWN),
        QuickKey("↓", "Down", Keys.DOWN), QuickKey("↑", "Up", Keys.UP),
        QuickKey("←", "Left", Keys.LEFT), QuickKey("→", "Right", Keys.RIGHT),
        QuickKey("⏎", "Enter", Keys.ENTER), QuickKey("Tab", "Tab", Keys.TAB),
        QuickKey("⇧Tab", "Shift Tab", Keys.SHIFT_TAB), QuickKey("⌫", "Backspace", Keys.BACKSPACE),
        QuickKey("/", "Slash", "/"),
    )
    private const val CLEAR_LINE = "\u0015"
    private fun command(line: String) = QuickKey(line, line, CLEAR_LINE + line + Keys.ENTER)
    val shell: List<QuickKey> = listOf(QuickKey("Tab", "Tab", Keys.TAB)) +
        listOf("git status", "git fetch", "git pull", "git add .", "git push", "git diff", "ls", "cd ..", "clear").map(::command)
    val defaultOrder: List<String> = all.map { it.id }
    private val byId = all.associateBy { it.id }
    fun arrange(saved: List<String>?): List<QuickKey> = normalize(saved).map { byId.getValue(it) }
    fun normalize(saved: List<String>?): List<String> {
        if (saved == null) return defaultOrder
        val order = saved.filter { it in byId }.distinct().toMutableList()
        defaultOrder.forEachIndexed { i, id -> if (id in order) return@forEachIndexed
            val after = defaultOrder.subList(0, i).lastOrNull { it in order }
            order.add(if (after == null) 0 else order.indexOf(after) + 1, id)
        }
        return order
    }
    fun move(order: List<String>, from: Int, to: Int): List<String> = if (from !in order.indices || to !in order.indices || from == to) order else order.toMutableList().apply { add(to, removeAt(from)) }
    fun toSaved(order: List<String>): List<String>? = normalize(order).takeIf { it != defaultOrder }
    fun encode(order: List<String>): String = order.joinToString(",")
    fun decode(saved: String?): List<String>? = saved?.split(',')?.map { it.trim() }?.filter { it.isNotEmpty() }
    fun bytes(key: QuickKey, flags: Int = 0): String = KittyKeys.encodeQuickKey(key.bytes, flags)
}
