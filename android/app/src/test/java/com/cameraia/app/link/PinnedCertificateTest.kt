package com.cameraia.app.link

import java.security.cert.CertificateException
import java.security.cert.CertificateFactory
import java.security.cert.X509Certificate
import java.util.Base64
import javax.net.ssl.SSLHandshakeException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

/** Certificados públicos de prueba, hechos con el mismo generador que usa la PC. Sus claves no se guardaron. */
class PinnedCertificateTest {
    private fun certificate(base64: String) = CertificateFactory.getInstance("X.509")
        .generateCertificate(Base64.getDecoder().decode(base64).inputStream()) as X509Certificate

    private val own = certificate(OWN)
    private val other = certificate(OTHER)
    private val pinned = PinnedCertificate("192.168.1.50", "5f1a79c8cad9b2f083095222bee9768f1e6bf790778cf73582fe2264eaf6d020")

    @Test fun aceptaSoloElCertificadoDelCodigo() {
        pinned.checkServerTrusted(arrayOf(own), "ECDHE_ECDSA")
        assertThrows(CertificateMismatch::class.java) { pinned.checkServerTrusted(arrayOf(other), "ECDHE_ECDSA") }
        // El bueno detrás del malo no sirve: cuenta el que presenta el servidor.
        assertThrows(CertificateMismatch::class.java) { pinned.checkServerTrusted(arrayOf(other, own), "ECDHE_ECDSA") }
        assertThrows(CertificateException::class.java) { pinned.checkServerTrusted(emptyArray(), "ECDHE_ECDSA") }
        assertThrows(CertificateException::class.java) { pinned.checkServerTrusted(null, null) }
        assertThrows(CertificateException::class.java) { pinned.checkClientTrusted(arrayOf(own), "ECDHE_ECDSA") }
        assertEquals(0, pinned.acceptedIssuers.size)
    }

    @Test fun sinSesionODesdeOtraDireccionNoHayConfianza() {
        assertFalse(pinned.verify("192.168.1.50", null))
        assertFalse(pinned.verify("192.168.1.51", null))
    }

    @Test fun reconoceElCertificadoEquivocadoDentroDeOtroError() {
        assertTrue(SSLHandshakeException("x").initCause(CertificateMismatch()).isCertificateMismatch())
        assertFalse(java.io.IOException("red").isCertificateMismatch())
    }

    private companion object {
        const val OWN =
            "MIIBXTCCAQSgAwIBAgIJQ4EjiRIS1GtfMAoGCCqGSM49BAMCMAwxCjAIBgNVBAMT" +
            "AWEwIBcNMjYxMjI1MDEwNzIyWhgPMjA1NjAxMDEwMDAwMDBaMAwxCjAIBgNVBAMT" +
            "AWEwWTATBgcqhkjOPQIBBggqhkjOPQMBBwNCAAT7WQKwFZED7fGiEgJxEU9SrvwM" +
            "Z7Qm/mZ8Y61fH2TzsToKSrZq+YD5Nsh4HZVhEVGRkWGkE/AtI7RC8k0tcud6o00w" +
            "SzAMBgNVHRMBAf8EAjAAMA4GA1UdDwEB/wQEAwIFoDAdBgNVHSUEFjAUBggrBgEF" +
            "BQcDAQYIKwYBBQUHAwIwDAYDVR0RBAUwA4IBYTAKBggqhkjOPQQDAgNHADBEAiAb" +
            "3edySddeTl1BgQkOzG2RPOgv47DmP8zJxcvWBellmAIgaK7fYXSDZcNtvjA+1Vs7" +
            "wjQDdyjqj9m1fOtL4bwA69c="
        const val OTHER =
            "MIIBXTCCAQSgAwIBAgIJcaCnSc6UlVrKMAoGCCqGSM49BAMCMAwxCjAIBgNVBAMT" +
            "AWIwIBcNMjYxMjI1MDEwNzIyWhgPMjA1NjAxMDEwMDAwMDBaMAwxCjAIBgNVBAMT" +
            "AWIwWTATBgcqhkjOPQIBBggqhkjOPQMBBwNCAASrG07OW+qms69BNH4zVoYuAzqy" +
            "lE8lF4ZrzaDLXLJlPOw6BgNbusSXqhkCX1l0Vi071cTtJYnezVhwKK6P8Jobo00w" +
            "SzAMBgNVHRMBAf8EAjAAMA4GA1UdDwEB/wQEAwIFoDAdBgNVHSUEFjAUBggrBgEF" +
            "BQcDAQYIKwYBBQUHAwIwDAYDVR0RBAUwA4IBYjAKBggqhkjOPQQDAgNHADBEAiBi" +
            "qr7EvLReoADeXesuGsm91wuJ4Zo6X3cykMLVMpZwpwIgPqJjnxMwzOqpyTDFpPmP" +
            "C845MjLAmh756kWdxJEzr70="
    }
}
