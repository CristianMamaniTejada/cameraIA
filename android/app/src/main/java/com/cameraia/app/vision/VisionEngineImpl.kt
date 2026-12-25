package com.cameraia.app.vision

import android.content.Context
import android.graphics.Bitmap
import android.util.Log
import com.cameraia.app.contract.FaceData
import com.cameraia.app.contract.Frame
import com.cameraia.app.contract.Gesture
import com.cameraia.app.contract.Hand
import com.cameraia.app.contract.TrackData
import com.cameraia.app.contract.VisionEngine
import com.cameraia.app.contract.VisionOptions
import com.google.mediapipe.framework.image.BitmapImageBuilder
import com.google.mediapipe.framework.image.MPImage
import com.google.mediapipe.tasks.components.containers.NormalizedLandmark
import com.google.mediapipe.tasks.core.BaseOptions
import com.google.mediapipe.tasks.core.Delegate
import com.google.mediapipe.tasks.vision.core.RunningMode
import com.google.mediapipe.tasks.vision.facelandmarker.FaceLandmarker
import com.google.mediapipe.tasks.vision.handlandmarker.HandLandmarker
import com.google.mediapipe.tasks.vision.poselandmarker.PoseLandmarker
import java.io.File
import java.io.IOException
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/**
 * Un solo hilo crea, usa y cierra los modelos (la GPU de MediaPipe lo exige) y los pasa todos sobre el mismo cuadro.
 * Por eso cada [TrackData] junta siempre resultados del mismo instante: no hay nada que emparejar después.
 */
class VisionEngineImpl(context: Context) : VisionEngine {
    private val app = context.applicationContext
    private val worker = Executors.newSingleThreadExecutor { Thread(it, "vision") }
    private val busy = AtomicBoolean(false)

    private val _track = MutableStateFlow<TrackData?>(null)
    override val track: StateFlow<TrackData?> = _track.asStateFlow()
    private val _gesture = MutableStateFlow(Gesture.NONE)
    override val gesture: StateFlow<Gesture> = _gesture.asStateFlow()
    private val _error = MutableStateFlow<String?>(null)
    override val error: StateFlow<String?> = _error.asStateFlow()

    @Volatile private var wanted = VisionOptions(hands = false, pose = false, face = false)
    @Volatile private var log: TrackLog? = null

    // Solo los toca el hilo de visión.
    private val hands = Model("manos") { delegate ->
        HandLandmarker.createFromOptions(
            app,
            HandLandmarker.HandLandmarkerOptions.builder()
                .setBaseOptions(base("hand_landmarker.task", delegate))
                .setRunningMode(RunningMode.VIDEO)
                .setNumHands(2)
                .build(),
        )
    }
    private val pose = Model("pose") { delegate ->
        PoseLandmarker.createFromOptions(
            app,
            PoseLandmarker.PoseLandmarkerOptions.builder()
                .setBaseOptions(base("pose_landmarker_lite.task", delegate))
                .setRunningMode(RunningMode.VIDEO)
                .setNumPoses(1)
                .build(),
        )
    }
    private val face = Model("cara") { delegate ->
        FaceLandmarker.createFromOptions(
            app,
            FaceLandmarker.FaceLandmarkerOptions.builder()
                .setBaseOptions(base("face_landmarker.task", delegate))
                .setRunningMode(RunningMode.VIDEO)
                .setNumFaces(1)
                .setOutputFaceBlendshapes(true)
                .build(),
        )
    }
    private val classifier = GestureClassifier()
    private var lastNs = Long.MIN_VALUE
    private var lastMs = 0L

    override fun setOptions(options: VisionOptions) {
        wanted = options
        onWorker {
            // Un modelo que falló se vuelve a intentar cuando el usuario lo activa de nuevo.
            if (!options.hands) hands.release()
            if (!options.pose) pose.release()
            if (!options.face) face.release()
            if (!options.hands) {
                classifier.reset()
                _gesture.value = Gesture.NONE
            }
            if (!options.any) _track.value = null
            _error.value = null
        }
    }

    override fun submit(frame: Frame) {
        if (!wanted.any || !busy.compareAndSet(false, true)) return
        // El receptor no puede quedarse con el bitmap: se copia aquí, y solo si el hilo está libre.
        val copy: Bitmap? = try {
            frame.bitmap.copy(Bitmap.Config.ARGB_8888, false)
        } catch (e: OutOfMemoryError) {
            Log.w(TAG, "Sin memoria para copiar el cuadro", e)
            null
        }
        if (copy == null) {
            busy.set(false)
            return
        }
        val tNs = frame.tNs
        val accepted = onWorker {
            try {
                process(tNs, copy)
            } finally {
                copy.recycle()
                busy.set(false)
            }
        }
        if (!accepted) {
            copy.recycle()
            busy.set(false)
        }
    }

