package com.cameraia.app.ui

import com.cameraia.app.contract.TrackData
import kotlin.math.acos
import kotlin.math.hypot

/** Conexiones estándar de MediaPipe, como pares de índices. */
object Skeleton {
    val HAND = intArrayOf(
        0, 1, 1, 2, 2, 3, 3, 4, 0, 5, 5, 6, 6, 7, 7, 8, 5, 9, 9, 10, 10, 11, 11, 12, 9, 13, 13, 14, 14, 15, 15, 16,
        13, 17, 0, 17, 17, 18, 18, 19, 19, 20,
    )
    val POSE = intArrayOf(
        0, 1, 1, 2, 2, 3, 3, 7, 0, 4, 4, 5, 5, 6, 6, 8, 9, 10, 11, 12, 11, 13, 13, 15, 15, 17, 15, 19, 15, 21, 17, 19,
        12, 14, 14, 16, 16, 18, 16, 20, 16, 22, 18, 20, 11, 23, 12, 24, 23, 24, 23, 25, 24, 26, 25, 27, 26, 28, 27, 29,
        28, 30, 29, 31, 30, 32, 27, 31, 28, 32,
    )
    private val OVAL = intArrayOf(
        10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150,
        136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109, 10,
    )
    private val EYE_L = intArrayOf(263, 249, 390, 373, 374, 380, 381, 382, 362, 398, 384, 385, 386, 387, 388, 466, 263)
    private val EYE_R = intArrayOf(33, 7, 163, 144, 145, 153, 154, 155, 133, 173, 157, 158, 159, 160, 161, 246, 33)
    private val LIPS_OUT = intArrayOf(
        61, 146, 91, 181, 84, 17, 314, 405, 321, 375, 291, 409, 270, 269, 267, 0, 37, 39, 40, 185, 61,
    )
    private val LIPS_IN = intArrayOf(
        78, 95, 88, 178, 87, 14, 317, 402, 318, 324, 308, 415, 310, 311, 312, 13, 82, 81, 80, 191, 78,
    )
    /** Contornos del rostro: cada uno es una línea continua. */
    val FACE = listOf(OVAL, EYE_L, EYE_R, LIPS_OUT, LIPS_IN)

    /** Codos y rodillas: extremo, vértice, extremo. */
    val POSE_ANGLES = listOf(intArrayOf(11, 13, 15), intArrayOf(12, 14, 16), intArrayOf(23, 25, 27), intArrayOf(24, 26, 28))
    /** Articulación media de cada dedo; en el pulgar, la única intermedia. */
    val FINGER_ANGLES = listOf(
        intArrayOf(2, 3, 4), intArrayOf(5, 6, 7), intArrayOf(9, 10, 11), intArrayOf(13, 14, 15), intArrayOf(17, 18, 19),
    )
    const val MIN_VISIBILITY = 0.5f

    /** Ángulo en grados en el vértice [b], sobre el plano de la imagen; null si dos puntos coinciden. */
    fun angle(ax: Float, ay: Float, bx: Float, by: Float, cx: Float, cy: Float): Float? {
        val lengths = hypot(ax - bx, ay - by) * hypot(cx - bx, cy - by)
        if (lengths < 1e-6f) return null
        val cos = ((ax - bx) * (cx - bx) + (ay - by) * (cy - by)) / lengths
        return Math.toDegrees(acos(cos.coerceIn(-1f, 1f)).toDouble()).toFloat()
    }

    fun isEmpty(track: TrackData): Boolean = track.hands.isEmpty() && track.pose == null && track.face == null
}
