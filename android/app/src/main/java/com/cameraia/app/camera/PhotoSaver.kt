package com.cameraia.app.camera

import android.content.ContentValues
import android.content.Context
import android.graphics.Bitmap
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import java.io.File
import java.io.IOException
import java.time.LocalDateTime
import java.time.format.DateTimeFormatter
import java.util.Locale

/** Guarda fotos fuera de los paquetes, cuyo contenido fija el contrato. Bloquea: llamar desde un hilo de E/S. */
object PhotoSaver {
    private val NAME_FORMAT = DateTimeFormatter.ofPattern("yyyyMMdd_HHmmss_SSS", Locale.ROOT)

    /** Devuelve dónde quedó la foto, para mostrarlo. */
    fun save(context: Context, bitmap: Bitmap): String {
        val name = "cameraIA_${LocalDateTime.now().format(NAME_FORMAT)}.jpg"
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            // Antes de Android 10, la galería común exige un permiso de almacenamiento que la app no pide.
            val folder = context.getExternalFilesDir(Environment.DIRECTORY_PICTURES) ?: throw IOException("Sin almacenamiento")
            File(folder, name).outputStream().use { write(bitmap, it) }
            return "la carpeta de la app"
        }
        val resolver = context.contentResolver
        val values = ContentValues().apply {
            put(MediaStore.Images.Media.DISPLAY_NAME, name)
            put(MediaStore.Images.Media.MIME_TYPE, "image/jpeg")
            put(MediaStore.Images.Media.RELATIVE_PATH, "${Environment.DIRECTORY_PICTURES}/cameraIA")
            put(MediaStore.Images.Media.IS_PENDING, 1)
        }
        val uri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values) ?: throw IOException("La galería no respondió")
        try {
            resolver.openOutputStream(uri)?.use { write(bitmap, it) } ?: throw IOException("La galería no respondió")
            resolver.update(uri, ContentValues().apply { put(MediaStore.Images.Media.IS_PENDING, 0) }, null, null)
        } catch (e: IOException) {
            resolver.delete(uri, null, null)
            throw e
        }
        return "la galería"
    }

    private fun write(bitmap: Bitmap, out: java.io.OutputStream) {
        if (!bitmap.compress(Bitmap.CompressFormat.JPEG, 95, out)) throw IOException("No se pudo codificar la foto")
    }
}
