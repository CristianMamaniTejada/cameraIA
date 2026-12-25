# cameraIA

App nativa de Android (APK) que transmite y graba con el celular, más un panel en la PC.
Después de grabar, el paquete se analiza y el resultado se dibuja sobre el video.

- `android/`: app en Kotlin (CameraX, MediaPipe, ARCore).
- `rust/core/`: cálculo pesado, compilado a `libcameraia_core.so`.
- `pc/`: servidor local en Node.js, panel y herramientas de análisis.
- `docs/ARQUITECTURA.md`: contrato común entre las partes.

El APK se compila con GitHub Actions (`.github/workflows/apk.yml`).
