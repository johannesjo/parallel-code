package com.parallelcode.phone

import androidx.compose.material3.Typography
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontVariation
import androidx.compose.ui.text.font.FontWeight

/**
 * The desktop's bundled faces (OFL; licenses in assets/licenses). Each file is a variable font, so
 * one file serves every weight the app asks for.
 */
object AppFonts {
    private val WEIGHTS = listOf(FontWeight.Normal, FontWeight.Medium, FontWeight.SemiBold, FontWeight.Bold)

    private fun variable(res: Int) = FontFamily(
        WEIGHTS.map { Font(res, it, variationSettings = FontVariation.Settings(FontVariation.weight(it.weight))) },
    )

    val inter = variable(R.font.inter)
    val sora = variable(R.font.sora)

    /** JetBrains Mono, the desktop's terminal and code face in every look. */
    val mono = variable(R.font.jetbrains_mono)
}

// shortcut: mirrors the --font-display override in src/styles.css by hand — generate it with the
// looks if the desktop's font choices start changing often.
/** The look's heading face: Parallel Code sets headings in Sora, every other look in Inter. */
fun displayFontFor(palette: LookPalette): FontFamily =
    if (palette.id == LookPresets.PRESET_PARALLEL_CODE) AppFonts.sora else AppFonts.inter

/** Material3's type scale: headings in the look's display face, the rest in Inter as on the desktop. */
fun typographyFor(palette: LookPalette): Typography {
    val ui = AppFonts.inter
    val display = displayFontFor(palette)
    fun TextStyle.ui() = copy(fontFamily = ui)
    fun TextStyle.display() = copy(fontFamily = display)
    return with(Typography()) {
        Typography(
            displayLarge = displayLarge.display(),
            displayMedium = displayMedium.display(),
            displaySmall = displaySmall.display(),
            headlineLarge = headlineLarge.display(),
            headlineMedium = headlineMedium.display(),
            headlineSmall = headlineSmall.display(),
            titleLarge = titleLarge.display(),
            titleMedium = titleMedium.display(),
            titleSmall = titleSmall.display(),
            bodyLarge = bodyLarge.ui(),
            bodyMedium = bodyMedium.ui(),
            bodySmall = bodySmall.ui(),
            labelLarge = labelLarge.ui(),
            labelMedium = labelMedium.ui(),
            labelSmall = labelSmall.ui(),
        )
    }
}
