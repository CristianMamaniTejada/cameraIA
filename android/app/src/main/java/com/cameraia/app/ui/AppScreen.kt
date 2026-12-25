package com.cameraia.app.ui

import android.os.SystemClock
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBars
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.min
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.cameraia.app.camera.CameraUi
import com.cameraia.app.contract.LinkState
import com.cameraia.app.contract.MotionState
import com.cameraia.app.contract.ScanState
import com.cameraia.app.contract.UploadState
import java.util.Locale
import kotlin.math.roundToInt
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map

@Composable
fun AppScreen(controller: AppController, onAskCamera: () -> Unit, onLocation: (Boolean) -> Unit) {
    val ui by controller.ui.collectAsStateWithLifecycle()
    val camera by controller.camera.state.collectAsStateWithLifecycle()

    Box(Modifier.fillMaxSize().background(Ink.Bg)) {
        if (!ui.cameraGranted) {
            PermissionScreen(onAskCamera)
        } else {
            BoxWithConstraints(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.systemBars.union(WindowInsets.displayCutout))) {
                val stageW = min(maxWidth, maxHeight * 9f / 16f)
                val stage = Modifier.align(Alignment.TopCenter).size(stageW, stageW * 16f / 9f)
                when {
                    ui.mode == Mode.CAMERA -> CameraStage(controller, stage)
                    // El escáner solo existe cuando ya tiene la cámara para él.
                    ui.scanReady -> {
                        val scan by controller.scanner.state.collectAsStateWithLifecycle()
                        ScanStage(controller, scan, stage)
                    }
                    else -> Box(stage, contentAlignment = Alignment.Center) { Text("Pasando la cámara al escáner…", style = Type.Small) }
                }
                Column(Modifier.align(Alignment.TopCenter).fillMaxWidth()) {
                    TopBar(controller, ui)
                    Column(Modifier.padding(start = 16.dp, top = 2.dp)) {
                        if (ui.mode == Mode.CAMERA) LiveReading(controller)
                        if (ui.location) PlaceReading(controller)
                    }
                }
                if (ui.mode == Mode.CAMERA) SideRail(controller, camera, Modifier.align(Alignment.CenterEnd).padding(end = 10.dp))
                BottomPanel(controller, ui, camera, Modifier.align(Alignment.BottomCenter))
            }
            when (ui.sheet) {
                Sheet.NONE -> Unit
                Sheet.PAIR -> PairSheet(controller, ui)
                Sheet.LIBRARY -> LibrarySheet(controller, ui)
                Sheet.SETTINGS -> SettingsSheet(controller, ui, onAskCamera, onLocation)
                Sheet.QUESTION -> QuestionSheet(controller, ui)
            }
            BackHandler(enabled = ui.sheet != Sheet.NONE) { controller.openSheet(Sheet.NONE) }
        }
    }
}

@Composable
private fun PermissionScreen(onAskCamera: () -> Unit) {
    Column(
        Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.systemBars).padding(28.dp),
        verticalArrangement = Arrangement.Center,
    ) {
        Text("cameraIA necesita la cámara", style = Type.Title)
        Spacer(Modifier.size(12.dp))
        Text(
            "El teléfono es la cámara y tu PC hace el análisis. El micrófono registra golpes y voz en las grabaciones; " +
                "sin él se graba video mudo. Nada sale del teléfono hasta que emparejas tu PC.",
            style = Type.Body, color = Ink.Soft,
        )
        Spacer(Modifier.size(24.dp))
        TextAction("Permitir cámara y micrófono", onAskCamera, primary = true)
        Spacer(Modifier.size(12.dp))
        Text("Si ya los negaste, se abrirán los ajustes de Android para activarlos.", style = Type.Small)
    }
}

