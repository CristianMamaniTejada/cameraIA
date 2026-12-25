package com.cameraia.app.motion

import java.nio.ByteBuffer
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class Nv21Test {
    private fun bytes(vararg v: Int) = ByteArray(v.size) { v[it].toByte() }

    @Test
    fun copiaPlanosConRellenoYEntrelazados() {
        // 4x2 con dos bytes de relleno por fila; U y V comparten memoria, como en casi todos los teléfonos.
        val y = PlaneView(ByteBuffer.wrap(bytes(1, 2, 3, 4, 0, 0, 5, 6, 7, 8)), 6, 1)
        val vu = bytes(20, 10, 21, 11)
        val v = PlaneView(ByteBuffer.wrap(vu, 0, 3).slice(), 6, 2)
        val u = PlaneView(ByteBuffer.wrap(vu, 1, 3).slice(), 6, 2)
        assertArrayEquals(bytes(1, 2, 3, 4, 5, 6, 7, 8, 20, 10, 21, 11), toNv21(y, u, v, 4, 2))
    }

    @Test
    fun giraBrilloYColorEnSentidoHorario() {
        // Y: 1 2 3 4 / 5 6 7 8. Color: dos celdas (20,10) y (21,11).
        val src = bytes(1, 2, 3, 4, 5, 6, 7, 8, 20, 10, 21, 11)
        assertArrayEquals(bytes(5, 1, 6, 2, 7, 3, 8, 4, 20, 10, 21, 11), rotateNv21(src, 4, 2, 90))
        assertArrayEquals(bytes(8, 7, 6, 5, 4, 3, 2, 1, 21, 11, 20, 10), rotateNv21(src, 4, 2, 180))
        assertArrayEquals(bytes(4, 8, 3, 7, 2, 6, 1, 5, 21, 11, 20, 10), rotateNv21(src, 4, 2, 270))
        assertArrayEquals(src, rotateNv21(src, 4, 2, 0))
    }

    @Test
    fun cuatroGirosDevuelvenLaImagen() {
        val src = ByteArray(64 * 48 * 3 / 2) { (it * 31 % 251).toByte() }
        var image = src
        var (w, h) = 64 to 48
        repeat(4) {
            image = rotateNv21(image, w, h, 90)
            val t = w
            w = h
            h = t
        }
        assertArrayEquals(src, image)
    }

    @Test
    fun rechazaMedidasImparesYGirosRaros() {
        val p = PlaneView(ByteBuffer.allocate(100), 5, 1)
        assertThrows(IllegalArgumentException::class.java) { toNv21(p, p, p, 5, 4) }
        assertThrows(IllegalArgumentException::class.java) { rotateNv21(ByteArray(24), 4, 4, 45) }
    }
}
