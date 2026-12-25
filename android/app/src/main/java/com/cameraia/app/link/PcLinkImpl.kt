package com.cameraia.app.link

import android.content.Context
import android.graphics.Bitmap
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Log
import com.cameraia.app.contract.Frame
import com.cameraia.app.contract.LinkState
import com.cameraia.app.contract.PcLink
import com.cameraia.app.contract.TrackData
import com.cameraia.app.contract.UploadState
import com.cameraia.app.vision.TrackJson
import java.io.File
import java.net.Proxy
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.max
import kotlin.math.roundToInt
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import okhttp3.HttpUrl
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.Buffer
import org.json.JSONException
import org.json.JSONObject

class PcLinkImpl(context: Context) : PcLink {
    private val prefs = context.applicationContext.getSharedPreferences("pc_link", Context.MODE_PRIVATE)
    private val main = Handler(Looper.getMainLooper())

    /** Todo el estado de la conexión se toca solo desde este hilo. */
    private val net = Executors.newSingleThreadScheduledExecutor { Thread(it, "link") }
    /** Comprime y serializa lo que va en vivo. */
    private val live = Executors.newSingleThreadExecutor { Thread(it, "link-live") }
    private val uploads = Executors.newSingleThreadExecutor { Thread(it, "link-upload") }

    private val _state = MutableStateFlow(LinkState.DISCONNECTED)
    override val state: StateFlow<LinkState> = _state.asStateFlow()
    private val _message = MutableStateFlow<String?>(null)
    override val message: StateFlow<String?> = _message.asStateFlow()
    private val _upload = MutableStateFlow<UploadState?>(null)
    override val upload: StateFlow<UploadState?> = _upload.asStateFlow()
    @Volatile override var onCommand: ((String) -> Unit)? = null

    /** Cliente y dirección de un emparejamiento. Cada uno tiene el suyo: la huella nunca se mezcla. */
    private class Pc(pairing: Pairing) {
        val token = pairing.token
        val url: HttpUrl = HttpUrl.Builder().scheme("https").host(pairing.host).port(pairing.port).build()
        val client: OkHttpClient
        val uploadClient: OkHttpClient

        init {
            val pinned = PinnedCertificate(url.host, pairing.fingerprint)
            client = OkHttpClient.Builder()
                .sslSocketFactory(pinned.socketFactory(), pinned)
                .hostnameVerifier(pinned)
                .protocols(listOf(Protocol.HTTP_1_1))
                .proxy(Proxy.NO_PROXY)
                .followRedirects(false)
                .followSslRedirects(false)
                .connectTimeout(5, TimeUnit.SECONDS)
                .readTimeout(15, TimeUnit.SECONDS)
                .writeTimeout(30, TimeUnit.SECONDS)
                .pingInterval(5, TimeUnit.SECONDS)
                .build()
            // La PC responde cuando el archivo ya está en su disco, y con un video grande eso tarda.
            uploadClient = client.newBuilder().readTimeout(120, TimeUnit.SECONDS).build()
        }

        fun close() {
            client.dispatcher.executorService.shutdown()
            client.connectionPool.evictAll()
        }
    }

    @Volatile private var pc: Pc? = null
    @Volatile private var socket: WebSocket? = null
    @Volatile private var uploader: CaptureUploader? = null

    // Hilo `net`.
    private var failures = 0
    private var retry: ScheduledFuture<*>? = null

    private val previewBusy = AtomicBoolean(false)
    private val trackBusy = AtomicBoolean(false)
    @Volatile private var previewNs = Long.MIN_VALUE / 2
    @Volatile private var trackNs = Long.MIN_VALUE / 2

    init {
        prefs.getString(KEY, null)?.let { Pairing.parse(it) }?.let { start(it) }
    }

    // ---------- Conexión ----------

