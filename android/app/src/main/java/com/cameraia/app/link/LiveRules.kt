package com.cameraia.app.link

import com.cameraia.app.contract.PcCommand
import java.nio.ByteBuffer

/** Cabeceras de los binarios de `/live`. Enteros big-endian, que es el orden por defecto de [ByteBuffer]. */
object LiveMessage {
    const val H264_HEADER = 16
    const val JPEG_HEADER = 8
    private const val KIND_H264: Byte = 1
    private const val MAX_U32 = 0xFFFF_FFFFL

    /** [turns]: cuartos de vuelta en sentido horario que faltan para ver la imagen vertical. */
    fun writeH264Header(out: ByteArray, key: Boolean, turns: Int, tNs: Long, delayUs: Long) {
        ByteBuffer.wrap(out, 0, H264_HEADER)
            .put(KIND_H264)
            .put(if (key) 1.toByte() else 0.toByte())
            .put((turns and 3).toByte())
            .put(0.toByte())
            .putLong(tNs)
            .putInt(delayUs.coerceIn(0, MAX_U32).toInt())
    }

    /** El primer byte queda en 0 porque [tNs] es positivo y nunca llega a 2^56: así se distingue del H.264. */
    fun jpegHeader(tNs: Long): ByteArray = ByteBuffer.allocate(JPEG_HEADER).putLong(tNs).array()

    /** True si un cuadro Annex B trae su SPS entre los primeros bytes, y por tanto no hay que añadírselo. */
    fun hasSps(head: ByteArray): Boolean {
        for (i in 0..head.size - 4) {
            if (head[i] == 0.toByte() && head[i + 1] == 0.toByte() && head[i + 2] == 1.toByte() && head[i + 3].toInt() and 0x1F == 7) return true
        }
        return false
    }
}

/**
 * Cuadros enviados que la PC todavía no confirmó. Con [max] pendientes no hay sitio y la cámara se salta cuadros antes de
 * comprimirlos: así el retraso no se acumula. Si en esta conexión nunca llegó una confirmación, no limita.
 */
class AckWindow(private val max: Int) {
    private val pending = ArrayDeque<Long>()
    private var acked = false

    @Synchronized
    fun sent(tNs: Long) {
        pending.addLast(tNs)
        while (pending.size > KEEP) pending.removeFirst()
    }

    /** TCP conserva el orden, así que confirmar un cuadro confirma también los anteriores. */
    @Synchronized
    fun ack(tNs: Long) {
        acked = true
        while (pending.isNotEmpty() && pending.first() <= tNs) pending.removeFirst()
    }

    @Synchronized
    fun hasRoom(): Boolean = !acked || pending.size < max

    /** True si el video va atrasado: la subida de grabaciones cede el paso. */
    @Synchronized
    fun isLate(): Boolean = acked && pending.size >= LATE

    private companion object {
        const val KEEP = 240
        /** Con la red libre hay uno o dos cuadros en camino. */
        const val LATE = 3
    }
}

/** Traduce una orden del panel, o null si no se reconoce o su valor no sirve. [value] viene tal cual del JSON. */
fun commandOf(action: String, value: Any?): PcCommand? = when (action) {
    "record_start" -> PcCommand.RecordStart
    "record_stop" -> PcCommand.RecordStop
    "snapshot" -> PcCommand.Snapshot
    "lens" -> PcCommand.SwitchLens
    "scan_start" -> PcCommand.ScanStart
    "scan_stop" -> PcCommand.ScanStop
    "torch" -> (value as? Boolean)?.let { PcCommand.Torch(it) }
    "zoom" -> (value as? Number)?.toFloat()?.takeIf { it > 0f && it <= Float.MAX_VALUE }?.let { PcCommand.Zoom(it) }
    "question" -> (value as? String)?.let { PcCommand.Question(it.take(MAX_QUESTION)) }
    else -> null
}

private const val MAX_QUESTION = 2000
