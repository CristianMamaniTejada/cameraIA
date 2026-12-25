package com.cameraia.app.camera

import android.annotation.SuppressLint
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Matrix
import android.hardware.camera2.CameraCharacteristics
import android.os.SystemClock
import android.util.Log
import android.util.Range
import android.util.Size
import androidx.activity.ComponentActivity
import androidx.camera.camera2.interop.Camera2Interop
import androidx.camera.core.Camera
import androidx.camera.core.CameraInfo
import androidx.camera.core.CameraSelector
import androidx.camera.core.CameraState
import androidx.camera.core.FocusMeteringAction
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.core.SessionConfig
import androidx.camera.core.TorchState
import androidx.camera.core.UseCase
import androidx.camera.core.resolutionselector.AspectRatioStrategy
import androidx.camera.core.resolutionselector.ResolutionSelector
import androidx.camera.core.resolutionselector.ResolutionStrategy
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.lifecycle.awaitInstance
import androidx.camera.video.FallbackStrategy
import androidx.camera.video.FileOutputOptions
import androidx.camera.video.Quality
import androidx.camera.video.QualitySelector
import androidx.camera.video.Recorder
import androidx.camera.video.Recording
import androidx.camera.video.VideoCapture
import androidx.camera.video.VideoRecordEvent
import androidx.camera.view.PreviewView
import androidx.core.content.ContextCompat
import com.cameraia.app.contract.Frame
import java.io.File
import java.nio.ByteBuffer
import java.util.concurrent.Executor
import java.util.concurrent.Executors
import kotlin.math.max
import kotlin.math.min
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.withTimeoutOrNull

enum class Lens(val id: String, val selector: CameraSelector) {
    BACK("back", CameraSelector.DEFAULT_BACK_CAMERA),
    FRONT("front", CameraSelector.DEFAULT_FRONT_CAMERA),
}

data class CameraUi(
    val open: Boolean = false,
    val lens: Lens = Lens.BACK,
    val canSwitch: Boolean = false,
    val hasTorch: Boolean = false,
    val torchOn: Boolean = false,
    val zoom: Float = 1f,
    val minZoom: Float = 1f,
    val maxZoom: Float = 1f,
    val canRecord: Boolean = false,
    val canAnalyze: Boolean = false,
    /** FPS pedidos a la cámara; null si la cámara decide. No es una medida. */
    val requestedFps: Int? = null,
    /** Qué se tuvo que recortar para que la cámara funcione en este equipo. */
    val notice: String? = null,
    val error: String? = null,
)

/** Resultado de una grabación. [startNs] es el instante estimado del primer cuadro de video. */
class RecordingResult(val file: File, val startNs: Long, val durationMs: Long, val error: String?)

/** CameraX: vista previa, video con audio y cuadros de análisis. Todo salvo [onFrame] ocurre en el hilo principal. */
class CameraController(private val activity: ComponentActivity, private val onFrame: (Frame) -> Unit) {
    val previewView = PreviewView(activity).apply {
        // TextureView: respeta el recorte de Compose y permite leer la imagen con getBitmap().
        implementationMode = PreviewView.ImplementationMode.COMPATIBLE
        scaleType = PreviewView.ScaleType.FILL_CENTER
    }

    private val _state = MutableStateFlow(CameraUi())
    val state: StateFlow<CameraUi> = _state.asStateFlow()

    private val analysisThread = Executors.newSingleThreadExecutor { r -> Thread(r, "analisis-camara") }
    private val mainExecutor: Executor = ContextCompat.getMainExecutor(activity)
    private var provider: ProcessCameraProvider? = null
    private var camera: Camera? = null
    private var video: VideoCapture<Recorder>? = null
    private var recording: Recording? = null

    private class Plan(val video: Boolean, val analysis: Boolean, val quality: Quality, val fps: Int?, val notice: String?)

    suspend fun open(lens: Lens, prefer60: Boolean) {
        try {
            val provider = this.provider ?: ProcessCameraProvider.awaitInstance(activity).also { this.provider = it }
            val available = Lens.entries.filter { provider.hasCamera(it.selector) }
            val chosen = if (lens in available) lens else available.firstOrNull()
            if (chosen == null) {
                _state.value = CameraUi(error = "Este equipo no tiene una cámara disponible")
                return
            }
            release()
            bind(provider, chosen, prefer60, available.size > 1)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.e(TAG, "No se pudo abrir la cámara", e)
            _state.value = CameraUi(lens = lens, error = "No se pudo abrir la cámara: ${e.message ?: e.javaClass.simpleName}")
        }
    }

