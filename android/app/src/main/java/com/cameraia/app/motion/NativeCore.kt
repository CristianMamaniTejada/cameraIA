package com.cameraia.app.motion

import com.cameraia.app.contract.CoreMath
import java.nio.Buffer
import java.nio.ByteBuffer
import java.nio.ByteOrder

/**
 * Puente con `libcameraia_core.so` (rust/core/src/jni.rs). Los datos cruzan en búferes directos que se reutilizan.
 *
 * Si la biblioteca no carga, [available] es false, [loadError] dice por qué y las funciones devuelven resultados vacíos;
 * [smooth] devuelve los valores sin suavizar. Las llamadas se serializan, así que puede usarse desde varios hilos.
 */
object NativeCore : CoreMath {
    private const val MAX_BLOBS = 1024
    private const val MAX_VALUES = 4096
    private const val MAX_SIDE = 8192

    private val lock = Any()
    private var input: ByteBuffer = direct(0)
    private var pixels: ByteBuffer = direct(0)
    private val small: ByteBuffer = direct(MAX_BLOBS * 4 * 4)

    val loadError: String? = try {
        System.loadLibrary("cameraia_core")
        null
    } catch (e: LinkageError) {
        "No cargó libcameraia_core.so: ${e.message}"
    } catch (e: SecurityException) {
        "No cargó libcameraia_core.so: ${e.message}"
    }

    override val available: Boolean = loadError == null

    /** [threshold] es el salto de brillo mínimo del borde, de 1 a 255. Devuelve w*h colores, o vacío si hay un error. */
    override fun edges(rgba: ByteArray, w: Int, h: Int, threshold: Int): IntArray = synchronized(lock) {
        if (!load(rgba, w, h)) return IntArray(0)
        val bytes = w * h * 4
        if (pixels.capacity() < bytes) pixels = direct(bytes)
        if (nEdges(input, w, h, threshold, pixels) != 0) return IntArray(0)
        rewind(pixels)
        IntArray(w * h).also { pixels.asIntBuffer().get(it) }
    }

    override fun countBlobs(rgba: ByteArray, w: Int, h: Int, minArea: Float): FloatArray = synchronized(lock) {
        if (!load(rgba, w, h)) return FloatArray(0)
        val count = nBlobs(input, w, h, minArea, small)
        if (count <= 0) FloatArray(0) else readFloats(count * 4)
    }

    /** Si la caja no tiene nada que seguir (zona lisa o vacía), el siguiente [trackerUpdate] devuelve null. */
    override fun trackerInit(rgba: ByteArray, w: Int, h: Int, box: FloatArray): Unit = synchronized(lock) {
        if (box.size >= 4 && load(rgba, w, h)) {
            nTrackerInit(input, w, h, box[0], box[1], box[2], box[3])
        }
    }

    /**
     * La confianza es la correlación con el aspecto aprendido, de 0 a 1, rebajada si hay otra zona muy parecida.
     * Tras una pérdida se puede seguir llamando: devuelve null hasta que el objeto reaparece cerca de donde estaba.
     */
    override fun trackerUpdate(rgba: ByteArray, w: Int, h: Int): FloatArray? = synchronized(lock) {
        if (!load(rgba, w, h)) return null
        if (nTrackerUpdate(input, w, h, small) == 1) readFloats(5) else null
    }

    /** Ajustado para coordenadas normalizadas 0..1. Un hueco de más de medio segundo reinicia la serie. */
    override fun smooth(key: Int, tNs: Long, values: FloatArray): FloatArray = synchronized(lock) {
        if (!available || values.isEmpty() || values.size > MAX_VALUES) return values.copyOf()
        rewind(small)
        small.asFloatBuffer().put(values)
        if (nSmooth(key, tNs, small, values.size) == 0) readFloats(values.size) else values.copyOf()
    }

    /** Copia el cuadro al búfer directo. Devuelve false si no hay biblioteca o las medidas no cuadran. */
    private fun load(rgba: ByteArray, w: Int, h: Int): Boolean {
        if (!available || w !in 1..MAX_SIDE || h !in 1..MAX_SIDE) return false
        val bytes = w * h * 4
        if (rgba.size < bytes) return false
        if (input.capacity() < bytes) input = direct(bytes)
        rewind(input)
        input.put(rgba, 0, bytes)
        return true
    }

    private fun readFloats(count: Int): FloatArray {
        rewind(small)
        return FloatArray(count).also { small.asFloatBuffer().get(it) }
    }

    private fun direct(bytes: Int): ByteBuffer = ByteBuffer.allocateDirect(bytes).order(ByteOrder.nativeOrder())

    /** Por el tipo base: `ByteBuffer.clear()` con retorno covariante no existe en los Android antiguos. */
    private fun rewind(buffer: Buffer) {
        buffer.clear()
    }

    private external fun nEdges(input: ByteBuffer, w: Int, h: Int, threshold: Int, output: ByteBuffer): Int
    private external fun nBlobs(input: ByteBuffer, w: Int, h: Int, minArea: Float, output: ByteBuffer): Int
    private external fun nTrackerInit(input: ByteBuffer, w: Int, h: Int, x: Float, y: Float, bw: Float, bh: Float): Int
    private external fun nTrackerUpdate(input: ByteBuffer, w: Int, h: Int, output: ByteBuffer): Int
    private external fun nSmooth(key: Int, tNs: Long, values: ByteBuffer, count: Int): Int
}
