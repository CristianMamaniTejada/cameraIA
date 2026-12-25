package com.cameraia.app.contract

import android.graphics.Bitmap
import android.view.View
import java.io.File
import kotlinx.coroutines.flow.StateFlow

/** Contrato entre las partes de la app. Ver docs/ARQUITECTURA.md. Solo lo edita el integrador. */

/** Cuadro vertical, sin espejo. El receptor no guarda [bitmap] después de volver de la llamada: si lo necesita, lo copia. */
class Frame(val tNs: Long, val bitmap: Bitmap)

class Hand(val side: String, val score: Float, val pts: List<FloatArray>)
class FaceData(val pts: List<FloatArray>, val blinkL: Float, val blinkR: Float)

/** Puntos normalizados 0..1. [pose] trae x, y, z, visibilidad. */
class TrackData(val tNs: Long, val hands: List<Hand>, val pose: List<FloatArray>?, val face: FaceData?)

enum class Gesture { NONE, PINCH, OPEN_HAND, FIST }

data class VisionOptions(val hands: Boolean = true, val pose: Boolean = false, val face: Boolean = false)

/** Agente 2, paquete vision: clase `VisionEngineImpl(context: Context)`. */
interface VisionEngine {
    val track: StateFlow<TrackData?>
    val gesture: StateFlow<Gesture>
    val error: StateFlow<String?>
    fun setOptions(options: VisionOptions)
    /** Se llama desde el hilo de análisis de la cámara. Descarta cuadros si va atrasado; no bloquea. */
    fun submit(frame: Frame)
    /** Escribe track.jsonl en [dir] hasta [stopLog]. */
    fun startLog(dir: File)
    fun stopLog()
    fun close()
}

enum class LinkState { DISCONNECTED, CONNECTING, CONNECTED, ERROR }
data class UploadState(val captureId: String, val sent: Long, val total: Long, val done: Boolean, val error: String?)

/** Agente 2, paquete link: clase `PcLinkImpl(context: Context)`. */
interface PcLink {
    val state: StateFlow<LinkState>
    val message: StateFlow<String?>
    val upload: StateFlow<UploadState?>
    /** Acciones pedidas desde el panel: record_start, record_stop, snapshot. Se invoca en el hilo principal. */
    var onCommand: ((String) -> Unit)?
    /** Devuelve false si el texto del QR no es válido. */
    fun pair(qrText: String): Boolean
    fun disconnect()
    /** Vista previa en vivo. Descarta cuadros si la red va lenta; no bloquea. */
    fun sendPreview(frame: Frame)
    fun sendTrack(track: TrackData)
    fun sendStatus(recording: Boolean, mode: String)
    /** Sube todos los archivos de [dir]; el nombre de la carpeta es el id. Conserva los archivos locales. */
    fun uploadCapture(dir: File)
    fun close()
}

data class MotionState(
    val yawDeg: Float, val pitchDeg: Float, val rollDeg: Float,
    val lat: Double?, val lon: Double?, val accuracyM: Float?,
)

/** Agente 3, paquete motion: clase `MotionRecorderImpl(context: Context)`. */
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
 * Agente 3, paquete motion: clase `SpaceScannerImpl(activity: Activity)`. Usa ARCore, que toma la cámara en exclusiva:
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

/** Agente 3, paquete motion: `object NativeCore : CoreMath`, sobre libcameraia_core.so, con error claro si no carga. */
interface CoreMath {
    val available: Boolean
    /** Mapa de bordes: entra RGBA (w*h*4) y sale ARGB por píxel, acento sobre transparente. */
    fun edges(rgba: ByteArray, w: Int, h: Int, threshold: Int): IntArray
    /** Cajas [x,y,w,h] normalizadas de piezas separadas del fondo, de área mínima [minArea] (fracción de la imagen). */
    fun countBlobs(rgba: ByteArray, w: Int, h: Int, minArea: Float): FloatArray
    /** Inicia el seguimiento de una caja normalizada. */
    fun trackerInit(rgba: ByteArray, w: Int, h: Int, box: FloatArray)
    /** Devuelve [x,y,w,h,confianza], o null si se perdió. */
    fun trackerUpdate(rgba: ByteArray, w: Int, h: Int): FloatArray?
    /** Suaviza puntos (One Euro). [key] separa series distintas. */
    fun smooth(key: Int, tNs: Long, values: FloatArray): FloatArray
}
