package com.cameraia.app.camera

import android.hardware.camera2.CameraCharacteristics
import android.os.SystemClock

/**
 * Lleva la marca de tiempo de la cámara a la base de `elapsedRealtimeNanos`, como pide el contrato.
 *
 * Con `TIMESTAMP_SOURCE_REALTIME` la marca ya viene en esa base. Con `UNKNOWN` suele venir en la de
 * `System.nanoTime`, que no cuenta el tiempo en suspensión. Algunos equipos declaran una y usan la otra, así que se
 * comprueba que el resultado sea verosímil: un cuadro recién entregado tiene entre 0 y [MAX_AGE_NS] de edad.
 */
class SensorClock(source: Int?) {
    private val declaredRealtime = source == CameraCharacteristics.SENSOR_INFO_TIMESTAMP_SOURCE_REALTIME

    fun toElapsed(sensorNs: Long): Long {
        val elapsed = SystemClock.elapsedRealtimeNanos()
        return toElapsed(sensorNs, elapsed, elapsed - System.nanoTime())
    }

    internal fun toElapsed(sensorNs: Long, elapsedNow: Long, monotonicToElapsed: Long): Long {
        val asRealtime = sensorNs
        val asMonotonic = sensorNs + monotonicToElapsed
        val candidates = if (declaredRealtime) longArrayOf(asRealtime, asMonotonic) else longArrayOf(asMonotonic, asRealtime)
        return candidates.firstOrNull { elapsedNow - it in -TOLERANCE_NS..MAX_AGE_NS } ?: elapsedNow
    }

    private companion object {
        const val TOLERANCE_NS = 20_000_000L
        const val MAX_AGE_NS = 2_000_000_000L
    }
}