    private fun bind(provider: ProcessCameraProvider, lens: Lens, prefer60: Boolean, canSwitch: Boolean) {
        val info = provider.getCameraInfo(lens.selector)
        val plans = buildList {
            if (prefer60) add(Plan(true, true, Quality.FHD, 60, null))
            add(Plan(true, true, Quality.FHD, 30, null))
            add(Plan(true, true, Quality.HD, 30, "Video en HD: este equipo no admite FHD junto con el análisis"))
            add(Plan(true, true, Quality.LOWEST, null, "Video en calidad baja: es lo que este equipo admite junto con el análisis"))
            add(Plan(true, false, Quality.FHD, null, "Este equipo no puede grabar y analizar a la vez: sin esqueleto, rastreo ni vista en la PC"))
            add(Plan(false, true, Quality.FHD, null, "Este equipo no puede grabar con esta cámara: solo análisis"))
            add(Plan(false, false, Quality.FHD, null, "Solo vista previa: este equipo no admite grabar ni analizar con esta cámara"))
        }
        var last: Exception? = null
        for (plan in plans) {
            try {
                if (tryBind(provider, lens, info, plan, canSwitch)) return
            } catch (e: IllegalArgumentException) {
                last = e
                provider.unbindAll()
            } catch (e: IllegalStateException) {
                last = e
                provider.unbindAll()
            }
        }
        throw last ?: IllegalStateException("Ninguna combinación de cámara funciona en este equipo")
    }

    private fun tryBind(provider: ProcessCameraProvider, lens: Lens, info: CameraInfo, plan: Plan, canSwitch: Boolean): Boolean {
        val preview = Preview.Builder().setResolutionSelector(wide(null)).build()
        val useCases = mutableListOf<UseCase>(preview)
        val capture = if (plan.video) {
            val recorder = Recorder.Builder()
                .setQualitySelector(QualitySelector.from(plan.quality, FallbackStrategy.lowerQualityOrHigherThan(plan.quality)))
                .build()
            VideoCapture.withOutput(recorder).also { useCases += it }
        } else {
            null
        }
        if (plan.analysis) {
            val analysis = ImageAnalysis.Builder()
                .setResolutionSelector(wide(Size(ANALYSIS_LONG, ANALYSIS_SHORT)))
                .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                .setOutputImageFormat(ImageAnalysis.OUTPUT_IMAGE_FORMAT_RGBA_8888)
                .setOutputImageRotationEnabled(true)
                .build()
            val timestampSource = Camera2Interop.getCameraCharacteristics(info)
                .get(CameraCharacteristics.SENSOR_INFO_TIMESTAMP_SOURCE)
            val converter = FrameConverter(SensorClock(timestampSource))
            analysis.setAnalyzer(analysisThread) { image -> analyze(image, converter) }
            useCases += analysis
        }

        val config = SessionConfig.Builder(useCases)
        if (plan.fps != null) {
            val fixed = Range(plan.fps, plan.fps)
            val supported = info.getSupportedFrameRateRanges(SessionConfig.Builder(useCases).build())
            when {
                fixed in supported -> config.setFrameRateRange(fixed)
                // 60 FPS solo si están garantizados con esta combinación. A 30 se deja decidir a la cámara.
                plan.fps == 60 -> return false
            }
        }
        preview.setSurfaceProvider(previewView.surfaceProvider)
        val bound = provider.bindToLifecycle(activity, lens.selector, config.build())
        camera = bound
        video = capture
        _state.value = CameraUi(
            open = true, lens = lens, canSwitch = canSwitch, hasTorch = bound.cameraInfo.hasFlashUnit(),
            canRecord = capture != null, canAnalyze = plan.analysis, requestedFps = plan.fps, notice = plan.notice,
        )
        observe(bound.cameraInfo)
        return true
    }

    private fun wide(bound: Size?): ResolutionSelector {
        val builder = ResolutionSelector.Builder()
            .setAspectRatioStrategy(AspectRatioStrategy.RATIO_16_9_FALLBACK_AUTO_STRATEGY)
        if (bound != null) {
            builder.setResolutionStrategy(ResolutionStrategy(bound, ResolutionStrategy.FALLBACK_RULE_CLOSEST_HIGHER_THEN_LOWER))
        }
        return builder.build()
    }

