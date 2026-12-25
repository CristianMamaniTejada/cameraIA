package com.cameraia.app.vision

import com.cameraia.app.contract.Gesture
import com.cameraia.app.contract.Hand
import kotlin.math.sqrt

/**
 * Reconoce gestos por la geometría de la mano. No depende del giro ni de la distancia: todo se compara
 * con el tamaño de la propia palma. Un cambio solo vale si se repite varios cuadros seguidos.
 */
class GestureClassifier(private val framesToChange: Int = 3) {
    private var current = Gesture.NONE
    private var candidate = Gesture.NONE
    private var streak = 0

    /** [aspect] = ancho / alto de la imagen, para medir igual en horizontal y en vertical. */
    fun update(hands: List<Hand>, aspect: Float): Gesture {
        val seen = hands.filter { it.pts.size == 21 }.sortedByDescending { it.score }
            .map { classify(it.pts, aspect) }.firstOrNull { it != Gesture.NONE } ?: Gesture.NONE
        if (seen == current) {
            candidate = current
            streak = 0
            return current
        }
        if (seen == candidate) streak++ else {
            candidate = seen
            streak = 1
        }
        if (streak >= framesToChange) {
            current = seen
            streak = 0
        }
        return current
    }

    fun reset() {
        current = Gesture.NONE
        candidate = Gesture.NONE
        streak = 0
    }

    private fun classify(pts: List<FloatArray>, aspect: Float): Gesture {
        fun distance(a: Int, b: Int): Float {
            // z viene en la misma escala que x, según MediaPipe.
            val dx = (pts[a][0] - pts[b][0]) * aspect
            val dy = pts[a][1] - pts[b][1]
            val dz = (pts[a][2] - pts[b][2]) * aspect
            return sqrt(dx * dx + dy * dy + dz * dz)
        }
        val palm = distance(WRIST, MIDDLE_KNUCKLE)
        if (palm < 1e-4f) return Gesture.NONE
        val extended = FINGERS.count { (joint, tip) -> distance(tip, WRIST) > distance(joint, WRIST) * 1.12f }
        val curled = FINGERS.count { (joint, tip) -> distance(tip, WRIST) < distance(joint, WRIST) }
        if (curled == 4) return Gesture.FIST

        val gap = distance(THUMB_TIP, INDEX_TIP) / palm
        // Cuesta más entrar que quedarse: así no parpadea en el límite.
        val limit = if (current == Gesture.PINCH) PINCH_LEAVE else PINCH_ENTER
        if (gap < limit && distance(INDEX_TIP, WRIST) > distance(INDEX_KNUCKLE, WRIST)) return Gesture.PINCH

        val thumbOpen = distance(THUMB_TIP, PINKY_KNUCKLE) > distance(THUMB_JOINT, PINKY_KNUCKLE) * 1.05f
        return if (extended == 4 && thumbOpen) Gesture.OPEN_HAND else Gesture.NONE
    }

    private companion object {
        const val WRIST = 0
        const val THUMB_JOINT = 2
        const val THUMB_TIP = 4
        const val INDEX_KNUCKLE = 5
        const val INDEX_TIP = 8
        const val MIDDLE_KNUCKLE = 9
        const val PINKY_KNUCKLE = 17
        const val PINCH_ENTER = 0.25f
        const val PINCH_LEAVE = 0.4f
        val FINGERS = listOf(6 to 8, 10 to 12, 14 to 16, 18 to 20)
    }
}
