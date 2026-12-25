package com.cameraia.app.motion

import android.app.Activity
import android.opengl.GLSurfaceView
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import android.view.Surface
import android.view.View
import com.cameraia.app.contract.ScanState
import com.cameraia.app.contract.SpaceScanner
import com.google.ar.core.Anchor
import com.google.ar.core.ArCoreApk
import com.google.ar.core.Camera
import com.google.ar.core.CameraConfig
import com.google.ar.core.CameraConfigFilter
import com.google.ar.core.CameraIntrinsics
import com.google.ar.core.Config
import com.google.ar.core.DepthPoint
import com.google.ar.core.Frame
import com.google.ar.core.Plane
import com.google.ar.core.Point
import com.google.ar.core.Session
import com.google.ar.core.TrackingFailureReason
import com.google.ar.core.TrackingState
import com.google.ar.core.exceptions.CameraNotAvailableException
import com.google.ar.core.exceptions.DeadlineExceededException
import com.google.ar.core.exceptions.NotTrackingException
import com.google.ar.core.exceptions.NotYetAvailableException
import com.google.ar.core.exceptions.ResourceExhaustedException
import com.google.ar.core.exceptions.UnavailableApkTooOldException
import com.google.ar.core.exceptions.UnavailableArcoreNotInstalledException
import com.google.ar.core.exceptions.UnavailableDeviceNotCompatibleException
import com.google.ar.core.exceptions.UnavailableSdkTooOldException
import com.google.ar.core.exceptions.UnavailableUserDeclinedInstallationException
import java.io.File
import java.nio.ByteOrder
import java.util.EnumSet
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.locks.ReentrantLock
import javax.microedition.khronos.egl.EGLConfig
import javax.microedition.khronos.opengles.GL10
import kotlin.concurrent.thread
import kotlin.concurrent.withLock
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow

/**
 * Recorrido y nube de puntos con ARCore. Todo lo que produce es una estimación con escala métrica aproximada.
 *
 * Los puntos se guardan en las coordenadas de mundo que ARCore tenía al verlos. Si después corrige su posición, los
 * anteriores no se mueven: la corrección se mide con un ancla fija y se declara en [state] y en la cabecera de la nube.
 *
 * Hilos: los métodos públicos se llaman desde el principal, salvo [stopLog], que admite cualquiera. ARCore se usa desde
 * el hilo de GL, y crear y cerrar la sesión va en hilos aparte.
 *
 * Si falta Servicios de Google Play para RA, [start] abre la instalación oficial y no arranca: hay que volver a llamarlo
 * cuando la actividad regrese al primer plano.
 */
class SpaceScannerImpl(private val activity: Activity) : SpaceScanner, GLSurfaceView.Renderer {
    private val main = Handler(Looper.getMainLooper())
    private val lifecycle: ExecutorService = Executors.newSingleThreadExecutor { Thread(it, "cameraia-arcore") }
    private val io: ExecutorService = Executors.newSingleThreadExecutor { Thread(it, "cameraia-scan-io") }

    private val _state = MutableStateFlow(ScanState(false, false, false, 0, 0f, "Comprobando si el equipo admite ARCore"))
    override val state: StateFlow<ScanState> = _state

    private val glView = GLSurfaceView(activity).apply {
        setEGLContextClientVersion(2)
        setEGLConfigChooser(8, 8, 8, 8, 16, 0)
        preserveEGLContextOnPause = true
        setRenderer(this@SpaceScannerImpl)
        renderMode = GLSurfaceView.RENDERMODE_CONTINUOUSLY
    }
    override val view: View get() = glView

    // Solo desde el hilo principal.
    private var wanted = false
    private var attempt = 0
    private var installAsked = false

    /**
     * Justo: el hilo de GL lo retoma en cuanto lo suelta, y sin turno el principal podría esperar indefinidamente.
     * Protege todo lo que sigue.
     */
    private val lock = ReentrantLock(true)
    private var session: Session? = null
    private var frame: Frame? = null
    private var files: ScanFiles? = null
    private var depthEnabled = false
    private var textureSet = false
    private var viewW = 0
    private var viewH = 0
    private var geometryChanged = true

