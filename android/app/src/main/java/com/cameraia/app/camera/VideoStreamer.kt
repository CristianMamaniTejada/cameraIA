package com.cameraia.app.camera

import android.graphics.ImageFormat
import android.graphics.Rect
import android.graphics.YuvImage
import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaCodecInfo.CodecCapabilities
import android.media.MediaCodecInfo.EncoderCapabilities
import android.media.MediaCodecList
import android.media.MediaFormat
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.HandlerThread
import android.os.Process
import android.os.SystemClock
import android.util.Log
import com.cameraia.app.contract.LinkState
import com.cameraia.app.contract.PcLink
import com.cameraia.app.link.LiveMessage
import com.cameraia.app.motion.PlaneView
import com.cameraia.app.motion.rotateNv21
import com.cameraia.app.motion.toNv21
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.util.concurrent.ConcurrentLinkedQueue
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/** Medidas del video en vivo. [width] y [height] son los de la imagen ya vertical. */
data class StreamStats(
    val codec: String,
    val width: Int,
    val height: Int,
    val fps: Float,
    /** Entre que el cuadro llega de la cámara y sale comprimido. Null si no salió ninguno. */
    val encodeMs: Float?,
    /** Cuadros saltados en el último segundo porque la red o el codificador iban atrasados. */
    val skipped: Int,
    val bitrate: Int,
)

/**
 * Video en vivo hacia la PC: H.264 por hardware y, si el equipo no puede, JPEG.
 *
 * Si hay retraso se saltan cuadros antes de comprimirlos, nunca después: cada cuadro H.264 depende del anterior.
 * [submit] corre en el hilo de análisis y no espera al codificador, que entrega sus salidas en un hilo propio.
 */
class VideoStreamer(private val link: PcLink) {
    private val _stats = MutableStateFlow<StreamStats?>(null)
    /** Null si no se está mandando video. */
    val stats: StateFlow<StreamStats?> = _stats.asStateFlow()

    private val thread = HandlerThread("video-h264", Process.THREAD_PRIORITY_DISPLAY).apply { start() }
    private val handler = Handler(thread.looper)
    private val meter = StreamMeter()

    /**
     * Protege todo lo que sigue. Al codificador solo se le escribe con él tomado, así que tras [stop] ya no hay ninguna
     * copia en marcha y se puede liberar su memoria.
     */
    private val lock = Any()
    private val control = BitrateControl(MIN_BITRATE, MAX_BITRATE, START_BITRATE)
    private val copier = PlaneCopy()
    private var encoder: H264Encoder? = null
    private var useJpeg = false
    private var failures = 0
    private var startedNs = 0L
    private var lastNs = Long.MIN_VALUE
    private var publishedNs = 0L
    private var closed = false

    @Volatile private var wantsKeyframe = false

    /** Apagado mientras la cámara es de otro (escaneo) o la app no se ve. Al apagarlo suelta el codificador. */
    @Volatile var enabled = false
        set(value) {
            field = value
            if (!value) stop()
        }

    /** El siguiente cuadro será clave. Se puede llamar desde cualquier hilo. */
    fun requestKeyframe() {
        wantsKeyframe = true
    }

    /** Hilo de análisis. Los planos de [frame] no se usan después de volver. */
    fun submit(frame: YuvFrame) {
        if (!enabled || link.state.value != LinkState.CONNECTED) {
            stop()
            return
        }
        synchronized(lock) {
            if (closed || !enabled) return
            // Cambió la base de tiempo de la cámara: el codificador exige marcas crecientes, así que empieza otro.
            if (frame.tNs < lastNs) dropEncoder()
            else if (lastNs != Long.MIN_VALUE && frame.tNs - lastNs < MIN_GAP_NS) return
            lastNs = frame.tNs

            val now = SystemClock.elapsedRealtimeNanos()
            val room = link.hasRoom()
            control.frame(now, skipped = !room)?.let { encoder?.setBitrate(it) }
            if (!room || !send(frame, now)) meter.skipped(now)
            publish(frame, now)
        }
    }

