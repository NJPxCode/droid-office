package ai.factory.droidoffice.core
object WorkspaceMention {
    data class Query(val start: Int, val end: Int, val query: String)
    enum class Kind { File, Dir }
    data class Item(val path: String, val kind: Kind)
    data class Applied(val value: String, val cursor: Int)
    const val DEFAULT_LIMIT = 12
    fun find(value: String, cursor: Int): Query? {
        if (value.isEmpty()) return null
        val pos = cursor.coerceIn(0, value.length)
        var start = pos; while (start > 0 && !value[start - 1].isWhitespace()) start--
        if (start >= pos || value[start] != '@') return null
        var end = pos; while (end < value.length && !value[end].isWhitespace()) end++
        val query = value.substring(start + 1, pos)
        return if ('@' in query) null else Query(start, end, query)
    }
    private fun score(clean: String, query: String): Int? {
        val lower = clean.lowercase()
        val base = lower.substring(lower.lastIndexOf('/') + 1)
        when {
            lower == query -> return 0
            base == query -> return 10
            base.startsWith(query) -> return 20 + (base.length - query.length)
            lower.startsWith(query) -> return 40 + (lower.length - query.length)
        }
        base.indexOf(query).takeIf { it >= 0 }?.let { return 80 + it }
        lower.indexOf(query).takeIf { it >= 0 }?.let { return 120 + it }
        var qi = 0; var penalty = 200; var prevMatch = -2; var i = 0
        while (i < lower.length && qi < query.length) {
            if (lower[i] == query[qi]) {
                penalty += when { i == prevMatch + 1 -> 1; i == 0 || lower[i - 1] in "/-_ ." -> 3; else -> 8 }
                prevMatch = i; qi++
            }
            i++
        }
        return if (qi == query.length) penalty else null
    }
    private fun depth(path: String) = path.count { it == '/' }
    private fun clean(item: Item) = if (item.kind == Kind.Dir) item.path.dropLast(1) else item.path
    private fun normalize(raw: String) = raw.trim().replace('\\', '/').removePrefix("./")
    fun rank(files: List<String>, dirs: List<String>, query: String, limit: Int = DEFAULT_LIMIT): List<Item> {
        val max = limit.coerceAtLeast(1)
        val seenDirs = HashSet<String>(); val seenFiles = HashSet<String>()
        val candidates = ArrayList<Item>()
        for (raw in dirs) {
            val t = normalize(raw).ifEmpty { continue }
            val withSlash = if (t.endsWith('/')) t else "$t/"
            if (seenDirs.add(withSlash)) candidates += Item(withSlash, Kind.Dir)
        }
        for (raw in files) {
            val t = normalize(raw).trimEnd('/').ifEmpty { continue }
            if (seenFiles.add(t)) candidates += Item(t, Kind.File)
        }
        if (candidates.isEmpty()) return emptyList()
        val rawQuery = query.trim().trimStart('@').replace('\\', '/').removePrefix("./")
        if (rawQuery.isEmpty()) {
            return candidates.sortedWith { a, b -> val ca = clean(a); val cb = clean(b); val da = depth(ca); val db = depth(cb)
                when { da != db -> da - db; a.kind != b.kind -> if (a.kind == Kind.Dir) -1 else 1; else -> collate(ca, cb) }
            }.take(max)
        }
        if (rawQuery.endsWith('/')) {
            val prefix = rawQuery.lowercase()
            return candidates.mapNotNull { item -> val lower = item.path.lowercase()
                if (!lower.startsWith(prefix) || lower.length <= prefix.length) return@mapNotNull null
                val rest = item.path.substring(prefix.length, item.path.length - if (item.kind == Kind.Dir) 1 else 0)
                if (rest.isEmpty()) null else Triple(item, depth(rest), rest)
            }.sortedWith { a, b -> when { a.second != b.second -> a.second - b.second; a.first.kind != b.first.kind -> if (a.first.kind == Kind.Dir) -1 else 1; else -> collate(a.third, b.third) }
            }.take(max).map { it.first }
        }
        val norm = rawQuery.trimEnd('/').lowercase()
        return candidates.mapNotNull { item -> val c = clean(item); score(c, norm)?.let { Triple(item, it, c) } }
            .sortedWith { a, b ->
                when { a.second != b.second -> a.second - b.second; a.third.length != b.third.length -> a.third.length - b.third.length; a.first.kind != b.first.kind -> if (a.first.kind == Kind.File) -1 else 1; else -> collate(a.third, b.third) }
            }.take(max).map { it.first }
    }
    fun apply(value: String, start: Int, end: Int, picked: String): Applied {
        val s = start.coerceIn(0, value.length); val e = end.coerceIn(s, value.length)
        val clean = picked.trim().trimStart('@')
        val prefix = if (s < value.length && value[s] == '@') "@" else if (s > 0 && value[s - 1] == '@') "" else "@"
        if (clean.endsWith('/')) { val ins = "$prefix$clean"; return Applied(value.substring(0, s) + ins + value.substring(e), s + ins.length) }
        val ins = if (e < value.length && value[e] == ' ') "$prefix$clean" else "$prefix$clean "
        return Applied(value.substring(0, s) + ins + value.substring(e), s + prefix.length + clean.length + 1)
    }
}