    private val painter = ScanPainter()
    private val cloud = VoxelCloud()
    private val meter = PathMeter()
    private val clock = ClockAligner()
    private var tracking = false
    private var lastPose: CameraPose? = null
    private var lastKeyframe: CameraPose? = null
    private var pathNs = 0L
    private var cloudNs = 0L
    private var publishedNs = 0L
    private var depthStamp = 0L
    private var pointsStamp = 0L
    private var depthSeen = false
    private var reference: Anchor? = null
    private var referenceAt: FloatArray? = null
    private var correctionM = 0f
    private var pauses = 0
    private var drawProblem: String? = null
    private var saveProblem: String? = null

    /** Fallo del último cuadro: desaparece si el siguiente sale bien. */
    private var glitch: String? = null
    private var depthMm = ShortArray(0)
    private var depthConfidence = ByteArray(0)

    init {
        ArCoreApk.getInstance().checkAvailabilityAsync(activity.applicationContext) { found ->
            if (!wanted) {
                val message = if (found.isSupported) null else explain(found)
                _state.value = _state.value.copy(supported = found.isSupported, message = message)
            }
        }
    }

    // ---------- Arranque y parada ----------

    override fun start() {
        if (wanted) return
        wanted = true
        attempt = 0
        val token = nextToken()
        _state.value = ScanState(_state.value.supported, false, false, 0, 0f, "Preparando ARCore")
        ArCoreApk.getInstance().checkAvailabilityAsync(activity.applicationContext) { found ->
            if (isCurrent(token)) prepare(found, token)
        }
    }

    private var token = 0

    private fun nextToken() = ++token

    private fun isCurrent(value: Int) = wanted && value == token

    private fun prepare(found: ArCoreApk.Availability, token: Int) {
        if (!found.isSupported) {
            fail(explain(found), supported = false)
            return
        }
        try {
            if (found != ArCoreApk.Availability.SUPPORTED_INSTALLED) {
                val status = ArCoreApk.getInstance().requestInstall(activity, !installAsked)
                if (status == ArCoreApk.InstallStatus.INSTALL_REQUESTED) {
                    installAsked = true
                    fail("Instala o actualiza Servicios de Google Play para RA y vuelve al escaneo")
                    return
                }
            }
            installAsked = false
            create(token)
        } catch (e: UnavailableUserDeclinedInstallationException) {
            installAsked = false
            fail("El escaneo necesita Servicios de Google Play para RA y no se instaló")
        } catch (e: UnavailableDeviceNotCompatibleException) {
            fail("Este teléfono no admite ARCore", supported = false)
        } catch (e: RuntimeException) {
            Log.e(TAG, "Instalación de ARCore", e)
            fail("No se pudo preparar ARCore: ${e.message}")
        }
    }

    private fun explain(found: ArCoreApk.Availability) = when (found) {
        ArCoreApk.Availability.UNSUPPORTED_DEVICE_NOT_CAPABLE -> "Este teléfono no admite ARCore"
        ArCoreApk.Availability.UNKNOWN_TIMED_OUT -> "No se pudo comprobar ARCore: revisa la conexión a internet"
        else -> "No se pudo comprobar si el equipo admite ARCore"
    }

    private fun create(token: Int) {
        lifecycle.execute {
            var created: Session? = null
            var error: Exception? = null
            try {
                created = Session(activity)
                configure(created)
            } catch (e: Exception) {
                error = e
            }
            main.post {
                val ready = created
                when {
                    !isCurrent(token) -> if (ready != null) close(ready)
                    error != null || ready == null -> {
                        if (ready != null) close(ready)
                        Log.e(TAG, "Sesión de ARCore", error)
                        fail(explain(error), supported = error !is UnavailableDeviceNotCompatibleException)
                    }
                    else -> resume(ready, token)
                }
            }
        }
    }

    private fun explain(error: Exception?) = when (error) {
        is UnavailableDeviceNotCompatibleException -> "Este teléfono no admite ARCore"
        is UnavailableArcoreNotInstalledException, is UnavailableApkTooOldException ->
            "Instala o actualiza Servicios de Google Play para RA"
        is UnavailableSdkTooOldException -> "Esta versión de la app es demasiado antigua para ARCore"
        is SecurityException -> "Falta el permiso de cámara"
        else -> "No se pudo abrir ARCore: ${error?.message ?: "error desconocido"}"
    }