    /** Deja de mandar y suelta el codificador. El siguiente [submit] empieza de nuevo, con un cuadro clave. */
    fun stop() {
        synchronized(lock) {
            if (encoder == null && _stats.value == null && !useJpeg) return
            dropEncoder()
            useJpeg = false
            failures = 0
            control.reset()
            meter.reset()
            _stats.value = null
        }
    }

    fun close() {
        synchronized(lock) { closed = true }
        stop()
        thread.quitSafely()
    }

    private fun publish(frame: YuvFrame, now: Long) {
        if (now - publishedNs < PUBLISH_EVERY_NS) return
        publishedNs = now
        val m = meter.read(now)
        val turned = frame.turns % 2 != 0
        val w = encoder?.width ?: frame.width
        val h = encoder?.height ?: frame.height
        _stats.value = StreamStats(
            if (useJpeg) "jpeg" else "h264", if (turned) h else w, if (turned) w else h, m.fps, m.encodeMs, m.skipped, control.current,
        )
    }

    /** False si el cuadro no se pudo mandar. */
    private fun send(frame: YuvFrame, now: Long): Boolean {
        if (!useJpeg) {
            val current = encoderFor(frame, now)
            if (current != null) {
                try {
                    if (wantsKeyframe) {
                        wantsKeyframe = false
                        current.requestKeyframe()
                    }
                    return current.encode(frame, copier, now)
                } catch (e: RuntimeException) {
                    Log.w(TAG, "El codificador falló", e)
                    failed(now)
                    return false
                }
            }
            if (!useJpeg) return false
        }
        return sendJpeg(frame, now)
    }

    /** Reutiliza el codificador, o abre otro si cambió el tamaño o el anterior falló. Null si no hay ninguno que sirva. */
    private fun encoderFor(frame: YuvFrame, now: Long): H264Encoder? {
        encoder?.let {
            if (it.broken || it.isStuck(now)) {
                failed(now)
                if (useJpeg) return null
            } else if (it.sourceWidth != frame.width || it.sourceHeight != frame.height) {
                dropEncoder()
            } else {
                return it
            }
        }
        val opened = H264Encoder.open(frame.width, frame.height, control.current, handler, ::deliver)
        if (opened == null) {
            Log.w(TAG, "Sin codificador H.264 para ${frame.width}x${frame.height}: se usa JPEG")
            useJpeg = true
        }
        encoder = opened
        startedNs = now
        return opened
    }

    private fun failed(now: Long) {
        dropEncoder()
        if (now - startedNs > STABLE_NS) failures = 0
        if (++failures >= MAX_FAILURES) useJpeg = true
    }

    private fun dropEncoder() {
        encoder?.release()
        encoder = null
        lastNs = Long.MIN_VALUE
    }

    /** Hilo del codificador. */
    private fun deliver(message: ByteArray, tNs: Long, queuedNs: Long) {
        if (link.sendVideo(message, tNs)) {
            val now = SystemClock.elapsedRealtimeNanos()
            meter.sent(now, now - queuedNs)
        } else {
            // Se perdió un cuadro del que dependen los siguientes.
            wantsKeyframe = true
        }
    }

    /** Respaldo: comprime en el propio hilo de análisis, que mientras tanto descarta los cuadros que llegan. */
    private fun sendJpeg(frame: YuvFrame, now: Long): Boolean {
        val w = frame.width and 1.inv()
        val h = frame.height and 1.inv()
        val upright = rotateNv21(toNv21(frame.y, frame.u, frame.v, w, h), w, h, frame.turns * 90)
        val turned = frame.turns % 2 != 0
        val outW = if (turned) h else w
        val outH = if (turned) w else h
        val share = (control.current - MIN_BITRATE).toFloat() / (MAX_BITRATE - MIN_BITRATE)
        val out = ByteArrayOutputStream(JPEG_GUESS)
        out.write(LiveMessage.jpegHeader(frame.tNs), 0, LiveMessage.JPEG_HEADER)
        val done = YuvImage(upright, ImageFormat.NV21, outW, outH, null)
            .compressToJpeg(Rect(0, 0, outW, outH), (JPEG_MIN + share * (JPEG_MAX - JPEG_MIN)).toInt(), out)
        if (!done || !link.sendVideo(out.toByteArray(), frame.tNs)) return false
        val end = SystemClock.elapsedRealtimeNanos()
        meter.sent(end, end - now)
        return true
    }

