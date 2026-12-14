package ai.factory.droidoffice.ui.theme
import ai.factory.droidoffice.core.*
import ai.factory.droidoffice.ui.theme.artwork.Artwork
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.graphics.*
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.*
import androidx.compose.ui.unit.*
object Palette {
    var artwork: Artwork? by mutableStateOf(null); internal set
    var look: AppearanceLook by mutableStateOf(AppearanceLook()); internal set
    val Pane get() = artwork?.let { it.tint.copy(alpha = Glass.paneOverChrome(it.glass, look.glass)) } ?: Surface
    val Screen get() = if (artwork == null) Bg else Color.Transparent
    val Bg get() = artwork?.bg ?: Color(0xFF020202)
    val Surface get() = artwork?.let { it.text.copy(alpha = .035f).compositeOver(it.bg) } ?: Color(0xFF0A0A0A)
    val SurfaceRaised get() = artwork?.let { it.text.copy(alpha = .06f).compositeOver(it.bg) } ?: Color(0xFF101010)
    val SurfaceHover get() = artwork?.let { it.text.copy(alpha = .085f).compositeOver(it.bg) } ?: Color(0xFF151515)
    val SurfaceHigh get() = artwork?.let { it.text.copy(alpha = .11f).compositeOver(it.bg) } ?: Color(0xFF1B1B1B)
    val Border get() = artwork?.let { it.line.copy(alpha = .09f) } ?: Color(0x17FFFFFF)
    val BorderStrong get() = artwork?.let { it.line.copy(alpha = .18f) } ?: Color(0x2EFFFFFF)
    val Text get() = artwork?.text ?: Color(0xFFEEEEEE)
    val TextSecondary get() = artwork?.muted ?: Color(0xFF8C8C8C)
    val TextTertiary get() = artwork?.let { it.text.copy(alpha = .5f) } ?: Color(0x52FFFFFF)
    val Accent get() = artwork?.accent ?: Color(0xFFEE6018)
    val AccentHover get() = artwork?.let { Color.White.copy(alpha = .14f).compositeOver(it.accent) } ?: Color(0xFFEF6F2E)
    val AccentPressed get() = artwork?.let { Color.Black.copy(alpha = .16f).compositeOver(it.accent) } ?: Color(0xFFD15010)
    val AccentMuted get() = artwork?.let { it.accent.copy(alpha = .16f) } ?: Color(0x24EE6018)
    val Success = Color(0xFF3CCF91); val Warning = Color(0xFFF2B84B); val Danger = Color(0xFFEF4444); val Info = Color(0xFF5AA9E6)
}
object ThreadPalette {
    private inline fun themed(fallback: Color, p: () -> Color) = if (Palette.artwork != null) p() else fallback
    val Bg = Color(0xFF000000); val Surface = Color(0xFF0C0B0A); val SurfaceRaised = Color(0xFF100E0D)
    val SurfaceHover = Color(0xFF151311); val SurfaceHigh = Color(0xFF1D1A18)
    val Border get() = themed(Color(0xFF1D1A18)) { Palette.Border }
    val BorderStrong get() = themed(Color(0xFF2E2926)) { Palette.BorderStrong }
    val Text get() = themed(Color(0xFFFDFCFB)) { Palette.Text }
    val TextSecondary get() = themed(Color(0xFFB5ADA7)) { Palette.TextSecondary }
    val TextTertiary get() = themed(Color(0xFF80756F)) { Palette.TextTertiary }
    val Accent get() = Palette.Accent; val AccentHover get() = Palette.AccentHover; val AccentMuted get() = Palette.AccentMuted
    val Success = Palette.Success; val Warning = Palette.Warning; val Danger = Palette.Danger; val Info = Palette.Info
    val UserSlab get() = themed(Color(0xFF282523)) { Palette.SurfaceHigh }
    val Code get() = themed(Color(0xFF151311)) { Palette.SurfaceRaised }
    val Link = Color(0xFF50ACF2)
    val InputBorder get() = themed(Color(0xFF463F3C)) { Palette.BorderStrong }
    val Add = Color(0xFF6FAE5D); val Del = Color(0xFFF0442E)
    val AddRow = Color(0xFF121B0F); val DelRow = Color(0xFF270B08); val AddGutter = Color(0xFF162312); val DelGutter = Color(0xFF340E09)
    val ToolLabel get() = themed(Color(0xFFB5ADA7)) { Palette.TextSecondary }
    val BorderEmphasis = Color(0xFF564E4A); val StopFill = Color(0xFF342F2D); val StopFillPressed = Color(0xFF403A37); val StopMark = Color(0xFFD8D4D2)
}
@Immutable data class OfficeType(val mono: FontFamily, val eyebrow: TextStyle, val monoBody: TextStyle)
val LocalOfficeType = staticCompositionLocalOf<OfficeType> { error("DroidOfficeTheme missing") }
private fun typography(): Typography {
    val b = TextStyle(fontFamily = Geist, color = Palette.Text)
    fun s(sz: Double, lh: Double, w: FontWeight = FontWeight.Normal, ls: Double = 0.0, c: Color = Palette.Text) = b.copy(fontSize = sz.sp, lineHeight = lh.sp, fontWeight = w, letterSpacing = if (ls == 0.0) TextUnit.Unspecified else ls.em, color = c)
    val sb = FontWeight.SemiBold; val md = FontWeight.Medium
    return Typography(
        displayLarge = s(52.0, 54.0, sb, -0.035), displayMedium = s(40.0, 44.0, sb, -0.03), displaySmall = s(32.0, 36.0, sb, -0.025),
        headlineLarge = s(28.0, 32.0, sb, -0.02), headlineMedium = s(24.0, 28.0, sb, -0.02), headlineSmall = s(20.0, 26.0, sb, -0.015),
        titleLarge = s(19.0, 24.0, sb, -0.01), titleMedium = s(16.0, 22.0, sb), titleSmall = s(14.0, 20.0, sb),
        bodyLarge = s(16.0, 24.0), bodyMedium = s(14.0, 20.0), bodySmall = s(12.5, 18.0, c = Palette.TextSecondary),
        labelLarge = s(14.0, 20.0, md), labelMedium = s(12.0, 16.0, md), labelSmall = s(11.0, 14.0, md),
    )
}
private val AppShapes = Shapes(RoundedCornerShape(4.dp), RoundedCornerShape(6.dp), RoundedCornerShape(10.dp), RoundedCornerShape(14.dp), RoundedCornerShape(22.dp))
private fun scheme() = darkColorScheme(
    primary = Palette.Accent, onPrimary = Palette.Bg, primaryContainer = Palette.artwork?.tint ?: Color(0xFF2A140A),
    onPrimaryContainer = Palette.artwork?.accent ?: Color(0xFFFFB896), secondary = Palette.artwork?.accent2 ?: Palette.Text,
    onSecondary = Palette.Bg, secondaryContainer = Palette.SurfaceHover, onSecondaryContainer = Palette.Text,
    tertiary = Palette.Success, onTertiary = Palette.Bg, background = Palette.Bg, onBackground = Palette.Text,
    surface = Palette.Bg, onSurface = Palette.Text, surfaceVariant = Palette.SurfaceRaised, onSurfaceVariant = Palette.TextSecondary,
    surfaceContainerLowest = Palette.Bg, surfaceContainerLow = Palette.Surface, surfaceContainer = Palette.SurfaceRaised,
    surfaceContainerHigh = Palette.SurfaceHover, surfaceContainerHighest = Palette.SurfaceHigh, surfaceBright = Palette.SurfaceHigh,
    surfaceDim = Palette.Bg, inverseSurface = Palette.Text, inverseOnSurface = Palette.Bg, outline = Color(0xFF2E2E2E),
    outlineVariant = Color(0xFF181818), error = Palette.Danger, onError = Palette.Bg, errorContainer = Color(0xFF2A0D0D),
    onErrorContainer = Color(0xFFFFB4B4), scrim = Color(0xCC000000),
)
@Composable fun DroidOfficeTheme(content: @Composable () -> Unit) {
    val theme = Palette.artwork
    val type = remember(theme) {
        OfficeType(mono = GeistMono, eyebrow = TextStyle(fontFamily = GeistMono, fontSize = 10.5.sp, lineHeight = 14.sp, fontWeight = FontWeight.Medium, letterSpacing = 0.08.em, color = Palette.TextSecondary), monoBody = TextStyle(fontFamily = GeistMono, fontSize = 13.sp, lineHeight = 19.sp, color = Palette.Text))
    }
    MaterialTheme(colorScheme = remember(theme) { scheme() }, typography = remember(theme) { typography() }, shapes = AppShapes) { CompositionLocalProvider(LocalOfficeType provides type, LocalContentColor provides Palette.Text, content = content) }
}
