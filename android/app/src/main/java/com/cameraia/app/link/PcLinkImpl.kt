package com.cameraia.app.link

import android.content.Context
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import com.cameraia.app.contract.LinkState
import com.cameraia.app.contract.PcCommand
import com.cameraia.app.contract.PcLink
import com.cameraia.app.contract.PhoneStatus
import com.cameraia.app.contract.ScanState
import com.cameraia.app.contract.UploadState
import java.io.File
import java.net.Proxy
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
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
import okio.ByteString.Companion.toByteString
import org.json.JSONException
import org.json.JSONObject

class PcLinkImpl(context: Context) : PcLink {
    private val app = context.applicationContext
    private val prefs = app.getSharedPreferences("pc_link", Context.MODE_PRIVATE)
    private val main = Handler(Looper.getMainLooper())

    /** Todo el estado de la conexión se toca solo desde este hilo. */
    private val net = Executors.newSingleThreadScheduledExecutor { Thread(it, "link") }
    private val uploads = Executors.newSingleThreadExecutor { Thread(it, "link-upload") }

    private val _state = MutableStateFlow(LinkState.DISCONNECTED)
    override val state: StateFlow<LinkState> = _state.asStateFlow()
    private val _message = MutableStateFlow<String?>(null)
    override val message: StateFlow<String?> = _message.asStateFlow()
    private val _upload = MutableStateFlow<UploadState?>(null)
    override val upload: StateFlow<UploadState?> = _upload.asStateFlow()
    @Volatile override var onCommand: ((PcCommand) -> Unit)? = null
    @Volatile override var onKeyframe: (() -> Unit)? = null

    /** Cliente y dirección de un emparejamiento. Cada uno tiene el suyo: la huella nunca se mezcla. */
    private class Pc(pairing: Pairing) {
        val token = pairing.token
        val url: HttpUrl = HttpUrl.Builder().scheme("https").host(pairing.host).port(pairing.port).build()
        val client: OkHttpClient
        val uploadClient: OkHttpClient

