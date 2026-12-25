package com.cameraia.app.link

/** Espera antes de reintentar: crece hasta un máximo para no gastar batería con la PC apagada. */
object Backoff {
    private val SECONDS = longArrayOf(1, 2, 4, 8, 15, 30)

    fun delayMs(failures: Int): Long = SECONDS[(failures - 1).coerceIn(0, SECONDS.size - 1)] * 1000
}

/** Archivos del paquete que sube el celular. metrics.json y result.json solo los escribe la PC. */
object PackageFiles {
    private val ID = Regex("cap_[0-9]{8}_[0-9]{6}")
    private val KEYFRAME = Regex("kf_[0-9]{1,6}\\.jpg")
    private val NAMES = setOf(
        "video.mp4", "meta.json", "track.jsonl", "sensors.jsonl", "location.jsonl",
        "path.jsonl", "cloud.ply", "keyframes.jsonl",
    )

    fun isId(name: String) = ID.matches(name)
    fun isAllowed(name: String) = name in NAMES || KEYFRAME.matches(name)
}

enum class UploadStep { OK, ALREADY_COMPLETE, RETRY, FAIL }

/** Qué hacer con cada respuesta de la PC al subir. */
fun uploadStep(status: Int, code: String?): UploadStep = when {
    status in 200..299 -> UploadStep.OK
    status == 409 && code == "already_complete" -> UploadStep.ALREADY_COMPLETE
    status == 400 && code == "interrupted" -> UploadStep.RETRY
    status == 408 || status == 429 -> UploadStep.RETRY
    status == 507 -> UploadStep.FAIL
    status >= 500 -> UploadStep.RETRY
    else -> UploadStep.FAIL
}
