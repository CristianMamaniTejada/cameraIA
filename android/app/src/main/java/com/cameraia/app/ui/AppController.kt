package com.cameraia.app.ui

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.os.SystemClock
import android.util.Log
import androidx.activity.ComponentActivity
import androidx.core.content.ContextCompat
import androidx.lifecycle.lifecycleScope
import com.cameraia.app.camera.CameraController
import com.cameraia.app.camera.CaptureStore
import com.cameraia.app.camera.Lens
import com.cameraia.app.camera.LocalCapture
import com.cameraia.app.camera.PhotoSaver
import com.cameraia.app.camera.RecordingResult
import com.cameraia.app.camera.VideoStreamer
import com.cameraia.app.camera.YuvFrame
import com.cameraia.app.contract.LinkState
import com.cameraia.app.contract.MotionRecorder
import com.cameraia.app.contract.PcCommand
import com.cameraia.app.contract.PcLink
import com.cameraia.app.contract.PhoneStatus
import com.cameraia.app.contract.ScanState
import com.cameraia.app.contract.SpaceScanner
import com.cameraia.app.link.PcLinkImpl
import com.cameraia.app.motion.MotionRecorderImpl
import com.cameraia.app.motion.SpaceScannerImpl
import com.cameraia.app.motion.toNv21
import com.google.mlkit.vision.barcode.BarcodeScannerOptions
import com.google.mlkit.vision.barcode.BarcodeScanning
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.common.InputImage
import java.io.File
import java.time.Instant
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.roundToInt
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.conflate
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.merge
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

/** El escaneo 3D lo pide la PC; en todo lo demás el celular es solo una cámara. */
enum class Mode { CAMERA, SCAN }

enum class Rec { IDLE, STARTING, RECORDING, STOPPING }

enum class Sheet { NONE, PAIR, LIBRARY, SETTINGS, QUESTION }

class Message(val text: String, val isError: Boolean)

data class AppUi(
    val cameraGranted: Boolean = false,
    val mode: Mode = Mode.CAMERA,
    val rec: Rec = Rec.IDLE,
    val recSinceNs: Long = 0,
    /** Grabación en curso o guardándose. */
    val recId: String? = null,
    val location: Boolean = false,
    /** A 60 FPS el teléfono se calienta y acaba dando menos cuadros: apagado por defecto. */
    val prefer60: Boolean = false,
    /** Mandar cada grabación a la PC al terminar, si está conectada. */
    val autoUpload: Boolean = true,
    val question: String = "",
    val sheet: Sheet = Sheet.NONE,
    val pairError: String? = null,
    val lastCaptureId: String? = null,
    val scanReady: Boolean = false,
    /** Grabaciones que la PC ya confirmó haber recibido enteras. */
    val sentIds: Set<String> = emptySet(),
)

/** Une cámara, video en vivo, sensores, enlace y escáner con la interfaz. Vive lo mismo que la actividad. */
class AppController(private val activity: ComponentActivity) {
    val link: PcLink = PcLinkImpl(activity.applicationContext)
    val motion: MotionRecorder = MotionRecorderImpl(activity.applicationContext)
    val streamer = VideoStreamer(link)
    val camera = CameraController(activity, ::onFrame)

    private var scannerOrNull: SpaceScanner? = null
    val scanner: SpaceScanner get() = scannerOrNull ?: SpaceScannerImpl(activity).also { scannerOrNull = it }

    private val settings = activity.getSharedPreferences("settings", Context.MODE_PRIVATE)
    private val _ui = MutableStateFlow(
        AppUi(
            cameraGranted = granted(Manifest.permission.CAMERA),
            prefer60 = settings.getBoolean(PREFER_60, false),
            autoUpload = settings.getBoolean(AUTO_UPLOAD, true),
            sentIds = settings.getStringSet(SENT, null).orEmpty().toSet(),
        ),
    )
    val ui: StateFlow<AppUi> = _ui.asStateFlow()
    private val _message = MutableStateFlow<Message?>(null)
    val message: StateFlow<Message?> = _message.asStateFlow()
    private val _captures = MutableStateFlow<List<LocalCapture>>(emptyList())
    val captures: StateFlow<List<LocalCapture>> = _captures.asStateFlow()

