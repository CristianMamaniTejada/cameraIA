package com.cameraia.app.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

/** Iconos propios sobre una cuadrícula de 24 unidades. */
enum class Glyph { LIBRARY, PHOTO, FLIP, SETTINGS, TORCH, HAND, LINK, QUESTION, TRASH, CLOSE, PIN }

@Composable
fun GlyphIcon(glyph: Glyph, tint: Color, size: Dp = 24.dp) {
    Canvas(Modifier.size(size)) { Pen(this, tint).draw(glyph) }
}

private class Pen(private val scope: DrawScope, private val color: Color) {
    private val u = scope.size.minDimension / 24f
    private val stroke = Stroke(1.8f * u, cap = StrokeCap.Round, join = StrokeJoin.Round)

    private fun line(x1: Float, y1: Float, x2: Float, y2: Float) =
        scope.drawLine(color, Offset(x1 * u, y1 * u), Offset(x2 * u, y2 * u), stroke.width, StrokeCap.Round)

    private fun circle(x: Float, y: Float, r: Float, filled: Boolean = false) =
        if (filled) scope.drawCircle(color, r * u, Offset(x * u, y * u))
        else scope.drawCircle(color, r * u, Offset(x * u, y * u), style = stroke)

    private fun box(x: Float, y: Float, w: Float, h: Float, r: Float) = scope.drawRoundRect(
        color, Offset(x * u, y * u), Size(w * u, h * u), CornerRadius(r * u), style = stroke,
    )

    private fun arc(cx: Float, cy: Float, r: Float, start: Float, sweep: Float) = scope.drawArc(
        color, start, sweep, false, Offset((cx - r) * u, (cy - r) * u), Size(2 * r * u, 2 * r * u), style = stroke,
    )

    private fun poly(vararg p: Float, close: Boolean = false) {
        val path = Path()
        path.moveTo(p[0] * u, p[1] * u)
        for (i in 2 until p.size step 2) path.lineTo(p[i] * u, p[i + 1] * u)
        if (close) path.close()
        scope.drawPath(path, color, style = stroke)
    }

    fun draw(glyph: Glyph) {
        when (glyph) {
            Glyph.LIBRARY -> {
                box(3f, 7f, 18f, 13f, 2f)
                line(6f, 4f, 18f, 4f)
                poly(10.5f, 10.5f, 15f, 13.5f, 10.5f, 16.5f, close = true)
            }
            Glyph.PHOTO -> {
                box(3f, 7f, 18f, 13f, 2.5f)
                poly(8.5f, 7f, 10f, 4f, 14f, 4f, 15.5f, 7f)
                circle(12f, 13.5f, 3.6f)
            }
            Glyph.FLIP -> {
                arc(12f, 12f, 8f, 200f, 130f)
                arc(12f, 12f, 8f, 20f, 130f)
                poly(16f, 8f, 19f, 8f, 19f, 5f)
                poly(8f, 16f, 5f, 16f, 5f, 19f)
            }
            Glyph.SETTINGS -> {
                line(4f, 7f, 20f, 7f); line(4f, 12f, 20f, 12f); line(4f, 17f, 20f, 17f)
                circle(9f, 7f, 2f, filled = true); circle(15f, 12f, 2f, filled = true); circle(8f, 17f, 2f, filled = true)
            }
            Glyph.TORCH -> poly(13f, 3f, 6f, 13.5f, 11.5f, 13.5f, 10.5f, 21f, 18f, 10f, 12.5f, 10f, close = true)
            Glyph.HAND -> {
                poly(8f, 13f, 8f, 5.5f); poly(11f, 12f, 11f, 3.5f); poly(14f, 12f, 14f, 4.5f); poly(17f, 13f, 17f, 7f)
                poly(17f, 13f, 17f, 16f, 14.5f, 20.5f, 9.5f, 20.5f, 4.5f, 14f, 6f, 12.5f, 8f, 14.5f)
            }
            Glyph.LINK -> {
                box(3f, 5f, 18f, 11f, 1.5f)
                line(12f, 16f, 12f, 20f); line(8f, 20f, 16f, 20f)
            }
            Glyph.QUESTION -> {
                box(3f, 4f, 18f, 13f, 2.5f)
                poly(8f, 17f, 8f, 21f, 12f, 17f)
                line(7.5f, 8.7f, 16.5f, 8.7f); line(7.5f, 12.3f, 13.5f, 12.3f)
            }
            Glyph.TRASH -> {
                line(4f, 7f, 20f, 7f)
                poly(6f, 7f, 7f, 20.5f, 17f, 20.5f, 18f, 7f)
                poly(9f, 7f, 9f, 4f, 15f, 4f, 15f, 7f)
                line(10.2f, 11f, 10.2f, 16.5f); line(13.8f, 11f, 13.8f, 16.5f)
            }
            Glyph.CLOSE -> { line(6f, 6f, 18f, 18f); line(18f, 6f, 6f, 18f) }
            Glyph.PIN -> {
                arc(12f, 10f, 6f, 150f, 240f)
                poly(6.8f, 13f, 12f, 21f, 17.2f, 13f)
                circle(12f, 10f, 2f, filled = true)
            }
        }
    }
}
