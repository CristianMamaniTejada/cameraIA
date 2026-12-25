package com.cameraia.app.motion

import kotlin.math.floor

/**
 * Nube de puntos con un punto por vóxel: la media de los que cayeron en él, ponderada por confianza.
 *
 * La memoria es fija. Al llegar a [maxPoints] el tamaño del vóxel se duplica y los puntos se funden, de modo que la nube
 * pierde detalle pero sigue cubriendo todo el recorrido. No es segura entre hilos.
 */
class VoxelCloud(val maxPoints: Int = 300_000, private val initialVoxelM: Float = 0.02f) {
    var voxelM = initialVoxelM
        private set
    var size = 0
        private set

    /** Cambia cada vez que los índices dejan de valer (al vaciar o al fundir). */
    var generation = 0
        private set

    private val xyz = FloatArray(maxPoints * 3)
    private val confidence = FloatArray(maxPoints)
    private val weight = FloatArray(maxPoints)
    private val mask = Integer.highestOneBit(maxOf(maxPoints, 8)) * 4 - 1
    private val keys = LongArray(mask + 1) { EMPTY }
    private val slots = IntArray(mask + 1)

    /** [conf] va de 0 a 1. */
    fun add(x: Float, y: Float, z: Float, conf: Float) {
        if (!(conf > 0f) || !x.isFinite() || !y.isFinite() || !z.isFinite()) return
        put(x, y, z, conf, conf)
        if (size == maxPoints) coarsen()
    }

    fun clear() {
        size = 0
        voxelM = initialVoxelM
        generation++
        keys.fill(EMPTY)
    }

    /** Copia x, y, z de los puntos [from] hasta [to] (sin incluir) en [out]. */
    fun copyPositions(from: Int, to: Int, out: FloatArray) {
        System.arraycopy(xyz, from * 3, out, 0, (to - from) * 3)
    }

    fun snapshot() = Snapshot(xyz.copyOf(size * 3), confidence.copyOf(size), voxelM)

    class Snapshot(val xyz: FloatArray, val confidence: FloatArray, val voxelM: Float) {
        val size get() = confidence.size
    }

    private fun put(x: Float, y: Float, z: Float, conf: Float, w: Float) {
        val key = key(x, y, z)
        if (key == EMPTY) return
        var slot = hash(key)
        while (keys[slot] != EMPTY && keys[slot] != key) slot = (slot + 1) and mask
        if (keys[slot] == key) {
            val i = slots[slot]
            val total = weight[i] + w
            val t = w / total
            xyz[i * 3] += (x - xyz[i * 3]) * t
            xyz[i * 3 + 1] += (y - xyz[i * 3 + 1]) * t
            xyz[i * 3 + 2] += (z - xyz[i * 3 + 2]) * t
            confidence[i] = maxOf(confidence[i], conf)
            // Con tope, para que el punto siga las correcciones recientes.
            weight[i] = minOf(total, MAX_WEIGHT)
            return
        }
        keys[slot] = key
        slots[slot] = size
        xyz[size * 3] = x
        xyz[size * 3 + 1] = y
        xyz[size * 3 + 2] = z
        confidence[size] = conf
        weight[size] = w
        size++
    }

    /** Reinserta en el sitio: el índice de escritura nunca adelanta al de lectura. */
    private fun coarsen() {
        do {
            val count = size
            voxelM *= 2f
            size = 0
            generation++
            keys.fill(EMPTY)
            for (i in 0 until count) {
                put(xyz[i * 3], xyz[i * 3 + 1], xyz[i * 3 + 2], confidence[i], weight[i])
            }
        } while (size > maxPoints * 3 / 4)
    }

    private fun key(x: Float, y: Float, z: Float): Long {
        val i = floor(x / voxelM).toLong() + HALF
        val j = floor(y / voxelM).toLong() + HALF
        val k = floor(z / voxelM).toLong() + HALF
        if (i !in 0 until SPAN || j !in 0 until SPAN || k !in 0 until SPAN) return EMPTY
        return (i shl 42) or (j shl 21) or k
    }

    private fun hash(key: Long): Int {
        val h = key * -7046029254386353131L
        return (h ushr 40).toInt() and mask
    }

    private companion object {
        const val EMPTY = -1L
        const val SPAN = 1L shl 21
        const val HALF = SPAN / 2
        const val MAX_WEIGHT = 50f
    }
}

/**
 * Acumula en [cloud] un mapa de profundidad en milímetros (0 = sin dato) con su confianza de 0 a 255.
 * [intrinsics] corresponde al tamaño del mapa, y (p, q) a la cámara física que lo tomó.
 * Descarta lo que queda fuera de [minM]..[maxM]: el error de la profundidad crece con el cuadrado de la distancia.
 */
fun accumulateDepth(
    cloud: VoxelCloud,
    depthMm: ShortArray,
    confidence: ByteArray,
    intrinsics: Intrinsics,
    p: FloatArray,
    q: FloatArray,
    minConfidence: Int = 128,
    minM: Float = 0.2f,
    maxM: Float = 8f,
) {
    val (w, h) = intrinsics.w to intrinsics.h
    require(depthMm.size >= w * h && confidence.size >= w * h) { "Mapa de profundidad incompleto" }
    val m = quatToMatrix(q)
    for (v in 0 until h) {
        val ry = (intrinsics.cy - v) / intrinsics.fy
        for (u in 0 until w) {
            val i = v * w + u
            val conf = confidence[i].toInt() and 0xFF
            if (conf < minConfidence) continue
            val d = (depthMm[i].toInt() and 0xFFFF) / 1000f
            if (d < minM || d > maxM) continue
            val x = d * (u - intrinsics.cx) / intrinsics.fx
            val y = d * ry
            cloud.add(
                m[0] * x + m[1] * y - m[2] * d + p[0],
                m[3] * x + m[4] * y - m[5] * d + p[1],
                m[6] * x + m[7] * y - m[8] * d + p[2],
                conf / 255f,
            )
        }
    }
}