    override fun pair(qrText: String): Boolean {
        val pairing = Pairing.parse(qrText.trim()) ?: return false
        prefs.edit().putString(KEY, pairing.toText()).apply()
        start(pairing)
        return true
    }

    private fun start(pairing: Pairing) {
        _state.value = LinkState.CONNECTING
        _message.value = null
        net.enqueue {
            dropConnection()
            pc = Pc(pairing)
            failures = 0
            connect()
        }
    }

    /** Olvida la PC: para volver a conectar hay que leer el QR otra vez. */
    override fun disconnect() {
        prefs.edit().remove(KEY).apply()
        net.enqueue {
            dropConnection()
            _state.value = LinkState.DISCONNECTED
            _message.value = null
        }
    }

    private fun dropConnection() {
        retry?.cancel(false)
        retry = null
        uploader?.cancel()
        socket?.cancel()
        socket = null
        pc?.close()
        pc = null
    }

    private fun connect() {
        val target = pc ?: return
        _state.value = LinkState.CONNECTING
        val request = Request.Builder()
            .url(target.url.newBuilder().addPathSegment("live").build())
            .header("Authorization", "Bearer ${target.token}")
            .build()
        socket = target.client.newWebSocket(request, Listener())
    }

    /** [permanent]: reintentar no lo arregla, hace falta que el usuario empareje otra vez. */
    private fun lost(text: String, permanent: Boolean) {
        socket = null
        if (permanent) {
            _message.value = text
            _state.value = LinkState.ERROR
            return
        }
        failures++
        val wait = Backoff.delayMs(failures)
        _message.value = "$text. Reintento en ${wait / 1000} s."
        // Entre intentos el estado es ERROR, no CONNECTING: así se puede leer otro QR mientras tanto.
        _state.value = LinkState.ERROR
        retry = net.schedule({ connect() }, wait, TimeUnit.MILLISECONDS)
    }