    /** Copia del estado del escáner: así informar a la PC no obliga a crear el escáner. */
    private val scan = MutableStateFlow<ScanState?>(null)
    private var scanJob: Job? = null

    private val store = CaptureStore(activity.applicationContext)
    private val scope = activity.lifecycleScope
    /** Sobrevive a la actividad para terminar de escribir meta.json. */
    private val saver = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val cameraLock = Mutex()
    private var visible = false

    private class Session(val dir: File, val createdUtc: Instant, val startNs: Long, val scan: Boolean, val lens: String) {
        var usedLocation = false
        var logging = true
    }
    private var session: Session? = null

    private val qrReader = BarcodeScanning.getClient(
        BarcodeScannerOptions.Builder().setBarcodeFormats(Barcode.FORMAT_QR_CODE).build(),
    )
    private val readingQr = AtomicBoolean(false)
    private var lastQr: String? = null
    private var lastQrMs = 0L

    init {
        link.onCommand = ::onCommand
        link.onKeyframe = streamer::requestKeyframe
        scope.launch {
            // Con cada cambio, pero como mucho cinco veces por segundo: conflate se queda con el último.
            merge<Any?>(_ui, camera.state, link.state, streamer.stats, scan, _message)
                .map { link.state.value to status() }
                .distinctUntilChanged()
                .conflate()
                .collect { (state, status) ->
                    if (state == LinkState.CONNECTED) link.sendStatus(status)
                    delay(STATUS_EVERY_MS)
                }
        }
        scope.launch {
            link.state.collect { state ->
                if (state == LinkState.CONNECTED && _ui.value.sheet == Sheet.PAIR) {
                    openSheet(Sheet.NONE)
                    say("PC conectada")
                }
            }
        }
        scope.launch {
            link.upload.collect { upload -> if (upload != null && upload.done) setSent(_ui.value.sentIds + upload.captureId) }
        }
        scope.launch {
            withContext(Dispatchers.IO) { runCatching { store.repair(null) } }
            refreshCaptures()
        }
    }

    private fun status(): PhoneStatus {
        val u = _ui.value
        val c = camera.state.value
        val video = streamer.stats.value
        val scanning = u.mode == Mode.SCAN
        return PhoneStatus(
            scanMode = scanning,
            recording = u.rec == Rec.RECORDING,
            capture = u.recId,
            lens = c.lens.id,
            canSwitch = c.canSwitch && !scanning,
            hasTorch = c.hasTorch && !scanning,
            torch = c.torchOn && !scanning,
            zoom = c.zoom,
            minZoom = c.minZoom,
            maxZoom = c.maxZoom,
            codec = video?.codec ?: "h264",
            width = video?.width ?: 0,
            height = video?.height ?: 0,
            fps = video?.fps?.roundToInt() ?: 0,
            error = c.error.takeIf { !scanning } ?: _message.value?.takeIf { it.isError }?.text,
            scan = if (!scanning) null else scan.value ?: ScanState(true, false, false, 0, 0f, "Pasando la cámara al escáner"),
        )
    }

    private fun granted(permission: String) =
        ContextCompat.checkSelfPermission(activity, permission) == PackageManager.PERMISSION_GRANTED

    val micMissing: Boolean get() = !granted(Manifest.permission.RECORD_AUDIO)

    // ---------- Ciclo de vida ----------

    fun onVisible() {
        visible = true
        motion.start()
        if (_ui.value.location) motion.setLocationEnabled(true)
        _ui.update { it.copy(cameraGranted = granted(Manifest.permission.CAMERA)) }
        applyCamera(force = false)
    }

    fun onHidden() {
        visible = false
        stopRecording()
        stopLogs()
        stopScanner()
        streamer.enabled = false
        motion.stop()
    }

