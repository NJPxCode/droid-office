package ai.factory.droidoffice.ui.theme.artwork
import ai.factory.droidoffice.R
import androidx.compose.ui.geometry.*
import androidx.compose.ui.graphics.*
import androidx.compose.ui.graphics.drawscope.*
import kotlin.math.*
import kotlin.random.Random
private fun c(v: Long) = Color(v)
private fun cs(vararg v: Long) = v.map(::Color)
private fun seeds(seed: Int, n: Int) = Random(seed).let { r -> List(n) { FloatArray(4) { r.nextFloat() } } }
private fun lcp(s: Long, co: Long, m: Long, h: Long, x: Long, a2: Long, inc: Long, st: Long, sth: Long, rim: List<Color>, bl: List<Color>) =
    LuminousComposerPalette(c(s), c(co), c(m), c(h), c(x), c(a2), c(inc), c(st), c(sth), rim, bl)
val CarbonsCopy = Artwork(
    "carbons-copy", "Carbon’s Copy", "Woven carbon, a forge-orange edge and sparks in the dark.",
    R.drawable.art_carbons_copy, R.drawable.preview_carbons_copy, .30f, .50f,
    c(0xFF07070A), c(0xFF0A0A0E), c(0xFFF2F0ED), c(0xFFAAA6A1), c(0xFFFF6A1F), c(0xFF7484FF), Color.White, .74f,
    TerminalInk("#f2f0ed", "#ff6a1f", "#050507", "#3a2418"), .8f, carbon(),
    lcp(0xFF050508, 0xFFFF6A1F, 0xFFFF8F61, 0xFFFF9CB2, 0xFFE678FF, 0xFF7484FF, 0xFFFFF1E2, 0xFFFC423F, 0xFFFF63A1,
        cs(0x8FB83A0C, 0xDBFF6A1F, 0xD1FF8F61, 0xD6FF9CB2, 0xC7E678FF, 0xC27484FF, 0x57FF6A1F),
        cs(0x85B83A0C, 0xFFFF6A1F, 0xFFFF9CB2, 0xFFE678FF, 0xFF7484FF, 0x52FF6A1F)),
    portrait = PortraitArt(R.drawable.art_carbons_copy_portrait, .5f, .5f),
)
internal val NightlyOrbit = Artwork(
    "nightly-orbit", "Nightly Orbit", "A violet dawn breaking over a sleeping planet.",
    R.drawable.art_nightly_orbit, R.drawable.preview_nightly_orbit, .5f, .8f,
    c(0xFF07051A), c(0xFF0B0820), c(0xFFF1EEFF), c(0xFFAEA6CF), c(0xFFA97BFF), c(0xFFFF7A45), c(0xFFD9CCFF), .72f,
    TerminalInk("#f1eeff", "#a97bff", "#05031a", "#33245c"), .6f, starfield(),
    lcp(0xFF050312, 0xFFA97BFF, 0xFF8D9EFF, 0xFFA3C4FF, 0xFFFF88B8, 0xFFFF7A45, 0xFFFFE9DC, 0xFFFF5268, 0xFFFF79B0,
        cs(0x8A5C3EB8, 0xD6A97BFF, 0xCC8D9EFF, 0xD6A3C4FF, 0xDBFF88B8, 0xD1FF7A45, 0x5CFFB48B),
        cs(0x855C3EB8, 0xFFA97BFF, 0xFF8D9EFF, 0xFFA3C4FF, 0xFFFF88B8, 0xFFFF7A45, 0x57FFB48B)),
    portrait = PortraitArt(R.drawable.art_nightly_orbit_portrait, .72f, .77f),
)
internal val NeoTokyo = Artwork(
    "neo-tokyo", "Neo Tokyo", "Neon from the skyline ripples across the river.",
    R.drawable.art_neo_tokyo, R.drawable.preview_neo_tokyo, .60f, .50f,
    c(0xFF06060D), c(0xFF090914), c(0xFFF4F1FF), c(0xFFAAA5C2), c(0xFFFF3F8E), c(0xFF2FE0FF), c(0xFFE2DCFF), .72f,
    TerminalInk("#f4f1ff", "#ff3f8e", "#05050c", "#4a1a33"), .7f, canal(),
    lcp(0xFF05050C, 0xFFFF599D, 0xFFFA66D2, 0xFFEC9BFF, 0xFF9290FF, 0xFF2FE0FF, 0xFFF4E8FF, 0xFFFF4252, 0xFFFF6EA8,
        cs(0x8FD62676, 0xDBFF599D, 0xD1FA66D2, 0xCCEC9BFF, 0xD69290FF, 0xDB2FE0FF, 0x6674E8FF),
        cs(0x85D62676, 0xFFFF599D, 0xFFFA66D2, 0xFF9290FF, 0xFF2FE0FF, 0x5C2FE0FF)),
    portrait = PortraitArt(R.drawable.art_neo_tokyo_portrait, .73f, .34f),
)
internal val KyotoFirefly = Artwork(
    "kyoto-firefly", "Kyoto Firefly", "A mossy temple garden lit by drifting fireflies.",
    R.drawable.art_kyoto_firefly, R.drawable.preview_kyoto_firefly, .5f, .5f,
    c(0xFF04100C), c(0xFF061510), c(0xFFEEF6EF), c(0xFFA1B8AA), c(0xFFF3C45A), c(0xFF4FD1A1), c(0xFFD7F0E0), .72f,
    TerminalInk("#eef6ef", "#f3c45a", "#030d09", "#2c3a1e"), .7f, lanterns(),
    lcp(0xFF030C08, 0xFFF3C45A, 0xFFFFA963, 0xFFFF9E84, 0xFFB8FB7A, 0xFF4FD1A1, 0xFFFFF2CF, 0xFFFC5A54, 0xFFFF7A98,
        cs(0x8FC47248, 0xB8FF9E84, 0xCCFFA963, 0xDBF3C45A, 0xD6B8FB7A, 0xC24FD1A1, 0x61268A6C),
        cs(0x80C47248, 0xFFFF9E84, 0xFFFFA963, 0xFFF3C45A, 0xFFB8FB7A, 0xFF4FD1A1, 0x57268A6C)),
    portrait = PortraitArt(R.drawable.art_kyoto_firefly_portrait, .35f, .28f),
)
internal val OrbitalFoundry = Artwork(
    "orbital-foundry", "Orbital Foundry", "A ring forge burning against the black of space.",
    R.drawable.art_orbital_foundry, R.drawable.preview_orbital_foundry, .50f, .45f,
    c(0xFF0A0505), c(0xFF100707), c(0xFFFBEFEA), c(0xFFC0A59C), c(0xFFFF5A36), c(0xFFFFB347), c(0xFFFFD9CC), .74f,
    TerminalInk("#fbefea", "#ff5a36", "#080303", "#4a1d14"), 1.1f, foundry(),
    lcp(0xFF070609, 0xFFFF803B, 0xFFFFB347, 0xFFFFE088, 0xFFC978FF, 0xFF5B9EF0, 0xFFFFF1D6, 0xFFFC423F, 0xFFFF63A1,
        cs(0x85C4723A, 0xD6FF803B, 0xDBFFB347, 0xD6FFE088, 0xBDC978FF, 0xC75B9EF0, 0x52FF803B),
        cs(0x7AB96630, 0xFFFF803B, 0xFFFFB347, 0xFFFFE088, 0xFFC978FF, 0xFF5B9EF0, 0x57FF803B)),
    portrait = PortraitArt(R.drawable.art_orbital_foundry_portrait, .5f, .27f),
)
internal val AbyssalBiolume = Artwork(
    "abyssal-biolume", "Abyssal", "Bioluminescent currents deep in the trench.",
    R.drawable.art_abyssal_biolume, R.drawable.preview_abyssal_biolume, .50f, .40f,
    c(0xFF020B14), c(0xFF03101C), c(0xFFEAF8FB), c(0xFF93B4BF), c(0xFF2EE6D6), c(0xFF7A6BFF), c(0xFFC9F4FF), .72f,
    TerminalInk("#eaf8fb", "#2ee6d6", "#010910", "#0f3a44"), .7f, caustics(c(0xFF2EE6D6), c(0xFF7A6BFF), c(0xFFBAFCFF)),
    lcp(0xFF030A0E, 0xFF2EE6D6, 0xFF3CC9EC, 0xFF79C8FF, 0xFF84A2FF, 0xFF7A6BFF, 0xFFD8FFFA, 0xFFFE577D, 0xFFFF63A1,
        cs(0x940E8F98, 0xC72EE6D6, 0xC23CC9EC, 0xD179C8FF, 0xB884A2FF, 0xA87A6BFF, 0x572EE6D6),
        cs(0x8C0E8F98, 0xFF2EE6D6, 0xFF79C8FF, 0xFF84A2FF, 0xFF7A6BFF, 0x592EE6D6)),
    portrait = PortraitArt(R.drawable.art_abyssal_biolume_portrait, .55f, .37f),
)
private val lavender = c(0xFFC39BFF)
private val gold = c(0xFFF3C46B)
internal val AstralCathedral = Artwork(
    "astral-cathedral", "Astral Cathedral", "Monoliths floating through a lavender haze.",
    R.drawable.art_astral_cathedral, R.drawable.preview_astral_cathedral, .5f, .4f,
    c(0xFF0D0A16), c(0xFF120E1F), c(0xFFF5F0FF), c(0xFFB6AACB), lavender, gold, c(0xFFE6DBFF), .74f,
    TerminalInk("#f5f0ff", "#c39bff", "#0a0712", "#3a2c5a"), .5f, nebula(),
    lcp(0xFF080510, 0xFFF0CB91, 0xFFF7B6A2, 0xFFFFC0DC, 0xFFE5A6FF, 0xFFCC9FFF, 0xFFFFF5E1, 0xFFF95B84, 0xFFFF7EB6,
        cs(0x8A8561A2, 0xDBF0CB91, 0xD1F7B6A2, 0xD6FFC0DC, 0xCCE5A6FF, 0xB8CC9FFF, 0x5CF0CB91),
        cs(0x858561A2, 0xFFF0CB91, 0xFFF7B6A2, 0xFFFFC0DC, 0xFFE5A6FF, 0xFFCC9FFF, 0x57F0CB91)),
    portrait = PortraitArt(R.drawable.art_astral_cathedral_portrait, .5f, .25f),
)
internal val SakuraMist = Artwork(
    "sakura-mist", "Sakura Mist", "A pastel dawn with cherry blossoms on the wind.",
    R.drawable.art_sakura_mist, R.drawable.preview_sakura_mist, .5f, .5f,
    c(0xFF1A1117), c(0xFF22161E), c(0xFFFFF4F8), c(0xFFD2B6C3), c(0xFFFF8FB8), c(0xFFFFD1E0), c(0xFFFFE0EC), .84f,
    TerminalInk("#fff4f8", "#ff8fb8", "#160e13", "#5a2c40"), .56f, petals(),
    lcp(0xFF11090F, 0xFFF49AB8, 0xFFFFBFA8, 0xFFFFE3CF, 0xFFE59EFF, 0xFFB996F8, 0xFFFFF6F0, 0xFFFB526B, 0xFFFF78B4,
        cs(0x8FA8587C, 0xD6F49AB8, 0xD1FFBFA8, 0xDBFFE3CF, 0xC7E59EFF, 0xB3B996F8, 0x57F49AB8),
        cs(0x85A8587C, 0xFFF49AB8, 0xFFFFBFA8, 0xFFFFE3CF, 0xFFE59EFF, 0xFFB996F8, 0x57F49AB8)),
    shade = .06f, veilStart = .6f, veil = c(0xFF28121E).copy(alpha = .35f),
    portrait = PortraitArt(R.drawable.art_sakura_mist_portrait, .25f, .41f),
)
private fun carbon(): DrawScope.(ArtEdge, Float) -> Unit {
    val copper = c(0xFFFF8138); val steel = c(0xFF848BFF); val orange = bloom(copper); val blue = bloom(steel)
    val sparks = embers(copper, c(0xFFFFCA88), steel)
    return { edge, t -> val y = edge.height * (if (edge.right) .59f else .31f) + 12f * sin(.36f * t)
        if (edge.picture) {
            glow(if (edge.right) orange else blue, Offset(18f, y), 80f, .45f, 128f)
            for (i in -42..42) {
                val a = i * .12f - .33f * t
                for (layer in 0..1) {
                    val side = if ((cos(a) > 0f) == (layer == 1)) 1f else -1f; val depth = side * cos(a)
                    val x = 32f + 25f * side * sin(a) - i * .4f
                    val st = Offset(x, y + 4f * i); val en = Offset(x + 3f * depth - .4f, st.y + 4.2f)
                    val w = 9f + 7f * depth; val col = if ((side > 0f) == edge.right) copper else steel
                    val sh = (1f - i * i / 1800f) * (.48f + .32f * depth); val lip = Offset(w * .46f, 0f)
                    drawLine(col, st, en, w, alpha = sh * .64f)
                    drawLine(col, st + lip, en + lip, 1.4f, StrokeCap.Round, alpha = sh)
                    drawLine(Color.White, st - lip, en - lip, .65f, alpha = sh * .48f)
                }
            }
        }
        sparks(edge, t)
    }
}
internal fun embers(hot: Color, light: Color, cool: Color): DrawScope.(ArtEdge, Float) -> Unit {
    val sparks = seeds(16, 32); val halo = bloom(hot)
    return { edge, t -> for ((x, y, heat, drift) in sparks) {
            val p = t * (.4f + drift) + y * 40f
            val pt = Offset(74f * x + 11f * sin(p), edge.height + 10f - ((y + if (edge.right) .41f else 0f) * edge.height + t * (6f + 17f * heat)) % (edge.height + 20f))
            val col = if (drift > .94f) cool else if (heat > .6f) light else hot
            val a = .39f + .26f * sin(p * 1.7f); val r = .45f + heat
            glow(halo, pt, r * 6f, a * .45f)
            drawLine(col, pt, pt + Offset(-1.8f * cos(p), r * 2.8f), r, StrokeCap.Round, alpha = a)
        }
    }
}
private data class Star(val x: Float, val y: Float, val color: Color, val mag: Float, val alpha: Float, val speed: Float, val freq: Float, val phase: Float, val spikes: Boolean)
private fun starfield(): DrawScope.(ArtEdge, Float) -> Unit {
    val rnd = Random(26); val tones = arrayOf(Color.White, c(0xFFCBB8FF), c(0xFFFFB08A))
    val stars = buildList {
        fun layer(n: Int, sp: Float, op: Float, near: Boolean = false) = repeat(n) {
            val x = rnd.nextFloat(); val y = rnd.nextFloat() * .78f; val sky = ((.78f - y) / .30f).coerceIn(0f, 1f)
            val m = rnd.nextFloat().pow(2.5f); val t = lerp(Color.White, tones.random(rnd), .25f + .6f * rnd.nextFloat())
            add(Star(x, y, t, m, .9f * op * sky * sky * (3f - 2f * sky), sp, .8f + 2.4f * rnd.nextFloat(), rnd.nextFloat() * 40f, near && m > .86f))
        }
        layer(16, 1.2f, 1f, true); layer(34, .6f, .8f); layer(60, .3f, .55f)
    }
    val halo = bloom(c(0xFFAD77FF))
    val globe = Brush.radialGradient(0f to c(0xFF211337), .60f to c(0xFF3E2564), .84f to c(0xFFA378DD), 1f to c(0xFFFFBD91), center = Offset(7f, -8f), radius = 34f)
    val rings = listOf(Stroke(1.4f), Stroke(3.4f), Stroke(.68f))
    return { edge, t -> val ph = if (edge.right) t else t + 16f
        for (s in stars) {
            val pt = Offset((s.x * 112f + ph * s.speed) % 112f - 6f, s.y * edge.height)
            val a = s.alpha * (.75f + .25f * sin(ph * s.freq * .5f + s.phase)) * (.3f + .7f * s.mag)
            drawCircle(s.color, .38f + .71f * s.mag, pt, a, blendMode = BlendMode.Screen)
            if (s.spikes) {
                glow(halo, pt, 8f, a * .35f)
                drawLine(s.color, pt - Offset(4f, 0f), pt + Offset(4f, 0f), .55f, alpha = a * .57f)
                drawLine(s.color, pt - Offset(0f, 5f), pt + Offset(0f, 5f), .55f, alpha = a * .57f)
            }
        }
        val y = edge.height * (if (edge.right) .36f else .6f) + 15f * sin(ph * .16f)
        glow(halo, Offset(24f, y), 88f, .42f)
        if (edge.picture) withTransform({ translate(41f + 5f * sin(ph * .13f), y); rotate(24f + 5f * sin(ph * .22f), Offset.Zero); if (!edge.right) scale(.49f, .49f, Offset.Zero) }) {
            val inc = .29f + .08f * sin(.26f * ph); val ang = ph * .44f + 2.4f
            repeat(2) { pass -> if (pass == 1) drawCircle(globe, 24f, Offset.Zero)
                rings.forEachIndexed { i, ring -> val r = 33f + i * 5f; drawArc(tones[if (i == 1) 1 else 2], if (pass == 0) 180f else 0f, 180f, false, Offset(-r, -r * inc), Size(2 * r, 2 * r * inc), .72f, ring) }
                if ((sin(ang) > 0f) == (pass == 1)) { val m = Offset(47f * cos(ang), 47f * inc * sin(ang)); glow(halo, m, 9f, .85f); drawCircle(tones[2], 2.6f, m) }
            }
        }
    }
}
private fun canal(): DrawScope.(ArtEdge, Float) -> Unit {
    val neon = arrayOf(c(0xFFFF459B), c(0xFF38DEFF), c(0xFFFFA66C)); val halos = neon.map(::bloom); val lights = seeds(51, 14)
    return { edge, t -> val hor = edge.height * (if (edge.right) .54f else .64f)
        for ((i, seed) in lights.withIndex()) {
            val (x, y, z, ph) = seed; val hue = if (i % 7 == 0) 2 else if ((i % 2 == 0) == edge.right) 0 else 1
            val lamp = Offset(x * 87f, hor - y * y * edge.height * .37f); val r = 1f + z * z * 5f
            val pulse = .52f + .18f * sin(t * (.51f + z) + ph * 31f)
            glow(halos[hue], lamp, r * 5f, pulse, r * 7f)
            drawCircle(neon[hue], r, lamp, pulse * .56f, blendMode = BlendMode.Screen)
            if (!edge.picture || i > 3) continue
            val base = Offset(12f + i * 17f, hor); glow(halos[hue], base, 17f, pulse, 63f)
            repeat(30) { j -> val d = j / 30f; val w = sin(4.5f * j + i + t * 1.5f) + .52f * sin(1.3f * j - t)
                val p = base + Offset(w * (2f + 4f * d), 109f * d * d); val sp = Offset((1f + 9f * d) * (.8f + .37f * w), 0f)
                drawLine(neon[hue], p - sp, p + sp, .5f + d, StrokeCap.Round, alpha = pulse * (1f - d) * (.68f + .2f * w), blendMode = BlendMode.Screen)
            }
        }
    }
}
private fun lanterns(): DrawScope.(ArtEdge, Float) -> Unit {
    val flies = seeds(37, 24); val ink = c(0xFF361512); val candle = bloom(c(0xFFFF9C32)); val lime = bloom(c(0xFFC9FF7A))
    val paper = Brush.radialGradient(0f to c(0xFFFFF8C1), .53f to c(0xFFFFB446), 1f to c(0xFFC83D17), center = Offset(2f, 1f), radius = 26f)
    val rib = Stroke(.75f)
    return { edge, t -> val br = t * .65f + if (edge.right) 0f else 2.1f
        if (edge.picture) withTransform({ translate(39f, edge.height * (if (edge.right) .38f else .66f)); rotate(5f * sin(br), Offset(0f, -88f)); if (!edge.right) scale(.62f, .62f, Offset.Zero) }) {
            drawLine(ink, Offset(0f, -edge.height * 1.2f), Offset.Zero, 1.2f, alpha = .64f)
            glow(candle, Offset.Zero, 76f, .54f + .07f * cos(t * 2f))
            drawOval(paper, Offset(-21f, -28f), Size(42f, 56f), .88f)
            for (i in -5..5) { val w = 21f * sqrt(1f - i * i / 36f); drawArc(ink, 0f, 180f, false, Offset(-w, 4.67f * i - 2f), Size(w * 2, 4f), .48f, rib) }
            drawRect(ink, Offset(-11f, -28f), Size(22f, 4f)); drawRect(ink, Offset(-11f, 24f), Size(22f, 4f))
            drawLine(ink, Offset(0f, 27f), Offset(0f, 35f), 1f); drawLine(c(0xFFDD5421), Offset(0f, 35f), Offset(3f * sin(br - .6f), 47f), 3f)
        }
        for ((x, y, z, ph) in flies) {
            val a = br * (.38f + z) + 26f * ph; val pt = Offset(80f * x + 12f * sin(a), edge.height * y + 15f * cos(a * 1.3f))
            val l = (.53f + .46f * sin(a * 1.7f)).let { it * it }; val h = if (ph > .6f) lime else candle
            glow(h, pt, 12f + z * 13f, l * .42f); glow(h, pt, 2f + z * 4f, l)
            drawCircle(c(0xFFFFF8B6), .7f + z, pt, l, blendMode = BlendMode.Plus)
        }
    }
}
private fun foundry(): DrawScope.(ArtEdge, Float) -> Unit {
    val hot = c(0xFFFF5A36); val sun = c(0xFFFFCE86); val corona = bloom(hot)
    val sparks = embers(hot, sun, c(0xFFFFE2A8)); val plate = Stroke(6f); val rim = Stroke(1.3f)
    return { edge, t -> if (edge.picture) {
            val ct = Offset(-88f, edge.height * (if (edge.right) .48f else .71f))
            for (i in -6..6) { val a = i * .14f; glow(corona, ct + Offset(cos(a), sin(a)) * 129f, 46f, .27f + .09f * sin(23f * a + t)) }
            drawCircle(c(0xFF180712), 125f, ct, .8f); drawCircle(sun, 125f, ct, .86f, style = rim)
            for (course in 0..1) {
                val r = 137f + 11f * course; val o = ct - Offset(r, r); val sp = Size(r * 2f, r * 2f); val ph = t * (if (course == 0) 5f else -2.5f)
                repeat(24) { i -> val a = ph + 15f * i
                    drawArc(c(0xFF250E1B), a, 14f, false, o, sp, .82f, plate)
                    drawArc(if (course == 0) sun else hot, a, 12f, false, o, sp, .46f, rim)
                    drawArc(sun, a, 1.5f, false, o, sp, .86f, rim)
                }
            }
        }
        sparks(edge, t)
    }
}
private fun caustics(teal: Color, violet: Color, ice: Color): DrawScope.(ArtEdge, Float) -> Unit {
    val motes = seeds(34, 43); val haze = bloom(teal)
    val dome = Brush.radialGradient(0f to violet.copy(alpha = .73f), .61f to teal.copy(alpha = .25f), .93f to teal.copy(alpha = .68f), 1f to ice, center = Offset.Zero, radius = 29f)
    val fine = Stroke(.85f); val broad = Stroke(2.1f); val path by lazy { Path() }
    return { edge, t -> val ph = if (edge.right) t else t + 4.9f; val beat = 1.48f * ph
        val str = .5f + .5f * cos(beat - .56f * (1f - cos(beat))); val w = 1f - .22f * str * str
        val y = edge.height * (if (edge.right) .42f else .67f) + 15f * cos(.17f * ph) - 5f * sin(beat)
        glow(haze, Offset(36f, y), 85f, .28f, 127f)
        if (edge.picture) withTransform({ translate(43f + 8f * sin(.29f * ph), y); rotate(11f * cos(.29f * ph), Offset.Zero); if (!edge.right) scale(.58f, .58f, Offset.Zero) }) {
            for (i in -4..4) {
                val root = 5.6f * i * w; val len = 76f + 17f * cos(2.6f * i)
                path.rewind(); path.moveTo(root, 0f)
                for (j in 1..24) { val d = j / 24f; path.lineTo(root * (1f - d * .44f) + d * (6f * sin(10f * d + i - beat) + 10f * sin(4f * d - ph * .4f)), d * len) }
                drawPath(path, if (i % 2 == 0) teal else violet, .58f, style = if (i in -1..1) broad else fine)
            }
            withTransform({ scale(w, .64f + .24f * str * str, Offset.Zero) }) {
                drawArc(dome, 180f, 180f, true, Offset(-29f, -29f), Size(58f, 58f))
                for (i in 1..3) { val r = i * 7f; drawArc(ice, 180f, 180f, false, Offset(-r, -29f), Size(2 * r, 58f), .31f, fine) }
                drawOval(violet, Offset(-29f, -6f), Size(58f, 12f), .52f); drawOval(ice, Offset(-29f, -6f), Size(58f, 12f), .86f, fine)
            }
        }
        for ((x, y0, g, dr) in motes) {
            val pt = Offset(x * 91f + 7f * sin(ph * .33f + y0 * 9f), edge.height + 4f - (y0 * edge.height + ph * (2f + 5f * g)) % (edge.height + 8f))
            drawCircle(if (g > .65f) violet else ice, .6f + g * 1.2f, pt, .29f + .19f * sin(ph * (.6f + dr) + x * 30f))
        }
    }
}
private fun nebula(): DrawScope.(ArtEdge, Float) -> Unit {
    val stars = seeds(32, 48); val violetGas = bloom(lavender); val amberGas = bloom(gold); val hairline = Stroke(.72f); val face by lazy { Path() }
    return { edge, t -> val ph = t + if (edge.right) 0f else 4.8f; val y = edge.height * (if (edge.right) .49f else .67f) + 12f * sin(ph * .7f)
        glow(violetGas, Offset(38f, y), 79f, .37f, 134f)
        if (edge.picture) withTransform({ translate(39f, y); rotate(8f * cos(ph * .35f), Offset.Zero); if (!edge.right) scale(.54f, .54f, Offset.Zero) }) {
            val spin = ph * .47f + .28f
            drawArc(gold, 180f, 180f, false, Offset(-36f, -11f), Size(72f, 22f), .65f, hairline)
            val bead = Offset(36f * cos(ph), 11f * sin(ph))
            if (bead.y < 0f) glow(amberGas, bead, 7f, 1f)
            repeat(4) { i -> val a = spin + i * 1.5707964f; val x = 19f * cos(a); val nx = -19f * sin(a)
                if (nx < x) for (pole in -1..1 step 2) {
                    face.rewind(); face.moveTo(0f, 49f * pole); face.lineTo(x, 5f * sin(a)); face.lineTo(nx, 5f * cos(a)); face.close()
                    drawPath(face, lerp(c(0xFF321C64), if (pole == 1) gold else Color.White, .5f + .5f * cos(a + pole * .82f)), .86f)
                    drawPath(face, lavender, .8f, hairline)
                }
            }
            drawArc(gold, 0f, 180f, false, Offset(-36f, -11f), Size(72f, 22f), .95f, hairline)
            if (bead.y >= 0f) glow(amberGas, bead, 7f, 1f)
            glow(amberGas, Offset(0f, 49f), 14f, .95f, 34f)
        }
        for ((x, alt, br, sd) in stars) {
            val at = Offset(90f * x, edge.height + 2f - (edge.height * alt + ph * (3f + 8f * br)) % (edge.height + 4f))
            drawCircle(gold, .47f + br, at, br * (.7f + .3f * sin(ph * (.7f + br) + sd * 6.28f)), blendMode = BlendMode.Screen)
        }
    }
}
private fun petals(): DrawScope.(ArtEdge, Float) -> Unit {
    val s = seeds(42, 22)
    val shape by lazy {
        Path().apply {
            moveTo(0f, 1f); cubicTo(-.28f, .84f, -.65f, -.08f, -.48f, -.67f); cubicTo(-.38f, -1.02f, -.12f, -1.10f, 0f, -.87f)
            cubicTo(.12f, -1.10f, .38f, -1.02f, .48f, -.67f); cubicTo(.65f, -.08f, .28f, .84f, 0f, 1f); close()
        }
    }
    val col = Brush.verticalGradient(0f to c(0xFFFFF3E4), .65f to c(0xFFF99EBE), 1f to c(0xFFA03161), startY = -1f, endY = 1f)
    val pollen = c(0xFFFFCC7C)
    return { edge, t -> val wind = t * .48f + if (edge.right) 0f else 2f
        if (edge.picture) {
            val br = edge.height * (if (edge.right) .72f else .23f)
            repeat(3) { i -> val r = 17f - i * 3f
                withTransform({ translate(17f + 15f * i + 3f * sin(wind), br + 28f * i + 2f * cos(wind + i)); rotate(22f * i + 7f * sin(wind), Offset.Zero) }) {
                    repeat(5) { j -> rotate(j * 72f, Offset.Zero) {
                        withTransform({ translate(0f, -r * .82f); scale(r * 1.23f, r, Offset.Zero) }) { drawPath(shape, col, .88f) }
                        drawLine(pollen, Offset.Zero, Offset(1f, -r * .5f), .7f); drawCircle(pollen, 1.25f, Offset(1f, -r * .5f))
                    } }
                }
            }
        }
        for ((x, y, spin, z) in s) {
            val r = 2.5f + 10f * z * z; val ph = t * (.61f + spin) + 30f * y
            val cx = 82f * x + 16f * sin(wind + 10f * y) + 5f * sin(ph); val cy = (edge.height * y + t * (10f + 2.1f * r)) % (edge.height + 42f) - 21f + 6f * cos(ph)
            withTransform({ translate(cx, cy); rotate(ph * 40f, Offset.Zero); scale(r * (.12f + abs(cos(ph))), r, Offset.Zero) }) { drawPath(shape, col, .4f + .49f * z) }
        }
    }
}
