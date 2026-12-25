package com.cameraia.app.ui

import android.Manifest
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.os.SystemClock
import android.util.Log
import androidx.activity.ComponentActivity
import androidx.core.content.ContextCompat
import androidx.lifecycle.lifecycleScope
import com.cameraia.app.camera.CameraController
import com.cameraia.app.camera.CaptureStore
import com.cameraia.app.camera.GestureActions
import com.cameraia.app.camera.Lens
import com.cameraia.app.camera.LocalCapture
import com.cameraia.app.camera.NativeModes
import com.cameraia.app.camera.NativeTask
import com.cameraia.app.camera.PhotoSaver
import com.cameraia.app.camera.RecordingResult
import com.cameraia.app.contract.Frame
import com.cameraia.app.contract.LinkState
import com.cameraia.app.contract.MotionRecorder
import com.cameraia.app.contract.PcLink
import com.cameraia.app.contract.SpaceScanner
import com.cameraia.app.contract.VisionEngine
import com.cameraia.app.contract.VisionOptions
import com.cameraia.app.link.PcLinkImpl
import com.cameraia.app.motion.MotionRecorderImpl
import com.cameraia.app.motion.SpaceScannerImpl
import com.cameraia.app.vision.VisionEngineImpl
import com.google.mlkit.vision.barcode.BarcodeScannerOptions
import com.google.mlkit.vision.barcode.BarcodeScanning
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.latin.TextRecognizerOptions
import java.io.File
import java.time.Instant
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

enum class Mode(val id: String, val label: String) {
    LIVE("live", "En vivo"),
    SKELETON("skeleton", "Esqueleto"),
    INSPECT("inspect", "Inspector"),
    TRACK("track", "Rastrear"),
    COUNT("count", "Contar"),
    EDGES("edges", "Bordes"),
    SCAN("scan", "Escaneo 3D"),
}

enum class Rec { IDLE, STARTING, RECORDING, STOPPING }

enum class Sheet { NONE, PAIR, LIBRARY, SETTINGS, QUESTION }

class Message(val text: String, val isError: Boolean)

/** [text] es null mientras se lee; vacío si no se encontró texto. */
class Inspection(val crop: Bitmap, val text: String?, val error: String? = null)

data class AppUi(
    val cameraGranted: Boolean = false,
    val mode: Mode = Mode.LIVE,
    val rec: Rec = Rec.IDLE,
    val recSinceNs: Long = 0,
    val hands: Boolean = true,
    val pose: Boolean = true,
    val face: Boolean = false,
    val gestures: Boolean = false,
    val location: Boolean = false,
    val prefer60: Boolean = true,
    val question: String = "",
    val sheet: Sheet = Sheet.NONE,
    val pairError: String? = null,
    val inspection: Inspection? = null,
    val lastCaptureId: String? = null,
    val scanReady: Boolean = false,
)

/** Medidas reales de los cuadros de análisis del último segundo. */
data class FrameStats(val width: Int, val height: Int, val fps: Float, val lastFrameNs: Long)

/** Une cámara, visión, sensores, enlace y escáner con la interfaz. Vive lo mismo que la actividad. */
class AppController(private val activity: ComponentActivity) {
    val vision: VisionEngine = VisionEngineImpl(activity.applicationContext)
    val link: PcLink = PcLinkImpl(activity.applicationContext)
    val motion: MotionRecorder = MotionRecorderImpl(activity.applicationContext)
    val core = NativeModes()
    val camera = CameraController(activity, ::onFrame)

    private var scannerOrNull: SpaceScanner? = null
    val scanner: SpaceScanner get() = scannerOrNull ?: SpaceScannerImpl(activity).also { scannerOrNull = it }