@Composable
private fun TopBar(controller: AppController, ui: AppUi) {
    val link by controller.link.state.collectAsStateWithLifecycle()
    val (color, text) = when (link) {
        LinkState.CONNECTED -> Ink.Accent to "PC conectada"
        LinkState.CONNECTING -> Ink.Warn to "Conectando…"
        LinkState.ERROR -> Ink.Error to "Error de enlace"
        LinkState.DISCONNECTED -> Ink.Soft to "Conectar PC"
    }
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Row(
            Modifier
                .heightIn(min = 48.dp)
                .clip(Corner)
                .background(Ink.Panel.copy(alpha = 0.82f))
                .border(1.dp, Ink.Line, Corner)
                .clickable(role = Role.Button) { controller.openSheet(Sheet.PAIR) }
                .padding(horizontal = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            GlyphIcon(Glyph.LINK, color, 18.dp)
            Spacer(Modifier.width(8.dp))
            Text(text, style = Type.Label)
        }
        Spacer(Modifier.weight(1f))
        if (ui.rec != Rec.IDLE) RecordingBadge(ui)
        Spacer(Modifier.weight(1f))
        IconAction(
            Glyph.QUESTION, if (ui.question.isBlank()) "Escribir pregunta para la IA" else "Editar pregunta para la IA",
            onClick = { controller.openSheet(Sheet.QUESTION) }, tint = if (ui.question.isBlank()) Ink.Text else Ink.Accent,
        )
    }
}

@Composable
private fun RecordingBadge(ui: AppUi) {
    var seconds by remember { mutableIntStateOf(0) }
    LaunchedEffect(ui.recSinceNs) {
        while (true) {
            seconds = ((SystemClock.elapsedRealtimeNanos() - ui.recSinceNs) / 1_000_000_000L).toInt().coerceAtLeast(0)
            delay(250)
        }
    }
    Row(
        Modifier.clip(Corner).background(Ink.Bg.copy(alpha = 0.85f)).border(1.dp, Ink.Error, Corner).padding(horizontal = 10.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.size(9.dp).clip(CircleShape).background(Ink.Error))
        Spacer(Modifier.width(8.dp))
        val text = when (ui.rec) {
            Rec.STARTING -> "Iniciando"
            Rec.STOPPING -> "Guardando"
            else -> String.format(Locale.ROOT, "%02d:%02d", seconds / 60, seconds % 60)
        }
        Text(text, style = Type.Mono)
        if (ui.location) {
            Spacer(Modifier.width(8.dp))
            GlyphIcon(Glyph.PIN, Ink.Warn, 14.dp)
            Text("ubicación", style = Type.Mono, color = Ink.Warn)
        }
    }
}

/** Medidas del video en vivo, dos veces por segundo. Está aparte para que solo se redibujen estas líneas. */
@Composable
private fun LiveReading(controller: AppController) {
    val stats by controller.streamer.stats.collectAsStateWithLifecycle()
    val s = stats
    if (s == null) {
        HudLine("sin video en vivo", Ink.Soft)
        return
    }
    HudLine(String.format(Locale.ROOT, "%s %d×%d  %.0f FPS enviados", if (s.codec == "h264") "H.264" else "JPEG", s.width, s.height, s.fps))
    val encode = s.encodeMs?.let { String.format(Locale.ROOT, "compresión %.0f ms", it) } ?: "compresión sin datos"
    HudLine("$encode  saltados ${s.skipped}/s", if (s.skipped > 0) Ink.Warn else Ink.Text)
}

@Composable
private fun PlaceReading(controller: AppController) {
    // La orientación cambia 15 veces por segundo; aquí solo interesa la posición.
    val places = remember(controller) { controller.motion.state.map(::position).distinctUntilChanged() }
    val place by places.collectAsStateWithLifecycle(initialValue = position(null))
    HudLine(place, Ink.Warn)
}

private fun position(m: MotionState?): String {
    val lat = m?.lat
    val lon = m?.lon
    if (lat == null || lon == null) return "ubicación activa, sin señal todavía"
    val error = m.accuracyM?.let { " ±${it.roundToInt()} m" } ?: ""
    return String.format(Locale.ROOT, "%.5f, %.5f", lat, lon) + error
}

@Composable
private fun HudLine(text: String, color: Color = Ink.Text) {
    Text(text, style = Type.Mono, color = color, modifier = Modifier.background(Ink.Bg.copy(alpha = 0.6f)).padding(horizontal = 4.dp, vertical = 1.dp))
}

