package com.cameraia.app.motion

import org.junit.Assert.assertEquals
import org.junit.Test

class ClockAlignerTest {
    private val ms = 1_000_000L
    private val hour = 3_600_000 * ms

    @Test
    fun laBaseCorrectaPasaIntacta() {
        val c = ClockAligner()
        // El teléfono durmió una hora: los relojes difieren.
        assertEquals(10 * hour, c.toRealtime(10 * hour, 10 * hour + 5 * ms, 9 * hour + 5 * ms))
        assertEquals(ClockAligner.Base.REALTIME, c.base)
    }

    @Test
    fun convierteLaBaseMonotona() {
        val c = ClockAligner()
        assertEquals(10 * hour, c.toRealtime(9 * hour, 10 * hour + 5 * ms, 9 * hour + 5 * ms))
        assertEquals(ClockAligner.Base.MONOTONIC, c.base)
        assertEquals(10 * hour + 5 * ms, c.toRealtime(9 * hour + 5 * ms, 10 * hour + 9 * ms, 9 * hour + 9 * ms))
    }

    @Test
    fun distingueRelojesCasiIguales() {
        // Solo un segundo de reposo: los dos retrasos caben en el margen y gana el menor.
        val c = ClockAligner()
        assertEquals(hour + 1000 * ms, c.toRealtime(hour, hour + 1008 * ms, hour + 8 * ms))
        assertEquals(ClockAligner.Base.MONOTONIC, c.base)
        val d = ClockAligner()
        assertEquals(hour, d.toRealtime(hour, hour + 8 * ms, hour - 992 * ms))
        assertEquals(ClockAligner.Base.REALTIME, d.base)
    }

    @Test
    fun unaBaseDesconocidaSeAlineaConElMenorRetraso() {
        val c = ClockAligner()
        c.toRealtime(0, 5 * hour + 30 * ms, 4 * hour)
        assertEquals(5 * hour + 40 * ms, c.toRealtime(33 * ms, 5 * hour + 40 * ms, 4 * hour))
        assertEquals(ClockAligner.Base.UNKNOWN, c.base)
        assertEquals(5 * hour + 73 * ms, c.toRealtime(66 * ms, 5 * hour + 95 * ms, 4 * hour))
    }
}
