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

## Enlace celular a PC
- Panel: `http://127.0.0.1:8080`, solo accesible desde la propia PC.
- Celular: `https://<ip-lan>:8443` con certificado autofirmado.
- QR (texto): `cameraia://pair?host=<ip>&port=8443&token=<token>&fp=<sha256 del certificado DER en hex minúscula>`
- El celular valida el certificado comparando `fp`, y no acepta ningún otro. Cada petición lleva `Authorization: Bearer <token>`.
- `wss://host:8443/live`: mensajes binarios del celular = 8 bytes big-endian `t_ns` + JPEG (vista previa, máximo 960 px, unos 15 FPS).
  Mensajes de texto = JSON con campo `type`: `hello`, `track`, `status` (celular a PC); `command` (PC a celular, `action`: `record_start`, `record_stop`, `snapshot`).
- `PUT /captures/<id>/<archivo>`: sube un archivo del paquete, en flujo, sin cargarlo entero en memoria.
- `POST /captures/<id>/complete`: marca el paquete como completo.
- El panel recibe la vista en vivo por `ws://127.0.0.1:8080/panel` con el mismo formato.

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
| `android/**/ui`, `android/**/camera`, `MainActivity.kt`, `pc/public` | Agente 1: diseño y lógica |
| `pc/server`, `pc/analysis`, `pc/package.json`, `android/**/vision`, `android/**/link` | Agente 2: matemática, análisis y verificación |
| `rust/`, `android/**/motion` | Agente 3: física avanzada y ubicación |
| `android/**/contract`, Gradle, manifiesto, CI, `docs/ARQUITECTURA.md` | Integrador |

Paleta: fondo `#050B14`, panel `#0A1826`, línea `#17324A`, acento `#5EEAD4`, secundario `#38BDF8`, aviso `#FBBF24`,
error `#F87171`, texto `#E6F1F5`, texto suave `#8AA4B5`. Números en monoespaciada.