@Composable
private fun SideRail(controller: AppController, camera: CameraUi, modifier: Modifier) {
    Column(modifier, verticalArrangement = Arrangement.spacedBy(10.dp)) {
        if (camera.hasTorch) {
            IconAction(
                Glyph.TORCH, if (camera.torchOn) "Apagar linterna" else "Encender linterna",
                onClick = { controller.camera.setTorch(!camera.torchOn) }, active = camera.torchOn,
            )
        }
        if (camera.maxZoom > camera.minZoom) {
            val steps = listOf(1f, 2f, 5f).filter { it in camera.minZoom..camera.maxZoom }
            val next = steps.firstOrNull { it > camera.zoom + 0.05f } ?: steps.firstOrNull() ?: camera.minZoom
            Box(
                Modifier
                    .size(48.dp)
                    .clip(CircleShape)
                    .background(Ink.Panel.copy(alpha = 0.82f))
                    .border(1.dp, Ink.Line, CircleShape)
                    .clickable(role = Role.Button, onClickLabel = "Cambiar zoom") { controller.camera.setZoom(next) },
                contentAlignment = Alignment.Center,
            ) { Text(String.format(Locale.ROOT, "%.1f×", camera.zoom), style = Type.Mono) }
        }
    }
}

@Composable
private fun BottomPanel(controller: AppController, ui: AppUi, camera: CameraUi, modifier: Modifier) {
    val message by controller.message.collectAsStateWithLifecycle()
    val upload by controller.link.upload.collectAsStateWithLifecycle()
    var hiddenUpload by remember { mutableStateOf<UploadState?>(null) }
    val scanning = ui.mode == Mode.SCAN

    message?.let { shown ->
        LaunchedEffect(shown) {
            delay(5000)
            controller.clearMessage(shown)
        }
    }
    Column(modifier.fillMaxWidth()) {
        Column(Modifier.padding(horizontal = 10.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            message?.let { Notice(it.text, if (it.isError) Ink.Error else Ink.Accent) }
            if (!scanning) {
                camera.error?.let { Notice(it, Ink.Error, "Reintentar", controller::retryCamera) }
                camera.notice?.let { Notice(it, Ink.Warn) }
            }
            upload?.let { u -> if (u != hiddenUpload) UploadCard(u) { hiddenUpload = u } }
            ui.lastCaptureId?.let { id -> if (upload?.captureId != id) LastCaptureCard(controller, id) }
        }
        Spacer(Modifier.size(6.dp))
        Column(Modifier.fillMaxWidth().background(Ink.Panel.copy(alpha = 0.94f))) {
            Divider()
            if (scanning) ScanPanel(controller, ui)
            Row(
                Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                IconAction(Glyph.LIBRARY, "Grabaciones", { controller.openSheet(Sheet.LIBRARY) })
                IconAction(Glyph.PHOTO, "Tomar foto", controller::takePhoto, enabled = !scanning && camera.open)
                RecordButton(ui.rec, controller::toggleRecording)
                IconAction(
                    Glyph.FLIP, "Cambiar entre cámara trasera y frontal", controller::switchLens,
                    enabled = camera.canSwitch && ui.rec == Rec.IDLE && !scanning,
                )
                IconAction(Glyph.SETTINGS, "Ajustes", { controller.openSheet(Sheet.SETTINGS) })
            }
        }
    }
}

@Composable
private fun RecordButton(rec: Rec, onClick: () -> Unit) {
    val recording = rec == Rec.STARTING || rec == Rec.RECORDING
    Box(
        Modifier
            .size(68.dp)
            .clip(CircleShape)
            .border(3.dp, Ink.Text, CircleShape)
            .clickable(enabled = rec != Rec.STOPPING, role = Role.Button, onClick = onClick)
            .semantics { contentDescription = if (recording) "Detener grabación" else "Grabar" },
        contentAlignment = Alignment.Center,
    ) {
        Box(
            Modifier
                .size(if (recording) 26.dp else 52.dp)
                .clip(if (recording) RoundedCornerShape(5.dp) else CircleShape)
                .background(if (rec == Rec.STOPPING) Ink.Soft else Ink.Error),
        )
    }
}

/** Estado del escaneo que pidió la PC, y la salida desde el propio teléfono. */
@Composable
private fun ScanPanel(controller: AppController, ui: AppUi) {
    Row(Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text("Escaneo 3D", style = Type.Label)
            if (ui.scanReady) {
                val scan by controller.scanner.state.collectAsStateWithLifecycle()
                ScanReading(scan, controller::retryScan)
            } else {
                Text("Preparando la cámara…", style = Type.Small)
            }
        }
        Spacer(Modifier.width(10.dp))
        TextAction("Salir", controller::leaveScan, enabled = ui.rec == Rec.IDLE)
    }
}

