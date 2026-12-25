# cameraIA

App nativa de Android (APK) que transmite y graba con el celular, más un panel en la PC.
Después de grabar, el paquete se analiza y el resultado se dibuja sobre el video.

- `android/`: app en Kotlin (CameraX, MediaPipe, ARCore).
- `rust/core/`: cálculo pesado, compilado a `libcameraia_core.so`.
- `pc/`: servidor local en Node.js, panel y herramientas de análisis.
- `docs/ARQUITECTURA.md`: contrato común entre las partes.

El APK se compila con GitHub Actions (`.github/workflows/apk.yml`).

## Programa de PC (Windows)

Necesita Node.js y Edge o Chrome. Dentro de `pc/`: `npm install` y `npm run app`. Eso crea `cameraIA.exe` en la raíz.
Al abrirlo arranca el servidor y muestra el panel; al cerrarlo, el servidor se apaga.
El botón «Abrir Claude al costado» coloca la app de Claude a la derecha del panel.