    /** Instalar Servicios de Google Play para RA solo pausa la actividad: al volver se intenta de nuevo. */
    fun onResumed() {
        if (_ui.value.scanReady && !scanner.state.value.running) retryScan()
    }

    /** No hace nada si el escáner ya está en marcha o arrancando. */
    fun retryScan() {
        try {
            scanner.start()
        } catch (e: Exception) {
            fail("No se pudo iniciar el escaneo", e)
        }
    }

    fun onPermissionsChanged() {
        _ui.update { it.copy(cameraGranted = granted(Manifest.permission.CAMERA)) }
        applyCamera(force = false)
    }

    fun close() {
        link.onCommand = null
        link.onKeyframe = null
        camera.close()
        streamer.close()
        link.close()
        qrReader.close()
    }

    /** Deja abierta la cámara que toca (CameraX o ARCore). [force] vuelve a enlazar aunque ya esté abierta. */
    private fun applyCamera(force: Boolean) {
        if (!_ui.value.cameraGranted) return
        scope.launch {
            cameraLock.withLock {
                val u = _ui.value
                if (u.mode == Mode.SCAN) {
                    if (u.scanReady) return@withLock
                    streamer.enabled = false
                    camera.closeAndWait()
                    if (!visible || _ui.value.mode != Mode.SCAN) return@withLock
                    try {
                        val opened = scanner
                        opened.start()
                        scanJob?.cancel()
                        scanJob = scope.launch { opened.state.collect { scan.value = it } }
                        _ui.update { it.copy(scanReady = true) }
                    } catch (e: Exception) {
                        fail("No se pudo iniciar el escaneo", e)
                    }
                } else {
                    stopScanner()
                    streamer.enabled = visible
                    if (force || !camera.state.value.open) camera.open(camera.state.value.lens, u.prefer60)
                }
            }
        }
    }

    private fun stopScanner() {
        if (!_ui.value.scanReady) return
        _ui.update { it.copy(scanReady = false) }
        scanJob?.cancel()
        scanJob = null
        scan.value = null
        try {
            scannerOrNull?.stop()
        } catch (e: Exception) {
            fail("El escaneo no se cerró bien", e)
        }
    }

    // ---------- Cuadros ----------

    /** Hilo de análisis de la cámara. */
    private fun onFrame(frame: YuvFrame) {
        streamer.submit(frame)
        // Ya conectada, no hay código que leer: la copia y la lectura solo quitarían tiempo al video.
        if (_ui.value.sheet != Sheet.PAIR || link.state.value == LinkState.CONNECTED) return
        if (readingQr.compareAndSet(false, true)) readQr(frame)
    }

    private fun readQr(frame: YuvFrame) {
        val image = try {
            // Copia propia: la lectura termina después de que la cámara recupere su cuadro.
            val pixels = toNv21(frame.y, frame.u, frame.v, frame.width, frame.height)
            InputImage.fromByteArray(pixels, frame.width, frame.height, frame.turns * 90, InputImage.IMAGE_FORMAT_NV21)
        } catch (e: RuntimeException) {
            readingQr.set(false)
            throw e
        }
        qrReader.process(image)
            .addOnSuccessListener { codes -> codes.firstNotNullOfOrNull { it.rawValue }?.let(::pair) }
            .addOnFailureListener { e -> _ui.update { it.copy(pairError = "No se pudo leer el código: ${e.message}") } }
            .addOnCompleteListener { readingQr.set(false) }
    }

    private fun pair(text: String) {
        if (_ui.value.sheet != Sheet.PAIR) return
        if (link.state.value == LinkState.CONNECTING || link.state.value == LinkState.CONNECTED) return
        // El código sigue delante de la cámara: sin esta pausa, un fallo se reintentaría en cada cuadro.
        val now = SystemClock.elapsedRealtime()
        if (text == lastQr && now - lastQrMs < QR_RETRY_MS) return
        lastQr = text
        lastQrMs = now
        val ok = link.pair(text)
        _ui.update { it.copy(pairError = if (ok) null else "Ese código no es de cameraIA. Usa el que muestra el panel de la PC.") }
    }

