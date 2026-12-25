package com.cameraia.app.motion

import android.graphics.ImageFormat
import android.graphics.Rect
import android.graphics.YuvImage
import java.io.BufferedOutputStream
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.util.concurrent.ExecutorService
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import java.util.concurrent.atomic.AtomicInteger

/** Pose de la cámara con la imagen derecha: +X a la derecha de la imagen, +Y arriba, -Z hacia la escena. */
internal class CameraPose(val tNs: Long, val p: FloatArray, val q: FloatArray)

/** Fotograma sin comprimir, en la orientación del sensor. [rotation] son los grados horarios que lo dejan derecho. */
internal class RawKeyframe(
    val pose: CameraPose,
    val nv21: ByteArray,
    val intrinsics: Intrinsics,
    val rotation: Int,
)

/**
 * Archivos de un escaneo. Se usa con el cerrojo del escáner tomado; comprimir y escribir ocurre en [io].
 *
 * Convención de `keyframes.jsonl`: el JPEG se guarda ya derecho (sin depender de EXIF) y `fx, fy, cx, cy, w, h` son los
 * de esa imagen girada. La pose es la de la cámara que ve la imagen así, por lo que un punto X del mundo cae en
 * `u = cx + fx·x/(-z)`, `v = cy - fy·y/(-z)`, con `(x, y, z) = q⁻¹·(X - p)`. `path.jsonl` usa la misma pose.
 */
internal class ScanFiles(
    private val dir: File,
    private val io: ExecutorService,
    private val onError: (Exception) -> Unit,
) {
    private val path = LineLog(File(dir, "path.jsonl"), io, onError)

    /** Imágenes a la espera de comprimirse: cada una ocupa varios MB. */
    private val waiting = AtomicInteger()
    private var requested = 0

    /** Solo en [io]. */
    private var written = 0

    val acceptsKeyframe get() = waiting.get() < MAX_WAITING && requested < MAX_KEYFRAMES

    fun pose(pose: CameraPose, tracking: Boolean) = path.line {
        append("{\"t_ns\":").append(pose.tNs)
        append(",\"p\":").appendArray(pose.p, 4)
        append(",\"q\":").appendArray(pose.q, 6)
        append(",\"state\":\"").append(if (tracking) "tracking" else "paused").append("\"}")
    }

    fun keyframe(frame: RawKeyframe) {
        waiting.incrementAndGet()
        requested++
        io.execute {
            try {
                write(frame)
            } catch (e: IOException) {
                onError(e)
            } finally {
                waiting.decrementAndGet()
            }
        }
    }

    private fun write(frame: RawKeyframe) {
        val source = frame.intrinsics
        val upright = source.rotated(frame.rotation)
        val pixels = rotateNv21(frame.nv21, source.w, source.h, frame.rotation)
        val n = written
        val file = File(dir, "kf_$n.jpg")
        BufferedOutputStream(FileOutputStream(file)).use { out ->
            val done = YuvImage(pixels, ImageFormat.NV21, upright.w, upright.h, null)
                .compressToJpeg(Rect(0, 0, upright.w, upright.h), JPEG_QUALITY, out)
            if (!done) throw IOException("No se pudo comprimir ${file.name}")
        }
        written++
        val line = StringBuilder().apply {
            append("{\"n\":").append(n).append(",\"t_ns\":").append(frame.pose.tNs)
            append(",\"p\":").appendArray(frame.pose.p, 5)
            append(",\"q\":").appendArray(frame.pose.q, 7)
            append(",\"fx\":").appendNumber(upright.fx, 3).append(",\"fy\":").appendNumber(upright.fy, 3)
            append(",\"cx\":").appendNumber(upright.cx, 3).append(",\"cy\":").appendNumber(upright.cy, 3)
            append(",\"w\":").append(upright.w).append(",\"h\":").append(upright.h).append("}\n")
        }
        FileOutputStream(File(dir, "keyframes.jsonl"), true).use { it.write(line.toString().toByteArray()) }
    }

    /** Escribe la nube, cierra todo y espera como mucho [timeoutS] segundos. Devuelve false si no dio tiempo. */
    fun finish(cloud: VoxelCloud.Snapshot, notes: List<String>, timeoutS: Long): Boolean {
        path.close()
        val done = io.submit(Runnable {
            try {
                writePly(File(dir, "cloud.ply"), cloud, notes)
            } catch (e: IOException) {
                onError(e)
            }
        })
        return try {
            done.get(timeoutS, TimeUnit.SECONDS)
            true
        } catch (e: TimeoutException) {
            false
        }
    }

    private companion object {
        const val MAX_WAITING = 3
        const val MAX_KEYFRAMES = 400
        const val JPEG_QUALITY = 88
    }
}

/** PLY ASCII con propiedades `x y z confidence`. Las [notes] van como comentarios de la cabecera. */
@Throws(IOException::class)
internal fun writePly(file: File, cloud: VoxelCloud.Snapshot, notes: List<String>) {
    BufferedOutputStream(FileOutputStream(file), 1 shl 16).use { out ->
        val text = StringBuilder(1 shl 16)
        text.append("ply\nformat ascii 1.0\n")
        for (note in notes) text.append("comment ").append(note.replace('\n', ' ')).append('\n')
        text.append("element vertex ").append(cloud.size).append('\n')
        text.append("property float x\nproperty float y\nproperty float z\nproperty float confidence\nend_header\n")
        for (i in 0 until cloud.size) {
            text.appendNumber(cloud.xyz[i * 3], 3).append(' ')
            text.appendNumber(cloud.xyz[i * 3 + 1], 3).append(' ')
            text.appendNumber(cloud.xyz[i * 3 + 2], 3).append(' ')
            text.appendNumber(cloud.confidence[i], 2).append('\n')
            if (text.length > 60_000) {
                out.write(text.toString().toByteArray(Charsets.US_ASCII))
                text.setLength(0)
            }
        }
        out.write(text.toString().toByteArray(Charsets.US_ASCII))
    }
}
