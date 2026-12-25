package com.cameraia.app.ui

import android.view.View
import android.view.ViewGroup
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.gestures.detectDragGestures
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
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.toSize
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.cameraia.app.camera.CameraUi
import com.cameraia.app.camera.Lens
import com.cameraia.app.camera.NormBox
import com.cameraia.app.contract.ScanState
import kotlin.math.abs
import kotlin.math.min

private fun View.detached(): View = also { (parent as? ViewGroup)?.removeView(it) }

/** Visor de la cámara con sus dibujos encima. Mide 9:16, igual que el video, así que se ve justo lo que se graba. */
@Composable
fun CameraStage(controller: AppController, ui: AppUi, camera: CameraUi, stats: FrameStats?, modifier: Modifier) {
    val track by controller.vision.track.collectAsStateWithLifecycle()
    val edges by controller.core.edges.collectAsStateWithLifecycle()
    val blobs by controller.core.blobs.collectAsStateWithLifecycle()
    val tracked by controller.core.tracked.collectAsStateWithLifecycle()
    val measurer = rememberTextMeasurer()
    val aspect = if (stats != null && stats.height > 0) stats.width.toFloat() / stats.height else 9f / 16f
    val mirror = camera.lens == Lens.FRONT
    var draft by remember(ui.mode) { mutableStateOf<Pair<Offset, Offset>?>(null) }
    val zoom by rememberUpdatedState(camera.zoom)
    val shownAspect by rememberUpdatedState(aspect)

    Box(modifier.clipToBounds()) {
        AndroidView(factory = { controller.camera.previewView.detached() }, modifier = Modifier.fillMaxSize())
        val input = when (ui.mode) {
            Mode.TRACK -> Modifier.pointerInput(mirror) {
                detectDragGestures(
                    onDragStart = { draft = it to it },
                    onDragCancel = { draft = null },
                    onDragEnd = {
                        draft?.let { (a, b) ->
                            val map = StageMap(size.toSize(), shownAspect, mirror)
                            val p = map.image(a)
                            val q = map.image(b)
                            val box = NormBox(min(p.x, q.x), min(p.y, q.y), abs(p.x - q.x), abs(p.y - q.y))
                            if (box.w >= MIN_BOX && box.h >= MIN_BOX) controller.core.follow(box)
                            else controller.say("Arrastra una caja más grande alrededor del objeto", isError = true)
                        }
                        draft = null
                    },
                ) { change, _ ->
                    draft = draft?.let { it.first to change.position }
                    change.consume()
                }
            }
            else -> Modifier
                .pointerInput(Unit) {
                    detectTransformGestures { _, _, factor, _ -> if (factor != 1f) controller.camera.setZoom(zoom * factor) }
                }
                .pointerInput(ui.mode, mirror) {
                    detectTapGestures { p ->
                        if (ui.mode == Mode.INSPECT) {
                            val at = StageMap(size.toSize(), shownAspect, mirror).image(p)
                            controller.inspect(at.x, at.y)
                        } else {
                            controller.camera.focus(p.x, p.y)
                        }
                    }
                }
        }
        Canvas(Modifier.fillMaxSize().then(input)) {
            val map = StageMap(size, aspect, mirror)
            when (ui.mode) {
                Mode.SKELETON -> {
                    val t = track
                    // Un resultado viejo no se dibuja: parecería una detección actual.
                    if (t != null && stats != null && stats.lastFrameNs - t.tNs < STALE_NS) {
                        drawTrack(t, map, measurer, ui.hands, ui.pose, ui.face)
                    }
                }
                Mode.EDGES -> edges?.let { drawEdges(it, map) }
                Mode.COUNT -> blobs?.let { drawBlobs(it, map, measurer) }
                Mode.TRACK -> {
                    tracked?.let { drawTracked(it, map, measurer) }
                    draft?.let { (a, b) -> drawDraft(a, b) }
                }
                else -> Unit
            }
            frameCorners()
        }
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
    if (meters < 1f) String.format(java.util.Locale.ROOT, "%.1f cm", meters * 100) else String.format(java.util.Locale.ROOT, "%.2f m", meters)

private fun androidx.compose.ui.graphics.drawscope.DrawScope.frameCorners() {
    val inset = 6.dp.toPx()
    corners(Offset(inset, inset), Size(size.width - 2 * inset, size.height - 2 * inset), Ink.Soft.copy(alpha = 0.7f), 22.dp.toPx(), 1.5.dp.toPx())
}

private const val MIN_BOX = 0.03f
private const val STALE_NS = 700_000_000L
