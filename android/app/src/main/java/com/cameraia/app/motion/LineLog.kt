package com.cameraia.app.motion

import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.util.concurrent.ExecutorService

/**
 * Archivo de líneas JSON con búfer. Quien produce los datos solo añade texto en memoria; el disco se toca en [io].
 * El archivo se crea con la primera línea. No es segura entre hilos: el dueño la protege con su cerrojo.
 */
internal class LineLog(
    private val file: File,
    private val io: ExecutorService,
    private val onError: (IOException) -> Unit,
) {
    private var pending = StringBuilder(FLUSH_CHARS + 1024)

    /** Solo se toca en [io]. */
    private var out: FileOutputStream? = null
    private var failed = false

    fun line(build: StringBuilder.() -> Unit) {
        pending.build()
        pending.append('\n')
        if (pending.length >= FLUSH_CHARS) flush()
    }

    /** Encola lo pendiente y el cierre. Termina cuando [io] lo haya ejecutado. */
    fun close() {
        flush()
        io.execute {
            try {
                out?.close()
            } catch (e: IOException) {
                if (!failed) onError(e)
            }
            out = null
        }
    }

    private fun flush() {
        if (pending.isEmpty()) return
        val chunk = pending.toString()
        pending = StringBuilder(FLUSH_CHARS + 1024)
        io.execute {
            if (!failed) write(chunk)
        }
    }

    private fun write(chunk: String) {
        try {
            val stream = out ?: FileOutputStream(file).also { out = it }
            stream.write(chunk.toByteArray(Charsets.UTF_8))
        } catch (e: IOException) {
            failed = true
            onError(e)
        }
    }

    private companion object {
        const val FLUSH_CHARS = 32 * 1024
    }
}
