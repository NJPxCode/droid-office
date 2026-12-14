package ai.factory.droidoffice.ui.theme.artwork
import ai.factory.droidoffice.core.*
import ai.factory.droidoffice.ui.theme.*
import androidx.compose.animation.core.*
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.draw.*
import androidx.compose.ui.geometry.*
import androidx.compose.ui.graphics.*
import androidx.compose.ui.graphics.drawscope.*
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.unit.dp
import kotlin.math.floor
internal fun edgeWidth(width: Float, height: Float) = floor(minOf(width / 8f, height * .26f))
internal fun bloom(color: Color) = Brush.radialGradient(0f to color, .27f to color.copy(alpha = .52f), .6f to color.copy(alpha = .13f), 1f to color.copy(alpha = 0f), center = Offset.Zero, radius = 1f)
internal fun DrawScope.glow(brush: Brush, at: Offset, radius: Float, alpha: Float, height: Float = radius) = withTransform({ translate(at.x, at.y); scale(radius, height, Offset.Zero) }) { drawCircle(brush, 1f, Offset.Zero, alpha, blendMode = BlendMode.Screen) }
internal fun artworkAnimates(systemScale: Float, composeScale: Float) = systemScale > 0f && composeScale > 0f
@Composable fun isArtworkMotionLive(): Boolean = artworkMotionEnabled() && Palette.look.motion == BackdropMotion.Live
@Composable fun ArtworkBackdrop(theme: Artwork) = ArtworkLayer {
    val look = Palette.look; val full = Modifier.fillMaxSize(); val window = LocalWindowInfo.current.containerDpSize
    val portrait = theme.phoneArt(window.height > window.width, minOf(window.width, window.height).value.toInt())
    val chrome = Glass.chrome(theme.glass, look.glass); val picture = look.wallpaper == WallpaperSource.Artwork
    val image = portrait?.image ?: theme.image; val gray = artworkGray(image)
    val readable = if (gray == null) 0f else Glass.pictureShade(theme.glass, look.glass, theme.tint.toArgb(), theme.text.toArgb(), theme.muted.toArgb(), gray)
    val shade = if (picture) maxOf(theme.shade, look.dim.alpha, readable) else theme.shade
    Box(full.background(theme.bg)) {
        if (picture) Image(officePainter(image), null, if (look.blur.radiusDp > 0) full.blur(look.blur.radiusDp.dp, BlurredEdgeTreatment.Rectangle) else full, BiasAbsoluteAlignment((portrait?.focalX ?: theme.x) * 2 - 1, (portrait?.focalY ?: theme.y) * 2 - 1), ContentScale.Crop)
        val time = if (chrome < 1f && isArtworkMotionLive()) key(theme.id) { rememberInfiniteTransition("artwork").animateFloat(0f, 600f, infiniteRepeatable(tween(600_000, easing = LinearEasing)), "seconds") } else null
        Box(full.drawWithCache {
            val center = Offset(size.width * .5f, size.height * .4f); val radius = size.width * 1.2f
            val veil = Brush.radialGradient(0f to Color.Transparent, theme.veilStart to Color.Transparent, 1f to theme.veil, center = center, radius = radius)
            val unit = edgeWidth(size.width, size.height) / 100f; val height = if (unit > 0f) size.height / unit else 0f
            val bounds = Rect(0f, 0f, 100f, height); val edges = arrayOf(ArtEdge(height, false, picture), ArtEdge(height, true, picture))
            val leftLayer = Paint().apply { alpha = .72f }; val rightLayer = Paint()
            val fade = Brush.horizontalGradient(0f to Color.White, .56f to Color.White, .78f to Color.White.copy(alpha = .5f), 1f to Color.Transparent, endX = 100f)
            onDrawBehind {
                if (unit > 0f && chrome < 1f) {
                    val seconds = (time?.value ?: 0f) * theme.speed
                    for (edge in edges) withTransform({ if (edge.right) translate(size.width, 0f); scale(if (edge.right) -unit else unit, unit, Offset.Zero); clipRect(0f, 0f, 100f, height) }) { drawContext.canvas.withSaveLayer(bounds, if (edge.right) rightLayer else leftLayer) { theme.stage(this@withTransform, edge, seconds); drawRect(fade, size = Size(100f, height), blendMode = BlendMode.DstIn) } }
                }
                if (shade > 0f) drawRect(Color.Black, alpha = shade)
                if (radius > 0f && size.height > 0f) scale(1f, size.height * .9f / radius, center) { drawCircle(veil, radius, center) }
                drawRect(theme.tint, alpha = chrome)
            }
        })
    }
}
