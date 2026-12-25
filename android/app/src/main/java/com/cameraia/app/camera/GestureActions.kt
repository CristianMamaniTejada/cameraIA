package com.cameraia.app.camera

import com.cameraia.app.contract.Gesture
import com.cameraia.app.contract.TrackData
import kotlin.math.exp
import kotlin.math.hypot

/**
 * Convierte los gestos reconocidos en órdenes. Cada orden exige sostener el gesto y soltarlo antes de repetirla,
 * para que un gesto de paso no dispare nada.
 */
class GestureActions(
    private val onPhoto: () -> Unit,
    private val onToggleRecording: () -> Unit,
    private val currentZoom: () -> Float,
    private val onZoom: (Float) -> Unit,
) {
    private var held = Gesture.NONE
    private var sinceNs = 0L
    private var fired = false
    private var pinchY: Float? = null
    private var pinchZoom = 1f

    fun reset() {
        held = Gesture.NONE
        fired = false
        pinchY = null
    }

    fun update(gesture: Gesture, track: TrackData) {
        if (gesture != held) {
            held = gesture
            sinceNs = track.tNs
            fired = false
            pinchY = null
        }
        val heldNs = track.tNs - sinceNs
        when (gesture) {
            Gesture.OPEN_HAND -> if (!fired && heldNs >= PHOTO_HOLD_NS) {
                fired = true
                onPhoto()
            }
            Gesture.FIST -> if (!fired && heldNs >= FIST_HOLD_NS) {
                fired = true
                onToggleRecording()
            }
            Gesture.PINCH -> pinch(track)
            Gesture.NONE -> Unit
        }
    }

    /** Con el pellizco cerrado, subir la mano acerca y bajarla aleja. */
    private fun pinch(track: TrackData) {
        val hand = track.hands.filter { it.pts.size == 21 }
            .minByOrNull { hypot(it.pts[4][0] - it.pts[8][0], it.pts[4][1] - it.pts[8][1]) } ?: return
        val y = (hand.pts[4][1] + hand.pts[8][1]) / 2
        val start = pinchY
        if (start == null) {
            pinchY = y
            pinchZoom = currentZoom()
        } else {
            onZoom(pinchZoom * exp((start - y) * 3f))
        }
    }

    private companion object {
        const val PHOTO_HOLD_NS = 500_000_000L
        const val FIST_HOLD_NS = 1_000_000_000L
    }
}
