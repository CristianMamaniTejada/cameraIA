// Nombres en español de lo que reconoce EfficientDet-Lite0 (las categorías del conjunto COCO).
const NAMES = {
  person: 'persona', bicycle: 'bicicleta', car: 'auto', motorcycle: 'moto', airplane: 'avión', bus: 'autobús', train: 'tren',
  truck: 'camión', boat: 'barco', 'traffic light': 'semáforo', 'fire hydrant': 'hidrante', 'stop sign': 'señal de pare',
  'parking meter': 'parquímetro', bench: 'banco', bird: 'pájaro', cat: 'gato', dog: 'perro', horse: 'caballo', sheep: 'oveja',
  cow: 'vaca', elephant: 'elefante', bear: 'oso', zebra: 'cebra', giraffe: 'jirafa', backpack: 'mochila', umbrella: 'paraguas',
  handbag: 'bolso', tie: 'corbata', suitcase: 'maleta', frisbee: 'frisbi', skis: 'esquís', snowboard: 'tabla de nieve',
  'sports ball': 'pelota', kite: 'cometa', 'baseball bat': 'bate', 'baseball glove': 'guante de béisbol', skateboard: 'patineta',
  surfboard: 'tabla de surf', 'tennis racket': 'raqueta', bottle: 'botella', 'wine glass': 'copa', cup: 'vaso o taza',
  fork: 'tenedor', knife: 'cuchillo', spoon: 'cuchara', bowl: 'tazón', banana: 'plátano', apple: 'manzana', sandwich: 'sándwich',
  orange: 'naranja', broccoli: 'brócoli', carrot: 'zanahoria', 'hot dog': 'hot dog', pizza: 'pizza', donut: 'dona', cake: 'pastel',
  chair: 'silla', couch: 'sofá', 'potted plant': 'planta', bed: 'cama', 'dining table': 'mesa', toilet: 'inodoro', tv: 'pantalla',
  laptop: 'laptop', mouse: 'ratón', remote: 'control remoto', keyboard: 'teclado', 'cell phone': 'celular', microwave: 'microondas',
  oven: 'horno', toaster: 'tostadora', sink: 'lavabo', refrigerator: 'refrigerador', book: 'libro', clock: 'reloj', vase: 'florero',
  scissors: 'tijeras', 'teddy bear': 'peluche', 'hair drier': 'secador', toothbrush: 'cepillo de dientes',
};

export const objectName = (label) => NAMES[label] ?? label;

/** `[['silla', 2], ['mesa', 1]]`: cuántos hay de cada cosa, primero lo que más se repite. */
export function tally(objects) {
  const counts = new Map();
  for (const { label } of objects) counts.set(label, (counts.get(label) ?? 0) + 1);
  return [...counts].map(([label, n]) => [objectName(label), n]).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'es'));
}
