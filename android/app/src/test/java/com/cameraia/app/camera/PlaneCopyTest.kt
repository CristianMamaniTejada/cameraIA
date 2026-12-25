package com.cameraia.app.camera

import com.cameraia.app.motion.PlaneView
import java.nio.ByteBuffer
import org.junit.Assert.assertEquals
import org.junit.Test

class PlaneCopyTest {
    private val w = 8
    private val h = 6

    private fun yAt(x: Int, y: Int) = (y * 16 + x).toByte()
    private fun uAt(x: Int, y: Int) = (100 + y * 8 + x).toByte()
    private fun vAt(x: Int, y: Int) = (-100 + y * 8 + x).toByte()

    private class Planes(val y: PlaneView, val u: PlaneView, val v: PlaneView)

    private enum class Layout { PLANAR, NV12, NV21 }

    private fun slice(buffer: ByteBuffer, from: Int, size: Int): ByteBuffer {
        val copy = buffer.duplicate()
        copy.position(from)
        copy.limit(from + size)
        return copy.slice()
    }

    /** Como los entrega Android: cada plano termina en su último byte útil, sin el relleno de la última fila. */
    private fun planes(layout: Layout, pad: Int): Planes {
        val stride = w + pad
        val cw = w / 2
        val ch = h / 2
        val luma = PlaneView(ByteBuffer.allocateDirect((h - 1) * stride + w), stride, 1)
        if (layout == Layout.PLANAR) {
            val cs = cw + pad
            val size = (ch - 1) * cs + cw
            return Planes(luma, PlaneView(ByteBuffer.allocateDirect(size), cs, 1), PlaneView(ByteBuffer.allocateDirect(size), cs, 1))
        }
        val size = (ch - 1) * stride + w - 1
        val shared = ByteBuffer.allocateDirect(size + 1)
        val first = PlaneView(slice(shared, 0, size), stride, 2)
        val second = PlaneView(slice(shared, 1, size), stride, 2)
        return if (layout == Layout.NV12) Planes(luma, first, second) else Planes(luma, second, first)
    }

    private fun fill(p: Planes) {
        for (y in 0 until h) for (x in 0 until w) p.y.buffer.put(y * p.y.rowStride + x, yAt(x, y))
        for (y in 0 until h / 2) for (x in 0 until w / 2) {
            p.u.buffer.put(y * p.u.rowStride + x * p.u.pixelStride, uAt(x, y))
            p.v.buffer.put(y * p.v.rowStride + x * p.v.pixelStride, vAt(x, y))
        }
    }

    private fun check(name: String, p: Planes, cw: Int, ch: Int) {
        for (y in 0 until ch) for (x in 0 until cw) assertEquals("$name Y $x,$y", yAt(x, y), p.y.buffer.get(y * p.y.rowStride + x))
        for (y in 0 until ch / 2) for (x in 0 until cw / 2) {
            assertEquals("$name U $x,$y", uAt(x, y), p.u.buffer.get(y * p.u.rowStride + x * p.u.pixelStride))
            assertEquals("$name V $x,$y", vAt(x, y), p.v.buffer.get(y * p.v.rowStride + x * p.v.pixelStride))
        }
    }

    @Test
    fun copiesBetweenEveryLayoutAndStride() {
        val copier = PlaneCopy()
        for (from in Layout.entries) for (fromPad in listOf(0, 4)) {
            val source = planes(from, fromPad)
            fill(source)
            val frame = YuvFrame(source.y, source.u, source.v, w, h, 0, 0)
            for (to in Layout.entries) for (toPad in listOf(0, 4, 10)) {
                val target = planes(to, toPad)
                copier.copy(frame, target.y, target.u, target.v, w, h)
                check("$from+$fromPad a $to+$toPad", target, w, h)
                check("origen $from+$fromPad", source, w, h)
            }
        }
    }

    @Test
    fun cropsToTheTopLeftCorner() {
        val source = planes(Layout.NV21, 2)
        fill(source)
        val target = planes(Layout.NV12, 0)
        PlaneCopy().copy(YuvFrame(source.y, source.u, source.v, w, h, 0, 0), target.y, target.u, target.v, 6, 4)
        check("recorte", target, 6, 4)
    }

    /** Dos planos con `pixelStride` 2 que no comparten memoria: no se pueden escribir entrelazados. */
    @Test
    fun copiesToSeparatePlanesWithPixelStrideTwo() {
        val source = planes(Layout.NV12, 0)
        fill(source)
        val size = (h / 2 - 1) * w + w - 1
        val target = Planes(
            PlaneView(ByteBuffer.allocateDirect(w * h), w, 1),
            PlaneView(ByteBuffer.allocateDirect(size), w, 2),
            PlaneView(ByteBuffer.allocateDirect(size), w, 2),
        )
        PlaneCopy().copy(YuvFrame(source.y, source.u, source.v, w, h, 0, 0), target.y, target.u, target.v, w, h)
        check("separados", target, w, h)
    }

    @Test(expected = IllegalArgumentException::class)
    fun rejectsOddSizes() {
        val p = planes(Layout.PLANAR, 0)
        PlaneCopy().copy(YuvFrame(p.y, p.u, p.v, w, h, 0, 0), p.y, p.u, p.v, 7, 6)
    }
}
