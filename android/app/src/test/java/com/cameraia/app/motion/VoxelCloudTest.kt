package com.cameraia.app.motion

import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class VoxelCloudTest {
    @Test
    fun fundeLosPuntosDelMismoVoxel() {
        val c = VoxelCloud(100, 0.1f)
        c.add(0.02f, 0.02f, 0.02f, 0.5f)
        c.add(0.08f, 0.02f, 0.02f, 0.5f)
        c.add(-0.02f, 0.02f, 0.02f, 0.9f)
        val s = c.snapshot()
        assertEquals(2, s.size)
        assertEquals(0.05f, s.xyz[0], 1e-6f)
        assertEquals(-0.02f, s.xyz[3], 1e-6f)
        assertEquals(0.9f, s.confidence[1], 0f)
    }

    @Test
    fun alLlenarseBajaElDetalleSinPasarElLimite() {
        val c = VoxelCloud(1000, 0.02f)
        val generation = c.generation
        for (i in 0 until 60) for (j in 0 until 60) c.add(i * 0.02f + 0.01f, j * 0.02f + 0.01f, -1f, 1f)
        assertTrue(c.size in 1 until 1000)
        assertTrue(c.voxelM >= 0.04f)
        assertTrue(c.generation > generation)
        val s = c.snapshot()
        val xs = List(s.size) { s.xyz[it * 3] }
        assertTrue("sigue cubriendo la zona", xs.min() < 0.1f && xs.max() > 1.1f)
        assertTrue((0 until s.size).all { s.xyz[it * 3 + 2] == -1f })
    }

    @Test
    fun ignoraValoresInvalidosYSeVacia() {
        val c = VoxelCloud(100, 0.02f)
        c.add(Float.NaN, 0f, 0f, 1f)
        c.add(0f, 0f, 0f, 0f)
        c.add(1e30f, 0f, 0f, 1f)
        assertEquals(0, c.size)
        c.add(1f, 1f, 1f, 1f)
        c.clear()
        assertEquals(0, c.size)
        c.add(1f, 1f, 1f, 1f)
        assertEquals(1, c.size)
    }

    @Test
    fun unaParedPlanaQuedaEnSuSitio() {
        val (w, h) = 160 to 90
        val intrinsics = Intrinsics(120f, 120f, 79.5f, 44.5f, w, h)
        val depth = ShortArray(w * h) { 2000 }
        val confidence = ByteArray(w * h) { 255.toByte() }
        depth[0] = 0
        confidence[1] = 100
        val cloud = VoxelCloud()
        // Cámara en (1, 0, 0) mirando a -Z: la pared está en z = -2.
        accumulateDepth(cloud, depth, confidence, intrinsics, floatArrayOf(1f, 0f, 0f), floatArrayOf(0f, 0f, 0f, 1f))
        val s = cloud.snapshot()
        assertTrue(s.size > 5000)
        for (i in 0 until s.size) {
            assertEquals(-2f, s.xyz[i * 3 + 2], 1e-4f)
            assertTrue(s.xyz[i * 3] in -0.34f..2.34f)
            assertTrue(s.xyz[i * 3 + 1] in -0.75f..0.75f)
        }
    }

    @Test
    fun descartaProfundidadFueraDeRangoIncluidaLaMayorDe32Metros() {
        val cloud = VoxelCloud()
        val depth = shortArrayOf(100, 9000, 40_000.toShort(), 3000)
        val intrinsics = Intrinsics(10f, 10f, 0.5f, 0.5f, 2, 2)
        accumulateDepth(cloud, depth, ByteArray(4) { -1 }, intrinsics, FloatArray(3), floatArrayOf(0f, 0f, 0f, 1f))
        assertEquals(1, cloud.size)
        assertEquals(-3f, cloud.snapshot().xyz[2], 1e-5f)
    }

    @Test
    fun escribeUnPlyValido() {
        val c = VoxelCloud(100, 0.02f)
        c.add(1.25f, -0.5f, 3f, 0.75f)
        val file = File.createTempFile("nube", ".ply")
        try {
            writePly(file, c.snapshot(), listOf("origen estimado"))
            val lines = file.readLines()
            assertEquals("ply", lines[0])
            assertEquals("format ascii 1.0", lines[1])
            assertEquals("comment origen estimado", lines[2])
            assertEquals("element vertex 1", lines[3])
            assertEquals("end_header", lines[8])
            assertEquals("1.25 -0.5 3 0.75", lines[9])
            assertEquals(10, lines.size)
        } finally {
            file.delete()
        }
    }
}
