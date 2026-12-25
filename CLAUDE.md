# cameraIA

- Si piden "analiza <id>" o "analiza ultima", sigue `pc/analysis/GUIA.md`: el resultado se escribe en
  `captures/<id>/result.json` y el panel lo dibuja solo.
- El contrato entre la app, el servidor y el análisis está en `docs/ARQUITECTURA.md`.
- El repositorio es público: `captures/` y `pc/.certs/` nunca se suben ni se muestran.
- El APK se compila en GitHub Actions. En esta PC no hay Android SDK ni Rust.
- Pruebas de la PC: `npm test` dentro de `pc/`. Programa de Windows: `npm run app` crea `cameraIA.exe`.
