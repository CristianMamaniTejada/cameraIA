package com.cameraia.app.ui

import android.os.SystemClock
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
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
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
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
import com.cameraia.app.contract.UploadState
import java.util.Locale
import kotlin.math.roundToInt
import kotlinx.coroutines.delay

@Composable
fun AppScreen(controller: AppController, onAskCamera: () -> Unit, onLocation: (Boolean) -> Unit) {
    val ui by controller.ui.collectAsStateWithLifecycle()
    val camera by controller.camera.state.collectAsStateWithLifecycle()
    val stats by controller.stats.collectAsStateWithLifecycle()

    Box(Modifier.fillMaxSize().background(Ink.Bg)) {
        if (!ui.cameraGranted) {
            PermissionScreen(onAskCamera)
        } else {
            BoxWithConstraints(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.systemBars.union(WindowInsets.displayCutout))) {
                val stageW = min(maxWidth, maxHeight * 9f / 16f)
                val stage = Modifier.align(Alignment.TopCenter).size(stageW, stageW * 16f / 9f)
                if (ui.mode == Mode.SCAN) {
                    // El escáner solo existe cuando ya tiene la cámara para él.
                    if (ui.scanReady) {
                        val scan by controller.scanner.state.collectAsStateWithLifecycle()
                        ScanStage(controller, scan, stage)
                    } else {
                        Box(stage, contentAlignment = Alignment.Center) { Text("Pasando la cámara al escáner…", style = Type.Small) }
                    }
                } else {
                    CameraStage(controller, ui, camera, stats, stage)
                }
                Column(Modifier.align(Alignment.TopCenter).fillMaxWidth()) {
                    TopBar(controller, ui)
                    Hud(controller, ui, camera, stats)
                }
                if (ui.mode != Mode.SCAN) SideRail(controller, ui, camera, Modifier.align(Alignment.CenterEnd).padding(end = 10.dp))
                BottomPanel(controller, ui, camera, onAskCamera, Modifier.align(Alignment.BottomCenter))
            }
            when (ui.sheet) {
                Sheet.NONE -> Unit
                Sheet.PAIR -> PairSheet(controller, ui)
                Sheet.LIBRARY -> LibrarySheet(controller)
                Sheet.SETTINGS -> SettingsSheet(controller, ui, onAskCamera, onLocation)
                Sheet.QUESTION -> QuestionSheet(controller, ui)
            }
            BackHandler(enabled = ui.sheet != Sheet.NONE) { controller.openSheet(Sheet.NONE) }
            BackHandler(enabled = ui.sheet == Sheet.NONE && ui.inspection != null) { controller.closeInspection() }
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
            "La cámara sirve para grabar, medir y dibujar el esqueleto. El micrófono registra golpes y voz para el análisis; " +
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

/** Lecturas en vivo. Solo muestra lo que existe; si falta un dato, lo dice. */
@Composable
private fun Hud(controller: AppController, ui: AppUi, camera: CameraUi, stats: FrameStats?) {
    val motion by controller.motion.state.collectAsStateWithLifecycle()
    Column(Modifier.padding(start = 16.dp, top = 2.dp)) {
        if (ui.mode != Mode.SCAN) {
            val frames = if (stats == null || !camera.open) "sin cuadros de análisis"
            else String.format(Locale.ROOT, "%d×%d  %.1f FPS", stats.width, stats.height, stats.fps)
            HudLine(frames)
            HudLine(String.format(Locale.ROOT, "zoom %.1f×", camera.zoom) + (camera.requestedFps?.let { "  video a $it FPS (pedido)" } ?: ""))
        }
        HudLine(orientation(motion))
        if (ui.location) HudLine(position(motion), Ink.Warn)
    }
}

private fun orientation(m: MotionState?): String =
    if (m == null) "orientación sin datos"
    else "guiñada ${m.yawDeg.roundToInt()}°  cabeceo ${m.pitchDeg.roundToInt()}°  alabeo ${m.rollDeg.roundToInt()}°"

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
private fun SideRail(controller: AppController, ui: AppUi, camera: CameraUi, modifier: Modifier) {
    Column(modifier, verticalArrangement = Arrangement.spacedBy(10.dp)) {
        if (camera.hasTorch) {
            IconAction(
                Glyph.TORCH, if (camera.torchOn) "Apagar linterna" else "Encender linterna",
                onClick = { controller.camera.setTorch(!camera.torchOn) }, active = camera.torchOn,
            )
        }
        IconAction(
            Glyph.HAND, if (ui.gestures) "Desactivar gestos" else "Activar gestos",
            onClick = {
                controller.setGestures(!ui.gestures)
                if (!ui.gestures) controller.say("Gestos: mano abierta, foto. Puño 1 s, grabar o detener. Pellizco y subir o bajar, zoom.")
            },
            active = ui.gestures,
        )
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
private fun BottomPanel(controller: AppController, ui: AppUi, camera: CameraUi, onAskCamera: () -> Unit, modifier: Modifier) {
    val message by controller.message.collectAsStateWithLifecycle()
    val visionError by controller.vision.error.collectAsStateWithLifecycle()
    val coreError by controller.core.error.collectAsStateWithLifecycle()
    val upload by controller.link.upload.collectAsStateWithLifecycle()
    var hiddenUpload by remember { mutableStateOf<UploadState?>(null) }

    message?.let { shown ->
        LaunchedEffect(shown) {
            delay(5000)
            controller.clearMessage(shown)
        }
    }
    Column(modifier.fillMaxWidth()) {
        Column(Modifier.padding(horizontal = 10.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            message?.let { Notice(it.text, if (it.isError) Ink.Error else Ink.Accent) }
            if (ui.mode != Mode.SCAN) {
                camera.error?.let { Notice(it, Ink.Error, "Reintentar", controller::retryCamera) }
                camera.notice?.let { Notice(it, Ink.Warn) }
                visionError?.let { if (ui.mode == Mode.SKELETON || ui.gestures) Notice("Visión: $it", Ink.Error) }
            }
            upload?.let { u -> if (u != hiddenUpload) UploadCard(u) { hiddenUpload = u } }
            ui.lastCaptureId?.let { id -> if (upload?.captureId != id) LastCaptureCard(controller, id) }
        }
        Spacer(Modifier.size(6.dp))
        Column(Modifier.fillMaxWidth().background(Ink.Panel.copy(alpha = 0.94f))) {
            Divider()
            ModeControls(controller, ui, coreError)
            ModeStrip(controller, ui)
            Row(
                Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                IconAction(Glyph.LIBRARY, "Grabaciones", { controller.openSheet(Sheet.LIBRARY) })
                IconAction(Glyph.PHOTO, "Tomar foto", controller::takePhoto, enabled = ui.mode != Mode.SCAN && camera.open)
                RecordButton(ui.rec, controller::toggleRecording)
                IconAction(
                    Glyph.FLIP, "Cambiar entre cámara trasera y frontal", controller::switchLens,
                    enabled = camera.canSwitch && ui.rec == Rec.IDLE && ui.mode != Mode.SCAN,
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

@Composable
private fun ModeStrip(controller: AppController, ui: AppUi) {
    Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 6.dp)) {
        for (mode in Mode.entries) {
            val blocked = ui.rec != Rec.IDLE && (mode == Mode.SCAN) != (ui.mode == Mode.SCAN)
            ModeTab(mode.label, selected = ui.mode == mode, enabled = !blocked) { controller.setMode(mode) }
        }
    }
}

@Composable
private fun ModeControls(controller: AppController, ui: AppUi, coreError: String?) {
    val pad = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 8.dp)
    when (ui.mode) {
        Mode.LIVE -> Unit
        Mode.SKELETON -> Column(pad) {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                ToggleChip("Manos", ui.hands, controller::setHands)
                ToggleChip("Cuerpo", ui.pose, controller::setPose)
                ToggleChip("Rostro", ui.face, controller::setFace)
            }
            Spacer(Modifier.size(6.dp))
            val track by controller.vision.track.collectAsStateWithLifecycle()
            val empty = track?.let(Skeleton::isEmpty) ?: true
            Text(if (empty) "Sin detección en la imagen" else "Líneas y ángulos estimados por modelo, sobre el plano de la imagen", style = Type.Small)
        }
        Mode.INSPECT -> InspectPanel(controller, ui, pad)
        Mode.TRACK -> Column(pad) {
            val tracked by controller.core.tracked.collectAsStateWithLifecycle()
            val t = tracked
            val text = when {
                coreError != null -> coreError
                t == null -> "Arrastra una caja alrededor del objeto"
                t.box == null -> "Objeto perdido. Arrastra otra caja para seguirlo"
                t.speedPx == null -> "Siguiendo el objeto"
                else -> "Velocidad en la imagen: ${t.speedPx.roundToInt()} px/s"
            }
            Text(text, style = Type.Body, color = if (coreError != null) Ink.Error else Ink.Text)
        }
        Mode.COUNT -> Row(pad, verticalAlignment = Alignment.CenterVertically) {
            val blobs by controller.core.blobs.collectAsStateWithLifecycle()
            var area by remember { mutableFloatStateOf(controller.core.minArea) }
            Column(Modifier.weight(1f)) {
                val count = blobs?.size
                Text(
                    coreError ?: if (count == null) "Contando…" else if (count == 1) "1 pieza" else "$count piezas",
                    style = Type.Title, color = if (coreError != null) Ink.Error else Ink.Text,
                )
                Text(String.format(Locale.ROOT, "Área mínima %.2f %% de la imagen", area * 100), style = Type.Small)
            }
            Stepper("área mínima", { area = (area / 2).coerceAtLeast(0.0001f); controller.core.minArea = area }) {
                area = (area * 2).coerceAtMost(0.2f); controller.core.minArea = area
            }
        }
        Mode.EDGES -> Row(pad, verticalAlignment = Alignment.CenterVertically) {
            var threshold by remember { mutableIntStateOf(controller.core.edgeThreshold) }
            Column(Modifier.weight(1f)) {
                Text(coreError ?: "Umbral $threshold", style = Type.Body, color = if (coreError != null) Ink.Error else Ink.Text)
                Text("Más bajo muestra más bordes", style = Type.Small)
            }
            Stepper("umbral", { threshold = (threshold - 10).coerceAtLeast(5); controller.core.edgeThreshold = threshold }) {
                threshold = (threshold + 10).coerceAtMost(255); controller.core.edgeThreshold = threshold
            }
        }
        Mode.SCAN -> if (ui.scanReady) Column(pad) {
            val scan by controller.scanner.state.collectAsStateWithLifecycle()
            val state = when {
                !scan.running -> scan.message ?: "Iniciando el escáner…"
                !scan.tracking -> "Mueve el teléfono despacio para reconocer el lugar"
                else -> String.format(Locale.ROOT, "%d puntos  recorrido %.1f m", scan.points, scan.pathLengthM)
            }
            Text(state, style = if (scan.tracking) Type.Mono else Type.Body)
            if (!scan.running) TextAction("Reintentar", controller::retryScan)
            else scan.message?.let { Text(it, style = Type.Small, color = Ink.Warn) }
            if (scan.tracking) Text("Sin mover el teléfono, toca dos puntos para medir la distancia (estimada por ARCore)", style = Type.Small)
        }
    }
}

@Composable
private fun Stepper(what: String, onLess: () -> Unit, onMore: () -> Unit) {
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        TextAction("−", onLess, Modifier.semantics { contentDescription = "Bajar $what" })
        TextAction("+", onMore, Modifier.semantics { contentDescription = "Subir $what" })
    }
}

@Composable
private fun InspectPanel(controller: AppController, ui: AppUi, modifier: Modifier) {
    val found = ui.inspection
    if (found == null) {
        Text("Toca la imagen para ampliar esa zona y leer su texto", style = Type.Body, modifier = modifier)
        return
    }
    Column(modifier) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("Recorte ampliado 2×", style = Type.Label, modifier = Modifier.weight(1f))
            IconAction(Glyph.CLOSE, "Cerrar recorte", controller::closeInspection)
        }
        Spacer(Modifier.size(6.dp))
        val image = remember(found.crop) { found.crop.asImageBitmap() }
        Image(image, "Recorte de la zona tocada", Modifier.fillMaxWidth().heightIn(max = 190.dp).border(1.dp, Ink.Line))
        Spacer(Modifier.size(8.dp))
        val text = when {
            found.error != null -> found.error
            found.text == null -> "Leyendo…"
            found.text.isEmpty() -> "No se encontró texto legible en esta zona"
            else -> found.text
        }
        SelectionContainer {
            Text(
                text, style = Type.Body, color = if (found.error != null) Ink.Error else Ink.Text,
                modifier = Modifier.heightIn(max = 110.dp).verticalScroll(rememberScrollState()),
            )
        }
    }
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
                Text("Grabación guardada", style = Type.Label)
                Text(id, style = Type.Mono, color = Ink.Soft)
            }
            TextAction("Mandar a la IA", { controller.sendToAi(id) }, primary = true)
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
