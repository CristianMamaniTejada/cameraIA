package com.cameraia.app.vision

import com.cameraia.app.contract.FaceData
import com.cameraia.app.contract.Hand
import com.cameraia.app.contract.TrackData
import java.io.File
import java.util.Locale
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class TrackJsonTest {
    private val full = TrackData(
        1_234_567_890_123L,
        listOf(Hand("left", 0.5f, listOf(floatArrayOf(0.25f, 1f, -0.125f)))),
        listOf(floatArrayOf(0f, 0.5f, 0f, 1f)),
        FaceData(listOf(floatArrayOf(0.5f, 0.5f, 0f)), 0.75f, Float.NaN),
    )

    @Test fun escribeElFormatoDelContrato() {
        val body = "\"t_ns\":1234567890123,\"hands\":[{\"side\":\"left\",\"score\":0.5,\"pts\":[[0.25,1.0,-0.125]]}]," +
            "\"pose\":[[0.0,0.5,0.0,1.0]],\"face\":{\"pts\":[[0.5,0.5,0.0]],\"blink_l\":0.75,\"blink_r\":null}"
        val previous = Locale.getDefault()
        try {
            Locale.setDefault(Locale.forLanguageTag("es-BO")) // coma decimal
            assertEquals("{$body}", TrackJson.line(full))
            assertEquals("{\"type\":\"track\",$body}", TrackJson.message(full))
        } finally {
            Locale.setDefault(previous)
        }
        assertEquals("{\"t_ns\":1,\"hands\":[],\"pose\":null,\"face\":null}", TrackJson.line(TrackData(1, emptyList(), null, null)))
    }

    @Test fun elRegistroTerminaDeEscribirAntesDeCerrar() {
        val file = File.createTempFile("track", ".jsonl")
        val errors = mutableListOf<String>()
        try {
            val log = TrackLog(file) { errors += it }
            repeat(50) { log.add(TrackData(it.toLong(), emptyList(), null, null)) }
            log.close()
            log.add(full) // tarde: se ignora
            val lines = file.readLines()
            assertEquals(50, lines.size)
            assertTrue(lines.last().startsWith("{\"t_ns\":49,"))
            assertTrue(errors.isEmpty())
        } finally {
            file.delete()
        }
    }
}
