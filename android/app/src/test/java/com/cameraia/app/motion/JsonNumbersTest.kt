package com.cameraia.app.motion

import org.junit.Assert.assertEquals
import org.junit.Test

class JsonNumbersTest {
    private fun text(v: Double, decimals: Int) = StringBuilder().appendNumber(v, decimals).toString()

    @Test
    fun escribeDecimalesFijosSinCerosSobrantes() {
        assertEquals("0", text(0.0, 4))
        assertEquals("0", text(-0.00001, 4))
        assertEquals("-0.05", text(-0.05, 4))
        assertEquals("1.0203", text(1.0203, 4))
        assertEquals("12", text(12.0, 4))
        assertEquals("13", text(12.9999, 3))
        assertEquals("-17.78346012", text(-17.783460123, 8))
        assertEquals("3", text(3.2, 0))
    }

    @Test
    fun losValoresNoFinitosSonNull() {
        assertEquals("null", text(Double.NaN, 3))
        assertEquals("null", text(Double.NEGATIVE_INFINITY, 3))
        assertEquals("1.0E20", text(1e20, 3))
    }

    @Test
    fun coincideConElValorOriginal() {
        var v = -5000.0
        while (v < 5000.0) {
            assertEquals(v, text(v, 6).toDouble(), 6e-7)
            v += 7.123457
        }
    }

    @Test
    fun arreglos() {
        val out = StringBuilder().appendArray(floatArrayOf(1f, -2.5f, 0.25f, 9f), 3, 3).toString()
        assertEquals("[1,-2.5,0.25]", out)
        assertEquals("[]", StringBuilder().appendArray(FloatArray(0), 3).toString())
    }
}