    private fun observe(info: CameraInfo) {
        info.zoomState.observe(activity) { z ->
            if (z != null) _state.update { it.copy(zoom = z.zoomRatio, minZoom = z.minZoomRatio, maxZoom = z.maxZoomRatio) }
        }
        info.torchState.observe(activity) { t -> _state.update { it.copy(torchOn = t == TorchState.ON) } }
        info.cameraState.observe(activity) { s ->
            _state.update { it.copy(error = s?.error?.let { e -> describe(e.code) }) }
        }
    }

    private fun describe(code: Int): String = when (code) {
        CameraState.ERROR_CAMERA_IN_USE, CameraState.ERROR_MAX_CAMERAS_IN_USE -> "Otra app está usando la cámara"
        CameraState.ERROR_CAMERA_DISABLED -> "La cámara está desactivada por una política del equipo"
        CameraState.ERROR_DO_NOT_DISTURB_MODE_ENABLED -> "El modo No molestar impide abrir la cámara"
        CameraState.ERROR_STREAM_CONFIG -> "La cámara no admite esta configuración"
        CameraState.ERROR_CAMERA_REMOVED -> "La cámara se desconectó"
        else -> "Fallo de la cámara (código $code)"
    }

    private fun analyze(image: ImageProxy, converter: FrameConverter) {
        val frame = try {
            converter.convert(image)
        } catch (e: RuntimeException) {
            Log.e(TAG, "Cuadro descartado", e)
            null
        } finally {
            image.close()
        }
        if (frame != null) onFrame(frame)
    }

    /** Suelta la cámara y espera a que el sistema confirme el cierre, para que ARCore pueda tomarla. */
    suspend fun closeAndWait() {
        val info = camera?.cameraInfo
        release()
        _state.update { it.copy(open = false, error = null) }
        if (info != null) {
            withTimeoutOrNull(CLOSE_TIMEOUT_MS) {
                while (info.cameraState.value?.type != CameraState.Type.CLOSED) delay(40)
            }
        }
    }

    private fun release() {
        camera?.cameraInfo?.let {
            it.zoomState.removeObservers(activity)
            it.torchState.removeObservers(activity)
            it.cameraState.removeObservers(activity)
        }
        provider?.unbindAll()
        camera = null
        video = null
    }

    fun setZoom(ratio: Float) {
        val s = _state.value
        if (s.open) camera?.cameraControl?.setZoomRatio(ratio.coerceIn(s.minZoom, s.maxZoom))
    }

    fun setTorch(on: Boolean) {
        if (_state.value.hasTorch) camera?.cameraControl?.enableTorch(on)
    }

    /** Enfoca y mide la luz en un punto, en píxeles de la vista previa. */
    fun focus(x: Float, y: Float) {
        val action = FocusMeteringAction.Builder(previewView.meteringPointFactory.createPoint(x, y)).build()
        camera?.cameraControl?.startFocusAndMetering(action)
    }

    /** Lo que muestra la vista previa, sin espejo; null si todavía no hay imagen. */
    fun snapshot(): Bitmap? {
        val shown = previewView.bitmap ?: return null
        if (_state.value.lens != Lens.FRONT) return shown
        val mirror = Matrix().apply { postScale(-1f, 1f) }
        return Bitmap.createBitmap(shown, 0, 0, shown.width, shown.height, mirror, false)
    }

