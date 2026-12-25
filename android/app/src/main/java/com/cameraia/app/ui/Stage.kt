package com.cameraia.app.ui

import android.view.View
import android.view.ViewGroup
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.text.TextMeasurer
import androidx.compose.ui.text.drawText
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import com.cameraia.app.contract.ScanState
import java.util.Locale
import kotlin.math.max

private fun View.detached(): View = also { (parent as? ViewGroup)?.removeView(it) }

/** Visor de la cámara: tocar enfoca y pellizcar acerca. Mide 9:16, igual que el video, así que se ve justo lo que se graba. */
@Composable
fun CameraStage(controller: AppController, modifier: Modifier) {
    Box(modifier.clipToBounds()) {
        AndroidView(factory = { controller.camera.previewView.detached() }, modifier = Modifier.fillMaxSize())
        Canvas(
            Modifier
                .fillMaxSize()
                .pointerInput(Unit) {
                    detectTransformGestures { _, _, factor, _ ->
                        if (factor != 1f) controller.camera.setZoom(controller.camera.state.value.zoom * factor)
                    }
                }
                .pointerInput(Unit) { detectTapGestures { p -> controller.camera.focus(p.x, p.y) } },
        ) { frameCorners() }
    }
}

/** Visor de ARCore. Dos toques miden la distancia entre dos puntos de superficies reales. */
@Composable
fun ScanStage(controller: AppController, scan: ScanState, modifier: Modifier) {
    val measurer = rememberTextMeasurer()
    var points by remember { mutableStateOf(emptyList<Offset>()) }
    var label by remember { mutableStateOf<String?>(null) }
    val tracking by rememberUpdatedState(scan.tracking)

    Box(modifier.clipToBounds()) {
        AndroidView(factory = { controller.scanner.view.detached() }, modifier = Modifier.fillMaxSize())
        Canvas(
            Modifier.fillMaxSize().pointerInput(Unit) {
                detectTapGestures { p ->
                    if (!tracking) {
                        controller.say("Mueve el teléfono despacio hasta que se reconozca el lugar", isError = true)
                        return@detectTapGestures
                    }
                    if (points.size != 1) {
                        points = listOf(p)
                        label = null
                    } else {
                        val a = points[0]
                        val meters = controller.scanner.measure(a.x, a.y, p.x, p.y)
                        if (meters == null) {
                            points = emptyList()
                            controller.say("No hay una superficie reconocida en esos puntos", isError = true)
                        } else {
                            points = listOf(a, p)
                            label = "≈ ${format(meters)} · estimado"
                        }
                    }
                }
            },
        ) {
            drawMeasure(points, label, measurer)
            frameCorners()
        }
    }
}

private fun format(meters: Float): String =
    if (meters < 1f) String.format(Locale.ROOT, "%.1f cm", meters * 100) else String.format(Locale.ROOT, "%.2f m", meters)

private fun DrawScope.frameCorners() {
    val inset = 6.dp.toPx()
    corners(Offset(inset, inset), Size(size.width - 2 * inset, size.height - 2 * inset), Ink.Soft.copy(alpha = 0.7f), 22.dp.toPx(), 1.5.dp.toPx())
}

private fun DrawScope.drawMeasure(points: List<Offset>, label: String?, measurer: TextMeasurer) {
    if (points.size == 2) drawLine(Ink.Warn, points[0], points[1], 2.dp.toPx())
    for (p in points) {
        drawCircle(Ink.Bg, 7.dp.toPx(), p)
        drawCircle(Ink.Warn, 7.dp.toPx(), p, style = Stroke(2.dp.toPx()))
    }
    if (points.size == 2 && label != null) tag(measurer, label, (points[0] + points[1]) / 2f + Offset(10.dp.toPx(), 0f))
}

private fun DrawScope.tag(measurer: TextMeasurer, text: String, at: Offset) {
    val layout = measurer.measure(text, Type.Mono)
    val pad = 3.dp.toPx()
    val w = layout.size.width + 2 * pad
    val h = layout.size.height.toFloat()
    val x = at.x.coerceIn(0f, max(0f, size.width - w))
    val y = at.y.coerceIn(0f, max(0f, size.height - h))
    drawRect(Ink.Bg.copy(alpha = 0.78f), Offset(x, y), Size(w, h))
    drawText(layout, Ink.Warn, Offset(x + pad, y))
}
