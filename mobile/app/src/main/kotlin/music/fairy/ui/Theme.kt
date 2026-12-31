package music.fairy.ui

import android.graphics.Bitmap
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.*
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.graphics.compositeOver
import androidx.core.graphics.ColorUtils

data class FairyPalette(
    val key: String,
    val label: String,
    val dark: Boolean,
    val bg: Color,
    val bgElevated: Color,
    val surfaceGlass: Color,
    val border: Color,
    val text: Color,
    val textSecondary: Color,
    val accent: Color,
    val accentSoft: Color,
    val lyricActive: Color,
    val lyricInactive: Color,
    val lyricDistant: Color,
    val lyricBlurDp: Int,
    val lyricMaxBlurDp: Int,
)

private fun c(hex: String): Color = Color(android.graphics.Color.parseColor(hex))

val GlassDark = FairyPalette(
    "glassDark", "玻璃深色", true, c("#101319"), c("#191E28"), c("#3DFFFFFF"), c("#1FFFFFFF"),
    c("#F3F5FA"), c("#A6AEC0"), c("#8AB4FF"), c("#268AB4FF"),
    c("#FFFFFF"), c("#B8C1D4"), c("#6F7990"), 6, 12,
)
val GlassLight = FairyPalette(
    "glassLight", "玻璃浅色", false, c("#F4F6FB"), c("#FFFFFF"), c("#B3FFFFFF"), c("#14000000"),
    c("#1B2030"), c("#5A6378"), c("#3568D4"), c("#223568D4"),
    c("#162036"), c("#4D586E"), c("#939CB0"), 5, 10,
)
val InkDark = FairyPalette(
    "inkDark", "墨黑", true, c("#0B0C0F"), c("#15171C"), c("#EB15171C"), c("#26FFFFFF"),
    c("#F5F5F7"), c("#9E9EA8"), c("#E8C07D"), c("#26E8C07D"),
    c("#FFF4D6"), c("#B0AA9C"), c("#6D685E"), 7, 14,
)
val Sakura = FairyPalette(
    "sakura", "樱花", false, c("#FBF2F5"), c("#FFFFFF"), c("#B8FFFFFF"), c("#1A9E4B63"),
    c("#2C1B22"), c("#6E5260"), c("#D14D7B"), c("#24D14D7B"),
    c("#3A1524"), c("#7A5262"), c("#B496A2"), 5, 11,
)

val AllFairyPalettes = listOf(GlassDark, GlassLight, InkDark, Sakura)

fun paletteByKey(key: String): FairyPalette = AllFairyPalettes.firstOrNull { it.key == key } ?: GlassDark

val LocalFairyPalette = staticCompositionLocalOf { GlassDark }

@Composable
fun FairyAppTheme(palette: FairyPalette, content: @Composable () -> Unit) {
    val scheme: ColorScheme = if (palette.dark) {
        darkColorScheme(
            primary = palette.accent, onPrimary = palette.bg, primaryContainer = palette.accentSoft, onPrimaryContainer = palette.text,
            background = palette.bg, onBackground = palette.text, surface = palette.bgElevated, onSurface = palette.text,
            surfaceVariant = palette.bgElevated, onSurfaceVariant = palette.textSecondary, outline = palette.border,
        )
    } else {
        lightColorScheme(
            primary = palette.accent, onPrimary = Color.White, primaryContainer = palette.accentSoft, onPrimaryContainer = palette.text,
            background = palette.bg, onBackground = palette.text, surface = palette.bgElevated, onSurface = palette.text,
            surfaceVariant = palette.bg, onSurfaceVariant = palette.textSecondary, outline = palette.border,
        )
    }
    CompositionLocalProvider(LocalFairyPalette provides palette) {
        MaterialTheme(colorScheme = scheme, content = content)
    }
}

/** 提取封面主色（按色相桶加权，忽略过暗/过灰像素），用于水彩底色与主题柔和点缀 */
fun computeCoverColor(bitmap: Bitmap): Color? {
    if (bitmap.width <= 0 || bitmap.height <= 0) return null
    val stepX = (bitmap.width / 64).coerceAtLeast(1)
    val stepY = (bitmap.height / 64).coerceAtLeast(1)
    val buckets = IntArray(36)
    val counts = IntArray(36)
    for (y in 0 until bitmap.height step stepY) {
        for (x in 0 until bitmap.width step stepX) {
            val px = bitmap.getPixel(x, y)
            val r = android.graphics.Color.red(px) / 255f
            val g = android.graphics.Color.green(px) / 255f
            val b = android.graphics.Color.blue(px) / 255f
            val hsv = FloatArray(3)
            android.graphics.Color.RGBToHSV((r * 255).toInt(), (g * 255).toInt(), (b * 255).toInt(), hsv)
            val sat = hsv[1]; val v = hsv[2]
            if (sat < 0.14f || v < 0.16f || v > 0.96f) continue
            val idx = (hsv[0] / 10f).toInt().coerceIn(0, 35)
            val w = ((sat * v) * 10).toInt().coerceAtLeast(1)
            buckets[idx] += w
            counts[idx]++
        }
    }
    var best = -1; var bestScore = 0
    for (i in buckets.indices) if (buckets[i] > bestScore && counts[i] > 8) { bestScore = buckets[i]; best = i }
    return if (best >= 0) {
        val h = best * 10 + 5
        val rgb = android.graphics.Color.HSVToColor(floatArrayOf(h.toFloat(), 0.62f, 0.78f))
        Color(rgb)
    } else null
}

fun watercolorBackground(palette: FairyPalette, accent: Color, enabled: Boolean): Brush {
    if (!enabled) return Brush.verticalGradient(listOf(palette.bg, palette.bg))
    val a = if (palette.dark) 0.17f else 0.13f
    val b = if (palette.dark) 0.11f else 0.08f
    // 必须叠在主题不透明底色上，不能直接拿半透明色标画在浅色 Window 背景上
    return Brush.linearGradient(
        colorStops = arrayOf(
            0.0f to accent.copy(alpha = a).compositeOver(palette.bg),
            0.52f to palette.bg,
            1.0f to accent.copy(alpha = b).compositeOver(palette.bg),
        )
    )
}
