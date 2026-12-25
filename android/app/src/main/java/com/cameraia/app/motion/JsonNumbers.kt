package com.cameraia.app.motion

import kotlin.math.abs

private val POWERS = LongArray(13).also { p ->
    p[0] = 1
    for (i in 1 until p.size) p[i] = p[i - 1] * 10
}

/**
 * Añade [value] con [decimals] decimales (0 a 12), siempre con punto y sin notación científica en el rango normal.
 * Se escriben cientos de miles de números por captura: `String.format` sería demasiado lento y depende del idioma.
 * Los valores no finitos se escriben como `null`, que es lo que admite JSON.
 */
fun StringBuilder.appendNumber(value: Double, decimals: Int): StringBuilder {
    if (!value.isFinite()) return append("null")
    val power = POWERS[decimals]
    val scaled = abs(value) * power
    if (scaled >= 9e15) return append(value)
    val n = Math.round(scaled)
    if (n == 0L) return append('0')
    if (value < 0) append('-')
    append(n / power)
    var rest = n % power
    if (rest != 0L) {
        append('.')
        var digit = power / 10
        while (rest != 0L) {
            append('0' + (rest / digit).toInt())
            rest %= digit
            digit /= 10
        }
    }
    return this
}

fun StringBuilder.appendNumber(value: Float, decimals: Int) = appendNumber(value.toDouble(), decimals)

/** `[a,b,c]` con los primeros [count] valores. */
fun StringBuilder.appendArray(values: FloatArray, decimals: Int, count: Int = values.size): StringBuilder {
    append('[')
    for (i in 0 until count) {
        if (i > 0) append(',')
        appendNumber(values[i], decimals)
    }
    return append(']')
}