@Composable
private fun ScanReading(scan: ScanState, onRetry: () -> Unit) {
    val state = when {
        !scan.running -> scan.message ?: "Iniciando el escáner…"
        !scan.tracking -> "Mueve el teléfono despacio para reconocer el lugar"
        else -> String.format(Locale.ROOT, "%d puntos  recorrido %.1f m", scan.points, scan.pathLengthM)
    }
    Text(state, style = if (scan.tracking) Type.Mono else Type.Small)
    if (!scan.running) TextAction("Reintentar", onRetry)
    else scan.message?.let { Text(it, style = Type.Small, color = Ink.Warn) }
    if (scan.tracking) Text("Sin mover el teléfono, toca dos puntos para medir la distancia (estimada por ARCore)", style = Type.Small)
}

@Composable
fun Notice(text: String, color: Color, action: String? = null, onAction: () -> Unit = {}) {
    Row(
        Modifier
            .fillMaxWidth()
            .clip(Corner)
            .background(Ink.Bg.copy(alpha = 0.92f))
            .border(1.dp, color, Corner)
            .padding(horizontal = 12.dp, vertical = 8.dp)
            .semantics { liveRegion = LiveRegionMode.Polite },
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(text, style = Type.Small, color = Ink.Text, modifier = Modifier.weight(1f))
        if (action != null) {
            Spacer(Modifier.width(8.dp))
            TextAction(action, onAction)
        }
    }
}

@Composable
private fun LastCaptureCard(controller: AppController, id: String) {
    Card {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text("Grabación guardada en el teléfono", style = Type.Label)
                Text(id, style = Type.Mono, color = Ink.Soft)
            }
            TextAction("Mandar a la PC", { controller.sendToPc(id) }, primary = true)
            Spacer(Modifier.width(8.dp))
            IconAction(Glyph.CLOSE, "Cerrar aviso", controller::dismissLastCapture)
        }
    }
}

@Composable
fun UploadCard(upload: UploadState, onHide: (() -> Unit)?) {
    Card {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                val title = when {
                    upload.error != null -> "No se envió la grabación"
                    upload.done -> "Grabación recibida en la PC"
                    else -> "Enviando a la PC"
                }
                Text(title, style = Type.Label, color = if (upload.error != null) Ink.Error else Ink.Text)
                val detail = when {
                    upload.error != null -> upload.error
                    upload.done -> "En Claude escribe: analiza ${upload.captureId}"
                    upload.total > 0 -> "${byteText(upload.sent)} de ${byteText(upload.total)}"
                    else -> "Preparando…"
                }
                Text(detail, style = Type.Small)
                if (!upload.done && upload.error == null) {
                    Spacer(Modifier.size(8.dp))
                    if (upload.total > 0) {
                        LinearProgressIndicator(
                            progress = { (upload.sent.toFloat() / upload.total).coerceIn(0f, 1f) },
                            modifier = Modifier.fillMaxWidth(), color = Ink.Accent, trackColor = Ink.Line,
                        )
                    } else {
                        LinearProgressIndicator(Modifier.fillMaxWidth(), color = Ink.Accent, trackColor = Ink.Line)
                    }
                }
            }
            if (onHide != null && (upload.done || upload.error != null)) {
                Spacer(Modifier.width(8.dp))
                IconAction(Glyph.CLOSE, "Cerrar aviso", onHide)
            }
        }
    }
}

@Composable
fun Card(content: @Composable () -> Unit) {
    Box(
        Modifier.fillMaxWidth().clip(Corner).background(Ink.Panel).border(1.dp, Ink.Line, Corner).padding(12.dp),
    ) { content() }
}

fun byteText(bytes: Long): String = when {
    bytes >= 1_000_000_000 -> String.format(Locale.ROOT, "%.2f GB", bytes / 1e9)
    bytes >= 1_000_000 -> String.format(Locale.ROOT, "%.1f MB", bytes / 1e6)
    else -> String.format(Locale.ROOT, "%.0f kB", bytes / 1e3)
}