    private fun configure(s: Session) {
        chooseCamera(s)
        val config = Config(s)
        val depth = s.isDepthModeSupported(Config.DepthMode.AUTOMATIC)
        config.setDepthMode(if (depth) Config.DepthMode.AUTOMATIC else Config.DepthMode.DISABLED)
        config.setFocusMode(Config.FocusMode.AUTO)
        config.setUpdateMode(Config.UpdateMode.BLOCKING)
        config.setPlaneFindingMode(Config.PlaneFindingMode.HORIZONTAL_AND_VERTICAL)
        config.setLightEstimationMode(Config.LightEstimationMode.DISABLED)
        s.configure(config)
        lock.withLock { depthEnabled = depth }
    }

    /** Por defecto la imagen para CPU es de 640x480. Para los fotogramas clave conviene la mayor, sin pasar de 1080p. */
    private fun chooseCamera(s: Session) {
        val filter = CameraConfigFilter(s).setTargetFps(EnumSet.of(CameraConfig.TargetFps.TARGET_FPS_30))
        val options = s.getSupportedCameraConfigs(filter)
        val first = options.firstOrNull() ?: return
        val best = options
            .filter { it.cameraId == first.cameraId && it.depthSensorUsage == first.depthSensorUsage }
            .filter { it.imageSize.width <= 1920 && it.imageSize.height <= 1920 }
            .maxByOrNull { it.imageSize.width * it.imageSize.height } ?: first
        s.cameraConfig = best
    }

    private fun resume(s: Session, token: Int) {
        try {
            s.resume()
        } catch (e: CameraNotAvailableException) {
            close(s)
            // CameraX tarda un momento en soltar la cámara después de cerrarse.
            if (++attempt < MAX_ATTEMPTS) {
                main.postDelayed({ if (isCurrent(token)) create(token) }, RETRY_MS)
            } else {
                fail("Otra aplicación está usando la cámara")
            }
            return
        } catch (e: Exception) {
            Log.e(TAG, "ARCore no arrancó", e)
            close(s)
            fail(explain(e))
            return
        }
        lock.withLock {
            session = s
            frame = null
            textureSet = false
            geometryChanged = true
            tracking = false
            saveProblem = null
            glitch = null
            reference = null
            referenceAt = null
            depthSeen = false
            depthStamp = 0L
            pointsStamp = 0L
            lastPose = null
            clock.reset()
            resetMap()
        }
        glView.keepScreenOn = true
        glView.onResume()
        _state.value = ScanState(true, true, false, 0, 0f, "Mueve el teléfono despacio para reconocer el lugar")
    }

    /** Con [lock] tomado. */
    private fun resetMap() {
        cloud.clear()
        meter.reset()
        lastKeyframe = null
        correctionM = 0f
        pauses = 0
        referenceAt = reference?.pose?.translation
    }

    override fun stop() {
        wanted = false
        nextToken()
        stopLog()
        val s = lock.withLock {
            val open = session
            session = null
            frame = null
            reference = null
            open
        }
        glView.keepScreenOn = false
        if (s != null) {
            glView.onPause()
            try {
                s.pause()
            } catch (e: Exception) {
                Log.e(TAG, "Al pausar ARCore", e)
            }
            close(s)
        }
        _state.value = _state.value.copy(running = false, tracking = false, message = null)
    }

    /** Liberar la memoria nativa tarda varios segundos: va en su propio hilo para no retrasar la sesión siguiente. */
    private fun close(s: Session) {
        thread(name = "cameraia-arcore-close") {
            try {
                s.close()
            } catch (e: RuntimeException) {
                Log.e(TAG, "Al cerrar ARCore", e)
            }
        }
    }

    private fun fail(message: String, supported: Boolean = true) {
        wanted = false
        _state.value = ScanState(supported, false, false, 0, 0f, message)
    }

    // ---------- Registro ----------

    /** Empieza de cero el recorrido y la nube: el paquete solo contiene lo visto durante la grabación. */
    override fun startLog(dir: File) {
        stopLog()
        lock.withLock {
            resetMap()
            pathNs = 0L
            saveProblem = null
            files = ScanFiles(dir, io) { e ->
                Log.e(TAG, "No se pudo escribir en ${dir.name}", e)
                lock.withLock { saveProblem = "No se pudo guardar el escaneo: ${e.message}" }
            }
        }
    }

    /**
     * Espera a que los archivos estén completos, porque justo después se suben a la PC. A los [CLOSE_TIMEOUT_S] segundos
     * deja de esperar y la escritura sigue en segundo plano. Con la nube llena conviene no llamarlo en el principal.
     */
    override fun stopLog() {
        val (open, snapshot, notes) = lock.withLock {
            val current = files ?: return
            files = null
            val copy = cloud.snapshot()
            Triple(current, copy, describe(copy))
        }
        if (!open.finish(snapshot, notes, CLOSE_TIMEOUT_S)) Log.w(TAG, "La nube se sigue escribiendo")
    }

