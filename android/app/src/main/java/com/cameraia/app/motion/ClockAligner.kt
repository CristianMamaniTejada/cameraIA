package com.cameraia.app.motion

/**
 * Lleva marcas de tiempo de un sensor a la base `SystemClock.elapsedRealtimeNanos()`.
 *
 * La documentación promete esa base para SensorEvent, pero hay equipos que usan `System.nanoTime()` (se detiene en
 * reposo), y ARCore no define la suya. La base se deduce de la primera marca: es la que da el retraso más corto y
 * posible. Mientras ninguna encaje se usa el menor retraso observado, y la marca es solo una estimación.
 */
class ClockAligner {
    enum class Base { UNDECIDED, REALTIME, MONOTONIC, UNKNOWN }

    var base = Base.UNDECIDED
        private set

    private var offset = Long.MAX_VALUE

    /** [realtimeNs] y [monotonicNs] son los dos relojes leídos al recibir la marca [tNs]. */
    fun toRealtime(tNs: Long, realtimeNs: Long, monotonicNs: Long): Long {
        if (base == Base.UNDECIDED || base == Base.UNKNOWN) base = decide(realtimeNs - tNs, monotonicNs - tNs)
        return when (base) {
            Base.MONOTONIC -> tNs + (realtimeNs - monotonicNs)
            Base.UNKNOWN -> {
                offset = minOf(offset, realtimeNs - tNs)
                tNs + offset
            }
            else -> tNs
        }
    }

    fun reset() {
        base = Base.UNDECIDED
        offset = Long.MAX_VALUE
    }

    private fun decide(realtimeDelay: Long, monotonicDelay: Long): Base {
        val realtime = realtimeDelay in PLAUSIBLE
        val monotonic = monotonicDelay in PLAUSIBLE
        return when {
            realtime && (!monotonic || realtimeDelay <= monotonicDelay) -> Base.REALTIME
            monotonic -> Base.MONOTONIC
            else -> Base.UNKNOWN
        }
    }

    private companion object {
        val PLAUSIBLE = -20_000_000L..2_000_000_000L
    }
}
