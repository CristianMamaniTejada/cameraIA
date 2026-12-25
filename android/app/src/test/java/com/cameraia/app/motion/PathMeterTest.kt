package com.cameraia.app.motion

import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.sin
import org.junit.Assert.assertEquals
import org.junit.Test

class PathMeterTest {
    private val frame = 33_333_333L

    @Test
    fun mideUnaVueltaConocida() {
        val m = PathMeter()
        for (i in 0..300) {
            val a = 2 * PI * i / 300
            m.add(i * frame, cos(a).toFloat(), 0f, sin(a).toFloat())
        }
        assertEquals(2 * PI.toFloat(), m.lengthM, 0.05f)
        assertEquals(0, m.jumps)
    }

    @Test
    fun ignoraElTemblorEnReposo() {
        val m = PathMeter()
        for (i in 0..1000) m.add(i * frame, if (i % 2 == 0) 0.004f else -0.004f, 0f, 0f)
        assertEquals(0f, m.lengthM, 0f)
    }

    @Test
    fun descartaUnaCorreccionBrusca() {
        val m = PathMeter()
        for (i in 0..30) m.add(i * frame, i * 0.03f, 0f, 0f)
        val before = m.lengthM
        for (i in 31..60) m.add(i * frame, i * 0.03f + 2f, 0f, 0f)
        assertEquals(1, m.jumps)
        assertEquals(before + 29 * 0.03f, m.lengthM, 0.02f)
    }

    @Test
    fun noUneTramosSeparadosPorUnaPerdida() {
        val m = PathMeter()
        m.add(0, 0f, 0f, 0f)
        m.add(frame, 0.05f, 0f, 0f)
        m.breakPath()
        m.add(100 * frame, 3f, 0f, 0f)
        m.add(101 * frame, 3.05f, 0f, 0f)
        assertEquals(0.1f, m.lengthM, 1e-4f)
        assertEquals(0, m.jumps)
    }

    @Test
    fun ignoraTiemposRepetidosYValoresInvalidos() {
        val m = PathMeter()
        m.add(frame, 0f, 0f, 0f)
        m.add(frame, 0.05f, 0f, 0f)
        m.add(2 * frame, Float.NaN, 0f, 0f)
        assertEquals(0f, m.lengthM, 0f)
        m.reset()
        assertEquals(0f, m.lengthM, 0f)
    }
}
