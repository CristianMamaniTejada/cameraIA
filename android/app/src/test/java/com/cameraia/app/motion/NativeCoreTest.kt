package com.cameraia.app.motion

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

/** En la JVM de pruebas la biblioteca de Android no existe: justo el caso en que no carga. */
class NativeCoreTest {
    @Test
    fun sinBibliotecaDevuelveResultadosVaciosYExplicaPorQue() {
        assertFalse(NativeCore.available)
        assertNotNull(NativeCore.loadError)
        val frame = ByteArray(16 * 16 * 4)
        assertEquals(0, NativeCore.edges(frame, 16, 16, 30).size)
        assertEquals(0, NativeCore.countBlobs(frame, 16, 16, 0.01f).size)
        NativeCore.trackerInit(frame, 16, 16, floatArrayOf(0f, 0f, 1f, 1f))
        assertNull(NativeCore.trackerUpdate(frame, 16, 16))
        assertArrayEquals(floatArrayOf(0.1f, 0.2f), NativeCore.smooth(1, 0L, floatArrayOf(0.1f, 0.2f)), 0f)
    }
}
