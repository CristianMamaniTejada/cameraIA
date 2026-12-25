package com.cameraia.app.motion

import kotlin.math.cos
import kotlin.math.sin
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

class GeometryTest {
    private fun axis(x: Float, y: Float, z: Float, degrees: Float): FloatArray {
        val half = Math.toRadians(degrees / 2.0)
        val s = sin(half).toFloat()
        return floatArrayOf(x * s, y * s, z * s, cos(half).toFloat())
    }

    /** Teléfono vertical apuntando al norte: el borde superior mira al cielo. */
    private val upright = axis(1f, 0f, 0f, 90f)

    private fun assertAngles(q: FloatArray, yaw: Float, pitch: Float, roll: Float) {
        val a = deviceAngles(q)
        assertEquals("yaw", 0f, wrap(a.yaw - yaw), 0.1f)
        assertEquals("pitch", pitch, a.pitch, 0.1f)
        assertEquals("roll", 0f, wrap(a.roll - roll), 0.1f)
    }

    private fun wrap(d: Float) = ((d + 540f) % 360f) - 180f

    @Test
    fun telefonoVerticalHaciaElNorte() = assertAngles(upright, 0f, 0f, 0f)

    @Test
    fun rumboCreceHaciaElEste() {
        // Girar hacia el este es negativo alrededor de Z arriba.
        assertAngles(quatMultiply(axis(0f, 0f, 1f, -90f), upright), 90f, 0f, 0f)
        assertAngles(quatMultiply(axis(0f, 0f, 1f, 90f), upright), 270f, 0f, 0f)
        assertAngles(quatMultiply(axis(0f, 0f, 1f, 180f), upright), 180f, 0f, 0f)
    }

    @Test
    fun elevacionPositivaHaciaElCielo() {
        assertAngles(axis(1f, 0f, 0f, 120f), 0f, 30f, 0f)
        assertAngles(axis(1f, 0f, 0f, 50f), 0f, -40f, 0f)
    }

    @Test
    fun giroHorarioPositivo() {
        // Horario para quien mira hacia el norte: giro positivo alrededor del eje norte (+Y).
        assertAngles(quatMultiply(axis(0f, 1f, 0f, 20f), upright), 0f, 0f, 20f)
        assertAngles(quatMultiply(axis(0f, 1f, 0f, -90f), upright), 0f, 0f, -90f)
    }

    @Test
    fun telefonoPlanoUsaElBordeSuperior() {
        assertAngles(floatArrayOf(0f, 0f, 0f, 1f), 0f, -90f, 0f)
        assertAngles(axis(0f, 0f, 1f, -90f), 90f, -90f, 0f)
    }

    @Test
    fun vectorDeRotacionConYSinCuartoValor() {
        val q = axis(0f, 0f, 1f, 60f)
        assertArrayEquals(q, rotationVectorToQuat(floatArrayOf(q[0], q[1], q[2])), 1e-5f)
        assertArrayEquals(q, rotationVectorToQuat(floatArrayOf(q[0], q[1], q[2], q[3], 0.1f)), 1e-5f)
        assertNull(rotationVectorToQuat(floatArrayOf(0f, 0f)))
        assertNull(rotationVectorToQuat(floatArrayOf(0f, 0f, 0f, 0f)))
        assertNull(rotationVectorToQuat(floatArrayOf(Float.NaN, 0f, 0f, 1f)))
    }

    @Test
    fun productoYAnguloEntreCuaterniones() {
        val a = axis(0f, 1f, 0f, 30f)
        val b = axis(0f, 1f, 0f, 50f)
        assertEquals(20f, angleBetween(a, b), 0.05f)
        assertEquals(80f, angleBetween(quatMultiply(a, b), floatArrayOf(0f, 0f, 0f, 1f)), 0.05f)
        assertEquals(0f, angleBetween(a, FloatArray(4) { -a[it] }), 0.1f)
        assertArrayEquals(floatArrayOf(0f, 1f, 0f), rotate(axis(0f, 0f, 1f, 90f), floatArrayOf(1f, 0f, 0f)), 1e-6f)
    }

    private val camera = Intrinsics(500f, 510f, 321f, 238f, 640, 480)
    private val position = floatArrayOf(1f, 2f, -0.5f)
    private val sensor = quatMultiply(axis(0f, 1f, 0f, 35f), axis(1f, 0f, 0f, -10f))

    @Test
    fun proyectarDeshaceDesproyectar() {
        val point = camera.unproject(position, sensor, 100f, 400f, 2.5f)
        assertArrayEquals(floatArrayOf(100f, 400f), camera.project(position, sensor, point), 0.02f)
        val behind = camera.unproject(position, sensor, 100f, 400f, -1f)
        assertNull(camera.project(position, sensor, behind))
    }

    @Test
    fun laImagenGiradaVeLosMismosPuntos() {
        for (degrees in intArrayOf(0, 90, 180, 270)) {
            val display = quatMultiply(sensor, axis(0f, 0f, 1f, degrees.toFloat()))
            assertEquals(degrees, uprightRotation(sensor, display))
            assertEquals(degrees, uprightRotation(sensor, FloatArray(4) { -display[it] }))

            // Se marca un píxel, se gira la imagen y se busca dónde quedó.
            val (u, v) = 130 to 60
            val image = ByteArray(640 * 480 * 3 / 2)
            image[v * 640 + u] = 1
            val turned = camera.rotated(degrees)
            val at = rotateNv21(image, 640, 480, degrees).indexOf(1.toByte())
            val expected = floatArrayOf((at % turned.w).toFloat(), (at / turned.w).toFloat())

            val point = camera.unproject(position, sensor, u.toFloat(), v.toFloat(), 3f)
            val seen = turned.project(position, display, point)
            assertNotNull(seen)
            assertArrayEquals("giro $degrees", expected, seen, 0.02f)
        }
    }

    @Test
    fun escalarIntrinsecos() {
        assertEquals(Intrinsics(125f, 127.5f, 80.25f, 59.5f, 160, 120), camera.scaledTo(160, 120))
    }
}