    /**
     * Graba en [file]. [onEnd] se llama una sola vez, en el hilo principal.
     * Con [audio] en true, el permiso de micrófono ya debe estar concedido.
     */
    @SuppressLint("MissingPermission")
    fun startRecording(file: File, audio: Boolean, onStart: () -> Unit, onEnd: (RecordingResult) -> Unit): Boolean {
        val output = video?.output ?: return false
        if (recording != null) return false
        var pending = output.prepareRecording(activity, FileOutputOptions.Builder(file).build())
        if (audio) pending = pending.withAudioEnabled()

        // CameraX no publica la marca del primer cuadro. Cada aviso trae la duración grabada: ahora - duración es el
        // inicio más el retraso del codificador, así que el mínimo observado es la mejor estimación disponible.
        val requestedNs = SystemClock.elapsedRealtimeNanos()
        var startNs = Long.MAX_VALUE
        val direct = Executor { it.run() }
        recording = pending.start(direct) { event ->
            val now = SystemClock.elapsedRealtimeNanos()
            val recorded = event.recordingStats.recordedDurationNanos
            when (event) {
                is VideoRecordEvent.Start -> mainExecutor.execute { onStart() }
                is VideoRecordEvent.Status -> if (recorded > 0) startNs = min(startNs, now - recorded)
                is VideoRecordEvent.Finalize -> {
                    val start = if (startNs == Long.MAX_VALUE) requestedNs else max(startNs, requestedNs)
                    val usable = file.length() > 0 && event.error != VideoRecordEvent.Finalize.ERROR_NO_VALID_DATA
                    val problem = if (event.hasError()) describeRecording(event.error, usable) else null
                    val result = RecordingResult(file, start, recorded / 1_000_000, problem)
                    mainExecutor.execute {
                        recording = null
                        onEnd(result)
                    }
                }
                else -> Unit
            }
        }
        return true
    }

    fun stopRecording() {
        recording?.stop()
    }

    private fun describeRecording(code: Int, usable: Boolean): String {
        val cause = when (code) {
            VideoRecordEvent.Finalize.ERROR_INSUFFICIENT_STORAGE -> "no queda espacio en el teléfono"
            VideoRecordEvent.Finalize.ERROR_SOURCE_INACTIVE -> "la cámara se cerró"
            VideoRecordEvent.Finalize.ERROR_NO_VALID_DATA -> "no se llegó a grabar ningún cuadro"
            VideoRecordEvent.Finalize.ERROR_ENCODING_FAILED -> "falló el codificador de video"
            else -> "código $code"
        }
        return if (usable) "La grabación terminó antes de tiempo: $cause" else "No se guardó el video: $cause"
    }

    fun close() {
        recording?.stop()
        release()
        analysisThread.shutdown()
    }

    private companion object {
        const val TAG = "CameraController"
        const val ANALYSIS_LONG = 960
        const val ANALYSIS_SHORT = 540
        const val CLOSE_TIMEOUT_MS = 2500L
    }
}

/** Pasa un ImageProxy RGBA a un Bitmap vertical reutilizado. Solo se usa desde el hilo de análisis. */
private class FrameConverter(private val clock: SensorClock) {
    private var pixels = ByteArray(0)
    private var raw: Bitmap? = null
    private var upright: Bitmap? = null

    fun convert(image: ImageProxy): Frame {
        val tNs = clock.toElapsed(image.imageInfo.timestamp)
        val w = image.width
        val h = image.height
        val source = reuse(raw, w, h).also { raw = it }
        fill(source, image)

        // Con setOutputImageRotationEnabled el giro restante es 0; se conserva por si un equipo no lo aplica.
        val degrees = image.imageInfo.rotationDegrees
        val scale = min(1f, MAX_LONG.toFloat() / max(w, h))
        if (degrees == 0 && scale > 0.9f) return Frame(tNs, source)

        val turned = degrees % 180 != 0
        val outW = Math.round((if (turned) h else w) * scale)
        val outH = Math.round((if (turned) w else h) * scale)
        val out = reuse(upright, outW, outH).also { upright = it }
        val matrix = Matrix().apply {
            postTranslate(-w / 2f, -h / 2f)
            postRotate(degrees.toFloat())
            postScale(scale, scale)
            postTranslate(outW / 2f, outH / 2f)
        }
        Canvas(out).drawBitmap(source, matrix, null)
        return Frame(tNs, out)
    }

    private fun reuse(bitmap: Bitmap?, w: Int, h: Int): Bitmap =
        if (bitmap != null && bitmap.width == w && bitmap.height == h) bitmap else Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)

    private fun fill(target: Bitmap, image: ImageProxy) {
        val plane = image.planes[0]
        val buffer = plane.buffer
        val row = target.width * 4
        buffer.rewind()
        if (plane.rowStride == row) {
            target.copyPixelsFromBuffer(buffer)
            return
        }
        if (pixels.size != row * target.height) pixels = ByteArray(row * target.height)
        for (y in 0 until target.height) {
            buffer.position(y * plane.rowStride)
            buffer.get(pixels, y * row, row)
        }
        target.copyPixelsFromBuffer(ByteBuffer.wrap(pixels))
    }

    private companion object {
        const val MAX_LONG = 960
    }
}
