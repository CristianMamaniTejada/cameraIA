package com.cameraia.app.motion

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import com.cameraia.app.contract.MotionRecorder
import com.cameraia.app.contract.MotionState
import java.io.File
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow

/**
 * Sensores de movimiento y ubicación del propio teléfono.
 *
 * Origen de cada dato: acelerómetro, giroscopio, magnetómetro y barómetro son medidas; la orientación (yaw, pitch y roll,
 * ver [DeviceAngles]) y la ubicación son estimaciones del sistema. No se calcula posición integrando el acelerómetro:
 * el error crece con el cuadrado del tiempo y en segundos deja de significar nada.
 *
 * Fuera de la grabación solo se escucha la orientación, a 50 Hz. Al grabar, todos los sensores van a 200 Hz, el máximo
 * sin el permiso HIGH_SAMPLING_RATE_SENSORS.
 */
class MotionRecorderImpl(context: Context) : MotionRecorder {
    private val app = context.applicationContext
    private val sensors = app.getSystemService(Context.SENSOR_SERVICE) as SensorManager
    private val locations = app.getSystemService(Context.LOCATION_SERVICE) as LocationManager
    private val io: ExecutorService = Executors.newSingleThreadExecutor { Thread(it, "cameraia-motion-io") }

    private val _state = MutableStateFlow<MotionState?>(null)
    override val state: StateFlow<MotionState?> = _state

    /** Protege lo que sigue: lo tocan el hilo principal y el de sensores. */
    private val lock = Any()
    private var sensorLog: LineLog? = null
    private var locationLog: LineLog? = null
    private var fix: Location? = null

    // Solo desde el hilo que llama a la interfaz (principal).
    private var thread: HandlerThread? = null
    private var locationWanted = false
    private var locationActive = false

    // Solo desde el hilo de sensores.
    private var publishedNs = 0L

    private val rotationSensor: Sensor? =
        sensors.getDefaultSensor(Sensor.TYPE_ROTATION_VECTOR) ?: sensors.getDefaultSensor(Sensor.TYPE_GAME_ROTATION_VECTOR)