    // ---------- Órdenes de la interfaz y de la PC ----------

    fun say(text: String, isError: Boolean = false) {
        _message.value = Message(text, isError)
    }

    fun clearMessage(shown: Message) {
        _message.compareAndSet(shown, null)
    }

    private fun fail(what: String, e: Throwable) {
        Log.e("AppController", what, e)
        say("$what: ${e.message ?: e.javaClass.simpleName}", isError = true)
    }

    private fun onCommand(command: PcCommand) {
        when (command) {
            PcCommand.RecordStart -> startRecording()
            PcCommand.RecordStop -> stopRecording()
            PcCommand.Snapshot -> takePhoto()
            PcCommand.SwitchLens -> switchLens()
            PcCommand.ScanStart -> setMode(Mode.SCAN)
            PcCommand.ScanStop -> setMode(Mode.CAMERA)
            is PcCommand.Torch -> camera.setTorch(command.on)
            is PcCommand.Zoom -> camera.setZoom(command.ratio)
            is PcCommand.Question -> setQuestion(command.text)
        }
    }

    private fun setMode(mode: Mode) {
        val old = _ui.value
        if (old.mode == mode) return
        if (old.rec != Rec.IDLE) {
            say("Detén la grabación para cambiar entre cámara y escaneo", isError = true)
            return
        }
        // Emparejar necesita la cámara, así que esa hoja no puede quedar abierta sobre el escáner.
        _ui.update { it.copy(mode = mode, sheet = if (it.sheet == Sheet.PAIR) Sheet.NONE else it.sheet) }
        applyCamera(force = false)
    }

    fun leaveScan() = setMode(Mode.CAMERA)

    fun openSheet(sheet: Sheet) {
        if (sheet == Sheet.PAIR && _ui.value.mode == Mode.SCAN) {
            if (_ui.value.rec != Rec.IDLE) {
                say("Detén la grabación para emparejar la PC", isError = true)
                return
            }
            leaveScan()
        }
        if (sheet == Sheet.LIBRARY) refreshCaptures()
        lastQr = null
        _ui.update { it.copy(sheet = sheet, pairError = null) }
    }

    fun setQuestion(text: String) = _ui.update { it.copy(question = text.take(CaptureStore.MAX_QUESTION)) }
    fun dismissLastCapture() = _ui.update { it.copy(lastCaptureId = null) }

    /** Quien llama ya pidió el permiso; sin él, el interruptor se queda apagado. */
    fun setLocation(on: Boolean) {
        val allowed = on && (granted(Manifest.permission.ACCESS_FINE_LOCATION) || granted(Manifest.permission.ACCESS_COARSE_LOCATION))
        if (on && !allowed) say("Sin permiso de ubicación: queda apagada", isError = true)
        motion.setLocationEnabled(allowed)
        if (allowed) session?.usedLocation = true
        _ui.update { it.copy(location = allowed) }
    }

    fun setPrefer60(on: Boolean) {
        if (_ui.value.rec != Rec.IDLE) return
        settings.edit().putBoolean(PREFER_60, on).apply()
        _ui.update { it.copy(prefer60 = on) }
        if (_ui.value.mode == Mode.CAMERA) applyCamera(force = true)
    }

    fun setAutoUpload(on: Boolean) {
        settings.edit().putBoolean(AUTO_UPLOAD, on).apply()
        _ui.update { it.copy(autoUpload = on) }
    }

    private fun setSent(ids: Set<String>) {
        if (ids == _ui.value.sentIds) return
        settings.edit().putStringSet(SENT, ids).apply()
        _ui.update { it.copy(sentIds = ids) }
    }

    fun switchLens() {
        val s = camera.state.value
        if (_ui.value.mode == Mode.SCAN || !s.canSwitch) return
        if (_ui.value.rec != Rec.IDLE) {
            say("Detén la grabación para cambiar de cámara", isError = true)
            return
        }
        scope.launch {
            cameraLock.withLock {
                camera.open(if (s.lens == Lens.BACK) Lens.FRONT else Lens.BACK, _ui.value.prefer60)
            }
        }
    }

