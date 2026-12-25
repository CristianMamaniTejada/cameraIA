package com.cameraia.app.camera

import com.cameraia.app.motion.PlaneView
import java.nio.Buffer
import java.nio.ByteBuffer

/** Cuadro tal como sale del sensor, sin girar. Los planos solo valen durante la llamada que lo entrega. */
class YuvFrame(
    val y: PlaneView, val u: PlaneView, val v: PlaneView,
    val width: Int, val height: Int,
    /** Cuartos de vuelta en sentido horario que faltan para verlo vertical. */
    val turns: Int,
    val tNs: Long,
)

/**
 * Copia un cuadro YUV 4:2:0 a los planos de entrada del codificador, fila por fila y en bloque siempre que se puede.
 * Admite cualquier `rowStride` y color plano o entrelazado en los dos lados. Reutiliza sus búferes: un solo hilo.
 */
class PlaneCopy {
    private var row = ByteArray(0)
    private var other = ByteArray(0)
    private var mixed = ByteArray(0)

    /** Copia la esquina superior izquierda de [w]x[h], que deben ser pares. */
    fun copy(from: YuvFrame, y: PlaneView, u: PlaneView, v: PlaneView, w: Int, h: Int) {
        require(w > 0 && h > 0 && w % 2 == 0 && h % 2 == 0 && w <= from.width && h <= from.height) { "Medidas no válidas: ${w}x$h" }
        plane(from.y, y, w, h)
        val cw = w / 2
        val ch = h / 2
        val paired = u.pixelStride == 2 && v.pixelStride == 2 && u.rowStride == v.rowStride
        when {
            // NV12: el primer V está justo después del primer U. NV21: al revés.
            paired && follows(u.buffer, v.buffer) -> interleave(from.u, from.v, u, v, cw, ch)
            paired && follows(v.buffer, u.buffer) -> interleave(from.v, from.u, v, u, cw, ch)
            else -> {
                plane(from.u, u, cw, ch)
                plane(from.v, v, cw, ch)
            }
        }
    }

    /** ¿El segundo byte de [first] es la misma memoria que el primero de [second]? Se prueba escribiendo; luego se sobrescribe. */
    private fun follows(first: ByteBuffer, second: ByteBuffer): Boolean {
        if (first.limit() < 2 || second.limit() < 1) return false
        val before = first.get(1)
        val probe = (before.toInt() xor 0xFF).toByte()
        second.put(0, probe)
        return first.get(1) == probe
    }

    /** Escribe [a] y [b] alternados. [first] y [second] son la misma memoria, con [second] un byte más adelante. */
    private fun interleave(a: PlaneView, b: PlaneView, first: PlaneView, second: PlaneView, w: Int, h: Int) {
        val fromA = a.buffer.duplicate()
        val fromB = b.buffer.duplicate()
        val target = first.buffer.duplicate()
        val stepA = a.pixelStride
        val stepB = b.pixelStride
        val spanA = (w - 1) * stepA + 1
        val spanB = (w - 1) * stepB + 1
        row = sized(row, spanA)
        other = sized(other, spanB)
        mixed = sized(mixed, w * 2)
        val rowA = row
        val rowB = other
        val out = mixed
        for (j in 0 until h) {
            seek(fromA, j * a.rowStride)
            fromA.get(rowA, 0, spanA)
            seek(fromB, j * b.rowStride)
            fromB.get(rowB, 0, spanB)
            var pa = 0
            var pb = 0
            for (i in 0 until w) {
                out[2 * i] = rowA[pa]
                out[2 * i + 1] = rowB[pb]
                pa += stepA
                pb += stepB
            }
            val start = j * first.rowStride
            val fits = minOf(w * 2, target.limit() - start)
            seek(target, start)
            target.put(out, 0, fits)
            // En la última fila, el byte final suele quedar fuera de [first] y dentro de [second].
            if (fits < w * 2) second.buffer.put(start + (w - 1) * 2, out[w * 2 - 1])
        }
    }

    private fun plane(from: PlaneView, to: PlaneView, w: Int, h: Int) {
        val source = from.buffer.duplicate()
        val target = to.buffer.duplicate()
        val step = from.pixelStride
        if (step == 1 && to.pixelStride == 1 && from.rowStride == to.rowStride) {
            cut(source, (h - 1) * from.rowStride + w)
            seek(target, 0)
            target.put(source)
            return
        }
        val span = (w - 1) * step + 1
        row = sized(row, span)
        val line = row
        for (j in 0 until h) {
            seek(source, j * from.rowStride)
            source.get(line, 0, span)
            if (step != 1) for (i in 1 until w) line[i] = line[i * step]
            val start = j * to.rowStride
            if (to.pixelStride == 1) {
                seek(target, start)
                target.put(line, 0, w)
            } else {
                for (i in 0 until w) target.put(start + i * to.pixelStride, line[i])
            }
        }
    }

    private fun sized(array: ByteArray, size: Int) = if (array.size >= size) array else ByteArray(size)

    // Con el tipo base: el retorno covariante de ByteBuffer no existe en los Android antiguos.
    private fun seek(buffer: Buffer, position: Int) {
        buffer.position(position)
    }

    private fun cut(buffer: Buffer, limit: Int) {
        buffer.position(0)
        buffer.limit(limit)
    }
}
