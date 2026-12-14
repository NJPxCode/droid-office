package ai.factory.droidoffice.ui.worker
import ai.factory.droidoffice.core.*
import ai.factory.droidoffice.ui.components.tagged
import ai.factory.droidoffice.ui.theme.*
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
internal class TerminalNavigation {
    var finding by mutableStateOf(false)
    var query by mutableStateOf("")
    var prompts by mutableStateOf(false)
    var matches by mutableStateOf(PageMsg.Matches(-1, 0, false, false, 0))
        private set
    var page by mutableStateOf<TerminalPage?>(null)
        private set
    fun open() { finding = true; find("") }
    fun find(text: String) { query = text.take(1024); invalidateMatches(); page?.send(TermPage.search(query, matches.request)) }
    fun invalidateMatches() { matches = PageMsg.Matches(-1, 0, finding && query.isNotEmpty(), false, matches.request + 1) }
    fun accept(result: PageMsg.Matches) { if (finding && query.isNotEmpty() && result.request == matches.request) matches = result }
    fun setRenderer(next: TerminalPage?) {
        if (page === next) return
        page = next
        prompts = false
        invalidateMatches()
    }
    fun detach(current: TerminalPage) { if (page === current) setRenderer(null) }
    fun close() { page?.send(TermPage.closeSearch()); closed() }
    fun onDrawn() { if (finding && query.isNotEmpty()) find(query) }
    fun closed(request: Int = matches.request) {
        if (request != matches.request) return
        finding = false
        query = ""
        invalidateMatches()
    }
}
@Composable internal fun TerminalNavActions(nav: TerminalNavigation) {
    val button = if (compactWorkerWindow) Modifier.size(width = 36.dp, height = PhoneStripHeight) else Modifier
    Row {
        IconButton(onClick = { if (nav.finding) nav.close() else nav.open() }, enabled = nav.page != null, modifier = button.tagged(Tags.Worker.TERM_FIND)) { Icon(OfficeIcons.Search, "Find in terminal", Modifier.size(18.dp), tint = if (nav.finding) Palette.Accent else Palette.TextSecondary) }
        if (nav.prompts) {
            IconButton(onClick = { nav.page?.send(TermPage.navigate(true, false)) }, modifier = button.tagged(Tags.Worker.TERM_PROMPT_PREV)) { Icon(OfficeIcons.ArrowUp, "Previous prompt", Modifier.size(18.dp)) }
            IconButton(onClick = { nav.page?.send(TermPage.navigate(true, true)) }, modifier = button.tagged(Tags.Worker.TERM_PROMPT_NEXT)) { Icon(OfficeIcons.ArrowDown, "Next prompt", Modifier.size(18.dp)) }
        }
    }
}
@Composable internal fun TerminalFindBar(nav: TerminalNavigation) {
    WorkerBackHandler(nav::close)
    val matches = nav.matches
    ThreadSearchBar(
        query = nav.query, active = matches.active, count = matches.count, onQuery = nav::find,
        onStep = { nav.page?.send(TermPage.navigate(false, it > 0)) }, onClose = nav::close, terminal = true,
        status = when {
            nav.query.isEmpty() -> ""
            matches.searching && matches.count == 0 -> "Searching…"
            matches.limited -> "${matches.active + 1} of ${matches.count}+"
            else -> null
        },
    )
}
