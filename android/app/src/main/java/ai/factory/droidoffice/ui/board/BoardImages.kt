package ai.factory.droidoffice.ui.board
import ai.factory.droidoffice.session.OfficeConnection
import androidx.collection.LruCache
import androidx.compose.runtime.*
import androidx.compose.ui.graphics.ImageBitmap
object BoardThumbs {
    private val cache = object : LruCache<String, ImageBitmap>(48 * 1024 * 1024) { override fun sizeOf(key: String, value: ImageBitmap) = value.width * value.height * 4 }
    fun key(floor: String, card: String, at: Long) = "$floor/$card@$at"
    fun get(key: String): ImageBitmap? = cache.get(key)
    fun put(key: String, image: ImageBitmap) { cache.put(key, image) }
}
@Composable fun rememberThumb(connection: OfficeConnection, floor: String, card: String, at: Long?): ImageBitmap? {
    val key = at?.let { BoardThumbs.key(floor, card, it) }
    val image by produceState(key?.let(BoardThumbs::get), key) {
        val version = at
        if (version == null) { value = null; return@produceState }
        val k = BoardThumbs.key(floor, card, version)
        BoardThumbs.get(k)?.let { value = it; return@produceState }
        val bytes = connection.boardImage(floor, card, thumb = true, tile = 0, version = version) ?: return@produceState
        decode(bytes, full = false)?.let { BoardThumbs.put(k, it); value = it }
    }
    return image
}
