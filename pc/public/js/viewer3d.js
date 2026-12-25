// Visor de la nube, el recorrido y los objetos estimados. Metros, eje Y hacia arriba. Dibuja solo cuando algo cambia.
import * as THREE from '/vendor/three.module.js';
import { lastBefore } from './result.js';

const COLOR = { medido: 0x5eead4, estimado: 0x38bdf8, no_concluyente: 0xfbbf24 };

/** Órbita mínima: arrastrar gira, botón derecho o Mayús desplaza, rueda o pellizco acerca, flechas y +/- con teclado. */
class Orbit {
  constructor(camera, dom, changed) {
    Object.assign(this, { camera, changed, target: new THREE.Vector3(), radius: 4, yaw: 0.7, pitch: 0.5 });
    const pointers = new Map();
    let pinch = 0;
    dom.addEventListener('pointerdown', (e) => {
      pointers.set(e.pointerId, [e.clientX, e.clientY]);
      dom.setPointerCapture(e.pointerId);
      pinch = 0;
    });
    const release = (e) => { pointers.delete(e.pointerId); pinch = 0; };
    dom.addEventListener('pointerup', release);
    dom.addEventListener('pointercancel', release);
    dom.addEventListener('pointermove', (e) => {
      const last = pointers.get(e.pointerId);
      if (!last) return;
      const dx = e.clientX - last[0];
      const dy = e.clientY - last[1];
      pointers.set(e.pointerId, [e.clientX, e.clientY]);
      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        const gap = Math.hypot(a[0] - b[0], a[1] - b[1]);
        if (pinch) this.zoom(pinch / gap);
        pinch = gap;
      } else if (e.shiftKey || e.buttons === 2) this.pan(dx, dy, dom.clientHeight);
      else this.rotate(-dx * 0.006, dy * 0.006);
    });
    dom.addEventListener('contextmenu', (e) => e.preventDefault());
    dom.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.zoom(Math.exp(Math.sign(e.deltaY) * Math.min(Math.abs(e.deltaY), 100) * 0.0015));
    }, { passive: false });
    dom.addEventListener('keydown', (e) => {
      const act = {
        ArrowLeft: () => this.rotate(-0.1, 0), ArrowRight: () => this.rotate(0.1, 0),
        ArrowUp: () => this.rotate(0, 0.1), ArrowDown: () => this.rotate(0, -0.1),
        '+': () => this.zoom(0.85), '-': () => this.zoom(1.18),
      }[e.key];
      if (!act) return;
      e.preventDefault();
      act();
    });
    this.apply();
  }

  rotate(yaw, pitch) {
    this.yaw += yaw;
    this.pitch = Math.min(1.55, Math.max(-1.55, this.pitch + pitch));
    this.apply();
  }

  zoom(factor) {
    this.radius = Math.min(500, Math.max(0.05, this.radius * factor));
    this.apply();
  }

  pan(dx, dy, height) {
    const scale = (2 * this.radius * Math.tan((this.camera.fov * Math.PI) / 360)) / height;
    const right = new THREE.Vector3().setFromMatrixColumn(this.camera.matrix, 0);
    const up = new THREE.Vector3().setFromMatrixColumn(this.camera.matrix, 1);
    this.target.addScaledVector(right, -dx * scale).addScaledVector(up, dy * scale);
    this.apply();
  }

  frame(center, radius) {
    this.target.copy(center);
    this.radius = Math.max(0.5, radius * 2.4);
    this.apply();
  }

  apply() {
    const flat = Math.cos(this.pitch) * this.radius;
    this.camera.position.set(
      this.target.x + flat * Math.sin(this.yaw), this.target.y + Math.sin(this.pitch) * this.radius, this.target.z + flat * Math.cos(this.yaw),
    );
    this.camera.near = this.radius / 200;
    this.camera.far = this.radius * 60 + 50;
    this.camera.updateProjectionMatrix();
    this.camera.lookAt(this.target);
    this.camera.updateMatrixWorld();
    this.changed();
  }
}

