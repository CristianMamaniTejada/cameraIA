package com.cameraia.app.camera

import android.graphics.Bitmap
import android.util.Log
import com.cameraia.app.contract.Frame
import com.cameraia.app.motion.NativeCore
import java.nio.ByteBuffer
import kotlin.math.hypot
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

enum class NativeTask { NONE, TRACK, COUNT, EDGES }

/** Caja normalizada de la imagen. */
class NormBox(val x: Float, val y: Float, val w: Float, val h: Float) {
    val cx: Float get() = x + w / 2
    val cy: Float get() = y + h / 2
}

class TrailPoint(val tNs: Long, val x: Float, val y: Float)

/** [box] es null cuando el objeto se perdió; [confidence], hasta la primera medida del rastreador. [speedPx] son píxeles por segundo de la imagen de análisis. */
class TrackedObject(val box: NormBox?, val confidence: Float?, val speedPx: Float?, val trail: List<TrailPoint>)

/** Rastreo, conteo y bordes con el núcleo en Rust. [process] corre en el hilo de análisis. */
class NativeModes {
    private val _tracked = MutableStateFlow<TrackedObject?>(null)
    private val _blobs = MutableStateFlow<List<NormBox>?>(null)
    private val _edges = MutableStateFlow<Bitmap?>(null)
    private val _error = MutableStateFlow<String?>(null)
    val tracked: StateFlow<TrackedObject?> = _tracked.asStateFlow()
    /** null = todavía no se ha contado; lista vacía = se contó y no hay piezas. */
    val blobs: StateFlow<List<NormBox>?> = _blobs.asStateFlow()
    val edges: StateFlow<Bitmap?> = _edges.asStateFlow()
    val error: StateFlow<String?> = _error.asStateFlow()

    @Volatile var edgeThreshold = 60
    @Volatile var minArea = 0.001f
    @Volatile private var task = NativeTask.NONE
    @Volatile private var pendingBox: NormBox? = null

    // Estado propio del hilo de análisis.
    private var active = NativeTask.NONE
    private var pixels = ByteArray(0)
    private var tracking = false
    private var lostSinceNs = 0L
    private var lastRunNs = 0L
    private val trail = ArrayDeque<TrailPoint>()

    fun setTask(value: NativeTask) {
        task = value
        pendingBox = null
        _tracked.value = null
        _blobs.value = null
        _edges.value = null
        _error.value = null
    }

    fun follow(box: NormBox) {
        pendingBox = box
    }

    fun process(frame: Frame) {
        val now = task
        if (now != active) {
            active = now
            tracking = false
            trail.clear()
            lastRunNs = 0L
        }
        if (now == NativeTask.NONE) return
        try {
            if (!NativeCore.available) {
                _error.value = "El núcleo nativo no cargó en este equipo: este modo no funciona"
                return
            }
            when (now) {
                NativeTask.TRACK -> track(frame)
                NativeTask.COUNT -> if (due(frame.tNs, COUNT_EVERY_NS)) count(frame)
                NativeTask.EDGES -> if (due(frame.tNs, EDGES_EVERY_NS)) edges(frame)
                NativeTask.NONE -> Unit
            }
        } catch (e: Exception) {
            fail(e)
        } catch (e: LinkageError) {
            fail(e)
        }
    }

    private fun fail(e: Throwable) {
        Log.e("NativeModes", "Falló el núcleo nativo", e)
        _error.value = "Falló el núcleo nativo: ${e.message ?: e.javaClass.simpleName}"
        tracking = false
    }

    private fun due(tNs: Long, every: Long): Boolean {
        if (tNs - lastRunNs in 0 until every) return false
        lastRunNs = tNs
        return true
    }

    private fun rgba(bitmap: Bitmap): ByteArray {
        val size = bitmap.width * bitmap.height * 4
        if (pixels.size != size) pixels = ByteArray(size)
        bitmap.copyPixelsToBuffer(ByteBuffer.wrap(pixels))
        return pixels
    }

    private fun track(frame: Frame) {
        val w = frame.bitmap.width
        val h = frame.bitmap.height
        val start = pendingBox
        if (start != null) {
            pendingBox = null
            NativeCore.trackerInit(rgba(frame.bitmap), w, h, floatArrayOf(start.x, start.y, start.w, start.h))
            tracking = true
            lostSinceNs = 0L
            trail.clear()
            trail += TrailPoint(frame.tNs, start.cx, start.cy)
            publish(TrackedObject(start, null, null, trail.toList()))
            return
        }
        if (!tracking) return
        val r = NativeCore.trackerUpdate(rgba(frame.bitmap), w, h)
        if (r == null || r.size < 5) {
            if (lostSinceNs == 0L) lostSinceNs = frame.tNs
            if (frame.tNs - lostSinceNs > GIVE_UP_NS) tracking = false
            publish(TrackedObject(null, null, null, trail.toList()))
            return
        }
        lostSinceNs = 0L
        val box = NormBox(r[0], r[1], r[2], r[3])
        trail += TrailPoint(frame.tNs, box.cx, box.cy)
        while (trail.size > 2 && frame.tNs - trail.first().tNs > TRAIL_NS) trail.removeFirst()
        publish(TrackedObject(box, r[4], speed(w, h), trail.toList()))
    }

    /** Velocidad media de los últimos 200 ms, para no mostrar el ruido de un solo cuadro. */
    private fun speed(w: Int, h: Int): Float? {
        val end = trail.last()
        val from = trail.lastOrNull { end.tNs - it.tNs >= SPEED_WINDOW_NS } ?: return null
        return hypot((end.x - from.x) * w, (end.y - from.y) * h) / ((end.tNs - from.tNs) / 1e9f)
    }

    private fun publish(value: TrackedObject) {
        if (task == NativeTask.TRACK) _tracked.value = value
    }

    private fun count(frame: Frame) {
        val r = NativeCore.countBlobs(rgba(frame.bitmap), frame.bitmap.width, frame.bitmap.height, minArea)
        val boxes = List(r.size / 4) { i -> NormBox(r[i * 4], r[i * 4 + 1], r[i * 4 + 2], r[i * 4 + 3]) }
        if (task == NativeTask.COUNT) _blobs.value = boxes
    }

    private fun edges(frame: Frame) {
        val w = frame.bitmap.width
        val h = frame.bitmap.height
        val argb = NativeCore.edges(rgba(frame.bitmap), w, h, edgeThreshold)
        check(argb.size == w * h) { "El mapa de bordes tiene un tamaño inesperado" }
        if (task == NativeTask.EDGES) _edges.value = Bitmap.createBitmap(argb, w, h, Bitmap.Config.ARGB_8888)
    }

    private companion object {
        const val COUNT_EVERY_NS = 200_000_000L
        const val EDGES_EVERY_NS = 66_000_000L
        const val GIVE_UP_NS = 3_000_000_000L
        const val TRAIL_NS = 4_000_000_000L
        const val SPEED_WINDOW_NS = 200_000_000L
    }
}
