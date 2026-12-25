package com.cameraia.app.vision

import com.cameraia.app.contract.Gesture
import com.cameraia.app.contract.Hand
import kotlin.math.cos
import kotlin.math.sin
import org.junit.Assert.assertEquals
import org.junit.Test

class GestureClassifierTest {
    private val aspect = 9f / 16f

    /** Mano en unidades iguales en x e y, con la muñeca en el origen y los dedos hacia arriba. */
    private fun open() = Array(21) { floatArrayOf(0f, 0f) }.also { p ->
        p[1] = floatArrayOf(-0.04f, -0.03f)
        p[2] = floatArrayOf(-0.07f, -0.06f)
        p[3] = floatArrayOf(-0.10f, -0.08f)
        p[4] = floatArrayOf(-0.13f, -0.10f)
        for (finger in 0..3) {
            val x = -0.045f + 0.03f * finger
            listOf(-0.15f, -0.20f, -0.235f, -0.26f).forEachIndexed { joint, y -> p[5 + finger * 4 + joint] = floatArrayOf(x, y) }
        }
    }

    private fun fist() = open().also { p ->
        for (finger in 0..3) {
            val x = -0.045f + 0.03f * finger
            p[7 + finger * 4] = floatArrayOf(x, -0.14f)
            p[8 + finger * 4] = floatArrayOf(x, -0.10f)
        }
        p[4] = floatArrayOf(-0.03f, -0.11f)
    }

    private fun pinch(gap: Float) = open().also { p ->
        p[8] = floatArrayOf(-0.09f, -0.17f)
        p[4] = floatArrayOf(-0.09f - gap, -0.17f)
    }

    private fun hand(points: Array<FloatArray>, degrees: Double = 0.0, size: Float = 1f): List<Hand> {
        val c = cos(Math.toRadians(degrees)).toFloat()
        val s = sin(Math.toRadians(degrees)).toFloat()
        val pts = points.map { (x, y) ->
            floatArrayOf(0.5f + (x * c - y * s) * size / aspect, 0.5f + (x * s + y * c) * size, 0f)
        }
        return listOf(Hand("right", 0.9f, pts))
    }

    private fun settle(hand: List<Hand>, classifier: GestureClassifier = GestureClassifier()): Gesture {
        repeat(2) { classifier.update(hand, aspect) }
        return classifier.update(hand, aspect)
    }

    @Test fun reconoceLosGestosConCualquierGiroYTamano() {
        for (degrees in listOf(0.0, 45.0, 90.0, 180.0, 270.0)) for (size in listOf(0.5f, 1f, 1.6f)) {
            assertEquals(Gesture.OPEN_HAND, settle(hand(open(), degrees, size)))
            assertEquals(Gesture.FIST, settle(hand(fist(), degrees, size)))
            assertEquals(Gesture.PINCH, settle(hand(pinch(0.01f), degrees, size)))
        }
    }

    @Test fun unCuadroSueltoNoCambiaElGesto() {
        val classifier = GestureClassifier()
        assertEquals(Gesture.NONE, classifier.update(hand(open()), aspect))
        assertEquals(Gesture.NONE, classifier.update(emptyList(), aspect))
        assertEquals(Gesture.OPEN_HAND, settle(hand(open()), classifier))
        assertEquals(Gesture.OPEN_HAND, classifier.update(hand(fist()), aspect))
        assertEquals(Gesture.OPEN_HAND, classifier.update(hand(open()), aspect))
        assertEquals(Gesture.OPEN_HAND, classifier.update(hand(fist()), aspect))
        assertEquals(Gesture.OPEN_HAND, classifier.update(hand(fist()), aspect))
        assertEquals(Gesture.FIST, classifier.update(hand(fist()), aspect))
    }

    @Test fun elPellizcoAguantaUnPocoAlAbrirse() {
        val between = hand(pinch(0.05f)) // un tercio de la palma: entre el límite de entrar y el de salir
        assertEquals(Gesture.NONE, settle(between))
        val classifier = GestureClassifier()
        assertEquals(Gesture.PINCH, settle(hand(pinch(0.01f)), classifier))
        assertEquals(Gesture.PINCH, settle(between, classifier))
        assertEquals(Gesture.NONE, settle(hand(pinch(0.08f)), classifier))
    }

    @Test fun manoIncompletaODegeneradaNoEsUnGesto() {
        assertEquals(Gesture.NONE, settle(listOf(Hand("left", 1f, emptyList()))))
        assertEquals(Gesture.NONE, settle(listOf(Hand("left", 1f, List(21) { floatArrayOf(0.5f, 0.5f, 0f) }))))
    }
}
