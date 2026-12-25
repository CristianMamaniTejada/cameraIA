package com.cameraia.app.vision

import com.cameraia.app.contract.TrackData
import java.io.BufferedWriter
import java.io.File
import java.io.IOException
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/** Escribe track.jsonl en su propio hilo, para que el disco no frene la detección. */
class TrackLog(file: File, private val onError: (String) -> Unit) {
    private val thread = Executors.newSingleThreadExecutor { Thread(it, "track-log") }
    private val pending = AtomicInteger()
    private var writer: BufferedWriter? = file.bufferedWriter()

    fun add(track: TrackData) {
        // Con el disco atascado se pierden cuadros antes que memoria.
        if (pending.get() >= MAX_PENDING) return
        pending.incrementAndGet()
        try {
            thread.execute {
                try {
                    writer?.apply {
                        write(TrackJson.line(track))
                        newLine()
                    }
                } catch (e: IOException) {
                    fail(e)
                } finally {
                    pending.decrementAndGet()
                }
            }
        } catch (e: RejectedExecutionException) {
            pending.decrementAndGet()
        }
    }

    /** Espera a que lo pendiente llegue al archivo: después se puede subir. */
    fun close() {
        thread.execute {
            try {
                writer?.close()
            } catch (e: IOException) {
                fail(e)
            }
            writer = null
        }
        thread.shutdown()
        if (!thread.awaitTermination(2, TimeUnit.SECONDS)) onError("track.jsonl sigue escribiéndose")
    }

    private fun fail(e: IOException) {
        writer = null
        onError("No se pudo escribir track.jsonl: ${e.message}")
    }

    private companion object {
        const val MAX_PENDING = 120
    }
}
