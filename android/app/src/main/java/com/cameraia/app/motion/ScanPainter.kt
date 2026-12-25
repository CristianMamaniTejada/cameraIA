package com.cameraia.app.motion

import android.opengl.GLES11Ext
import android.opengl.GLES20
import android.opengl.Matrix
import com.google.ar.core.Camera
import com.google.ar.core.Coordinates2d
import com.google.ar.core.Frame
import java.nio.Buffer
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.FloatBuffer

/** Dibuja la imagen de la cámara y la nube de puntos con OpenGL ES 2. Todo ocurre en el hilo de GL. */
internal class ScanPainter {
    /** Textura externa donde ARCore deja la imagen de la cámara. */
    var cameraTexture = 0
        private set

    private var cameraProgram = 0
    private var pointProgram = 0
    private var pointBuffer = 0

    private val corners = floatArrayOf(-1f, -1f, 1f, -1f, -1f, 1f, 1f, 1f)
    private val cornerBuffer = floats(8).also { it.put(corners); rewind(it) }
    private val textureCoords = FloatArray(8)
    private val textureBuffer = floats(8)
    private var hasTextureCoords = false

    private val chunk = FloatArray(CHUNK * 3)
    private val chunkBuffer = floats(CHUNK * 3)
    private var uploaded = 0
    private var uploadedGeneration = -1
    private val view = FloatArray(16)
    private val projection = FloatArray(16)
    private val combined = FloatArray(16)

