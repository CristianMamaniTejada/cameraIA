package com.cameraia.app.link

/** Datos del QR: `cameraia://pair?host=<ip>&port=8443&token=<token>&fp=<sha256 en hex>`. */
class Pairing private constructor(val host: String, val port: Int, val token: String, val fingerprint: String) {

    fun toText() = "${PREFIX}host=$host&port=$port&token=$token&fp=$fingerprint"

    companion object {
        private const val PREFIX = "cameraia://pair?"
        private val TOKEN = Regex("[A-Za-z0-9_-]{32,128}")
        private val FINGERPRINT = Regex("[0-9a-f]{64}")

        /** null si el texto no es exactamente un código de cameraIA. */
        fun parse(text: String): Pairing? {
            if (!text.startsWith(PREFIX)) return null
            val pairs = text.removePrefix(PREFIX).split('&').map { it.substringBefore('=') to it.substringAfter('=', "") }
            val fields = pairs.toMap()
            if (fields.size != pairs.size) return null
            val host = fields["host"]?.takeIf { isLocal(it) } ?: return null
            val port = fields["port"]?.toIntOrNull()?.takeIf { it in 1..65535 } ?: return null
            val token = fields["token"]?.takeIf { TOKEN.matches(it) } ?: return null
            val fingerprint = fields["fp"]?.takeIf { FINGERPRINT.matches(it) } ?: return null
            return Pairing(host, port, token, fingerprint)
        }

        /** Solo IPv4 de redes propias: un QR ajeno no puede mandar las grabaciones a Internet. */
        private fun isLocal(host: String): Boolean {
            val parts = host.split('.')
            if (parts.size != 4) return false
            val n = parts.map { part ->
                part.toIntOrNull()?.takeIf { it in 0..255 && it.toString() == part } ?: return false
            }
            return n[0] == 10 || (n[0] == 192 && n[1] == 168) || (n[0] == 172 && n[1] in 16..31) ||
                (n[0] == 169 && n[1] == 254) || (n[0] == 100 && n[1] in 64..127)
        }
    }
}
