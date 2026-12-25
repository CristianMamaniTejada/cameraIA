package com.cameraia.app.motion

import kotlin.math.abs
import kotlin.math.acos
import kotlin.math.asin
import kotlin.math.atan2
import kotlin.math.hypot
import kotlin.math.roundToInt
import kotlin.math.sqrt

/*
 * Geometría sin dependencias de Android. Cuaterniones en orden x, y, z, w; ángulos en grados.
 * Convención de cámara de OpenGL y ARCore: +X a la derecha de la imagen, +Y arriba, se mira hacia -Z.
 */

/** Orientación del teléfono. Es una estimación: el sistema la calcula fusionando varios sensores. */
class DeviceAngles(
    /** Rumbo de la cámara trasera: 0 = norte magnético, 90 = este. */
    val yaw: Float,
    /** Elevación de la cámara: 0 = horizonte, +90 = cielo, -90 = suelo. */
    val pitch: Float,
    /** Giro alrededor del eje de la cámara: 0 = teléfono vertical, positivo en sentido horario visto por quien graba. */
    val roll: Float,
)

/** Pasa `SensorEvent.values` de un vector de rotación a cuaternión unitario. Null si no es válido. */
fun rotationVectorToQuat(v: FloatArray): FloatArray? {
    if (v.size < 3) return null
    val w = if (v.size >= 4) v[3] else sqrt((1f - v[0] * v[0] - v[1] * v[1] - v[2] * v[2]).coerceAtLeast(0f))
    val n = sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2] + w * w)
    if (!n.isFinite() || n < 1e-6f) return null
    return floatArrayOf(v[0] / n, v[1] / n, v[2] / n, w / n)
}

fun quatConjugate(q: FloatArray) = floatArrayOf(-q[0], -q[1], -q[2], q[3])

/** Producto a·b: aplica primero b y después a. */
fun quatMultiply(a: FloatArray, b: FloatArray) = floatArrayOf(
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
)

/** Matriz de rotación 3x3 por filas. */
fun quatToMatrix(q: FloatArray): FloatArray {
    val (x, y, z, w) = q
    return floatArrayOf(
        1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y),
        2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x),
        2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y),
    )
}

fun rotate(q: FloatArray, v: FloatArray): FloatArray {
    val m = quatToMatrix(q)
    return FloatArray(3) { m[it * 3] * v[0] + m[it * 3 + 1] * v[1] + m[it * 3 + 2] * v[2] }
}

/** Ángulo de giro entre dos orientaciones, de 0 a 180. */
fun angleBetween(a: FloatArray, b: FloatArray): Float {
    val dot = abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]).coerceAtMost(1f)
    return degrees(2f * acos(dot))
}

/**
 * Orientación a partir del cuaternión del sensor (mundo de Android: X este, Y norte, Z arriba; teléfono: X a la
 * derecha, Y hacia el borde superior, Z saliendo de la pantalla). La cámara trasera mira hacia -Z del teléfono.
 *
 * Mirando justo al suelo o al cielo el rumbo de la cámara no existe: se usa el del borde superior y el giro es 0.
 */
fun deviceAngles(q: FloatArray): DeviceAngles {
    val m = quatToMatrix(q)
    val (fx, fy, fz) = floatArrayOf(-m[2], -m[5], -m[8])
    val pitch = degrees(asin(fz.coerceIn(-1f, 1f)))
    val flat = hypot(fx, fy)
    if (flat < 0.02f) {
        val sign = if (fz < 0) 1f else -1f
        return DeviceAngles(heading(sign * m[1], sign * m[4]), pitch, 0f)
    }
    // Derecha horizontal de quien mira, y su vertical aparente.
    val hx = fy / flat
    val hy = -fx / flat
    val (vx, vy, vz) = floatArrayOf(hy * fz, -hx * fz, hx * fy - hy * fx)
    val (rx, ry, rz) = floatArrayOf(m[0], m[3], m[6])
    val roll = degrees(atan2(-(rx * vx + ry * vy + rz * vz), rx * hx + ry * hy))
    return DeviceAngles(heading(fx, fy), pitch, roll)
}

private fun heading(east: Float, north: Float): Float {
    val d = degrees(atan2(east, north))
    return if (d < 0f) d + 360f else d
}

private fun degrees(radians: Float) = Math.toDegrees(radians.toDouble()).toFloat()

/**
 * Grados (0, 90, 180 o 270) que hay que girar la imagen del sensor en sentido horario para verla derecha.
 * [sensor] y [display] son `Camera.getPose()` y `Camera.getDisplayOrientedPose()`: solo difieren en un giro sobre Z.
 */
fun uprightRotation(sensor: FloatArray, display: FloatArray): Int {
    val r = quatMultiply(quatConjugate(sensor), display)
    val quarter = (degrees(2f * atan2(r[2], r[3])) / 90f).roundToInt()
    return Math.floorMod(quarter, 4) * 90
}

/**
 * Intrínsecos en píxeles. El centro del píxel (0, 0) es la coordenada (0, 0).
 * Proyección: `u = cx + fx·x/(-z)`, `v = cy - fy·y/(-z)` con el punto en coordenadas de cámara.
 */
data class Intrinsics(val fx: Float, val fy: Float, val cx: Float, val cy: Float, val w: Int, val h: Int) {
    /** Intrínsecos de la misma imagen girada [degrees] en sentido horario. */
    fun rotated(degrees: Int): Intrinsics = when (Math.floorMod(degrees, 360)) {
        0 -> this
        90 -> Intrinsics(fy, fx, h - 1 - cy, cx, h, w)
        180 -> Intrinsics(fx, fy, w - 1 - cx, h - 1 - cy, w, h)
        270 -> Intrinsics(fy, fx, cy, w - 1 - cx, h, w)
        else -> throw IllegalArgumentException("Giro no admitido: $degrees")
    }

    fun scaledTo(width: Int, height: Int): Intrinsics {
        val sx = width.toFloat() / w
        val sy = height.toFloat() / h
        return Intrinsics(fx * sx, fy * sy, cx * sx, cy * sy, width, height)
    }

    /** Píxel donde se ve el punto del mundo [point] desde la pose (p, q), o null si queda detrás de la cámara. */
    fun project(p: FloatArray, q: FloatArray, point: FloatArray): FloatArray? {
        val c = rotate(quatConjugate(q), floatArrayOf(point[0] - p[0], point[1] - p[1], point[2] - p[2]))
        if (c[2] > -1e-4f) return null
        return floatArrayOf(cx + fx * c[0] / -c[2], cy - fy * c[1] / -c[2])
    }

    /** Punto del mundo que se ve en el píxel (u, v) a [depth] metros medidos sobre el eje de la cámara. */
    fun unproject(p: FloatArray, q: FloatArray, u: Float, v: Float, depth: Float): FloatArray {
        val r = rotate(q, floatArrayOf(depth * (u - cx) / fx, depth * (cy - v) / fy, -depth))
        return floatArrayOf(r[0] + p[0], r[1] + p[1], r[2] + p[2])
    }
}

fun distance(a: FloatArray, b: FloatArray): Float {
    val dx = a[0] - b[0]
    val dy = a[1] - b[1]
    val dz = a[2] - b[2]
    return sqrt(dx * dx + dy * dy + dz * dz)
}