    private fun describe(snapshot: VoxelCloud.Snapshot) = listOf(
        "origen estimado: ARCore, metros aproximados, Y hacia arriba",
        "fuente " + if (depthSeen) "profundidad (Raw Depth API)" else "puntos de referencia (PointCloud)",
        "voxel_m ${snapshot.voxelM}",
        "correccion_maxima_m $correctionM",
        "perdidas_de_seguimiento $pauses",
        "saltos_descartados ${meter.jumps}",
    )

    // ---------- Medida ----------

    override fun measure(x1: Float, y1: Float, x2: Float, y2: Float): Float? = lock.withLock {
        val now = frame
        if (session == null || now == null || !tracking) return null
        try {
            val a = hit(now, x1, y1) ?: return null
            val b = hit(now, x2, y2) ?: return null
            distance(a, b)
        } catch (e: Exception) {
            Log.w(TAG, "No se pudo medir", e)
            null
        }
    }

    /** Primer punto de una superficie real. ARCore ordena los impactos del más cercano al más lejano. */
    private fun hit(now: Frame, x: Float, y: Float): FloatArray? {
        for (h in now.hitTest(x, y)) {
            val target = h.trackable
            val valid = when (target) {
                is Plane -> target.isPoseInPolygon(h.hitPose)
                is DepthPoint, is Point -> true
                else -> false
            }
            if (valid) return h.hitPose.translation
        }
        return null
    }

    // ---------- Hilo de GL ----------

    override fun onSurfaceCreated(gl: GL10?, config: EGLConfig?): Unit = lock.withLock {
        try {
            painter.create(cloud.maxPoints)
            drawProblem = null
        } catch (e: IllegalStateException) {
            Log.e(TAG, "OpenGL", e)
            drawProblem = "El equipo no pudo preparar el dibujo 3D"
        }
        textureSet = false
    }

    override fun onSurfaceChanged(gl: GL10?, width: Int, height: Int): Unit = lock.withLock {
        painter.resize(width, height)
        viewW = width
        viewH = height
        geometryChanged = true
    }

    override fun onDrawFrame(gl: GL10?): Unit = lock.withLock {
        painter.clear()
        val s = session ?: return
        try {
            draw(s)
            glitch = null
        } catch (e: CameraNotAvailableException) {
            Log.e(TAG, "ARCore perdió la cámara", e)
            glitch = "Otra aplicación tomó la cámara: sal del escaneo y vuelve a entrar"
        } catch (e: Exception) {
            // Un cuadro fallido no debe tumbar la app: el siguiente lo intenta de nuevo.
            Log.e(TAG, "Cuadro de ARCore", e)
            glitch = "ARCore falló en un cuadro: ${e.javaClass.simpleName}"
        }
        publish()
    }

    /** Con [lock] tomado, igual que todo lo que llama. */
    private fun draw(s: Session) {
        if (viewW == 0 || viewH == 0) return
        if (!textureSet) {
            s.setCameraTextureName(painter.cameraTexture)
            textureSet = true
        }
        if (geometryChanged) {
            s.setDisplayGeometry(glView.display?.rotation ?: Surface.ROTATION_0, viewW, viewH)
            geometryChanged = false
        }
        val now = s.update()
        frame = now
        painter.drawCamera(now)
        if (now.timestamp == 0L) return
        val tNs = clock.toRealtime(now.timestamp, SystemClock.elapsedRealtimeNanos(), System.nanoTime())
        val camera = now.camera
        val isTracking = camera.trackingState == TrackingState.TRACKING
        if (isTracking) {
            follow(s, now, camera, tNs)
        } else {
            if (tracking) {
                pauses++
                meter.breakPath()
            }
            // La pose de ARCore no vale sin seguimiento: se repite la última conocida.
            lastPose?.let { writePath(CameraPose(tNs, it.p, it.q), false) }
        }
        tracking = isTracking
        if (isTracking) painter.drawPoints(cloud, camera)
    }

