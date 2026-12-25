package com.cameraia.app.ui

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp

/** Paleta de docs/ARQUITECTURA.md. */
object Ink {
    val Bg = Color(0xFF050B14)
    val Panel = Color(0xFF0A1826)
    val Line = Color(0xFF17324A)
    val Accent = Color(0xFF5EEAD4)
    val Second = Color(0xFF38BDF8)
    val Warn = Color(0xFFFBBF24)
    val Error = Color(0xFFF87171)
    val Text = Color(0xFFE6F1F5)
    val Soft = Color(0xFF8AA4B5)
}

object Type {
    val Title = TextStyle(color = Ink.Text, fontSize = 18.sp, fontWeight = FontWeight.SemiBold)
    val Body = TextStyle(color = Ink.Text, fontSize = 15.sp, lineHeight = 21.sp)
    val Label = TextStyle(color = Ink.Text, fontSize = 13.sp, fontWeight = FontWeight.Medium)
    val Small = TextStyle(color = Ink.Soft, fontSize = 13.sp, lineHeight = 18.sp)
    val Mono = TextStyle(color = Ink.Text, fontSize = 12.sp, lineHeight = 16.sp, fontFamily = FontFamily.Monospace)
}

@Composable
fun CameraIaTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = darkColorScheme(
            primary = Ink.Accent, onPrimary = Ink.Bg,
            secondary = Ink.Second, onSecondary = Ink.Bg,
            background = Ink.Bg, onBackground = Ink.Text,
            surface = Ink.Panel, onSurface = Ink.Text,
            surfaceVariant = Ink.Line, onSurfaceVariant = Ink.Soft,
            surfaceContainerHigh = Ink.Panel, surfaceContainerHighest = Ink.Line,
            outline = Ink.Soft, error = Ink.Error, onError = Ink.Bg,
        ),
        content = content,
    )
}
