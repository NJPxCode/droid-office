package ai.factory.droidoffice.ui.components
import ai.factory.droidoffice.R
import ai.factory.droidoffice.core.*
import ai.factory.droidoffice.net.ModelCatalogue
import ai.factory.droidoffice.ui.theme.*
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.ui.*
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.*
import androidx.compose.ui.unit.dp
@Composable fun ModelLogo(id: String? = null, name: String? = null, provider: String? = null, modifier: Modifier = Modifier) = BrandLogo(ModelBrand.of(id, name, provider), modifier)
@Composable fun WorkerModelLogo(worker: WorkerInfo, catalogue: ModelCatalogue?, modifier: Modifier = Modifier, behind: Color = Palette.Surface) {
    if (worker.isShell) return
    val id = Workers.modelId(worker) ?: return
    val model = catalogue?.models?.firstOrNull { it.id == id }
    if (!ModelBrand.viaDroidProxy(id, model?.displayName)) return ModelLogo(id, model?.displayName, model?.provider, modifier)
    Box(modifier) {
        ModelLogo(id, model?.displayName, model?.provider, Modifier.matchParentSize())
        Box(Modifier.align(Alignment.BottomEnd).offset(4.dp, 4.dp).size(10.dp).clip(CircleShape).background(behind), contentAlignment = Alignment.Center) { Icon(officePainter(R.drawable.ic_glyph), null, Modifier.size(8.dp), tint = Palette.Text) }
    }
}
@Composable fun BrandLogo(brand: String?, modifier: Modifier = Modifier, monoTint: Color = Palette.Text) {
    val image = brand?.let { modelMark(it) }
    if (image == null) Icon(OfficeIcons.Sparkle, null, modifier, tint = Palette.TextTertiary)
    else Image(image, null, modifier, colorFilter = if (brand in ModelBrand.monochrome) ColorFilter.tint(monoTint) else null)
}