    private inner class Channel(val sensor: Sensor, name: String, val decimals: Int, val count: Int) : SensorEventListener {
        private val clock = ClockAligner()
        private val prefix = "\"type\":\"$name\",\"v\":"

        override fun onSensorChanged(event: SensorEvent) {
            val now = SystemClock.elapsedRealtimeNanos()
            val tNs = clock.toRealtime(event.timestamp, now, System.nanoTime())
            val isRotation = sensor === rotationSensor
            synchronized(lock) {
                sensorLog?.line {
                    append("{\"t_ns\":").append(tNs).append(',').append(prefix)
                    appendArray(event.values, decimals, minOf(count, event.values.size))
                    // Sin magnetómetro el rumbo es relativo al inicio, no al norte.
                    if (isRotation && sensor.type == Sensor.TYPE_GAME_ROTATION_VECTOR) append(",\"ref\":\"relative\"")
                    append('}')
                }
            }
            if (isRotation) publish(now, event.values)
        }

        override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) = Unit
    }

    private val channels: List<Channel> = listOfNotNull(
        channel(sensors.getDefaultSensor(Sensor.TYPE_ACCELEROMETER), "accel", 5, 3),
        channel(sensors.getDefaultSensor(Sensor.TYPE_GYROSCOPE), "gyro", 6, 3),
        channel(sensors.getDefaultSensor(Sensor.TYPE_MAGNETIC_FIELD), "mag", 3, 3),
        channel(sensors.getDefaultSensor(Sensor.TYPE_PRESSURE), "baro", 4, 1),
        channel(rotationSensor, "rot", 7, 4),
    )

    private fun channel(sensor: Sensor?, name: String, decimals: Int, count: Int) =
        sensor?.let { Channel(it, name, decimals, count) }

    override fun start() {
        if (thread != null) return
        thread = HandlerThread("cameraia-sensors").also { it.start() }
        listen(all = false)
        if (locationWanted) startLocation()
    }

    override fun stop() {
        stopLog()
        stopLocation()
        locationWanted = false
        val t = thread ?: return
        thread = null
        channels.forEach { sensors.unregisterListener(it) }
        t.quitSafely()
        _state.value = null
    }

    override fun setLocationEnabled(enabled: Boolean) {
        locationWanted = enabled && hasLocationPermission()
        if (!locationWanted) stopLocation() else if (thread != null) startLocation()
    }

    override fun startLog(dir: File) {
        start()
        stopLog()
        val onError = { e: Exception -> Log.e(TAG, "No se pudo escribir en ${dir.name}", e); Unit }
        synchronized(lock) {
            sensorLog = LineLog(File(dir, "sensors.jsonl"), io, onError)
            locationLog = LineLog(File(dir, "location.jsonl"), io, onError)
            fix?.let { writeLocation(it) }
        }
        listen(all = true)
    }

    /** Espera a que los archivos estén completos: justo después se suben a la PC. Suelen ser unos milisegundos. */
    override fun stopLog() {
        val open = synchronized(lock) {
            val logs = listOfNotNull(sensorLog, locationLog)
            logs.forEach { it.close() }
            sensorLog = null
            locationLog = null
            logs.isNotEmpty()
        }
        if (!open) return
        if (thread != null) listen(all = false)
        try {
            io.submit(Runnable { }).get(CLOSE_TIMEOUT_S, TimeUnit.SECONDS)
        } catch (e: Exception) {
            Log.e(TAG, "Los registros de movimiento tardan en cerrarse", e)
        }
    }

    private fun listen(all: Boolean) {
        val handler = Handler((thread ?: return).looper)
        for (c in channels) {
            sensors.unregisterListener(c)
            if (!all && c.sensor !== rotationSensor) continue
            val ok = try {
                sensors.registerListener(c, c.sensor, if (all) LOG_PERIOD_US else IDLE_PERIOD_US, 0, handler)
            } catch (e: SecurityException) {
                Log.e(TAG, "Frecuencia rechazada para ${c.sensor.name}", e)
                sensors.registerListener(c, c.sensor, SensorManager.SENSOR_DELAY_GAME, handler)
            }
            if (!ok) Log.w(TAG, "No se pudo activar ${c.sensor.name}")
        }
    }

    private fun publish(nowNs: Long, values: FloatArray) {
        if (nowNs - publishedNs < PUBLISH_EVERY_NS) return
        val q = rotationVectorToQuat(values) ?: return
        publishedNs = nowNs
        val a = deviceAngles(q)
        val at = synchronized(lock) { fix }
        _state.value = MotionState(
            a.yaw, a.pitch, a.roll,
            at?.latitude, at?.longitude, if (at != null && at.hasAccuracy()) at.accuracy else null,
        )
    }

    // ---------- Ubicación ----------

    private val locationListener = object : LocationListener {
        override fun onLocationChanged(location: Location) = onFix(location)

        // Sin estos métodos, Android 10 y anteriores fallan con AbstractMethodError.
        @Deprecated("Solo lo usan las versiones antiguas de Android")
        override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) = Unit
        override fun onProviderEnabled(provider: String) = Unit
        override fun onProviderDisabled(provider: String) = Unit
    }

    private fun hasLocationPermission() = granted(Manifest.permission.ACCESS_FINE_LOCATION) ||
        granted(Manifest.permission.ACCESS_COARSE_LOCATION)

    private fun granted(permission: String) = app.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED

    @SuppressLint("MissingPermission")
    private fun startLocation() {
        if (locationActive || !hasLocationPermission()) return
        for (provider in providers()) {
            try {
                locations.requestLocationUpdates(provider, LOCATION_PERIOD_MS, 0f, locationListener, Looper.getMainLooper())
                locationActive = true
            } catch (e: SecurityException) {
                Log.w(TAG, "Sin permiso para $provider", e)
            } catch (e: IllegalArgumentException) {
                Log.w(TAG, "El equipo no tiene $provider", e)
            }
        }
    }

    /** El proveedor fusionado ya combina GPS y red; sin él se escuchan los dos y [onFix] elige. */
    private fun providers(): List<String> {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && locations.hasProvider(LocationManager.FUSED_PROVIDER)) {
            return listOf(LocationManager.FUSED_PROVIDER)
        }
        val known = locations.allProviders
        return listOf(LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER).filter { it in known }
    }

    @SuppressLint("MissingPermission")
    private fun stopLocation() {
        if (locationActive) {
            locations.removeUpdates(locationListener)
            locationActive = false
        }
        synchronized(lock) { fix = null }
        _state.value = _state.value?.copy(lat = null, lon = null, accuracyM = null)
    }

    private fun onFix(location: Location) {
        if (!locationActive || isMock(location)) return
        synchronized(lock) {
            val last = fix
            if (last != null && !improves(last, location)) return
            fix = location
            writeLocation(location)
        }
    }

    /** Una ubicación simulada no puede pasar por real. */
    @Suppress("DEPRECATION")
    private fun isMock(l: Location) = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) l.isMock else l.isFromMockProvider

    /** Evita alternar entre GPS y red: una marca menos precisa solo entra si la anterior ya es vieja. */
    private fun improves(last: Location, next: Location): Boolean {
        val age = next.elapsedRealtimeNanos - last.elapsedRealtimeNanos
        if (age <= 0) return false
        return age > STALE_FIX_NS || !last.hasAccuracy() || (next.hasAccuracy() && next.accuracy <= last.accuracy * 1.5f)
    }

    /** Con [lock] tomado. */
    private fun writeLocation(l: Location) {
        locationLog?.line {
            append("{\"t_ns\":").append(l.elapsedRealtimeNanos)
            append(",\"lat\":").appendNumber(l.latitude, 8)
            append(",\"lon\":").appendNumber(l.longitude, 8)
            append(",\"alt\":").appendNumber(if (l.hasAltitude()) l.altitude else Double.NaN, 2)
            append(",\"acc_m\":").appendNumber(if (l.hasAccuracy()) l.accuracy else Float.NaN, 2)
            append(",\"speed\":").appendNumber(if (l.hasSpeed()) l.speed else Float.NaN, 3)
            append('}')
        }
    }

    private companion object {
        const val TAG = "MotionRecorder"
        const val LOG_PERIOD_US = 5_000
        const val IDLE_PERIOD_US = 20_000
        const val PUBLISH_EVERY_NS = 66_000_000L
        const val LOCATION_PERIOD_MS = 1_000L
        const val STALE_FIX_NS = 5_000_000_000L
        const val CLOSE_TIMEOUT_S = 2L
    }
}
