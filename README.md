# cameraIA

El celular Android es la cámara: transmite, graba y mide sus sensores. La PC hace lo demás: esqueleto, gestos,
rastreo, conteo, bordes, medidas, color, movimiento, repeticiones, objetos con número y cruces, pizarra en el aire, nitidez y luz, lectura de texto, 3D y análisis de las grabaciones con Claude.

- `android/`: app en Kotlin (CameraX, H.264 por hardware, ARCore).
- `pc/`: servidor local en Node.js, panel con la visión (MediaPipe) y herramientas de análisis.
- `rust/core/`: bordes, conteo y rastreo, compilados a WebAssembly para el panel.
- `docs/ARQUITECTURA.md`: contrato común entre las partes.

GitHub Actions (`.github/workflows/apk.yml`) compila el APK y el WebAssembly.

Los modelos de MediaPipe no están en el repositorio. Descarga en `pc/models/` `hand_landmarker.task`,
`pose_landmarker_lite.task` y `face_landmarker.task` desde
<https://ai.google.dev/edge/mediapipe/solutions/vision/hand_landmarker#models> y las páginas de pose y rostro.
Para la herramienta Objetos, baja también
[`efficientdet_lite0.tflite`](https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite0/int8/latest/efficientdet_lite0.tflite)
(4,6 MB) de [MediaPipe](https://github.com/google-ai-edge/mediapipe). Si falta, lo demás funciona igual.

## Programa de PC (Windows)

Necesita Node.js y Edge o Chrome. Dentro de `pc/`: `npm install` y `npm run app`. Eso crea `cameraIA.exe` en la raíz.
Al abrirlo arranca el servidor y muestra el panel; al cerrarlo, el servidor se apaga.
El botón «Abrir Claude al costado» coloca la app de Claude a la derecha del panel.
