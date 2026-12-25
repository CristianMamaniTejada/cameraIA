package com.cameraia.app.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.cameraia.app.camera.LocalCapture
import com.cameraia.app.contract.LinkState
import java.util.Locale

/** Hoja a pantalla completa. [alpha] menor que 1 deja ver la cámara detrás. */
@Composable
private fun FullSheet(title: String, onClose: () -> Unit, alpha: Float = 1f, content: @Composable ColumnScope.() -> Unit) {
    Column(
        Modifier
            .fillMaxSize()
            .background(Ink.Bg.copy(alpha = alpha))
            // Los toques no deben llegar a la cámara que queda debajo.
            .clickable(interactionSource = remember { MutableInteractionSource() }, indication = null, onClick = {})
            .windowInsetsPadding(WindowInsets.safeDrawing),
    ) {
        Row(Modifier.fillMaxWidth().padding(start = 18.dp, end = 10.dp, top = 6.dp, bottom = 6.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(title, style = Type.Title, modifier = Modifier.weight(1f))
            IconAction(Glyph.CLOSE, "Cerrar", onClose)
        }
        Divider()
        content()
    }
}

@Composable
fun PairSheet(controller: AppController, ui: AppUi) {
    val state by controller.link.state.collectAsStateWithLifecycle()
    val message by controller.link.message.collectAsStateWithLifecycle()
    FullSheet("Conectar PC", { controller.openSheet(Sheet.NONE) }, alpha = 0.35f) {
        Box(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) {
            if (state != LinkState.CONNECTED) {
                androidx.compose.foundation.Canvas(Modifier.size(240.dp)) {
                    corners(Offset.Zero, Size(size.width, size.height), Ink.Accent, 36.dp.toPx(), 3.dp.toPx())
                }
            }
        }
        Column(Modifier.fillMaxWidth().background(Ink.Panel).padding(18.dp)) {
            when (state) {
                LinkState.CONNECTED -> Text("La PC está conectada y recibe el video en vivo.", style = Type.Body)
                LinkState.CONNECTING -> Text("Conectando con la PC…", style = Type.Body)
                else -> Text(
                    "En la PC, inicia el servidor y abre http://127.0.0.1:8080. Apunta la cámara al código QR del panel. " +
                        "El teléfono y la PC deben estar en la misma red.",
                    style = Type.Body,
                )
            }
            val problem = ui.pairError ?: message.takeIf { state == LinkState.ERROR }
            if (problem != null) {
                Spacer(Modifier.size(8.dp))
                Text(problem, style = Type.Body, color = Ink.Error)
            }
            if (state == LinkState.CONNECTED || state == LinkState.CONNECTING) {
                Spacer(Modifier.size(12.dp))
                TextAction("Desconectar", controller.link::disconnect)
            }
        }
    }
}

@Composable
fun SettingsSheet(controller: AppController, ui: AppUi, onAskMic: () -> Unit, onLocation: (Boolean) -> Unit) {
    FullSheet("Ajustes", { controller.openSheet(Sheet.NONE) }) {
        Column(Modifier.verticalScroll(rememberScrollState()).padding(horizontal = 18.dp, vertical = 8.dp)) {
            SettingRow(
                "Mandar cada grabación a la PC", "Al terminar de grabar, si la PC está conectada. El teléfono conserva su copia.",
                ui.autoUpload, onChange = controller::setAutoUpload,
            )
            Divider()
            SettingRow(
                "Ubicación de este teléfono", "Se guarda en la grabación con el error del GPS. Mientras grabas se indica en pantalla.",
                ui.location, onChange = onLocation,
            )
            Divider()
            SettingRow(
                "Grabar a 60 FPS", "Da más detalle al movimiento rápido, pero necesita más luz y calienta el teléfono. El video en vivo sigue a 30.",
                ui.prefer60, enabled = ui.rec == Rec.IDLE, onChange = controller::setPrefer60,
            )
            Divider()
            Spacer(Modifier.size(14.dp))
            Text("Durante la grabación", style = Type.Label)
            Spacer(Modifier.size(4.dp))
            Text(
                "Se registran los sensores de movimiento del teléfono junto al video. El esqueleto y el resto del análisis los hace la PC.",
                style = Type.Small,
            )
            if (controller.micMissing) {
                Spacer(Modifier.size(14.dp))
                Notice("Sin permiso de micrófono: los videos no tienen audio.", Ink.Warn, "Permitir", onAskMic)
            }
        }
    }
}

@Composable
fun QuestionSheet(controller: AppController, ui: AppUi) {
    val field = rememberTextFieldState(ui.question)
    FullSheet("Pregunta para la IA", { controller.openSheet(Sheet.NONE) }) {
        QuestionEditor(field, "Guardar") {
            controller.setQuestion(field.text.toString())
            controller.openSheet(Sheet.NONE)
        }
    }
}

@Composable
private fun QuestionEditor(field: TextFieldState, action: String, onSave: () -> Unit) {
    Column(Modifier.verticalScroll(rememberScrollState()).padding(18.dp)) {
        Text(
            "Escribe qué quieres comprobar. Por ejemplo: ¿a qué velocidad cae la pelota?, ¿cuántas piezas hay en la mesa?",
            style = Type.Small,
        )
        Spacer(Modifier.size(12.dp))
        QuestionField(field)
        Spacer(Modifier.size(12.dp))
        TextAction(action, onSave, Modifier.fillMaxWidth(), primary = true)
        Spacer(Modifier.size(8.dp))
        Text("La pregunta viaja con la grabación. El análisis se hace después, en la PC.", style = Type.Small)
    }
}

@Composable
fun LibrarySheet(controller: AppController, ui: AppUi) {
    val captures by controller.captures.collectAsStateWithLifecycle()
    val upload by controller.link.upload.collectAsStateWithLifecycle()
    var deleting by remember { mutableStateOf<LocalCapture?>(null) }
    var editing by remember { mutableStateOf<LocalCapture?>(null) }

    editing?.let { capture ->
        val field = rememberTextFieldState(capture.question)
        FullSheet("Pregunta de ${capture.id}", { editing = null }) {
            QuestionEditor(field, "Guardar en la grabación") {
                controller.setCaptureQuestion(capture.id, field.text.toString())
                editing = null
            }
        }
        return
    }

    FullSheet("Grabaciones del teléfono", { controller.openSheet(Sheet.NONE) }) {
        if (captures.isEmpty()) {
            Text("Todavía no hay grabaciones. Graba un video y aparecerá aquí.", style = Type.Body, color = Ink.Soft, modifier = Modifier.padding(18.dp))
        }
        LazyColumn(Modifier.weight(1f), contentPadding = androidx.compose.foundation.layout.PaddingValues(12.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            items(captures, key = { it.id }) { capture ->
                val current = upload?.takeIf { it.captureId == capture.id }
                val sending = current != null && !current.done && current.error == null
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Card {
                        Column {
                            Text(capture.id, style = Type.Mono)
                            Spacer(Modifier.size(4.dp))
                            Text(describe(capture), style = Type.Small)
                            if (capture.meta != null) {
                                val sent = capture.id in ui.sentIds
                                Text(if (sent) "Recibida en la PC" else "Pendiente de mandar a la PC", style = Type.Small, color = if (sent) Ink.Accent else Ink.Warn)
                            }
                            if (capture.question.isNotBlank()) {
                                Spacer(Modifier.size(4.dp))
                                Text("“${capture.question}”", style = Type.Body, maxLines = 3)
                            }
                            Spacer(Modifier.size(10.dp))
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                TextAction("Mandar a la PC", { controller.sendToPc(capture.id) }, primary = true, enabled = capture.meta != null && !sending)
                                Spacer(Modifier.width(8.dp))
                                TextAction("Pregunta", { editing = capture }, enabled = capture.meta != null && !sending)
                                Spacer(Modifier.weight(1f))
                                IconAction(Glyph.TRASH, "Borrar ${capture.id}", { deleting = capture }, enabled = !sending, tint = Ink.Error)
                            }
                        }
                    }
                    current?.let { UploadCard(it, null) }
                }
            }
        }
    }

    deleting?.let { capture ->
        AlertDialog(
            onDismissRequest = { deleting = null },
            title = { Text("¿Borrar esta grabación?", style = Type.Title) },
            text = {
                Text("Se borrará ${capture.id} (${byteText(capture.bytes)}) del teléfono y no se puede recuperar. La copia que ya esté en la PC no se toca.", style = Type.Body)
            },
            confirmButton = {
                TextAction("Borrar", {
                    deleting = null
                    controller.deleteCapture(capture.id)
                }, danger = true, primary = true)
            },
            dismissButton = { TextAction("Conservar", { deleting = null }) },
            containerColor = Ink.Panel,
        )
    }
}

private fun describe(capture: LocalCapture): String {
    if (capture.meta == null) return "Incompleta: falta meta.json · ${byteText(capture.bytes)}"
    val kind = if (capture.isScan) "Escaneo 3D" else "Video"
    val time = capture.durationMs?.let { String.format(Locale.ROOT, "%d:%02d", it / 60000, it / 1000 % 60) } ?: "duración desconocida"
    return "$kind · $time · ${byteText(capture.bytes)}"
}