    private fun follow(s: Session, now: Frame, camera: Camera, tNs: Long) {
        val upright = camera.displayOrientedPose
        val pose = CameraPose(tNs, upright.translation, upright.rotationQuaternion)
        meter.add(tNs, pose.p[0], pose.p[1], pose.p[2])
        writePath(pose, true)
        checkCorrection(s, camera)
        if (tNs - cloudNs >= CLOUD_EVERY_NS) {
            cloudNs = tNs
            if (depthEnabled) addDepth(now, camera)
            // Mientras no llegue profundidad se guardan los puntos de referencia.
            if (!depthSeen) addFeatures(now)
        }
        addKeyframe(now, camera, pose)
        lastPose = pose
    }

    private fun writePath(pose: CameraPose, isTracking: Boolean) {
        val log = files ?: return
        // Margen de 2 ms: con la cámara a 30 FPS no debe perderse un cuadro de cada dos.
        if (pose.tNs - pathNs < PATH_EVERY_NS) return
        pathNs = pose.tNs
        log.pose(pose, isTracking)
    }

    /** Un ancla fija al inicio: si ARCore la mueve, es que corrigió su idea del mundo. */
    private fun checkCorrection(s: Session, camera: Camera) {
        val anchor = reference
        if (anchor == null) {
            reference = s.createAnchor(camera.pose).also { referenceAt = it.pose.translation }
            return
        }
        val at = referenceAt ?: return
        if (anchor.trackingState == TrackingState.TRACKING) {
            correctionM = maxOf(correctionM, distance(anchor.pose.translation, at))
        }
    }

    private fun addDepth(now: Frame, camera: Camera) {
        try {
            now.acquireRawDepthImage16Bits().use { depth ->
                if (depth.timestamp == depthStamp) return
                now.acquireRawDepthConfidenceImage().use { confidence ->
                    depthStamp = depth.timestamp
                    val (w, h) = depth.width to depth.height
                    if (confidence.width != w || confidence.height != h) return
                    if (depthMm.size != w * h) {
                        depthMm = ShortArray(w * h)
                        depthConfidence = ByteArray(w * h)
                    }
                    val d = depth.planes[0]
                    val shorts = d.buffer.duplicate().order(ByteOrder.LITTLE_ENDIAN).asShortBuffer()
                    val c = confidence.planes[0]
                    val bytes = c.buffer.duplicate()
                    for (y in 0 until h) {
                        for (x in 0 until w) {
                            depthMm[y * w + x] = shorts.get((y * d.rowStride + x * d.pixelStride) / 2)
                            depthConfidence[y * w + x] = bytes.get(y * c.rowStride + x * c.pixelStride)
                        }
                    }
                    // La profundidad comparte proporción y orientación con la textura de la cámara, sin girar.
                    val intrinsics = camera.textureIntrinsics.toModel().scaledTo(w, h)
                    val pose = camera.pose
                    if (!depthSeen) {
                        // Se cambia de fuente: no se mezclan puntos de los dos métodos.
                        depthSeen = true
                        cloud.clear()
                    }
                    accumulateDepth(cloud, depthMm, depthConfidence, intrinsics, pose.translation, pose.rotationQuaternion)
                }
            }
        } catch (e: NotYetAvailableException) {
            // Normal al empezar: la profundidad por movimiento necesita que el teléfono se desplace.
        } catch (e: NotTrackingException) {
            Log.d(TAG, "Profundidad sin seguimiento")
        } catch (e: ResourceExhaustedException) {
            Log.w(TAG, "Demasiadas imágenes de profundidad abiertas", e)
        } catch (e: DeadlineExceededException) {
            Log.d(TAG, "Profundidad fuera de plazo")
        }
    }

    private fun addFeatures(now: Frame) {
        try {
            now.acquirePointCloud().use { found ->
                if (found.timestamp == pointsStamp) return
                pointsStamp = found.timestamp
                val points = found.points
                val at = points.position()
                for (i in 0 until points.remaining() / 4) {
                    val k = at + i * 4
                    val confidence = points.get(k + 3)
                    if (confidence >= MIN_FEATURE_CONFIDENCE) {
                        cloud.add(points.get(k), points.get(k + 1), points.get(k + 2), confidence)
                    }
                }
            }
        } catch (e: ResourceExhaustedException) {
            Log.w(TAG, "Demasiadas nubes abiertas", e)
        } catch (e: DeadlineExceededException) {
            Log.d(TAG, "Nube fuera de plazo")
        }
    }

