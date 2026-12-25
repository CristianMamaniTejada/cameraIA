package com.cameraia.app.link

import com.cameraia.app.contract.PcCommand
import java.nio.ByteBuffer
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LiveRulesTest {
    @Test
    fun h264HeaderFollowsTheContract() {
        val out = ByteArray(20) { 9 }
        LiveMessage.writeH264Header(out, key = true, turns = 1, tNs = 0x0102030405060708L, delayUs = 0x0A0B0C0DL)
        val expected = byteArrayOf(1, 1, 1, 0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13, 9, 9, 9, 9)
        assertArrayEquals(expected, out)
    }

    @Test
    fun h264HeaderKeepsTurnsAndDelayInRange() {
        val out = ByteArray(LiveMessage.H264_HEADER)
        LiveMessage.writeH264Header(out, key = false, turns = 7, tNs = 1, delayUs = -5)
        assertEquals(0, out[1].toInt())
        assertEquals(3, out[2].toInt())
        assertEquals(0, ByteBuffer.wrap(out).getInt(12))
        LiveMessage.writeH264Header(out, key = false, turns = 0, tNs = 1, delayUs = Long.MAX_VALUE)
        assertEquals(-1, ByteBuffer.wrap(out).getInt(12))
    }

    @Test
    fun jpegHeaderStartsWithZeroAndCarriesTheTime() {
        val tNs = 90L * 24 * 3600 * 1_000_000_000
        val header = LiveMessage.jpegHeader(tNs)
        assertEquals(LiveMessage.JPEG_HEADER, header.size)
        assertEquals(0, header[0].toInt())
        assertEquals(tNs, ByteBuffer.wrap(header).getLong())
    }

    @Test
    fun findsTheSpsAfterOtherUnits() {
        assertTrue(LiveMessage.hasSps(byteArrayOf(0, 0, 0, 1, 0x67, 0x42)))
        assertTrue(LiveMessage.hasSps(byteArrayOf(0, 0, 0, 1, 0x09, 0x10, 0, 0, 1, 0x27)))
        assertFalse(LiveMessage.hasSps(byteArrayOf(0, 0, 0, 1, 0x65, 0x11)))
        assertFalse(LiveMessage.hasSps(byteArrayOf(0, 0, 1)))
        assertFalse(LiveMessage.hasSps(ByteArray(0)))
    }

    @Test
    fun windowDoesNotLimitUntilTheFirstAck() {
        val window = AckWindow(3)
        for (t in 1L..1000L) window.sent(t)
        assertTrue(window.hasRoom())
        assertFalse(window.isLate())
    }

    @Test
    fun windowClosesWithTooManyPendingAndAnAckConfirmsTheEarlierOnes() {
        val window = AckWindow(5)
        window.sent(1)
        window.ack(1)
        for (t in 2L..5L) window.sent(t)
        assertTrue(window.hasRoom())
        assertTrue(window.isLate())
        window.sent(6)
        assertFalse(window.hasRoom())
        window.ack(4)
        assertTrue(window.hasRoom())
        assertFalse(window.isLate())
        window.ack(3)
        assertFalse(window.isLate())
    }

    @Test
    fun readsEveryCommandOfTheContract() {
        assertEquals(PcCommand.RecordStart, commandOf("record_start", null))
        assertEquals(PcCommand.RecordStop, commandOf("record_stop", null))
        assertEquals(PcCommand.Snapshot, commandOf("snapshot", null))
        assertEquals(PcCommand.SwitchLens, commandOf("lens", null))
        assertEquals(PcCommand.ScanStart, commandOf("scan_start", null))
        assertEquals(PcCommand.ScanStop, commandOf("scan_stop", null))
        assertEquals(PcCommand.Torch(true), commandOf("torch", true))
        assertEquals(PcCommand.Zoom(2f), commandOf("zoom", 2))
        assertEquals(PcCommand.Zoom(2.5f), commandOf("zoom", 2.5))
        assertEquals(PcCommand.Question("¿Qué pasó?"), commandOf("question", "¿Qué pasó?"))
    }

    @Test
    fun rejectsWrongValues() {
        assertNull(commandOf("torch", "true"))
        assertNull(commandOf("torch", null))
        assertNull(commandOf("zoom", "2"))
        assertNull(commandOf("zoom", 0))
        assertNull(commandOf("zoom", Double.NaN))
        assertNull(commandOf("zoom", Double.POSITIVE_INFINITY))
        assertNull(commandOf("question", null))
        assertNull(commandOf("otra", null))
        assertEquals(PcCommand.Question("a".repeat(2000)), commandOf("question", "a".repeat(5000)))
    }
}