    private fun process(tNs: Long, bitmap: Bitmap) {
        val options = wanted
        if (!options.any || tNs <= lastNs) return
        lastNs = tNs
        // MediaPipe exige milisegundos estrictamente crecientes; tNs conserva el tiempo exacto.
        lastMs = maxOf(tNs / 1_000_000, lastMs + 1)
        val time = lastMs
        val aspect = bitmap.width.toFloat() / bitmap.height
        val image = BitmapImageBuilder(bitmap).build()

        val foundHands = if (options.hands) hands.run { findHands(it, image, time) } else null
        val foundPose = if (options.pose) pose.run { findPose(it, image, time) } else null
        val foundFace = if (options.face) face.run { findFace(it, image, time) } else null
        val result = TrackData(tNs, foundHands.orEmpty(), foundPose, foundFace)

        // Las opciones pudieron cambiar durante la detección: no se publica algo que ya se apagó.
        if (!wanted.any) return
        if (options.hands) _gesture.value = classifier.update(result.hands, aspect)
        _track.value = result
        log?.add(result)
    }

    private fun findHands(model: HandLandmarker, image: MPImage, time: Long): List<Hand> {
        val result = model.detectForVideo(image, time)
        val sides = result.handedness()
        return result.landmarks().mapIndexedNotNull { i, points ->
            val side = sides.getOrNull(i)?.firstOrNull() ?: return@mapIndexedNotNull null
            Hand(if (side.categoryName() == "Left") "left" else "right", side.score(), points.map(::xyz))
        }
    }

    private fun findPose(model: PoseLandmarker, image: MPImage, time: Long): List<FloatArray>? =
        model.detectForVideo(image, time).landmarks().firstOrNull()?.map {
            floatArrayOf(it.x(), it.y(), it.z(), it.visibility().orElse(0f))
        }

    private fun findFace(model: FaceLandmarker, image: MPImage, time: Long): FaceData? {
        val result = model.detectForVideo(image, time)
        val points = result.faceLandmarks().firstOrNull() ?: return null
        val shapes = result.faceBlendshapes().orElse(emptyList()).firstOrNull() ?: return null
        fun shape(name: String): Float? = shapes.firstOrNull { it.categoryName() == name }?.score()
        // Sin la medida de los ojos no hay cara que publicar: un cero parecería "ojos abiertos".
        val left = shape("eyeBlinkLeft") ?: return null
        val right = shape("eyeBlinkRight") ?: return null
        return FaceData(points.map(::xyz), left, right)
    }

    private fun xyz(p: NormalizedLandmark) = floatArrayOf(p.x(), p.y(), p.z())

    override fun startLog(dir: File) {
        stopLog()
        try {
            log = TrackLog(File(dir, "track.jsonl")) { _error.value = it }
        } catch (e: IOException) {
            _error.value = "No se pudo crear track.jsonl: ${e.message}"
        }
    }

    override fun stopLog() {
        val open = log ?: return
        log = null
        open.close()
    }

    override fun close() {
        wanted = VisionOptions(hands = false, pose = false, face = false)
        stopLog()
        onWorker {
            hands.release()
            pose.release()
            face.release()
            _track.value = null
            _gesture.value = Gesture.NONE
        }
        worker.shutdown()
    }

    /** Devuelve false si el motor ya se cerró. */
    private fun onWorker(task: () -> Unit): Boolean = try {
        worker.execute(task)
        true
    } catch (e: RejectedExecutionException) {
        false
    }

    private fun base(model: String, delegate: Delegate): BaseOptions =
        BaseOptions.builder().setModelAssetPath(model).setDelegate(delegate).build()

    private val VisionOptions.any get() = hands || pose || face

    /** Modelo que se crea al primer uso en la GPU y pasa a la CPU si falla al crearse o al detectar. */
    private inner class Model<T : AutoCloseable>(private val name: String, private val create: (Delegate) -> T) {
        private var task: T? = null
        private var delegate = Delegate.GPU
        private var broken = false

        fun <R> run(use: (T) -> R): R? {
            if (broken) return null
            while (true) {
                try {
                    val ready = task ?: create(delegate).also { task = it }
                    return use(ready)
                } catch (e: RuntimeException) {
                    if (!fallBack(e)) return null
                } catch (e: LinkageError) {
                    if (!fallBack(e)) return null
                }
            }
        }

        private fun fallBack(e: Throwable): Boolean {
            Log.w(TAG, "Falló el modelo de $name en $delegate", e)
            closeTask()
            if (delegate == Delegate.GPU) {
                delegate = Delegate.CPU
                return true
            }
            broken = true
            _error.value = "No funciona el modelo de $name: ${e.message ?: e.javaClass.simpleName}"
            return false
        }

        fun release() {
            closeTask()
            broken = false
        }

        private fun closeTask() {
            try {
                task?.close()
            } catch (e: RuntimeException) {
                Log.w(TAG, "El modelo de $name no se cerró bien", e)
            }
            task = null
        }
    }

    private companion object {
        const val TAG = "VisionEngine"
    }
}