        init {
            val pinned = PinnedCertificate(url.host, pairing.fingerprint)
            client = OkHttpClient.Builder()
                .socketFactory(LiveSockets)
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
    @Volatile private var window = AckWindow(MAX_UNACKED)
    @Volatile private var uploader: CaptureUploader? = null

    // Hilo `net`.
    private var failures = 0
    private var retry: ScheduledFuture<*>? = null
    private val wifi: WifiManager.WifiLock? = wifiLock()

    init {
        prefs.getString(KEY, null)?.let { Pairing.parse(it) }?.let { start(it) }
    }

    /** Con el ahorro de energía del wifi, el teléfono puede tardar más de 100 ms en oír las respuestas de la PC. */
    private fun wifiLock(): WifiManager.WifiLock? {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return null
        val manager = app.getSystemService(Context.WIFI_SERVICE) as? WifiManager ?: return null
        return manager.createWifiLock(WifiManager.WIFI_MODE_FULL_LOW_LATENCY, "cameraia:live").apply { setReferenceCounted(false) }
    }

    private fun holdWifi(on: Boolean) {
        try {
            if (on) wifi?.acquire() else if (wifi?.isHeld == true) wifi.release()
        } catch (e: RuntimeException) {
            // Es solo una mejora: sin ella el enlace funciona igual.
            Log.w(TAG, "Modo de baja latencia del wifi", e)
        }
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
        holdWifi(false)
    }

    private fun connect() {
        val target = pc ?: return
        _state.value = LinkState.CONNECTING
        val request = Request.Builder()
            .url(target.url.newBuilder().addPathSegment("live").build())
            .header("Authorization", "Bearer ${target.token}")
            .build()
        val listener = Listener()
        window = listener.window
        socket = target.client.newWebSocket(request, listener)
    }

    /** [permanent]: reintentar no lo arregla, hace falta que el usuario empareje otra vez. */
    private fun lost(text: String, permanent: Boolean) {
        socket = null
        holdWifi(false)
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
        /** Propia de cada conexión: una confirmación tardía de la anterior no cuenta en la nueva. */
        val window = AckWindow(MAX_UNACKED)

        /** Ignora avisos tardíos de una conexión ya reemplazada. */
        private fun ifCurrent(webSocket: WebSocket, action: () -> Unit) = net.enqueue {
            if (socket === webSocket) action()
        }

        override fun onOpen(webSocket: WebSocket, response: Response) = ifCurrent(webSocket) {
            failures = 0
            val hello = JSONObject().put("type", "hello").put("schema", 2)
                .put("device", "${Build.MANUFACTURER} ${Build.MODEL}").put("android", Build.VERSION.RELEASE)
                .put("app", appVersion())
            webSocket.send(hello.toString())
            holdWifi(true)
            _message.value = null
            _state.value = LinkState.CONNECTED
            onKeyframe?.invoke()
        }

        /** `ping`, `ack` y `keyframe` se atienden aquí mismo: pasar por otro hilo falsearía la medida del retraso. */
        override fun onMessage(webSocket: WebSocket, text: String) {
            val message = try {
                JSONObject(text)
            } catch (e: JSONException) {
                return
            }
            when (message.optString("type")) {
                "ping" -> webSocket.send(
                    JSONObject().put("type", "pong").put("t", message.opt("t"))
                        .put("phone_ns", SystemClock.elapsedRealtimeNanos()).toString(),
                )
                "ack" -> window.ack(message.optLong("t_ns"))
                "keyframe" -> onKeyframe?.invoke()
                "command" -> {
                    val command = commandOf(message.optString("action"), message.opt("value")) ?: return
                    ifCurrent(webSocket) { main.post { onCommand?.invoke(command) } }
                }
            }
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

    private fun appVersion(): String = app.packageManager.getPackageInfo(app.packageName, 0).versionName ?: "?"

    // ---------- En vivo ----------

    override fun hasRoom(): Boolean {
        val target = liveSocket() ?: return false
        return window.hasRoom() && target.queueSize() < MAX_QUEUE
    }

    override fun sendVideo(message: ByteArray, tNs: Long): Boolean {
        val target = liveSocket() ?: return false
        // Se apunta antes de mandar: la confirmación puede llegar enseguida.
        window.sent(tNs)
        return target.send(message.toByteString())
    }

    override fun sendStatus(status: PhoneStatus) {
        liveSocket()?.send(status.toJson().toString())
    }

    private fun PhoneStatus.toJson(): JSONObject = JSONObject()
        .put("type", "status")
        .put("mode", if (scanMode) "scan" else "camera")
        .put("recording", recording)
        .put("capture", capture ?: JSONObject.NULL)
        .put("lens", lens)
        .put("can_switch", canSwitch)
        .put("has_torch", hasTorch)
        .put("torch", torch)
        .put("zoom", number(zoom))
        .put("min_zoom", number(minZoom))
        .put("max_zoom", number(maxZoom))
        .put("codec", codec)
        .put("width", width)
        .put("height", height)
        .put("fps", fps)
        .put("error", error ?: JSONObject.NULL)
        .put("scan", scan?.toJson() ?: JSONObject.NULL)

    private fun ScanState.toJson(): JSONObject = JSONObject()
        .put("ready", running)
        .put("tracking", tracking)
        .put("points", points)
        .put("path_m", number(pathLengthM))
        .put("message", message ?: JSONObject.NULL)

    /** Dos decimales. JSON no admite infinitos ni NaN, y [JSONObject] falla con ellos. */
    private fun number(value: Float): Double = if (value.isFinite()) Math.round(value * 100.0) / 100.0 else 0.0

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
            val current = CaptureUploader(
                target.uploadClient, target.url, target.token,
                liveIsLate = { liveSocket() != null && window.isLate() },
            ) { _upload.value = it }
            uploader = current
            current.upload(dir)
            uploader = null
        }
    }

    override fun close() {
        onCommand = null
        onKeyframe = null
        net.enqueue {
            dropConnection()
            _state.value = LinkState.DISCONNECTED
        }
        net.shutdown()
        uploads.shutdown()
    }

    /** Ejecuta en el hilo indicado; si el enlace ya se cerró, no hace nada. */
    private fun ExecutorService.enqueue(task: () -> Unit) {
        try {
            execute(task)
        } catch (e: RejectedExecutionException) {
            Log.d(TAG, "El enlace ya se cerró")
        }
    }

    private companion object {
        const val TAG = "PcLink"
        const val KEY = "pairing"
        const val REPLACED = 4000
        /** Cuadros sin confirmar: a 30 FPS son unos 170 ms. */
        const val MAX_UNACKED = 5
        /** Límite aparte de las confirmaciones, para no llenar la memoria si la PC no las manda. */
        const val MAX_QUEUE = 400_000L
    }
}
