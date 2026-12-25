package com.cameraia.app.camera

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class StreamRulesTest {
    private val second = 1_000_000_000L
    private val frame = second / 30

    /** Pasa [seconds] segundos a 30 FPS; [skipped] dice si el cuadro n se saltó. Devuelve el instante final. */
    private fun BitrateControl.run(fromNs: Long, seconds: Int, skipped: (Int) -> Boolean): Long {
        for (i in 0 until seconds * 30) frame(fromNs + i * frame, skipped(i))
        return fromNs + seconds * 30 * frame
    }

    @Test
    fun lowersTheRateWhenTheNetworkIsLate() {
        val control = BitrateControl(1_000_000, 8_000_000, 5_000_000)
        control.run(0, 2) { it % 5 == 0 }
        assertEquals(3_500_000, control.current)
        control.run(2 * second, 30) { it % 2 == 0 }
        assertEquals(1_000_000, control.current)
    }

    @Test
    fun raisesTheRateSlowlyUpToTheLimit() {
        val control = BitrateControl(1_000_000, 8_000_000, 5_000_000)
        control.run(0, 3) { false }
        assertEquals(5_000_000, control.current)
        control.run(3 * second, 3) { false }
        assertEquals(5_750_000, control.current)
        control.run(6 * second, 60) { false }
        assertEquals(8_000_000, control.current)
    }

    @Test
    fun anIsolatedSkipChangesNothing() {
        val control = BitrateControl(1_000_000, 8_000_000, 5_000_000)
        control.run(0, 20) { it % 60 == 0 }
        assertEquals(5_000_000, control.current)
    }

    @Test
    fun resetGoesBackToTheStart() {
        val control = BitrateControl(1_000_000, 8_000_000, 5_000_000)
        control.run(0, 5) { true }
        control.reset()
        assertEquals(5_000_000, control.current)
        assertNull(control.frame(0, false))
    }

    @Test
    fun meterReportsWhatWasSentInTheLastSecond() {
        val meter = StreamMeter()
        for (i in 0..60) meter.sent(i * frame, 12_000_000)
        for (i in 0 until 4) meter.skipped(60 * frame - i)
        val reading = meter.read(60 * frame)
        assertEquals(30f, reading.fps, 0.5f)
        assertEquals(12f, reading.encodeMs!!, 0.01f)
        assertEquals(4, reading.skipped)
    }

    @Test
    fun meterIsEmptyAfterASilentSecond() {
        val meter = StreamMeter()
        meter.sent(0, 5)
        meter.skipped(0)
        val reading = meter.read(5 * second)
        assertEquals(0f, reading.fps, 0f)
        assertNull(reading.encodeMs)
        assertEquals(0, reading.skipped)
    }
}