    fun retryCamera() = applyCamera(force = true)

    // ---------- Foto ----------

    fun takePhoto() {
        if (_ui.value.mode == Mode.SCAN) {
            say("En el escaneo no hay foto: los fotogramas se guardan al grabar", isError = true)
            return
        }
        val bitmap = camera.snapshot()
        if (bitmap == null) {
            say("Todavía no hay imagen para la foto", isError = true)
            return
        }
        scope.launch {
            try {
                val place = withContext(Dispatchers.IO) { PhotoSaver.save(activity.applicationContext, bitmap) }
                say("Foto de ${bitmap.width}×${bitmap.height} guardada en $place")
            } catch (e: Exception) {
                fail("No se pudo guardar la foto", e)
            }
        }
    }

    // ---------- Grabación ----------

    fun toggleRecording() {
        if (_ui.value.rec == Rec.IDLE) startRecording() else stopRecording()
    }

    fun startRecording() {
        val u = _ui.value
        if (u.rec != Rec.IDLE) return
        if (!visible) {
            say("Abre cameraIA en el celular para grabar", isError = true)
            return
        }
        val scan = u.mode == Mode.SCAN
        if (scan && !(u.scanReady && scanner.state.value.running)) {
            say("El escaneo todavía no está listo", isError = true)
            return
        }
        if (!scan && !camera.state.value.canRecord) {
            say(camera.state.value.notice ?: "La cámara todavía no está lista", isError = true)
            return
        }
        val dir = try {
            store.create()
        } catch (e: Exception) {
            fail("No se pudo empezar a grabar", e)
            return
        }
        val now = SystemClock.elapsedRealtimeNanos()
        val s = Session(dir, Instant.now(), now, scan, if (scan) Lens.BACK.id else camera.state.value.lens.id)
        s.usedLocation = u.location
        session = s
        _ui.update { it.copy(rec = Rec.STARTING, recSinceNs = now, recId = dir.name, lastCaptureId = null) }
        try {
            // Datos provisionales: si la app se cierra a mitad, la grabación se puede completar después.
            store.writeMeta(dir, metaOf(s, now, null, null))
            motion.startLog(dir)
            if (scan) {
                scanner.startLog(dir)
                _ui.update { it.copy(rec = Rec.RECORDING) }
            } else {
                val audio = granted(Manifest.permission.RECORD_AUDIO)
                val started = camera.startRecording(File(dir, "video.mp4"), audio, onStart = {
                    _ui.update {
                        if (it.rec == Rec.STARTING) it.copy(rec = Rec.RECORDING, recSinceNs = SystemClock.elapsedRealtimeNanos()) else it
                    }
                    if (!audio) say("Grabando sin audio: falta el permiso de micrófono", isError = true)
                }, onEnd = { result -> finishVideo(s, result) })
                check(started) { "la cámara no está lista" }
            }
        } catch (e: Exception) {
            stopLogs()
            session = null
            _ui.update { it.copy(rec = Rec.IDLE, recId = null) }
            saver.launch { store.delete(dir.name) }
            fail("No se pudo empezar a grabar", e)
        }
    }

    fun stopRecording() {
        val s = session ?: return
        if (_ui.value.rec != Rec.RECORDING && _ui.value.rec != Rec.STARTING) return
        _ui.update { it.copy(rec = Rec.STOPPING) }
        if (!s.scan) {
            camera.stopRecording()
            return
        }
        val durationMs = (SystemClock.elapsedRealtimeNanos() - s.startNs) / 1_000_000
        // Escribir la nube puede tardar décimas de segundo: se cierra en el hilo que guarda, no en el principal.
        s.logging = false
        closeLog { motion.stopLog() }
        val open = scannerOrNull
        save(s, s.startNs, durationMs, null, null) { open?.stopLog() }
    }

    private fun stopLogs() {
        val s = session ?: return
        if (!s.logging) return
        s.logging = false
        if (s.scan) closeLog { scannerOrNull?.stopLog() }
        closeLog { motion.stopLog() }
    }

