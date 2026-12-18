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
            onDrawBehind {
                // The stage draws the whole window behind the dim, veil and glass tint, held at time zero while Still.
                if (chrome < 1f) theme.stage(this, (time?.value ?: 0f) * theme.speed)
                if (shade > 0f) drawRect(Color.Black, alpha = shade)
                if (radius > 0f && size.height > 0f) withTransform({ scale(1f, size.height * .9f / radius, center) }) { drawCircle(veil, radius, center) }
                drawRect(theme.tint, alpha = chrome)
            }
        })
    }
}
