package com.cameraia.app.motion

import java.nio.ByteBuffer

/** Un plano de YUV_420_888 tal como lo entrega `Image.Plane`. */
class PlaneView(val buffer: ByteBuffer, val rowStride: Int, val pixelStride: Int)

/** Copia los tres planos a NV21 (Y completo y después V, U intercalados). [w] y [h] deben ser pares. */
fun toNv21(y: PlaneView, u: PlaneView, v: PlaneView, w: Int, h: Int): ByteArray {
    require(w > 0 && h > 0 && w % 2 == 0 && h % 2 == 0) { "Medidas impares: ${w}x$h" }
    val out = ByteArray(w * h * 3 / 2)
    copyPlane(y, w, h, out, 0, 1)
    copyPlane(v, w / 2, h / 2, out, w * h, 2)
    copyPlane(u, w / 2, h / 2, out, w * h + 1, 2)
    return out
}

private fun copyPlane(plane: PlaneView, w: Int, h: Int, out: ByteArray, start: Int, step: Int) {
    val source = plane.buffer.duplicate()
    val row = ByteArray((w - 1) * plane.pixelStride + 1)
    for (j in 0 until h) {
        // Por el tipo base: el retorno covariante no existe en los Android antiguos.
        (source as java.nio.Buffer).position(j * plane.rowStride)
        source.get(row)
        val base = start + j * w * step
        if (step == 1 && plane.pixelStride == 1) {
            System.arraycopy(row, 0, out, base, w)
        } else {
            for (i in 0 until w) out[base + i * step] = row[i * plane.pixelStride]
        }
    }
}

/** Gira una imagen NV21 [degrees] (0, 90, 180 o 270) en sentido horario. Con 90 y 270 se intercambian ancho y alto. */
fun rotateNv21(src: ByteArray, w: Int, h: Int, degrees: Int): ByteArray {
    if (degrees == 0) return src
    val out = ByteArray(w * h * 3 / 2)
    require(degrees == 90 || degrees == 180 || degrees == 270) { "Giro no admitido: $degrees" }

    fun turn(cols: Int, rows: Int, start: Int, bytes: Int) {
        // Destino de la celda (0, 0) y cuánto avanza al moverse una columna o una fila en el origen.
        val origin: Int
        val perCol: Int
        val perRow: Int
        when (degrees) {
            90 -> { origin = rows - 1; perCol = rows; perRow = -1 }
            180 -> { origin = rows * cols - 1; perCol = -1; perRow = -cols }
            else -> { origin = (cols - 1) * rows; perCol = -rows; perRow = 1 }
        }
        var from = start
        for (v in 0 until rows) {
            var to = start + (origin + v * perRow) * bytes
            for (u in 0 until cols) {
                out[to] = src[from]
                if (bytes == 2) out[to + 1] = src[from + 1]
                from += bytes
                to += perCol * bytes
            }
        }
    }
    turn(w, h, 0, 1)
    turn(w / 2, h / 2, w * h, 2)
    return out
}
