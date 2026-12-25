package com.cameraia.app.link

import com.cameraia.app.contract.UploadState
import java.io.File
import java.io.IOException
import okhttp3.Call
import okhttp3.HttpUrl
import okhttp3.MediaType
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import okio.BufferedSink
import okio.source
import org.json.JSONException
import org.json.JSONObject

/** Sube un paquete archivo por archivo. Es bloqueante: se usa desde el hilo de subidas. */
class CaptureUploader(
    private val client: OkHttpClient,
    private val base: HttpUrl,
    private val token: String,
    /** True si el video en vivo va atrasado: comparten el wifi y la subida puede esperar. */
    private val liveIsLate: () -> Boolean,
    private val publish: (UploadState) -> Unit,
) {
    @Volatile private var cancelled = false
    @Volatile private var call: Call? = null

    fun cancel() {
        cancelled = true
        call?.cancel()
    }

    private class Failure(message: String) : Exception(message)
    private class Reply(val step: UploadStep, val error: String?)

    fun upload(dir: File) {
        val id = dir.name
        val files = dir.listFiles { f -> f.isFile && PackageFiles.isAllowed(f.name) }.orEmpty()
            .sortedWith(compareBy({ it.name != "meta.json" }, { it.length() }))
        val total = files.sumOf { it.length() }
        var before = 0L
        try {
            if (files.none { it.name == "meta.json" }) throw Failure("La grabación no tiene meta.json")
            publish(UploadState(id, 0, total, false, null))
            for (file in files) {
                val size = file.length()
                val start = before
                val step = send(id, file.name, "PUT") {
                    FileBody(file, size, ::giveWay) { sent -> publish(UploadState(id, start + sent, total, false, null)) }
                }
                if (step == UploadStep.ALREADY_COMPLETE) {
                    publish(UploadState(id, total, total, true, null))
                    return
                }
                before += size
            }
            send(id, "complete", "POST") { ByteArray(0).toRequestBody() }
            publish(UploadState(id, total, total, true, null))
        } catch (e: Failure) {
            publish(UploadState(id, before, total, false, e.message))
        }
    }

    private fun send(id: String, name: String, method: String, body: () -> RequestBody): UploadStep {
        val request = Request.Builder()
            .url(base.newBuilder().addPathSegment("captures").addPathSegment(id).addPathSegment(name).build())
            .header("Authorization", "Bearer $token")
            // La PC revisa espacio, tamaño y token antes de que salga un solo byte del archivo.
            .apply { if (method == "PUT") header("Expect", "100-continue") }
            .method(method, body())
            .build()
        var failures = 0
        while (true) {
            if (cancelled) throw Failure("Subida cancelada")
            val reply = try {
                attempt(request)
            } catch (e: IOException) {
                if (e.isCertificateMismatch()) throw Failure("El certificado de la PC no coincide: vuelve a emparejar")
                Reply(UploadStep.RETRY, "Se perdió la conexión con la PC")
            }
            when (reply.step) {
                UploadStep.OK, UploadStep.ALREADY_COMPLETE -> return reply.step
                UploadStep.FAIL -> throw Failure(reply.error ?: "La PC rechazó $name")
                UploadStep.RETRY -> {
                    failures++
                    if (failures >= MAX_ATTEMPTS) throw Failure("${reply.error ?: "La PC no responde"}. Vuelve a intentarlo.")
                    pause(Backoff.delayMs(failures))
                }
            }
        }
    }

    private fun attempt(request: Request): Reply {
        val current = client.newCall(request)
        call = current
        if (cancelled) current.cancel()
        return current.execute().use { response ->
            val text = if (response.isSuccessful) "" else response.body.string()
            val json = try {
                JSONObject(text)
            } catch (e: JSONException) {
                null
            }
            val code = json?.optString("code")?.ifEmpty { null }
            Reply(uploadStep(response.code, code), json?.optString("error")?.ifEmpty { null })
        }
    }

    private fun pause(ms: Long) {
        val end = System.nanoTime() + ms * 1_000_000
        while (!cancelled && System.nanoTime() < end) Thread.sleep(100)
    }

    /** Cede el paso al video en vivo. La espera tiene tope para que la subida siempre avance. */
    private fun giveWay() {
        var waited = 0L
        while (!cancelled && waited < MAX_YIELD_MS && liveIsLate()) {
            Thread.sleep(YIELD_STEP_MS)
            waited += YIELD_STEP_MS
        }
    }

    /** Lee el archivo por partes: un video de gigabytes nunca está entero en memoria. */
    private class FileBody(
        private val file: File,
        private val size: Long,
        private val beforeChunk: () -> Unit,
        private val progress: (Long) -> Unit,
    ) : RequestBody() {
        override fun contentType(): MediaType = "application/octet-stream".toMediaType()
        override fun contentLength(): Long = size
        override fun writeTo(sink: BufferedSink) {
            file.source().use { source ->
                var sent = 0L
                var shown = 0L
                while (sent < size) {
                    beforeChunk()
                    val read = source.read(sink.buffer, minOf(CHUNK, size - sent))
                    if (read == -1L) throw IOException("${file.name} cambió durante la subida")
                    sent += read
                    sink.emitCompleteSegments()
                    if (sent - shown >= PROGRESS_EVERY || sent == size) {
                        shown = sent
                        progress(sent)
                    }
                }
            }
        }
    }

    private companion object {
        const val MAX_ATTEMPTS = 6
        const val CHUNK = 64L * 1024
        const val PROGRESS_EVERY = 256L * 1024
        const val YIELD_STEP_MS = 10L
        const val MAX_YIELD_MS = 200L
    }
}

/** Reintentar no arregla un certificado equivocado: hay que volver a leer el QR. */
internal fun Throwable.isCertificateMismatch(): Boolean =
    generateSequence(this) { it.cause }.take(10).any { it is CertificateMismatch || it is javax.net.ssl.SSLPeerUnverifiedException }