    private companion object {
        const val TAG = "VideoStreamer"
        const val MIN_BITRATE = 1_000_000
        const val START_BITRATE = 5_000_000
        const val MAX_BITRATE = 8_000_000
        /** Con la cámara a 60 FPS manda uno de cada dos; a 30 deja pasar todos aunque lleguen algo irregulares. */
        const val MIN_GAP_NS = 22_000_000L
        const val PUBLISH_EVERY_NS = 500_000_000L
        const val STABLE_NS = 30_000_000_000L
        const val MAX_FAILURES = 3
        const val JPEG_GUESS = 160 * 1024
        const val JPEG_MIN = 35
        const val JPEG_MAX = 75
    }
}

/**
 * Codificador H.264 asíncrono. [encode], [setBitrate], [requestKeyframe] y [release] se llaman de uno en uno (los
 * serializa [VideoStreamer]); las salidas y el cierre ocurren en el hilo de [handler], y por eso nunca coinciden.
 */
private class H264Encoder private constructor(
    private val codec: MediaCodec,
    val sourceWidth: Int,
    val sourceHeight: Int,
    val width: Int,
    val height: Int,
    private val handler: Handler,
    private val deliver: (message: ByteArray, tNs: Long, queuedNs: Long) -> Unit,
) {
    private class Queued(val ptsUs: Long, val queuedNs: Long, val turns: Int)

    private val free = ConcurrentLinkedQueue<Int>()
    /** Cuadros dentro del codificador, en orden. */
    private val inside = ArrayDeque<Queued>()

    @Volatile var broken = false
        private set

    // Solo en el hilo de [handler].
    private var released = false
    private var headers: ByteArray? = null
    private var turns = 0

    private val callback = object : MediaCodec.Callback() {
        override fun onInputBufferAvailable(codec: MediaCodec, index: Int) {
            free.add(index)
        }

        override fun onOutputBufferAvailable(codec: MediaCodec, index: Int, info: MediaCodec.BufferInfo) {
            if (released) return
            try {
                output(index, info)
            } catch (e: IllegalStateException) {
                Log.w(TAG, "Salida del codificador", e)
                broken = true
            }
        }

        override fun onError(codec: MediaCodec, e: MediaCodec.CodecException) {
            Log.w(TAG, "Error del codificador: ${e.diagnosticInfo}", e)
            broken = true
        }

        override fun onOutputFormatChanged(codec: MediaCodec, format: MediaFormat) {
            val sps = format.getByteBuffer("csd-0") ?: return
            val pps = format.getByteBuffer("csd-1")
            val a = ByteArray(sps.remaining()).also { sps.duplicate().get(it) }
            val b = if (pps == null) ByteArray(0) else ByteArray(pps.remaining()).also { pps.duplicate().get(it) }
            headers = a + b
        }
    }

    /** False si el codificador no tiene sitio: el cuadro se salta. */
    fun encode(frame: YuvFrame, copier: PlaneCopy, nowNs: Long): Boolean {
        if (synchronized(inside) { inside.size } >= MAX_INSIDE) return false
        val index = free.poll() ?: return false
        // Después de getInputImage no se puede volver a pedir el búfer, así que el tamaño se lee antes.
        val size = codec.getInputBuffer(index)?.capacity() ?: (width * height * 3 / 2)
        val image = checkNotNull(codec.getInputImage(index)) { "El codificador no da una imagen de entrada" }
        val (y, u, v) = image.planes.map { PlaneView(it.buffer, it.rowStride, it.pixelStride) }
        copier.copy(frame, y, u, v, width, height)
        val ptsUs = frame.tNs / 1000
        synchronized(inside) { inside.addLast(Queued(ptsUs, nowNs, frame.turns)) }
        codec.queueInputBuffer(index, 0, size, ptsUs, 0)
        return true
    }

    /** True si lleva demasiado sin entregar nada: algunos equipos se quedan así sin avisar. */
    fun isStuck(nowNs: Long): Boolean = synchronized(inside) {
        val oldest = inside.firstOrNull()
        oldest != null && nowNs - oldest.queuedNs > STUCK_NS
    }

    fun setBitrate(bitrate: Int) = set(MediaCodec.PARAMETER_KEY_VIDEO_BITRATE, bitrate)

    fun requestKeyframe() = set(MediaCodec.PARAMETER_KEY_REQUEST_SYNC_FRAME, 0)

    private fun set(key: String, value: Int) {
        try {
            codec.setParameters(Bundle().apply { putInt(key, value) })
        } catch (e: IllegalStateException) {
            Log.w(TAG, "No se aplicó $key", e)
            broken = true
        }
    }

    fun release() {
        handler.post {
            released = true
            try {
                codec.stop()
            } catch (e: IllegalStateException) {
                Log.w(TAG, "Al parar el codificador", e)
            }
            codec.release()
        }
    }

    private fun output(index: Int, info: MediaCodec.BufferInfo) {
        val buffer = codec.getOutputBuffer(index)
        if (buffer == null || info.size <= 0) {
            codec.releaseOutputBuffer(index, false)
            return
        }
        val data = buffer.duplicate()
        // Por el tipo base: el retorno covariante no existe en los Android antiguos.
        val bounds: java.nio.Buffer = data
        bounds.limit(info.offset + info.size)
        bounds.position(info.offset)

        if (info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG != 0) {
            headers = ByteArray(info.size).also { data.get(it) }
            codec.releaseOutputBuffer(index, false)
            return
        }

        val key = info.flags and MediaCodec.BUFFER_FLAG_KEY_FRAME != 0
        val head = ByteArray(minOf(info.size, HEAD))
        data.duplicate().get(head)
        val extra = if (key && !LiveMessage.hasSps(head)) headers ?: ByteArray(0) else ByteArray(0)
        val start = LiveMessage.H264_HEADER + extra.size
        val message = ByteArray(start + info.size)
        extra.copyInto(message, LiveMessage.H264_HEADER)
        data.get(message, start, info.size)
        val ptsUs = info.presentationTimeUs
        codec.releaseOutputBuffer(index, false)

        val queued = take(ptsUs)
        if (queued != null) turns = queued.turns
        val tNs = ptsUs * 1000
        val now = SystemClock.elapsedRealtimeNanos()
        LiveMessage.writeH264Header(message, key, turns, tNs, (now - tNs) / 1000)
        deliver(message, tNs, queued?.queuedNs ?: now)
    }

    /** Quita de la lista el cuadro [ptsUs] y los anteriores que el codificador haya descartado. */
    private fun take(ptsUs: Long): Queued? = synchronized(inside) {
        while (inside.isNotEmpty() && inside.first().ptsUs < ptsUs) inside.removeFirst()
        if (inside.isNotEmpty() && inside.first().ptsUs == ptsUs) inside.removeFirst() else null
    }

    companion object {
        private const val TAG = "H264Encoder"
        private const val MIME = MediaFormat.MIMETYPE_VIDEO_AVC
        private const val FPS = 30
        private const val FAST_RATE = 60
        private const val KEY_EVERY_S = 2
        /** Más cuadros dentro del codificador es retraso, no velocidad. */
        private const val MAX_INSIDE = 3
        private const val STUCK_NS = 1_500_000_000L
        private const val HEAD = 64

        /** Prueba primero los codificadores por hardware, cada uno con ajustes de baja latencia y luego con los básicos. */
        fun open(
            sourceWidth: Int, sourceHeight: Int, bitrate: Int, handler: Handler,
            deliver: (message: ByteArray, tNs: Long, queuedNs: Long) -> Unit,
        ): H264Encoder? {
            val candidates = MediaCodecList(MediaCodecList.REGULAR_CODECS).codecInfos
                .filter { info -> info.isEncoder && info.supportedTypes.any { it.equals(MIME, ignoreCase = true) } }
                .sortedBy { !isHardware(it) }
            for (info in candidates) {
                val caps = try {
                    info.getCapabilitiesForType(MIME)
                } catch (e: IllegalArgumentException) {
                    continue
                }
                val video = caps.videoCapabilities ?: continue
                if (CodecCapabilities.COLOR_FormatYUV420Flexible !in caps.colorFormats) continue
                val width = sourceWidth - sourceWidth % maxOf(2, video.widthAlignment)
                val height = sourceHeight - sourceHeight % maxOf(2, video.heightAlignment)
                if (!video.isSizeSupported(width, height)) continue
                val rate = video.bitrateRange.clamp(bitrate)
                for (tuned in listOf(true, false)) {
                    val format = format(width, height, rate, caps, tuned)
                    start(info.name, format, sourceWidth, sourceHeight, width, height, handler, deliver)?.let { return it }
                }
            }
            return null
        }

        private fun isHardware(info: MediaCodecInfo): Boolean =
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) info.isHardwareAccelerated
            else !info.name.startsWith("OMX.google.") && !info.name.startsWith("c2.android.")

        private fun start(
            name: String, format: MediaFormat, sourceWidth: Int, sourceHeight: Int, width: Int, height: Int, handler: Handler,
            deliver: (message: ByteArray, tNs: Long, queuedNs: Long) -> Unit,
        ): H264Encoder? {
            val codec = try {
                MediaCodec.createByCodecName(name)
            } catch (e: IOException) {
                Log.w(TAG, "No se pudo abrir $name", e)
                return null
            } catch (e: IllegalArgumentException) {
                Log.w(TAG, "No se pudo abrir $name", e)
                return null
            }
            try {
                val encoder = H264Encoder(codec, sourceWidth, sourceHeight, width, height, handler, deliver)
                codec.setCallback(encoder.callback, handler)
                codec.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
                codec.start()
                Log.i(TAG, "Codificador $name a ${width}x$height")
                return encoder
            } catch (e: RuntimeException) {
                // IllegalArgumentException si no admite el formato; IllegalStateException o CodecException si no hay recursos.
                Log.w(TAG, "$name no aceptó $format", e)
                codec.release()
                return null
            }
        }

        private fun format(width: Int, height: Int, bitrate: Int, caps: CodecCapabilities, tuned: Boolean): MediaFormat {
            val format = MediaFormat.createVideoFormat(MIME, width, height)
            format.setInteger(MediaFormat.KEY_COLOR_FORMAT, CodecCapabilities.COLOR_FormatYUV420Flexible)
            format.setInteger(MediaFormat.KEY_BIT_RATE, bitrate)
            format.setInteger(MediaFormat.KEY_FRAME_RATE, FPS)
            format.setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, KEY_EVERY_S)
            // Un cuadro B obliga a esperar al siguiente. El perfil Baseline no los tiene.
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) format.setInteger(MediaFormat.KEY_MAX_B_FRAMES, 0)
            else format.setInteger(MediaFormat.KEY_PROFILE, MediaCodecInfo.CodecProfileLevel.AVCProfileBaseline)
            if (!tuned) return format

            // KEY_LOW_LATENCY no se usa: según su documentación solo vale para decodificadores.
            format.setInteger(MediaFormat.KEY_LATENCY, 1)
            format.setInteger(MediaFormat.KEY_PRIORITY, 0)
            if (caps.encoderCapabilities?.isBitrateModeSupported(EncoderCapabilities.BITRATE_MODE_CBR) == true) {
                format.setInteger(MediaFormat.KEY_BITRATE_MODE, EncoderCapabilities.BITRATE_MODE_CBR)
            }
            // Pedir más velocidad de la necesaria sube la frecuencia del chip y acorta la espera de cada cuadro.
            val rates = caps.videoCapabilities?.getSupportedFrameRatesFor(width, height)
            if (rates != null && rates.upper >= FAST_RATE) format.setInteger(MediaFormat.KEY_OPERATING_RATE, FAST_RATE)
            // La cámara entrega color de rango completo (JFIF, BT.601); sin decirlo, la PC lo vería lavado.
            format.setInteger(MediaFormat.KEY_COLOR_RANGE, MediaFormat.COLOR_RANGE_FULL)
            format.setInteger(MediaFormat.KEY_COLOR_STANDARD, MediaFormat.COLOR_STANDARD_BT601_PAL)
            format.setInteger(MediaFormat.KEY_COLOR_TRANSFER, MediaFormat.COLOR_TRANSFER_SDR_VIDEO)
            return format
        }
    }
}