    /** Se llama con un contexto nuevo: los identificadores anteriores ya no valen. */
    fun create(maxPoints: Int) {
        val ids = IntArray(1)
        GLES20.glGenTextures(1, ids, 0)
        cameraTexture = ids[0]
        GLES20.glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, cameraTexture)
        for (axis in intArrayOf(GLES20.GL_TEXTURE_WRAP_S, GLES20.GL_TEXTURE_WRAP_T)) {
            GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, axis, GLES20.GL_CLAMP_TO_EDGE)
        }
        for (filter in intArrayOf(GLES20.GL_TEXTURE_MIN_FILTER, GLES20.GL_TEXTURE_MAG_FILTER)) {
            GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, filter, GLES20.GL_LINEAR)
        }

        GLES20.glGenBuffers(1, ids, 0)
        pointBuffer = ids[0]
        GLES20.glBindBuffer(GLES20.GL_ARRAY_BUFFER, pointBuffer)
        GLES20.glBufferData(GLES20.GL_ARRAY_BUFFER, maxPoints * POINT_BYTES, null, GLES20.GL_DYNAMIC_DRAW)
        GLES20.glBindBuffer(GLES20.GL_ARRAY_BUFFER, 0)
        uploaded = 0
        uploadedGeneration = -1
        hasTextureCoords = false

        cameraProgram = program(CAMERA_VERTEX, CAMERA_FRAGMENT)
        pointProgram = program(POINT_VERTEX, POINT_FRAGMENT)
    }

    fun resize(w: Int, h: Int) = GLES20.glViewport(0, 0, w, h)

    fun clear() {
        GLES20.glClearColor(0.02f, 0.043f, 0.078f, 1f)
        GLES20.glClear(GLES20.GL_COLOR_BUFFER_BIT or GLES20.GL_DEPTH_BUFFER_BIT)
    }

    fun drawCamera(frame: Frame) {
        if (frame.hasDisplayGeometryChanged() || !hasTextureCoords) {
            frame.transformCoordinates2d(
                Coordinates2d.OPENGL_NORMALIZED_DEVICE_COORDINATES, corners,
                Coordinates2d.TEXTURE_NORMALIZED, textureCoords,
            )
            rewind(textureBuffer)
            textureBuffer.put(textureCoords)
            rewind(textureBuffer)
            hasTextureCoords = true
        }
        // Hasta el primer cuadro la textura puede traer restos de otra sesión.
        if (frame.timestamp == 0L) return
        GLES20.glDisable(GLES20.GL_DEPTH_TEST)
        GLES20.glDisable(GLES20.GL_BLEND)
        GLES20.glUseProgram(cameraProgram)
        GLES20.glActiveTexture(GLES20.GL_TEXTURE0)
        GLES20.glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, cameraTexture)
        GLES20.glUniform1i(GLES20.glGetUniformLocation(cameraProgram, "u_image"), 0)
        val position = GLES20.glGetAttribLocation(cameraProgram, "a_position")
        val coord = GLES20.glGetAttribLocation(cameraProgram, "a_coord")
        GLES20.glVertexAttribPointer(position, 2, GLES20.GL_FLOAT, false, 0, cornerBuffer)
        GLES20.glVertexAttribPointer(coord, 2, GLES20.GL_FLOAT, false, 0, textureBuffer)
        GLES20.glEnableVertexAttribArray(position)
        GLES20.glEnableVertexAttribArray(coord)
        GLES20.glDrawArrays(GLES20.GL_TRIANGLE_STRIP, 0, 4)
        GLES20.glDisableVertexAttribArray(position)
        GLES20.glDisableVertexAttribArray(coord)
    }

    fun drawPoints(cloud: VoxelCloud, camera: Camera) {
        upload(cloud)
        if (uploaded == 0) return
        camera.getViewMatrix(view, 0)
        camera.getProjectionMatrix(projection, 0, 0.1f, 50f)
        Matrix.multiplyMM(combined, 0, projection, 0, view, 0)
        GLES20.glEnable(GLES20.GL_DEPTH_TEST)
        GLES20.glEnable(GLES20.GL_BLEND)
        GLES20.glBlendFunc(GLES20.GL_SRC_ALPHA, GLES20.GL_ONE_MINUS_SRC_ALPHA)
        GLES20.glUseProgram(pointProgram)
        GLES20.glUniformMatrix4fv(GLES20.glGetUniformLocation(pointProgram, "u_matrix"), 1, false, combined, 0)
        val position = GLES20.glGetAttribLocation(pointProgram, "a_position")
        GLES20.glBindBuffer(GLES20.GL_ARRAY_BUFFER, pointBuffer)
        GLES20.glVertexAttribPointer(position, 3, GLES20.GL_FLOAT, false, POINT_BYTES, 0)
        GLES20.glEnableVertexAttribArray(position)
        GLES20.glDrawArrays(GLES20.GL_POINTS, 0, uploaded)
        GLES20.glDisableVertexAttribArray(position)
        GLES20.glBindBuffer(GLES20.GL_ARRAY_BUFFER, 0)
        GLES20.glDisable(GLES20.GL_BLEND)
        GLES20.glDisable(GLES20.GL_DEPTH_TEST)
    }

    /** Sube solo los puntos nuevos, y por tandas para no frenar un cuadro. */
    private fun upload(cloud: VoxelCloud) {
        if (cloud.generation != uploadedGeneration) {
            uploadedGeneration = cloud.generation
            uploaded = 0
        }
        if (uploaded >= cloud.size) return
        GLES20.glBindBuffer(GLES20.GL_ARRAY_BUFFER, pointBuffer)
        var batches = 0
        while (uploaded < cloud.size && batches++ < MAX_BATCHES) {
            val to = minOf(uploaded + CHUNK, cloud.size)
            val count = (to - uploaded) * 3
            cloud.copyPositions(uploaded, to, chunk)
            rewind(chunkBuffer)
            chunkBuffer.put(chunk, 0, count)
            rewind(chunkBuffer)
            GLES20.glBufferSubData(GLES20.GL_ARRAY_BUFFER, uploaded * POINT_BYTES, count * 4, chunkBuffer)
            uploaded = to
        }
        GLES20.glBindBuffer(GLES20.GL_ARRAY_BUFFER, 0)
    }

    private fun program(vertex: String, fragment: String): Int {
        val id = GLES20.glCreateProgram()
        GLES20.glAttachShader(id, shader(GLES20.GL_VERTEX_SHADER, vertex))
        GLES20.glAttachShader(id, shader(GLES20.GL_FRAGMENT_SHADER, fragment))
        GLES20.glLinkProgram(id)
        val status = IntArray(1)
        GLES20.glGetProgramiv(id, GLES20.GL_LINK_STATUS, status, 0)
        check(status[0] != 0) { "No se enlazó el programa de OpenGL: ${GLES20.glGetProgramInfoLog(id)}" }
        return id
    }

    private fun shader(type: Int, source: String): Int {
        val id = GLES20.glCreateShader(type)
        GLES20.glShaderSource(id, source)
        GLES20.glCompileShader(id)
        val status = IntArray(1)
        GLES20.glGetShaderiv(id, GLES20.GL_COMPILE_STATUS, status, 0)
        check(status[0] != 0) { "No compiló un sombreador: ${GLES20.glGetShaderInfoLog(id)}" }
        return id
    }

    private fun floats(count: Int): FloatBuffer =
        ByteBuffer.allocateDirect(count * 4).order(ByteOrder.nativeOrder()).asFloatBuffer()

    /** Por el tipo base: el retorno covariante de `clear()` no existe en los Android antiguos. */
    private fun rewind(buffer: Buffer) {
        buffer.clear()
    }

    private companion object {
        const val POINT_BYTES = 12
        const val CHUNK = 8192
        const val MAX_BATCHES = 6

        const val CAMERA_VERTEX = """
            attribute vec2 a_position;
            attribute vec2 a_coord;
            varying vec2 v_coord;
            void main() {
                gl_Position = vec4(a_position, 0.0, 1.0);
                v_coord = a_coord;
            }
        """

        // La directiva #extension debe ir antes que cualquier otra sentencia.
        const val CAMERA_FRAGMENT = """#extension GL_OES_EGL_image_external : require
            precision mediump float;
            uniform samplerExternalOES u_image;
            varying vec2 v_coord;
            void main() {
                gl_FragColor = texture2D(u_image, v_coord);
            }
        """

        const val POINT_VERTEX = """
            uniform mat4 u_matrix;
            attribute vec4 a_position;
            varying float v_near;
            void main() {
                gl_Position = u_matrix * vec4(a_position.xyz, 1.0);
                float depth = max(gl_Position.w, 0.1);
                gl_PointSize = clamp(12.0 / depth, 3.0, 14.0);
                v_near = clamp(1.0 - depth / 8.0, 0.0, 1.0);
            }
        """

        // Del secundario (lejos) al acento (cerca).
        const val POINT_FRAGMENT = """
            precision mediump float;
            varying float v_near;
            void main() {
                vec2 c = gl_PointCoord - vec2(0.5);
                if (dot(c, c) > 0.25) discard;
                vec3 color = mix(vec3(0.22, 0.741, 0.973), vec3(0.369, 0.918, 0.831), v_near);
                gl_FragColor = vec4(color, 0.45 + 0.4 * v_near);
            }
        """
    }
}
