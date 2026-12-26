// Un modelo de MediaPipe en su propio hilo. Atiende un cuadro a la vez.
import { FaceLandmarker, FilesetResolver, HandLandmarker, ObjectDetector, PoseLandmarker } from '/vendor/mediapipe/vision_bundle.mjs';

/** Con el 0,5 de fábrica, el modelo ve un cuerpo donde solo hay manos sobre una mesa. */
const SURE_BODY = 0.7;

const MODELS = {
  hand: [HandLandmarker, 'hand_landmarker.task', { numHands: 2 }],
  pose: [PoseLandmarker, 'pose_landmarker_lite.task', { numPoses: 1, minPoseDetectionConfidence: SURE_BODY, minPosePresenceConfidence: SURE_BODY }],
  face: [FaceLandmarker, 'face_landmarker.task', { numFaces: 1, outputFaceBlendshapes: true }],
  object: [ObjectDetector, 'efficientdet_lite0.tflite', { scoreThreshold: 0.25, maxResults: 25 }],
};

const round = (v) => Math.round(v * 1e5) / 1e5; // cinco decimales: menos de una centésima de píxel
const xyz = (p) => [round(p.x), round(p.y), round(p.z)];

const READ = {
  hand: (r) => r.landmarks.map((points, i) => {
    const side = r.handedness[i]?.[0];
    return { side: side?.categoryName === 'Left' ? 'left' : 'right', score: round(side?.score ?? 0), pts: points.map(xyz) };
  }),
  pose: (r) => r.landmarks[0]?.map((p) => [...xyz(p), round(p.visibility)]) ?? null,
  face: (r) => {
    const points = r.faceLandmarks[0];
    if (!points) return null;
    const shapes = r.faceBlendshapes[0]?.categories ?? [];
    const blink = (name) => round(shapes.find((s) => s.categoryName === name)?.score ?? 0);
    return { pts: points.map(xyz), blink_l: blink('eyeBlinkLeft'), blink_r: blink('eyeBlinkRight') };
  },
  object: (r, { width, height }) => r.detections.filter((d) => d.boundingBox && d.categories[0]).map(({ boundingBox: b, categories: [c] }) => ({
    label: c.categoryName, score: round(c.score), x: round(b.originX / width), y: round(b.originY / height), w: round(b.width / width), h: round(b.height / height),
  })),
};

let model = '';
let task = null;
let last = 0;
let shift = 0;

/** MediaPipe exige tiempos crecientes en milisegundos; otro celular u otro arranque puede traerlos menores. */
function detect(image, ms) {
  if (ms + shift < last - 1000) shift = last + 33 - ms;
  last = Math.max(last + 1, ms + shift);
  const result = task.detectForVideo(image, last);
  const data = READ[model](result, image);
  result.close?.(); // solo el del cuerpo guarda memoria propia
  return data;
}

/** Sin tarjeta gráfica real, el navegador la imita con el procesador y sale más lento que pedir CPU. */
function hasRealGpu() {
  const gl = new OffscreenCanvas(1, 1).getContext('webgl2');
  const info = gl?.getExtension('WEBGL_debug_renderer_info');
  return !!gl && !/swiftshader|basic render|llvmpipe/i.test(gl.getParameter(info?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER));
}

async function init(name, delegate) {
  if (delegate === 'GPU' && !hasRealGpu()) throw new Error('Sin tarjeta gráfica disponible');
  model = name;
  const [Task, file, options] = MODELS[name];
  // El cargador, como módulo, solo se ofrece una vez: hay que ponerlo a mano donde MediaPipe lo busca.
  self.import = async (url) => { self.ModuleFactory = (await import(url)).default; };
  const files = await FilesetResolver.forVisionTasks('/vendor/mediapipe/wasm', true);
  task = await Task.createFromOptions(files, {
    ...options, baseOptions: { modelAssetPath: `/models/${file}`, delegate }, runningMode: 'VIDEO',
  });
  // El primer cuadro compila los programas de la tarjeta gráfica (de medio segundo a varios): se gasta uno vacío.
  const blank = new OffscreenCanvas(256, 256);
  blank.getContext('2d').fillRect(0, 0, 256, 256);
  detect(blank, 0);
}

self.onmessage = async ({ data }) => {
  try {
    if (data.type === 'init') {
      await init(data.model, data.delegate);
      self.postMessage({ type: 'ready' });
    } else {
      self.postMessage({ type: 'result', found: detect(data.bitmap, data.ms) });
    }
  } catch (e) {
    self.postMessage({ type: 'error', message: String(e?.message ?? e).slice(0, 300) });
  } finally {
    data.bitmap?.close();
  }
};
