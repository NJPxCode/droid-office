package ai.factory.droidoffice.ui.offices
import ai.factory.droidoffice.R
import ai.factory.droidoffice.core.*
import ai.factory.droidoffice.ui.LocalGraph
import ai.factory.droidoffice.ui.components.*
import ai.factory.droidoffice.ui.home.rememberNow
import ai.factory.droidoffice.ui.theme.*
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.*
import androidx.compose.ui.draw.*
import androidx.compose.ui.geometry.*
import androidx.compose.ui.graphics.*
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
@OptIn(ExperimentalMaterial3Api::class) @Composable
fun SubscriptionsSheet(onDismiss: () -> Unit) {
    val state by LocalGraph.current.connection.subscriptions.collectAsStateWithLifecycle()
    val now = rememberNow(30_000)
    var picked by rememberSaveable { mutableStateOf<String?>(null) }
    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true), containerColor = Palette.Surface) {
        Column(Modifier.fillMaxWidth().tagged(Tags.Subscriptions.SHEET).verticalScroll(rememberScrollState()).navigationBarsPadding().padding(20.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) { Text("Subscriptions", style = MaterialTheme.typography.headlineSmall, modifier = Modifier.weight(1f)); TextButton(onClick = onDismiss, modifier = Modifier.tagged(Tags.Subscriptions.CLOSE)) { Text("Done") } }
            FactorySubscriptions(now)
            val s = state
            if (s == null) { Text("No subscription status yet. Connect to the office; older offices may need an update.", style = MaterialTheme.typography.bodyMedium, modifier = Modifier.tagged(Tags.Subscriptions.STATUS)) } else {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    val dot = when (s.proxy.phase) {
                        "running" -> Palette.Success
                        "unsupported", "missing" -> Palette.TextTertiary
                        else -> Palette.Warning
                    }
                    Box(Modifier.size(6.dp).background(dot, CircleShape))
                    Text(Subscriptions.proxyLine(s), style = MaterialTheme.typography.bodyMedium, color = Palette.TextSecondary, modifier = Modifier.tagged(Tags.Subscriptions.STATUS))
                }
                s.proxy.error?.let { Text(it, color = Palette.Warning, style = MaterialTheme.typography.bodySmall) }
                val groups = Subscriptions.groups(s.providers)
                if (groups.active.isEmpty() && s.proxy.phase != "unsupported") Text("No plans in use. Connect one on the office's Mac.", style = MaterialTheme.typography.bodyMedium, color = Palette.TextSecondary)
                FlowRow(horizontalArrangement = Arrangement.spacedBy(28.dp), verticalArrangement = Arrangement.spacedBy(20.dp)) {
                    groups.active.forEach { provider -> Column(Modifier.tagged(Tags.Subscriptions.provider(provider.key)), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                            Eyebrow(Subscriptions.provider(provider.key))
                            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) { provider.accounts.forEach { account -> val key = "${provider.key}/${account.id}"; QuotaRing(provider, account, picked == key) { picked = if (picked == key) null else key } } }
                        }
                    }
                }
                groups.active.firstNotNullOfOrNull { p -> p.accounts.firstOrNull { "${p.key}/${it.id}" == picked }?.let { p to it } }?.let { (provider, account) -> Column(Modifier.fillMaxWidth().panel().padding(14.dp).tagged(Tags.Subscriptions.DETAIL), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text("${Subscriptions.provider(provider.key)} · ${account.label}", style = MaterialTheme.typography.titleSmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Subscriptions.state(account)?.let { Text(it, color = Palette.Warning, style = MaterialTheme.typography.bodySmall) }
                        account.windows.forEach { window -> Column { Text(window.line, style = MaterialTheme.typography.bodyMedium); window.reset(now)?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = Palette.TextSecondary) } } }
                        Subscriptions.missing(account)?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = Palette.TextSecondary) }
                    }
                }
                ProviderLine("Off", groups.off, Tags.Subscriptions.OFF)
                ProviderLine("Not connected", groups.unconnected, Tags.Subscriptions.UNCONNECTED)
                if (s.proxy.phase != "unsupported") Text("Manage accounts in Settings → Connections on the office's Mac", style = MaterialTheme.typography.bodySmall, color = Palette.TextTertiary)
            }
            Spacer(Modifier.height(8.dp))
        }
    }
}
@Composable internal fun QuotaRing(provider: SubscriptionProvider, account: SubscriptionAccount, picked: Boolean, onClick: () -> Unit) {
    val muted = Subscriptions.state(account) != null || account.windows.isEmpty()
    val windows = account.windows.take(3)
    Column(
        Modifier.width(80.dp).tagged(Tags.Subscriptions.ring(provider.key, account.id)).selectable(picked, role = Role.Button, onClick = onClick).clearAndSetSemantics {
                contentDescription = Subscriptions.ringLabel(provider, account)
                selected = picked
                role = Role.Button
                onClick { onClick(); true }
            }.padding(vertical = 4.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Box(
            Modifier.size(56.dp).alpha(if (muted) 0.45f else 1f).drawBehind {
                val stroke = 4.dp.toPx()
                val step = 6.dp.toPx()
                val track = Color.White.copy(alpha = 0.08f)
                (if (windows.isEmpty()) listOf(null) else windows).forEachIndexed { i, w -> val inset = i * step + stroke / 2
                    val topLeft = Offset(inset, inset)
                    val arc = Size(size.width - inset * 2, size.height - inset * 2)
                    drawArc(if (w != null && w.left == 0) Palette.Danger.copy(alpha = 0.3f) else track, 0f, 360f, false, topLeft, arc, style = Stroke(stroke))
                    if (w != null && w.left > 0) { val tone = if (w.left < 20) Palette.Warning else Palette.Success; drawArc(tone, -90f, 360f * w.left / 100f, false, topLeft, arc, style = Stroke(stroke, cap = StrokeCap.Round)) }
                }
                if (picked) drawCircle(Palette.BorderStrong, radius = size.minDimension / 2 + 3.dp.toPx(), style = Stroke(1.dp.toPx()))
            },
            contentAlignment = Alignment.Center,
        ) {
            if (provider.key == Subscriptions.FACTORY_KEY) Icon(officePainter(R.drawable.ic_glyph), null, Modifier.size(18.dp), tint = Palette.Accent)
            else BrandLogo(ModelBrand.provider(provider.key), Modifier.size(18.dp))
        }
        Text(account.label, style = MaterialTheme.typography.bodySmall, color = Palette.TextTertiary, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}
@Composable private fun ProviderLine(label: String, providers: List<SubscriptionProvider>, tag: String) {
    if (providers.isEmpty()) return
    FlowRow(Modifier.fillMaxWidth().tagged(tag), horizontalArrangement = Arrangement.spacedBy(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp), itemVerticalAlignment = Alignment.CenterVertically) {
        Eyebrow(label, color = Palette.TextTertiary)
        providers.forEach { p -> Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) { BrandLogo(ModelBrand.provider(p.key), Modifier.size(14.dp).alpha(0.5f), monoTint = Palette.TextTertiary); Text(Subscriptions.provider(p.key), style = MaterialTheme.typography.bodySmall, color = Palette.TextTertiary) }
        }
    }
}
