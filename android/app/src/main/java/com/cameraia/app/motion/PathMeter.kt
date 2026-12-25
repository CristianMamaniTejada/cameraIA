package com.cameraia.app.motion

/**
 * Longitud del recorrido a partir de posiciones estimadas por ARCore.
 *
 * Ignora el temblor (pasos menores de [minStepM]) y los saltos: si ARCore corrige su posición, el cambio no es
 * movimiento real. Tampoco une los tramos separados por una pérdida de seguimiento.
 */
class PathMeter(private val minStepM: Float = 0.02f, private val maxSpeedMps: Float = 6f) {
    var lengthM = 0f
        private set

    /** Saltos descartados. */
    var jumps = 0
        private set

    private var anchor: FloatArray? = null
    private var last: FloatArray? = null
    private var lastNs = 0L

    fun add(tNs: Long, x: Float, y: Float, z: Float) {
        if (!x.isFinite() || !y.isFinite() || !z.isFinite()) return
        val now = floatArrayOf(x, y, z)
        val before = last
        val from = anchor
        val dt = (tNs - lastNs) / 1e9f
        if (before != null && dt <= 0f) return
        last = now
        lastNs = tNs
        if (before == null || from == null) {
            anchor = now
            return
        }
        // El margen fijo tolera el ruido entre cuadros muy seguidos.
        if (distance(before, now) > maxSpeedMps * dt + 0.05f) {
            jumps++
            anchor = now
            return
        }
        val step = distance(from, now)
        if (step >= minStepM) {
            lengthM += step
            anchor = now
        }
    }

    /** El seguimiento se perdió: el próximo punto empieza un tramo nuevo. */
    fun breakPath() {
        anchor = null
        last = null
    }

    fun reset() {
        breakPath()
        lengthM = 0f
        jumps = 0
    }
}
