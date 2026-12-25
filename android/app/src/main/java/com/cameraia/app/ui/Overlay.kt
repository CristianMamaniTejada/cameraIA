package com.cameraia.app.ui

import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.text.TextMeasurer
import androidx.compose.ui.text.drawText
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import com.cameraia.app.camera.NormBox
import com.cameraia.app.camera.TrackedObject
import com.cameraia.app.contract.TrackData
import java.util.Locale
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Lleva coordenadas de imagen (0..1, sin espejo) a píxeles del visor. Repite lo que hace PreviewView con FILL_CENTER:
 * escala hasta llenar, recorta por el centro y refleja la cámara frontal.
 */
class StageMap(private val stage: Size, imageAspect: Float, private val mirror: Boolean) {
    private val drawnW = max(stage.width, stage.height * imageAspect)
    private val drawnH = drawnW / imageAspect
    private val left = (stage.width - drawnW) / 2
    private val top = (stage.height - drawnH) / 2

    fun point(x: Float, y: Float) = Offset(left + (if (mirror) 1f - x else x) * drawnW, top + y * drawnH)

    /** De píxeles del visor a coordenadas de imagen. */
    fun image(p: Offset): Offset {
        val x = (p.x - left) / drawnW
        return Offset((if (mirror) 1f - x else x).coerceIn(0f, 1f), ((p.y - top) / drawnH).coerceIn(0f, 1f))
    }

    fun topLeft(b: NormBox) = point(if (mirror) b.x + b.w else b.x, b.y)
    fun size(b: NormBox) = Size(b.w * drawnW, b.h * drawnH)
    fun imageOrigin() = IntOffset(left.roundToInt(), top.roundToInt())
    fun imageSize() = IntSize(drawnW.roundToInt(), drawnH.roundToInt())
    val mirrored: Boolean get() = mirror
}

private fun DrawScope.tag(measurer: TextMeasurer, text: String, at: Offset, color: Color) {
    val layout = measurer.measure(text, Type.Mono)
    val pad = 3.dp.toPx()
    val w = layout.size.width + 2 * pad
    val h = layout.size.height.toFloat()
    val x = at.x.coerceIn(0f, max(0f, size.width - w))
    val y = at.y.coerceIn(0f, max(0f, size.height - h))
    drawRect(Ink.Bg.copy(alpha = 0.78f), Offset(x, y), Size(w, h))
    drawText(layout, color, Offset(x + pad, y))
}

fun DrawScope.drawTrack(track: TrackData, map: StageMap, measurer: TextMeasurer, hands: Boolean, pose: Boolean, face: Boolean) {
    val thick = 2.5.dp.toPx()
    fun at(p: FloatArray) = map.point(p[0], p[1])
    fun angle(points: List<FloatArray>, joint: IntArray, color: Color) {
        val a = at(points[joint[0]])
        val b = at(points[joint[1]])
        val c = at(points[joint[2]])
        val degrees = Skeleton.angle(a.x, a.y, b.x, b.y, c.x, c.y) ?: return
        tag(measurer, "${degrees.roundToInt()}°", b + Offset(8.dp.toPx(), -8.dp.toPx()), color)
    }

    val faceData = track.face
    if (face && faceData != null && faceData.pts.size >= 468) {
        for (outline in Skeleton.FACE) {
            val path = Path()
            outline.forEachIndexed { i, index ->
                val p = at(faceData.pts[index])
                if (i == 0) path.moveTo(p.x, p.y) else path.lineTo(p.x, p.y)
            }
            drawPath(path, Ink.Warn, style = Stroke(1.5.dp.toPx(), join = StrokeJoin.Round))
        }
    }

    val body = track.pose
    if (pose && body != null && body.size == 33) {
        fun seen(i: Int) = body[i].size < 4 || body[i][3] >= Skeleton.MIN_VISIBILITY
        for (i in Skeleton.POSE.indices step 2) {
            val a = Skeleton.POSE[i]
            val b = Skeleton.POSE[i + 1]
            if (seen(a) && seen(b)) drawLine(Ink.Second, at(body[a]), at(body[b]), thick, StrokeCap.Round)
        }
        body.indices.filter(::seen).forEach { drawCircle(Ink.Text, 2.5.dp.toPx(), at(body[it])) }
        Skeleton.POSE_ANGLES.filter { joint -> joint.all(::seen) }.forEach { angle(body, it, Ink.Second) }
    }

    if (hands) {
        for (hand in track.hands) {
            if (hand.pts.size != 21) continue
            for (i in Skeleton.HAND.indices step 2) {
                drawLine(Ink.Accent, at(hand.pts[Skeleton.HAND[i]]), at(hand.pts[Skeleton.HAND[i + 1]]), thick, StrokeCap.Round)
            }
            hand.pts.forEach { drawCircle(Ink.Text, 2.5.dp.toPx(), at(it)) }
            Skeleton.FINGER_ANGLES.forEach { angle(hand.pts, it, Ink.Accent) }
        }
    }
}

fun DrawScope.drawEdges(bitmap: android.graphics.Bitmap, map: StageMap) {
    scale(scaleX = if (map.mirrored) -1f else 1f, scaleY = 1f) {
        drawImage(bitmap.asImageBitmap(), dstOffset = map.imageOrigin(), dstSize = map.imageSize())
    }
}

fun DrawScope.drawBlobs(boxes: List<NormBox>, map: StageMap, measurer: TextMeasurer) {
    boxes.forEachIndexed { i, box ->
        val at = map.topLeft(box)
        corners(at, map.size(box), Ink.Accent, 10.dp.toPx(), 2.dp.toPx())
        tag(measurer, "${i + 1}", at, Ink.Accent)
    }
}

fun DrawScope.drawTracked(target: TrackedObject, map: StageMap, measurer: TextMeasurer) {
    for (i in 1 until target.trail.size) {
        val a = target.trail[i - 1]
        val b = target.trail[i]
        val fade = i.toFloat() / target.trail.size
        drawLine(Ink.Second.copy(alpha = 0.15f + 0.85f * fade), map.point(a.x, a.y), map.point(b.x, b.y), 3.dp.toPx(), StrokeCap.Round)
    }
    val box = target.box ?: return
    val at = map.topLeft(box)
    corners(at, map.size(box), Ink.Accent, 16.dp.toPx(), 2.5.dp.toPx())
    val confidence = target.confidence ?: return
    tag(measurer, String.format(Locale.ROOT, "confianza %.2f", confidence), at - Offset(0f, 18.dp.toPx()), Ink.Accent)
}

/** Caja que el usuario está arrastrando, en píxeles del visor. */
fun DrawScope.drawDraft(a: Offset, b: Offset) {
    val topLeft = Offset(min(a.x, b.x), min(a.y, b.y))
    val box = Size(max(a.x, b.x) - topLeft.x, max(a.y, b.y) - topLeft.y)
    drawRect(Ink.Accent.copy(alpha = 0.12f), topLeft, box)
    corners(topLeft, box, Ink.Accent, 16.dp.toPx(), 2.5.dp.toPx())
}

fun DrawScope.drawMeasure(points: List<Offset>, label: String?, measurer: TextMeasurer) {
    if (points.size == 2) drawLine(Ink.Warn, points[0], points[1], 2.dp.toPx())
    for (p in points) {
        drawCircle(Ink.Bg, 7.dp.toPx(), p)
        drawCircle(Ink.Warn, 7.dp.toPx(), p, style = Stroke(2.dp.toPx()))
    }
    if (points.size == 2 && label != null) tag(measurer, label, (points[0] + points[1]) / 2f + Offset(10.dp.toPx(), 0f), Ink.Warn)
}
