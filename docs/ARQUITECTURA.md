# Arquitectura y contrato de cameraIA

## Reglas del producto
- Todo dato lleva su origen: `medido` (sensor o píxel), `estimado` (modelo o cálculo con supuestos) o `no_concluyente`.
  Nunca se muestran datos simulados como reales.
- "Detectar mentira" significa comprobar si una afirmación o resultado se sostiene con la evidencia grabada.
  No hay veredicto sobre si una persona miente: solo señales observables (parpadeos, pausas, movimiento).
- No se deducen claves o PIN, no se identifica ni ubica a terceros. La ubicación es la del propio teléfono,
  con permiso, apagada por defecto e indicada en pantalla mientras se graba.
- Las grabaciones viven en `captures/` en la PC y nunca se suben a git. El repositorio es público.
- Textos de interfaz en español.

## Tiempo
Todas las marcas `t_ns` usan `SystemClock.elapsedRealtimeNanos()`. Si el sensor de la cámara usa otra base
(`SENSOR_INFO_TIMESTAMP_SOURCE_UNKNOWN`), se convierte antes de publicar. Tiempo de video = `t_ns - meta.video_start_ns`.

## Coordenadas
Imagen: normalizadas 0..1, origen arriba a la izquierda, con la imagen ya girada a su posición vertical y sin espejo.
Mundo: metros, eje Y hacia arriba, mano derecha (convención de ARCore). Cuaterniones en orden x, y, z, w.

## Reparto entre celular y PC
El celular es solo la cámara: captura, comprime, graba, mide sus sensores y envía. No ejecuta modelos ni dibuja análisis.
La PC hace todo lo demás: esqueleto, gestos, rastreo, conteo, bordes, medidas, color, movimiento, repeticiones, objetos, pizarra, inspector con lectura de texto, 3D, métricas y Claude.
Excepción: el escaneo 3D usa ARCore, que solo existe en el celular. Se ordena desde la PC y el celular solo muestra su vista.

## Enlace celular a PC
- Panel: `http://127.0.0.1:8080`, solo accesible desde la propia PC.
- Celular: `https://<ip-lan>:8443` con certificado autofirmado.
- QR (texto): `cameraia://pair?host=<ip>&port=8443&token=<token>&fp=<sha256 del certificado DER en hex minúscula>`
- El celular valida el certificado comparando `fp`, y no acepta ningún otro. Cada petición lleva `Authorization: Bearer <token>`.
- `PUT /captures/<id>/<archivo>`: sube un archivo del paquete, en flujo, sin cargarlo entero en memoria.
- `POST /captures/<id>/complete`: marca el paquete como completo.

### Mensajes de `wss://host:8443/live`
Binarios del celular (enteros big-endian). El servidor los reenvía sin cambios al panel (`ws://127.0.0.1:8080/panel`):

| Byte 0 | Formato |
|---|---|
| `1` | H.264: `u8 kind=1`, `u8 flags` (bit 0 = cuadro clave), `u8 giro` (cuartos de vuelta en sentido horario que faltan para verla vertical, 0..3), `u8 0`, `i64 t_ns`, `u32 us` (microsegundos entre la captura y el envío en el celular), y desde el byte 16 el cuadro en Annex B. Todo cuadro clave lleva SPS y PPS delante. Sin cuadros B. |
| `0` | Respaldo si el equipo no puede comprimir en H.264: `i64 t_ns` (su primer byte siempre es 0) + JPEG ya vertical. |

La imagen nunca va en espejo. Por defecto 1280x720 a 30 FPS.

Texto JSON del celular a la PC (`type`):
- `hello`: `{schema:2,device,android,app}`
- `status`: `{mode:"camera"|"scan",recording,capture:id|null,lens:"back"|"front",can_switch,has_torch,torch,zoom,min_zoom,max_zoom,codec:"h264"|"jpeg",width,height,fps,error:texto|null,scan:{ready,tracking,points,path_m,message}|null}`.
  Se manda completo al conectar y con cada cambio, como máximo 5 veces por segundo.
- `pong`: `{t,phone_ns}`: respuesta inmediata a `ping`; `t` vuelve igual y `phone_ns` es `elapsedRealtimeNanos()`.

Texto JSON de la PC al celular:
- `command`: `{action,value?}`. Sin valor: `record_start`, `record_stop`, `snapshot`, `lens` (cambia de cámara), `scan_start`, `scan_stop`.
  Con valor: `torch` (booleano), `zoom` (número, el celular lo ajusta a sus límites), `question` (texto, hasta 2000).
- `ping`: `{t}` cada 2 s.
- `ack`: `{t_ns}` por cada binario recibido. Si hay demasiados cuadros sin confirmar, el celular se salta cuadros **antes** de
  comprimirlos: así el video no se rompe y el retraso no se acumula. Si nunca llegó un `ack`, no limita.
- `keyframe`: pide un cuadro clave (panel recién abierto, o decodificador reiniciado).

Del servidor al panel, además de lo reenviado: `connection {connected,device,app}`, `clock {offset_ms,rtt_ms}`
(`hora de la PC en ms desde 1970 = t_ns / 1e6 + offset_ms`), `captures_changed`, `result_changed {id}`.
Del panel al servidor por el mismo socket: solo `{"type":"keyframe"}`.
API del panel: `POST /api/command {action,value?}`, `PUT /api/captures/<id>/track` (guarda `track.jsonl`, que ahora hace la PC),
`POST /api/ocr` (cuerpo `image/png`; responde `{text}`).

