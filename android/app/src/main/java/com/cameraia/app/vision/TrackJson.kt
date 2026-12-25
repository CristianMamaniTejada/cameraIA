package com.cameraia.app.vision

import com.cameraia.app.contract.TrackData

/** JSON de un cuadro según el contrato. Se escribe a mano porque una cara trae 478 puntos por cuadro. */
object TrackJson {
    /** Línea de track.jsonl, sin salto final. */
    fun line(track: TrackData): String = StringBuilder(4096).append('{').fields(track).append('}').toString()

    /** Mensaje `track` del enlace en vivo. */
    fun message(track: TrackData): String =
        StringBuilder(4096).append("{\"type\":\"track\",").fields(track).append('}').toString()

    private fun StringBuilder.fields(track: TrackData): StringBuilder {
        append("\"t_ns\":").append(track.tNs).append(",\"hands\":[")
        track.hands.forEachIndexed { i, hand ->
            if (i > 0) append(',')
            append("{\"side\":\"").append(if (hand.side == "left") "left" else "right")
            append("\",\"score\":").number(hand.score).append(",\"pts\":").points(hand.pts).append('}')
        }
        append("],\"pose\":")
        val pose = track.pose
        if (pose == null) append("null") else points(pose)
        append(",\"face\":")
        val face = track.face
        if (face == null) {
            append("null")
        } else {
            append("{\"pts\":").points(face.pts)
            append(",\"blink_l\":").number(face.blinkL).append(",\"blink_r\":").number(face.blinkR).append('}')
        }
        return this
    }

    private fun StringBuilder.points(points: List<FloatArray>): StringBuilder {
        append('[')
        points.forEachIndexed { i, point ->
            if (i > 0) append(',')
            append('[')
            point.forEachIndexed { k, value ->
                if (k > 0) append(',')
                number(value)
            }
            append(']')
        }
        return append(']')
    }

    /** Cinco decimales: menos de una centésima de píxel. NaN no existe en JSON. */
    private fun StringBuilder.number(value: Float): StringBuilder =
        if (value.isNaN() || value.isInfinite()) append("null") else append(Math.round(value * 1e5) / 1e5)
}