export function createViewer(canvas, labels) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setClearColor(0x02060c);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(50, 1, 0.01, 500);
  let content = new THREE.Group();
  scene.add(content);
  let tags = []; // { node, at }
  let path = [];
  let phone = null;
  let queued = false;

  const draw = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      if (!w || !h) return;
      const size = renderer.getSize(new THREE.Vector2());
      if (size.x !== w || size.y !== h) {
        renderer.setSize(w, h, false);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
      }
      renderer.render(scene, camera);
      for (const { node, at } of tags) {
        const p = at.clone().project(camera);
        node.hidden = p.z > 1 || p.z < -1 || Math.abs(p.x) > 1 || Math.abs(p.y) > 1;
        node.style.transform = `translate(${((p.x + 1) / 2) * w}px, ${((1 - p.y) / 2) * h}px) translate(-50%, -120%)`;
      }
    });
  };
  const orbit = new Orbit(camera, canvas, draw);
  new ResizeObserver(draw).observe(canvas);

  function clear() {
    content.traverse((node) => {
      node.geometry?.dispose();
      node.material?.dispose();
    });
    scene.remove(content);
    content = new THREE.Group();
    scene.add(content);
    tags = [];
    labels.replaceChildren();
    path = [];
    phone = null;
  }

  function addCloud(cloud, bounds) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(cloud.position, 3));
    const low = new THREE.Color(0x2b5570);
    const high = new THREE.Color(0xe6f1f5);
    const colors = new Float32Array(cloud.position.length);
    const mixed = new THREE.Color();
    cloud.confidence.forEach((c, i) => mixed.lerpColors(low, high, c).toArray(colors, i * 3));
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    content.add(new THREE.Points(geometry, new THREE.PointsMaterial({ size: 2.5, sizeAttenuation: false, vertexColors: true })));
    // Percentiles: unos pocos puntos perdidos no deben alejar la cámara.
    const axes = [[], [], []];
    const step = Math.max(1, Math.floor(cloud.confidence.length / 5000));
    for (let i = 0; i < cloud.confidence.length; i += step) for (let k = 0; k < 3; k++) axes[k].push(cloud.position[i * 3 + k]);
    axes.forEach((a) => a.sort((x, y) => x - y));
    if (axes[0].length) for (const q of [0.03, 0.97]) bounds.expandByPoint(new THREE.Vector3(...axes.map((a) => a[Math.floor((a.length - 1) * q)])));
  }

  function addPath(rows, bounds) {
    // Donde ARCore perdió el seguimiento el recorrido se corta: no se une con una recta inventada.
    let run = [];
    const flush = () => {
      if (run.length > 1) content.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(run), new THREE.LineBasicMaterial({ color: COLOR.medido })));
      run = [];
    };
    for (const row of rows) {
      if (!row.tracking) {
        flush();
        continue;
      }
      const p = new THREE.Vector3(...row.p);
      run.push(p);
      bounds.expandByPoint(p);
    }
    flush();
    path = rows.filter((r) => r.tracking);
    if (path.length) {
      phone = new THREE.Mesh(new THREE.OctahedronGeometry(0.05), new THREE.MeshBasicMaterial({ color: 0xf87171 }));
      phone.position.fromArray(path[0].p);
      content.add(phone);
    }
  }

  function addObject(o, bounds) {
    const edges = new THREE.EdgesGeometry(new THREE.BoxGeometry(...o.size));
    const box = new THREE.LineSegments(edges, new THREE.LineBasicMaterial({ color: COLOR[o.origin] }));
    box.position.fromArray(o.p);
    box.quaternion.fromArray(o.q).normalize();
    content.add(box);
    box.updateMatrixWorld();
    bounds.expandByObject(box);
    const node = document.createElement('span');
    node.textContent = `${o.label || 'objeto'} · ${o.origin.replace('_', ' ')}`;
    labels.append(node);
    tags.push({ node, at: new THREE.Vector3(...o.p).add(new THREE.Vector3(0, o.size[1] / 2, 0)) });
  }

  return {
    /** Devuelve false si no hay nada que mostrar. `keepView` conserva la posición de la cámara. */
    set({ cloud, path: rows, objects }, keepView = false) {
      clear();
      const bounds = new THREE.Box3();
      if (cloud?.confidence.length) addCloud(cloud, bounds);
      if (rows?.length) addPath(rows, bounds);
      for (const o of objects ?? []) addObject(o, bounds);
      if (bounds.isEmpty()) {
        draw();
        return false;
      }
      const size = bounds.getSize(new THREE.Vector3());
      const center = bounds.getCenter(new THREE.Vector3());
      const span = Math.max(2, Math.ceil(Math.max(size.x, size.z) * 1.5));
      const grid = new THREE.GridHelper(span * 2, span * 2, 0x2b5570, 0x17324a); // cuadros de 1 m
      grid.position.set(Math.round(center.x), bounds.min.y, Math.round(center.z));
      content.add(grid);
      if (!keepView) orbit.frame(center, Math.max(size.length() / 2, 0.3));
      draw();
      return true;
    },
    setTime(tNs) {
      if (!phone) return;
      const row = path[Math.max(0, lastBefore(path, tNs, (r) => r.t_ns))];
      phone.position.fromArray(row.p);
      draw();
    },
    draw,
  };
}
