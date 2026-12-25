package com.cameraia.app.link

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LinkRulesTest {
    private val token = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNO_-"
    private val fp = "0123456789abcdef".repeat(4)
    private fun qr(host: String = "192.168.1.50", port: String = "8443", token: String = this.token, fp: String = this.fp) =
        "cameraia://pair?host=$host&port=$port&token=$token&fp=$fp"

    @Test fun leeElCodigoYLoVuelveAEscribirIgual() {
        val pairing = Pairing.parse(qr())!!
        assertEquals("192.168.1.50", pairing.host)
        assertEquals(8443, pairing.port)
        assertEquals(token, pairing.token)
        assertEquals(fp, pairing.fingerprint)
        assertEquals(qr(), pairing.toText())
        assertNotNull(Pairing.parse(qr(host = "10.0.0.2")))
        assertNotNull(Pairing.parse(qr(host = "172.31.0.2")))
    }

    @Test fun rechazaCodigosAjenosOIncompletos() {
        val bad = listOf(
            "", "https://ejemplo.com", "cameraia://pair", "cameraia://pair?host=192.168.1.50",
            qr(host = "8.8.8.8"), qr(host = "172.32.0.1"), qr(host = "ejemplo.com"), qr(host = "192.168.1"), qr(host = "192.168.01.5"),
            qr(host = "192.168.1.999"), qr(host = "192.168.1.5/x"),
            qr(port = "0"), qr(port = "70000"), qr(port = "x"),
            qr(token = "corto"), qr(token = "$token\r\nX: 1"),
            qr(fp = fp.dropLast(1)), qr(fp = fp.uppercase()), qr() + "&host=10.0.0.1",
        )
        for (text in bad) assertNull(text, Pairing.parse(text))
    }

    @Test fun laEsperaCreceHastaUnMaximo() {
        assertEquals(listOf(1L, 2L, 4L, 8L, 15L, 30L, 30L), (1..7).map { Backoff.delayMs(it) / 1000 })
        assertEquals(30_000L, Backoff.delayMs(1000))
        assertEquals(1000L, Backoff.delayMs(0))
    }

    @Test fun soloSubeArchivosDelContrato() {
        for (name in listOf("video.mp4", "meta.json", "kf_12.jpg", "cloud.ply")) assertTrue(name, PackageFiles.isAllowed(name))
        for (name in listOf("result.json", "metrics.json", "kf_.jpg", "kf_1.jpg.tmp", "../meta.json")) assertFalse(name, PackageFiles.isAllowed(name))
        assertTrue(PackageFiles.isId("cap_20260102_030405"))
        assertFalse(PackageFiles.isId("cap_20260102_030405x"))
    }

    @Test fun decideQueHacerConCadaRespuesta() {
        assertEquals(UploadStep.OK, uploadStep(200, null))
        assertEquals(UploadStep.ALREADY_COMPLETE, uploadStep(409, "already_complete"))
        assertEquals(UploadStep.FAIL, uploadStep(409, "incomplete"))
        assertEquals(UploadStep.RETRY, uploadStep(400, "interrupted"))
        assertEquals(UploadStep.FAIL, uploadStep(400, null))
        assertEquals(UploadStep.FAIL, uploadStep(401, null))
        assertEquals(UploadStep.FAIL, uploadStep(507, null))
        assertEquals(UploadStep.RETRY, uploadStep(500, null))
    }
}
