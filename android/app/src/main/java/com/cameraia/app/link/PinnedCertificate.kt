package com.cameraia.app.link

import java.security.MessageDigest
import java.security.cert.Certificate
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import javax.net.ssl.HostnameVerifier
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLPeerUnverifiedException
import javax.net.ssl.SSLSession
import javax.net.ssl.SSLSocketFactory
import javax.net.ssl.X509TrustManager

/** El servidor presentó un certificado distinto al del QR. */
class CertificateMismatch : CertificateException("El certificado de la PC no coincide con el código QR")

/**
 * Confía en un único certificado: el que tiene la huella SHA-256 del QR. Las autoridades del sistema no cuentan,
 * y no hay ningún camino que acepte otro. El protocolo TLS comprueba aparte que la PC tenga la clave privada.
 */
class PinnedCertificate(private val host: String, fingerprint: String) : X509TrustManager, HostnameVerifier {
    private val expected = ByteArray(32) { fingerprint.substring(it * 2, it * 2 + 2).toInt(16).toByte() }

    private fun matches(certificate: Certificate): Boolean =
        MessageDigest.isEqual(MessageDigest.getInstance("SHA-256").digest(certificate.encoded), expected)

    override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) {
        val certificate = chain?.firstOrNull() ?: throw CertificateException("La PC no presentó certificado")
        if (!matches(certificate)) throw CertificateMismatch()
    }

    override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) {
        throw CertificateException("La app no acepta conexiones entrantes")
    }

    override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()

    /** El certificado no lleva la IP, que cambia con la red: vale la huella, y solo para la dirección del QR. */
    override fun verify(hostname: String?, session: SSLSession?): Boolean {
        if (hostname != host || session == null) return false
        return try {
            matches(session.peerCertificates.first())
        } catch (e: SSLPeerUnverifiedException) {
            false
        }
    }

    fun socketFactory(): SSLSocketFactory =
        SSLContext.getInstance("TLS").apply { init(null, arrayOf(this@PinnedCertificate), null) }.socketFactory
}