    private inner class Listener : WebSocketListener() {
        /** Ignora avisos tardíos de una conexión ya reemplazada. */
        private fun ifCurrent(webSocket: WebSocket, action: () -> Unit) = net.enqueue {
            if (socket === webSocket) action()
        }

        override fun onOpen(webSocket: WebSocket, response: Response) = ifCurrent(webSocket) {
            failures = 0
            val hello = JSONObject().put("type", "hello").put("schema", 1)
                .put("device", "${Build.MANUFACTURER} ${Build.MODEL}").put("android", Build.VERSION.RELEASE)
            webSocket.send(hello.toString())
            _message.value = null
            _state.value = LinkState.CONNECTED
        }

        override fun onMessage(webSocket: WebSocket, text: String) = ifCurrent(webSocket) {
            val action = try {
                JSONObject(text).takeIf { it.optString("type") == "command" }?.optString("action")
            } catch (e: JSONException) {
                null
            }
            if (action != null && action in COMMANDS) main.post { onCommand?.invoke(action) }
        }

        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
            webSocket.close(1000, null)
            ifCurrent(webSocket) {
                if (code == REPLACED) lost("Otro celular tomó la conexión", permanent = true)
                else lost("La PC cerró la conexión", permanent = false)
            }
        }

        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
            Log.i(TAG, "Conexión perdida: $t")
            val status = response?.code
            ifCurrent(webSocket) {
                when {
                    t.isCertificateMismatch() -> lost("El certificado de la PC no coincide con el código. Vuelve a emparejar.", permanent = true)
                    status == 401 -> lost("La PC rechazó el código. Vuelve a emparejar.", permanent = true)
                    else -> lost("Sin conexión con la PC", permanent = false)
                }
            }
        }
    }

    // ---------- En vivo ----------

    override fun sendPreview(frame: Frame) {
        val target = liveSocket() ?: return
        if (frame.tNs - previewNs in 0 until PREVIEW_EVERY_NS || target.queueSize() > MAX_QUEUE) return
        if (!previewBusy.compareAndSet(false, true)) return
        val copy = try {
            shrink(frame.bitmap)
        } catch (e: OutOfMemoryError) {
            Log.w(TAG, "Sin memoria para la vista previa", e)
            null
        }
        if (copy == null) {
            previewBusy.set(false)
            return
        }
        previewNs = frame.tNs
        val tNs = frame.tNs
        live.enqueue(orElse = { previewBusy.set(false) }) {
            try {
                val message = Buffer().writeLong(tNs)
                copy.compress(Bitmap.CompressFormat.JPEG, JPEG_QUALITY, message.outputStream())
                target.send(message.readByteString())
            } finally {
                copy.recycle()
                previewBusy.set(false)
            }
        }
    }

    /** Siempre devuelve una copia propia: el original es de la cámara. */
    private fun shrink(source: Bitmap): Bitmap? {
        val scale = MAX_SIDE.toFloat() / max(source.width, source.height)
        if (scale >= 1f) return source.copy(Bitmap.Config.ARGB_8888, false)
        return Bitmap.createScaledBitmap(source, (source.width * scale).roundToInt(), (source.height * scale).roundToInt(), true)
    }

    override fun sendTrack(track: TrackData) {
        val target = liveSocket() ?: return
        if (track.tNs - trackNs in 0 until TRACK_EVERY_NS || target.queueSize() > MAX_QUEUE) return
        if (!trackBusy.compareAndSet(false, true)) return
        trackNs = track.tNs
        live.enqueue(orElse = { trackBusy.set(false) }) {
            try {
                target.send(TrackJson.message(track))
            } finally {
                trackBusy.set(false)
            }
        }
    }

    override fun sendStatus(recording: Boolean, mode: String) {
        liveSocket()?.send(JSONObject().put("type", "status").put("recording", recording).put("mode", mode).toString())
    }

    private fun liveSocket(): WebSocket? = if (_state.value == LinkState.CONNECTED) socket else null

    // ---------- Subidas ----------

    override fun uploadCapture(dir: File) {
        val id = dir.name
        if (!PackageFiles.isId(id)) {
            _upload.value = UploadState(id, 0, 0, false, "La carpeta no es una grabación")
            return
        }
        val target = pc
        if (target == null) {
            _upload.value = UploadState(id, 0, 0, false, "No hay una PC emparejada")
            return
        }
        uploads.enqueue {
            // La PC pudo cambiar mientras esta subida esperaba su turno.
            if (pc !== target) {
                _upload.value = UploadState(id, 0, 0, false, "Subida cancelada")
                return@enqueue
            }
            val current = CaptureUploader(target.uploadClient, target.url, target.token) { _upload.value = it }
            uploader = current
            current.upload(dir)
            uploader = null
        }
    }

    override fun close() {
        onCommand = null
        net.enqueue {
            dropConnection()
            _state.value = LinkState.DISCONNECTED
        }
        net.shutdown()
        live.shutdown()
        uploads.shutdown()
    }

    /** Ejecuta en el hilo indicado; si el enlace ya se cerró, llama a [orElse]. */
    private fun ExecutorService.enqueue(orElse: () -> Unit = {}, task: () -> Unit) {
        try {
            execute(task)
        } catch (e: RejectedExecutionException) {
            orElse()
        }
    }

    private companion object {
        const val TAG = "PcLink"
        const val KEY = "pairing"
        const val REPLACED = 4000
        const val MAX_SIDE = 960
        const val JPEG_QUALITY = 70
        /** 60 ms y no 66,7: con cámaras de 30 y 60 FPS deja pasar justo 15 por segundo. */
        const val PREVIEW_EVERY_NS = 60_000_000L
        const val TRACK_EVERY_NS = 45_000_000L
        /** Unos tres cuadros en espera. Más que eso es retraso, no imagen en vivo. */
        const val MAX_QUEUE = 300_000L
        val COMMANDS = setOf("record_start", "record_stop", "snapshot")
    }
}