    /** Guarda una imagen al avanzar o girar lo suficiente, y espera a que el teléfono no vaya rápido (saldría movida). */
    private fun addKeyframe(now: Frame, camera: Camera, pose: CameraPose) {
        val log = files ?: return
        if (!log.acceptsKeyframe) return
        val last = lastKeyframe
        if (last != null) {
            if (pose.tNs - last.tNs < KEYFRAME_MIN_NS) return
            val turned = angleBetween(last.q, pose.q)
            if (distance(last.p, pose.p) < KEYFRAME_DISTANCE_M && turned < KEYFRAME_ANGLE) return
            val before = lastPose
            if (before != null && turned < 2 * KEYFRAME_ANGLE) {
                val dt = (pose.tNs - before.tNs) / 1e9f
                if (dt > 0f && angleBetween(before.q, pose.q) / dt > MAX_TURN_SPEED) return
            }
        }
        try {
            now.acquireCameraImage().use { image ->
                val (y, u, v) = image.planes.map { PlaneView(it.buffer, it.rowStride, it.pixelStride) }
                val source = camera.imageIntrinsics.toModel().scaledTo(image.width, image.height)
                val rotation = uprightRotation(camera.pose.rotationQuaternion, pose.q)
                log.keyframe(RawKeyframe(pose, toNv21(y, u, v, image.width, image.height), source, rotation))
                lastKeyframe = pose
            }
        } catch (e: NotYetAvailableException) {
            // La imagen para CPU puede faltar en algún cuadro: se intenta en el siguiente.
        } catch (e: ResourceExhaustedException) {
            Log.w(TAG, "Demasiadas imágenes abiertas", e)
        } catch (e: DeadlineExceededException) {
            Log.d(TAG, "Imagen fuera de plazo")
        }
    }

    private fun CameraIntrinsics.toModel(): Intrinsics {
        val f = focalLength
        val c = principalPoint
        val size = imageDimensions
        return Intrinsics(f[0], f[1], c[0], c[1], size[0], size[1])
    }

    private fun publish() {
        val now = SystemClock.elapsedRealtimeNanos()
        if (now - publishedNs < PUBLISH_EVERY_NS) return
        publishedNs = now
        val next = ScanState(true, true, tracking, cloud.size, meter.lengthM, message())
        // stop() publica desde el principal; si ya cerró la sesión, este cuadro llega tarde.
        main.post { if (wanted && _state.value.running) _state.value = next }
    }

    private fun message(): String? {
        (saveProblem ?: drawProblem ?: glitch)?.let { return it }
        if (!tracking) {
            return when (frame?.camera?.trackingFailureReason) {
                TrackingFailureReason.EXCESSIVE_MOTION -> "Seguimiento perdido: mueve el teléfono más despacio"
                TrackingFailureReason.INSUFFICIENT_LIGHT -> "Seguimiento perdido: hace falta más luz"
                TrackingFailureReason.INSUFFICIENT_FEATURES -> "Seguimiento perdido: apunta a zonas con más detalle"
                TrackingFailureReason.CAMERA_UNAVAILABLE -> "Otra aplicación está usando la cámara"
                TrackingFailureReason.BAD_STATE -> "ARCore tuvo un error interno: vuelve a empezar el escaneo"
                else -> "Mueve el teléfono despacio para reconocer el lugar"
            }
        }
        if (correctionM >= CORRECTION_WARN_M) {
            val cm = (correctionM * 100).toInt()
            return "ARCore corrigió su posición unos $cm cm: lo anterior puede quedar desplazado"
        }
        if (cloud.voxelM > 0.03f) return "Nube llena: se redujo el detalle a ${(cloud.voxelM * 100).toInt()} cm"
        if (!depthEnabled) return "Sin sensor ni API de profundidad: la nube tendrá pocos puntos"
        return null
    }

    private companion object {
        const val TAG = "SpaceScanner"
        const val MAX_ATTEMPTS = 6
        const val RETRY_MS = 350L
        const val CLOSE_TIMEOUT_S = 3L
        const val PATH_EVERY_NS = 31_000_000L
        const val CLOUD_EVERY_NS = 150_000_000L
        const val PUBLISH_EVERY_NS = 200_000_000L
        const val MIN_FEATURE_CONFIDENCE = 0.3f
        const val KEYFRAME_MIN_NS = 300_000_000L
        const val KEYFRAME_DISTANCE_M = 0.25f
        const val KEYFRAME_ANGLE = 15f
        const val MAX_TURN_SPEED = 45f
        const val CORRECTION_WARN_M = 0.05f
    }
}