    private val _ui = MutableStateFlow(AppUi(cameraGranted = granted(Manifest.permission.CAMERA)))
    val ui: StateFlow<AppUi> = _ui.asStateFlow()
    private val _message = MutableStateFlow<Message?>(null)
    val message: StateFlow<Message?> = _message.asStateFlow()
    private val _stats = MutableStateFlow<FrameStats?>(null)
    val stats: StateFlow<FrameStats?> = _stats.asStateFlow()
    private val _captures = MutableStateFlow<List<LocalCapture>>(emptyList())
    val captures: StateFlow<List<LocalCapture>> = _captures.asStateFlow()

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

    private val gestures = GestureActions(
        onPhoto = ::takePhoto,
        onToggleRecording = ::toggleRecording,
        currentZoom = { camera.state.value.zoom },
        onZoom = camera::setZoom,
    )

    private val qrReader = BarcodeScanning.getClient(
        BarcodeScannerOptions.Builder().setBarcodeFormats(Barcode.FORMAT_QR_CODE).build(),
    )
    private val textReader = TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS)
    private val readingQr = AtomicBoolean(false)
    private var lastQr: String? = null
    private var lastQrMs = 0L

    // Estado propio del hilo de análisis.
    private val arrivals = ArrayDeque<Long>()
    private var statsNs = 0L
    @Volatile private var visionActive = false

    init {
        link.onCommand = ::onCommand
        scope.launch {
            _ui.map { options(it) }.distinctUntilChanged().collect { o ->
                visionActive = o.hands || o.pose || o.face
                vision.setOptions(o)
            }
        }
        scope.launch {
            vision.track.collect { track ->
                if (track == null) return@collect
                if (link.state.value == LinkState.CONNECTED) link.sendTrack(track)
                if (_ui.value.gestures && _ui.value.mode != Mode.SCAN) gestures.update(vision.gesture.value, track)
            }
        }
        scope.launch {
            combine(_ui, link.state) { u, l -> Triple(u.rec == Rec.RECORDING, u.mode.id, l) }.distinctUntilChanged()
                .collect { (recording, mode, state) ->
                    if (state == LinkState.CONNECTED) link.sendStatus(recording, mode)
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
            withContext(Dispatchers.IO) { runCatching { store.repair(null) } }
            refreshCaptures()
        }
    }

    /** Esqueleto visible, registro durante la grabación y gestos: cada uno pide solo lo que necesita. */
    private fun options(u: AppUi): VisionOptions {
        val active = u.mode != Mode.SCAN && (u.mode == Mode.SKELETON || u.rec != Rec.IDLE)
        return VisionOptions(
            hands = (active && u.hands) || (u.gestures && u.mode != Mode.SCAN),
            pose = active && u.pose,
            face = active && u.face,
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
        link.close()
        camera.close()
        vision.close()
        qrReader.close()
        textReader.close()
    }

    /** Deja abierta la cámara que toca (CameraX o ARCore). [force] vuelve a enlazar aunque ya esté abierta. */
    private fun applyCamera(force: Boolean) {
        if (!_ui.value.cameraGranted) return
        scope.launch {
            cameraLock.withLock {
                val u = _ui.value
                if (u.mode == Mode.SCAN) {
                    if (u.scanReady) return@withLock
                    camera.closeAndWait()
                    if (!visible || _ui.value.mode != Mode.SCAN) return@withLock
                    try {
                        scanner.start()
                        _ui.update { it.copy(scanReady = true) }
                    } catch (e: Exception) {
                        fail("No se pudo iniciar el escaneo", e)
                    }
                } else {
                    stopScanner()
                    if (force || !camera.state.value.open) camera.open(camera.state.value.lens, u.prefer60)
                }
            }
        }
    }

    private fun stopScanner() {
        if (!_ui.value.scanReady) return
        _ui.update { it.copy(scanReady = false) }
        try {
            scannerOrNull?.stop()
        } catch (e: Exception) {
            fail("El escaneo no se cerró bien", e)
        }
    }

    // ---------- Cuadros ----------

    private fun onFrame(frame: Frame) {
        measure(frame)
        core.process(frame)
        if (visionActive) vision.submit(frame)
        link.sendPreview(frame)
        if (_ui.value.sheet == Sheet.PAIR && readingQr.compareAndSet(false, true)) readQr(frame)
    }

    private fun measure(frame: Frame) {
        if (arrivals.isNotEmpty() && frame.tNs <= arrivals.last()) arrivals.clear()
        arrivals += frame.tNs
        while (frame.tNs - arrivals.first() > 1_000_000_000L) arrivals.removeFirst()
        if (frame.tNs - statsNs in 0 until 400_000_000L || arrivals.size < 2) return
        statsNs = frame.tNs
        val fps = (arrivals.size - 1) * 1e9f / (arrivals.last() - arrivals.first())
        _stats.value = FrameStats(frame.bitmap.width, frame.bitmap.height, fps, frame.tNs)
    }

    private fun readQr(frame: Frame) {
        val copy = frame.bitmap.copy(Bitmap.Config.ARGB_8888, false)
        if (copy == null) {
            readingQr.set(false)
            return
        }
        qrReader.process(InputImage.fromBitmap(copy, 0))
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

    // ---------- Órdenes de la interfaz ----------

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

    fun setMode(mode: Mode) {
        val old = _ui.value
        if (old.mode == mode) return
        if (old.rec != Rec.IDLE && (mode == Mode.SCAN || old.mode == Mode.SCAN)) {
            say("Detén la grabación para cambiar entre video y escaneo", isError = true)
            return
        }
        _ui.update { it.copy(mode = mode, inspection = null) }
        core.setTask(taskOf(mode))
        gestures.reset()
        if (mode == Mode.SCAN || old.mode == Mode.SCAN) applyCamera(force = false)
    }

    private fun taskOf(mode: Mode) = when (mode) {
        Mode.TRACK -> NativeTask.TRACK
        Mode.COUNT -> NativeTask.COUNT
        Mode.EDGES -> NativeTask.EDGES
        else -> NativeTask.NONE
    }

    fun openSheet(sheet: Sheet) {
        if (sheet == Sheet.PAIR && _ui.value.mode == Mode.SCAN) {
            if (_ui.value.rec != Rec.IDLE) {
                say("Detén la grabación para emparejar la PC", isError = true)
                return
            }
            setMode(Mode.LIVE)
        }
        if (sheet == Sheet.LIBRARY) refreshCaptures()
        lastQr = null
        _ui.update { it.copy(sheet = sheet, pairError = null) }
    }

    fun setHands(on: Boolean) = _ui.update { it.copy(hands = on) }
    fun setPose(on: Boolean) = _ui.update { it.copy(pose = on) }
    fun setFace(on: Boolean) = _ui.update { it.copy(face = on) }
    fun setQuestion(text: String) = _ui.update { it.copy(question = text.take(CaptureStore.MAX_QUESTION)) }
    fun closeInspection() = _ui.update { it.copy(inspection = null) }
    fun dismissLastCapture() = _ui.update { it.copy(lastCaptureId = null) }

    fun setGestures(on: Boolean) {
        gestures.reset()
        _ui.update { it.copy(gestures = on) }
    }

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
        _ui.update { it.copy(prefer60 = on) }
        if (_ui.value.mode != Mode.SCAN) applyCamera(force = true)
    }

    fun switchLens() {
        val s = camera.state.value
        if (_ui.value.rec != Rec.IDLE || _ui.value.mode == Mode.SCAN || !s.canSwitch) return
        core.setTask(taskOf(_ui.value.mode)) // la escena cambia: lo rastreado o contado ya no vale
        scope.launch {
            cameraLock.withLock {
                camera.open(if (s.lens == Lens.BACK) Lens.FRONT else Lens.BACK, _ui.value.prefer60)
            }
        }
    }

    fun retryCamera() = applyCamera(force = true)

    private fun onCommand(action: String) {
        when (action) {
            "record_start" -> if (_ui.value.rec == Rec.IDLE) startRecording()
            "record_stop" -> stopRecording()
            "snapshot" -> takePhoto()
        }
    }

    // ---------- Foto e inspector ----------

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

    /** Amplía y lee la zona alrededor de un punto normalizado de la imagen, sin espejo. */
    fun inspect(x: Float, y: Float) {
        val image = camera.snapshot()
        if (image == null) {
            say("Todavía no hay imagen para inspeccionar", isError = true)
            return
        }
        val w = (image.width * 0.42f).toInt().coerceAtLeast(1)
        val h = (w * 0.6f).toInt().coerceIn(1, image.height)
        val left = (x * image.width - w / 2f).toInt().coerceIn(0, image.width - w)
        val top = (y * image.height - h / 2f).toInt().coerceIn(0, image.height - h)
        val crop = Bitmap.createScaledBitmap(Bitmap.createBitmap(image, left, top, w, h), w * 2, h * 2, true)
        _ui.update { it.copy(inspection = Inspection(crop, null)) }

        fun finish(text: String?, error: String?) = _ui.update {
            if (it.inspection?.crop === crop) it.copy(inspection = Inspection(crop, text, error)) else it
        }
        textReader.process(InputImage.fromBitmap(crop, 0))
            .addOnSuccessListener { finish(it.text.trim(), null) }
            .addOnFailureListener { finish("", "No se pudo leer el texto: ${it.message}") }
    }

    // ---------- Grabación ----------

    fun toggleRecording() {
        if (_ui.value.rec == Rec.IDLE) startRecording() else stopRecording()
    }

    fun startRecording() {
        val u = _ui.value
        if (u.rec != Rec.IDLE) return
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
        _ui.update { it.copy(rec = Rec.STARTING, recSinceNs = now, lastCaptureId = null) }
        try {
            // Datos provisionales: si la app se cierra a mitad, la grabación se puede completar después.
            store.writeMeta(dir, metaOf(s, now, null, null))
            motion.startLog(dir)
            if (scan) {
                scanner.startLog(dir)
                _ui.update { it.copy(rec = Rec.RECORDING) }
            } else {
                vision.startLog(dir)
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
            _ui.update { it.copy(rec = Rec.IDLE) }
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
        closeLog { if (s.scan) scannerOrNull?.stopLog() else vision.stopLog() }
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
            _ui.update { it.copy(rec = Rec.IDLE) }
            saver.launch { store.delete(s.dir.name) }
            say(result.error ?: "No se guardó el video", isError = true)
            return
        }
        save(s, result.startNs, result.durationMs, result.file, result.error)
    }

    /** [before] corre fuera del hilo principal, antes de escribir meta.json. */
    private fun save(s: Session, startNs: Long, durationMs: Long, video: File?, problem: String?, before: () -> Unit = {}) {
        saver.launch {
            val error = try {
                before()
                store.writeMeta(s.dir, metaOf(s, startNs, durationMs, video))
                problem
            } catch (e: Exception) {
                Log.e("AppController", "meta.json", e)
                "La grabación se guardó sin sus datos: ${e.message}"
            }
            withContext(Dispatchers.Main) {
                session = null
                _ui.update { it.copy(rec = Rec.IDLE, lastCaptureId = s.dir.name) }
                if (error != null) say(error, isError = true)
                refreshCaptures()
            }
        }
    }

    private fun metaOf(s: Session, startNs: Long, durationMs: Long?, video: File?) = CaptureStore.meta(
        id = s.dir.name, scan = s.scan, createdUtc = s.createdUtc, startNs = startNs, durationMs = durationMs,
        video = video?.let { CaptureStore.inspect(it) }, lens = s.lens, question = _ui.value.question,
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

    fun sendToAi(id: String) {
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
    }
}
