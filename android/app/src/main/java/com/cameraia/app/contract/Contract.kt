package com.cameraia.app.contract

import android.view.View
import java.io.File
import kotlinx.coroutines.flow.StateFlow

/** Contrato entre las partes de la app. Ver docs/ARQUITECTURA.md: el celular es la cámara y la PC hace el análisis. */

enum class LinkState { DISCONNECTED, CONNECTING, CONNECTED, ERROR }
data class UploadState(val captureId: String, val sent: Long, val total: Long, val done: Boolean, val error: String?)

/** Orden del panel de la PC. */
sealed interface PcCommand {
    data object RecordStart : PcCommand
    data object RecordStop : PcCommand
    data object Snapshot : PcCommand
    data object SwitchLens : PcCommand
    data object ScanStart : PcCommand
    data object ScanStop : PcCommand
    data class Torch(val on: Boolean) : PcCommand
    data class Zoom(val ratio: Float) : PcCommand
    data class Question(val text: String) : PcCommand
}

/** Lo que el panel sabe del celular. [width] y [height] son los de la imagen ya vertical; 0 si todavía no hay video. */
data class PhoneStatus(
    val scanMode: Boolean,
    val recording: Boolean,
    val capture: String?,
    val lens: String,
    val canSwitch: Boolean,
    val hasTorch: Boolean,
    val torch: Boolean,
    val zoom: Float,
    val minZoom: Float,
    val maxZoom: Float,
    val codec: String,
    val width: Int,
    val height: Int,
    /** Cuadros enviados en el último segundo, medidos. */
    val fps: Int,
    val error: String?,
    /** Solo en modo escaneo. */
    val scan: ScanState?,
)

/** Paquete link: clase `PcLinkImpl(context: Context)`. */
interface PcLink {
    val state: StateFlow<LinkState>
    val message: StateFlow<String?>
    val upload: StateFlow<UploadState?>
    /** Se invoca en el hilo principal. */
    var onCommand: ((PcCommand) -> Unit)?
    /** El panel necesita un cuadro clave. Se invoca en cualquier hilo y no debe bloquear. */
    var onKeyframe: (() -> Unit)?
    /** Devuelve false si el texto del QR no es válido. */
    fun pair(qrText: String): Boolean
    fun disconnect()
    /** False si hay demasiado video sin confirmar. Se consulta antes de comprimir: un cuadro ya comprimido no se tira. */
    fun hasRoom(): Boolean
    /** [message] es el binario completo del contrato, con su cabecera. No bloquea. False si no se pudo mandar. */
    fun sendVideo(message: ByteArray, tNs: Long): Boolean
    fun sendStatus(status: PhoneStatus)
    /** Sube todos los archivos de [dir]; el nombre de la carpeta es el id. Conserva los archivos locales. */
    fun uploadCapture(dir: File)
    fun close()
}

data class MotionState(
    val yawDeg: Float, val pitchDeg: Float, val rollDeg: Float,
    val lat: Double?, val lon: Double?, val accuracyM: Float?,
)

/** Paquete motion: clase `MotionRecorderImpl(context: Context)`. */
interface MotionRecorder {
    val state: StateFlow<MotionState?>
    fun start()
    fun stop()
    /** Requiere que el permiso ya esté concedido; si no lo está, no hace nada. */
    fun setLocationEnabled(enabled: Boolean)
    /** Escribe sensors.jsonl y, si procede, location.jsonl. */
    fun startLog(dir: File)
    fun stopLog()
}

data class ScanState(
    val supported: Boolean, val running: Boolean, val tracking: Boolean,
    val points: Int, val pathLengthM: Float, val message: String?,
)

/**
 * Paquete motion: clase `SpaceScannerImpl(activity: Activity)`. Usa ARCore, que toma la cámara en exclusiva:
 * la interfaz cierra CameraX antes de llamar a [start].
 */
interface SpaceScanner {
    val state: StateFlow<ScanState>
    /** Vista con la cámara y los puntos dibujados. */
    val view: View
    fun start()
    /** Escribe path.jsonl, cloud.ply, kf_*.jpg y keyframes.jsonl en [dir]. */
    fun startLog(dir: File)
    fun stopLog()
    /** Distancia en metros entre dos toques de la vista, o null si no hay superficie. */
    fun measure(x1: Float, y1: Float, x2: Float, y2: Float): Float?
    fun stop()
}
