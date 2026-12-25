package com.cameraia.app.camera

import android.content.Context
import android.media.MediaMetadataRetriever
import android.os.Build
import java.io.File
import java.time.Instant
import java.time.LocalDateTime
import java.time.format.DateTimeFormatter
import java.util.Locale
import org.json.JSONException
import org.json.JSONObject

/** Una grabación guardada en el teléfono. [meta] es null si meta.json falta o no se puede leer. */
class LocalCapture(val dir: File, val bytes: Long, val meta: JSONObject?) {
    val id: String get() = dir.name
    val question: String get() = meta?.optString("question").orEmpty()
    val isScan: Boolean get() = meta?.optString("mode") == "scan"
    val durationMs: Long? get() = meta?.optLong("duration_ms", -1)?.takeIf { it >= 0 }
}

/** Lo que mide el archivo de video ya cerrado. */
class VideoFacts(val width: Int, val height: Int, val durationMs: Long, val fps: Double?)

/** Paquetes `captures/<id>/` dentro del almacenamiento privado de la app. */
class CaptureStore(context: Context) {
    private val root = File(context.filesDir, "captures")

    fun create(): File {
        var time = LocalDateTime.now()
        repeat(MAX_NAME_TRIES) {
            val dir = File(root, "cap_" + time.format(NAME_FORMAT))
            if (!dir.exists()) {
                check(dir.mkdirs()) { "No se pudo crear la carpeta de la grabación" }
                return dir
            }
            time = time.plusSeconds(1)
        }
        error("No se pudo crear la carpeta de la grabación")
    }

    /**
     * Completa las grabaciones que quedaron a medias porque la app se cerró antes de guardar los datos finales.
     * [active] es la que se está grabando ahora, y no se toca.
     */
    fun repair(active: String?) {
        for (capture in list()) {
            val meta = capture.meta ?: continue
            if (capture.id == active || capture.isScan || capture.durationMs != null) continue
            val facts = inspect(File(capture.dir, "video.mp4")) ?: continue
            meta.put("duration_ms", facts.durationMs).put("width", facts.width).put("height", facts.height)
            if (facts.fps != null) meta.put("fps", facts.fps)
            writeMeta(capture.dir, meta)
        }
    }

    fun list(): List<LocalCapture> = root.listFiles { f -> f.isDirectory && ID.matches(f.name) }
        .orEmpty()
        .sortedByDescending { it.name }
        .map { dir -> LocalCapture(dir, dir.walkTopDown().filter { it.isFile }.sumOf { it.length() }, readMeta(dir)) }

    fun delete(id: String): Boolean = ID.matches(id) && File(root, id).deleteRecursively()

    fun setQuestion(id: String, question: String) {
        require(ID.matches(id)) { "Identificador no válido" }
        val dir = File(root, id)
        val meta = readMeta(dir) ?: error("La grabación no tiene meta.json")
        meta.put("question", question.trim().take(MAX_QUESTION))
        writeMeta(dir, meta)
    }

    fun writeMeta(dir: File, meta: JSONObject) {
        val tmp = File(dir.parentFile, ".${dir.name}.meta.tmp")
        tmp.writeText(meta.toString(2))
        val target = File(dir, "meta.json")
        if (!tmp.renameTo(target)) {
            tmp.delete()
            error("No se pudo escribir meta.json")
        }
    }

    private fun readMeta(dir: File): JSONObject? {
        val file = File(dir, "meta.json")
        if (!file.isFile) return null
        return try {
            JSONObject(file.readText())
        } catch (_: JSONException) {
            null
        }
    }

    companion object {
        const val MAX_QUESTION = 2000
        private const val MAX_NAME_TRIES = 30
        private val ID = Regex("^cap_[0-9]{8}_[0-9]{6}$")
        private val NAME_FORMAT = DateTimeFormatter.ofPattern("yyyyMMdd_HHmmss", Locale.ROOT)

        fun meta(
            id: String, scan: Boolean, createdUtc: Instant, startNs: Long, durationMs: Long?, video: VideoFacts?,
            lens: String, question: String, locationEnabled: Boolean,
        ): JSONObject = JSONObject()
            .put("schema", 1)
            .put("id", id)
            .put("mode", if (scan) "scan" else "video")
            .put("created_utc", createdUtc.toString())
            .put("video_start_ns", startNs)
            // Sin dato se escribe null: un cero parecería una medida.
            .put("duration_ms", video?.durationMs ?: durationMs ?: JSONObject.NULL)
            .put("width", video?.width ?: JSONObject.NULL)
            .put("height", video?.height ?: JSONObject.NULL)
            .put("fps", video?.fps ?: JSONObject.NULL)
            .put("device", "${Build.MANUFACTURER} ${Build.MODEL}")
            .put("lens", lens)
            .put("question", question.trim().take(MAX_QUESTION))
            .put("location_enabled", locationEnabled)

        /** Tamaño ya girado, duración y FPS medios (cuadros / duración) leídos del archivo, o null si no se puede leer. */
        fun inspect(video: File): VideoFacts? {
            val reader = MediaMetadataRetriever()
            return try {
                reader.setDataSource(video.absolutePath)
                fun number(key: Int) = reader.extractMetadata(key)?.toLongOrNull()
                val w = number(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH)?.toInt() ?: return null
                val h = number(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT)?.toInt() ?: return null
                val duration = number(MediaMetadataRetriever.METADATA_KEY_DURATION) ?: return null
                val turned = (number(MediaMetadataRetriever.METADATA_KEY_VIDEO_ROTATION) ?: 0L) % 180L != 0L
                val frames = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                    number(MediaMetadataRetriever.METADATA_KEY_VIDEO_FRAME_COUNT)
                } else {
                    null
                }
                val fps = if (frames != null && duration > 0) Math.round(frames * 100_000.0 / duration) / 100.0 else null
                VideoFacts(if (turned) h else w, if (turned) w else h, duration, fps)
            } catch (_: Exception) {
                null
            } finally {
                reader.release()
            }
        }
    }
}