    private fun closeLog(close: () -> Unit) {
        try {
            close()
        } catch (e: Exception) {
            fail("No se cerró bien un registro de la grabación", e)
        }
    }

    private fun finishVideo(s: Session, result: RecordingResult) {
        stopLogs()
        if (result.file.length() == 0L) {
            session = null
            _ui.update { it.copy(rec = Rec.IDLE, recId = null) }
            saver.launch { store.delete(s.dir.name) }
            say(result.error ?: "No se guardó el video", isError = true)
            return
        }
        save(s, result.startNs, result.durationMs, result.file, result.error)
    }

    /** [before] corre fuera del hilo principal, antes de escribir meta.json. */
    private fun save(s: Session, startNs: Long, durationMs: Long, video: File?, problem: String?, before: () -> Unit = {}) {
        // La pregunta se lee ahora: puede cambiar mientras se guarda.
        val question = _ui.value.question
        saver.launch {
            val error = try {
                before()
                store.writeMeta(s.dir, metaOf(s, startNs, durationMs, video, question))
                problem
            } catch (e: Exception) {
                Log.e("AppController", "meta.json", e)
                "La grabación se guardó sin sus datos: ${e.message}"
            }
            withContext(Dispatchers.Main) {
                session = null
                _ui.update { it.copy(rec = Rec.IDLE, recId = null, lastCaptureId = s.dir.name) }
                if (error != null) say(error, isError = true)
                refreshCaptures()
                // Sin PC queda pendiente: se manda con el botón de la tarjeta o desde Grabaciones.
                if (_ui.value.autoUpload && link.state.value == LinkState.CONNECTED) link.uploadCapture(s.dir)
            }
        }
    }

    private fun metaOf(s: Session, startNs: Long, durationMs: Long?, video: File?, question: String = _ui.value.question) =
        CaptureStore.meta(
            id = s.dir.name, scan = s.scan, createdUtc = s.createdUtc, startNs = startNs, durationMs = durationMs,
            video = video?.let { CaptureStore.inspect(it) }, lens = s.lens, question = question,
            locationEnabled = s.usedLocation,
        )

    // ---------- Grabaciones guardadas ----------

    fun refreshCaptures() {
        scope.launch {
            try {
                _captures.value = withContext(Dispatchers.IO) { store.list() }
            } catch (e: Exception) {
                fail("No se pudo leer la lista de grabaciones", e)
            }
        }
    }

    fun deleteCapture(id: String) {
        if (session?.dir?.name == id) return
        scope.launch {
            val ok = withContext(Dispatchers.IO) { store.delete(id) }
            if (_ui.value.lastCaptureId == id) dismissLastCapture()
            if (ok) setSent(_ui.value.sentIds - id)
            say(if (ok) "Grabación borrada" else "No se pudo borrar la grabación completa", isError = !ok)
            refreshCaptures()
        }
    }

    fun setCaptureQuestion(id: String, question: String) {
        scope.launch {
            try {
                withContext(Dispatchers.IO) { store.setQuestion(id, question) }
                refreshCaptures()
            } catch (e: Exception) {
                fail("No se guardó la pregunta", e)
            }
        }
    }

    fun sendToPc(id: String) {
        val capture = _captures.value.firstOrNull { it.id == id }
        when {
            capture == null -> say("La grabación ya no está en el teléfono", isError = true)
            session?.dir?.name == id -> say("La grabación todavía no terminó", isError = true)
            link.state.value != LinkState.CONNECTED -> {
                openSheet(Sheet.PAIR)
                say("Conecta la PC para mandar la grabación", isError = true)
            }
            else -> link.uploadCapture(capture.dir)
        }
    }

    private companion object {
        const val QR_RETRY_MS = 5_000L
        const val STATUS_EVERY_MS = 200L
        const val PREFER_60 = "prefer_60"
        const val AUTO_UPLOAD = "auto_upload"
        const val SENT = "sent"
    }
}