El celular sube solo cada grabación al terminar si la PC está conectada, y conserva su copia.

## Módulo de visión de la PC (`pc/public/js/vision/index.js`)
`live.js` recibe, decodifica y pinta el video; el módulo de visión detecta y dibuja encima. `pacer.js` retiene cada cuadro unos milisegundos para mostrarlos con la misma separación con que se capturaron; la visión los recibe antes, apenas se decodifican. `enhance.js` aplica nitidez y luz solo a lo que se ve: ni la visión ni la grabación cambian. Las partes adaptadas de proyectos abiertos (FidelityFX CAS, ByteTrack, perfect-freehand y fingerpose, todos MIT) llevan su aviso en la cabecera del archivo.
El esqueleto se suaviza solo al dibujarlo (`vision/motion.js`): gestos, medidas y `track.jsonl` usan la detección original.
```js
const vision = createVision({ mount, snapshot });   // mount: elemento vacío para sus controles; snapshot(): promesa con el cuadro mostrado, entero y vertical, o null
vision.wants(tNs)          // true si está libre y le sirve este cuadro
vision.push(bitmap, tNs)   // ImageBitmap ya vertical y sin espejo; pasa a ser suyo y él lo cierra
vision.draw(ctx, box, tNs) // dibuja sobre el cuadro tNs; box = {x,y,w,h} de la imagen en píxeles CSS
vision.pointer(kind, x, y) // "down" | "move" | "up" | "cancel", coordenadas 0..1 de la imagen
vision.onRepaint = () => {} // lo llama cuando tiene algo nuevo que dibujar
vision.onGesture = (g) => {} // "none" | "pinch" | "open_hand" | "fist"; con pellizco, {gesture,dy}
vision.recording(id | null) // empieza o termina de guardar el esqueleto de esa grabación
vision.takeTrack(id)       // texto JSONL de esa grabación, o null; lo borra de memoria
vision.reset()             // celular desconectado
vision.stats()             // {ms, fps, delegate} reales de la detección, o null
```
## Paquete `captures/<id>/`
`<id>` cumple `^cap_[0-9]{8}_[0-9]{6}$`. Archivos permitidos:

| Archivo | Contenido |
|---|---|
| `video.mp4` | Video original con audio (ausente en modo escaneo) |
| `meta.json` | `{schema:1,id,mode:"video"|"scan",created_utc,video_start_ns,duration_ms,width,height,fps,device,lens,question,location_enabled}` |
| `track.jsonl` | Por cuadro: `{t_ns,hands:[{side,score,pts:[[x,y,z]x21]}],pose:[[x,y,z,vis]x33]|null,face:{pts:[[x,y,z]x478],blink_l,blink_r}|null}` |
| `sensors.jsonl` | `{t_ns,type:"accel"|"gyro"|"rot"|"mag"|"baro",v:[...]}` |
| `location.jsonl` | `{t_ns,lat,lon,alt,acc_m,speed}` (solo si el usuario la activó) |
| `path.jsonl` | `{t_ns,p:[x,y,z],q:[x,y,z,w],state:"tracking"|"paused"}` |
| `cloud.ply` | Nube de puntos ASCII: `x y z confidence` |
| `kf_<n>.jpg`, `keyframes.jsonl` | Fotogramas del escaneo; `{n,t_ns,p,q,fx,fy,cx,cy,w,h}` |
| `metrics.json` | Lo escribe `pc/analysis` |
| `result.json` | Lo escribe el analista (Claude) y lo dibuja el panel |

### `result.json`
```json
{"schema":1,"summary":"texto","claims":[
  {"id":"c1","text":"texto","origin":"medido|estimado|no_concluyente","confidence":0.0,"evidence":[{"t_ms":0,"file":"video.mp4","note":"texto"}]}],
 "overlays":[
  {"type":"box","t0_ms":0,"t1_ms":0,"x":0,"y":0,"w":0,"h":0,"label":"texto","confidence":0.0},
  {"type":"path","t0_ms":0,"t1_ms":0,"pts":[[0,0,0]],"label":"pts = [t_ms,x,y]"},
  {"type":"text","t0_ms":0,"t1_ms":0,"x":0,"y":0,"label":"texto"}],
 "series":[{"name":"texto","unit":"m/s","origin":"estimado","pts":[[0,0]]}],
 "objects3d":[{"label":"mesa","kind":"box","p":[0,0,0],"size":[1,1,1],"q":[0,0,0,1],"origin":"estimado"}]}
```

## Reparto de archivos
| Parte | Dueño |
|---|---|
| `android/` (salvo CI) | Agente 1: celular |
| `pc/server` (salvo `ocr.js`), `pc/package.json`, `pc/analysis`, `pc/public` (salvo lo del agente 3) | Agente 2: servidor, video y panel |
| `rust/`, `pc/public/js/vision/`, `pc/public/css/vision.css`, `pc/public/wasm/`, `pc/server/ocr.js`, `pc/models/` | Agente 3: visión y cálculo |
| CI, `docs/ARQUITECTURA.md`, `README.md`, `.gitignore`, `CLAUDE.md` | Integrador |
Paleta: fondo `#050B14`, panel `#0A1826`, línea `#17324A`, acento `#5EEAD4`, secundario `#38BDF8`, aviso `#FBBF24`,
error `#F87171`, texto `#E6F1F5`, texto suave `#8AA4B5`. Números en monoespaciada.
