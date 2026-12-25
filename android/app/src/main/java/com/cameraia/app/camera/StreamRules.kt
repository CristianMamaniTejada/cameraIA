package com.cameraia.app.camera

/**
 * Tasa de bits según la red. Si la PC tarda en confirmar y hubo que saltarse cuadros, baja rápido; con varios segundos
 * limpios, sube poco a poco. Se llama una vez por cuadro.
 */
class BitrateControl(private val min: Int, private val max: Int, private val start: Int) {
    var current = start
        private set
    private var periodNs = Long.MIN_VALUE
    private var late = 0
    private var cleanPeriods = 0

    fun reset() {
        current = start
        periodNs = Long.MIN_VALUE
        late = 0
        cleanPeriods = 0
    }

    /** [skipped]: este cuadro no se comprimió porque la red va atrasada. Devuelve la tasa nueva, o null si no cambia. */
    fun frame(nowNs: Long, skipped: Boolean): Int? {
        if (periodNs == Long.MIN_VALUE) periodNs = nowNs
        if (skipped) late++
        if (nowNs - periodNs < PERIOD_NS) return null
        val count = late
        periodNs = nowNs
        late = 0
        val next = when {
            count >= LATE_FRAMES -> {
                cleanPeriods = 0
                (current * 7L / 10).toInt()
            }
            count > 0 -> {
                cleanPeriods = 0
                current
            }
            ++cleanPeriods >= CLEAN_PERIODS -> {
                cleanPeriods = 0
                (current * 115L / 100).toInt()
            }
            else -> current
        }.coerceIn(min, max)
        if (next == current) return null
        current = next
        return next
    }

    private companion object {
        const val PERIOD_NS = 1_000_000_000L
        const val LATE_FRAMES = 3
        const val CLEAN_PERIODS = 4
    }
}

/** Medidas reales del video enviado en el último segundo. Se escribe desde el hilo de la cámara y el del codificador. */
class StreamMeter {
    /** [encodeMs] es null si no salió ningún cuadro. */
    class Reading(val fps: Float, val encodeMs: Float?, val skipped: Int)

    private class Sent(val atNs: Long, val encodeNs: Long)

    private val sent = ArrayDeque<Sent>()
    private val skips = ArrayDeque<Long>()

    @Synchronized
    fun sent(nowNs: Long, encodeNs: Long) {
        sent.addLast(Sent(nowNs, encodeNs))
        trim(nowNs)
    }

    @Synchronized
    fun skipped(nowNs: Long) {
        skips.addLast(nowNs)
        trim(nowNs)
    }

    @Synchronized
    fun read(nowNs: Long): Reading {
        trim(nowNs)
        val spanNs = if (sent.size < 2) 0L else sent.last().atNs - sent.first().atNs
        val fps = if (spanNs > 0) (sent.size - 1) * 1e9f / spanNs else sent.size.toFloat()
        val encodeMs = if (sent.isEmpty()) null else sent.sumOf { it.encodeNs } / sent.size / 1e6f
        return Reading(fps, encodeMs, skips.size)
    }

    @Synchronized
    fun reset() {
        sent.clear()
        skips.clear()
    }

    private fun trim(nowNs: Long) {
        while (sent.isNotEmpty() && nowNs - sent.first().atNs > WINDOW_NS) sent.removeFirst()
        while (skips.isNotEmpty() && nowNs - skips.first() > WINDOW_NS) skips.removeFirst()
    }

    private companion object {
        const val WINDOW_NS = 1_000_000_000L
    }
}
