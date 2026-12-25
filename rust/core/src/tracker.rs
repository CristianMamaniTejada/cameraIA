//! Seguimiento de una caja por correlación cruzada normalizada (NCC) con búsqueda local y ajuste de escala.
//!
//! La plantilla se guarda a 32 px de lado como máximo, así que el coste no depende del tamaño del objeto. La confianza
//! es la propia correlación (1 = idéntico), rebajada si hay otra zona casi igual de parecida. Bajo `LOST_SCORE` el
//! objeto se declara perdido; mientras lo esté se busca en una zona amplia y solo se recupera con un parecido alto.

use crate::image::{half, to_gray, CoreError, Gray};

/// Lado mayor de la plantilla.
const TEMPLATE_SIDE: f32 = 32.0;
const TEMPLATE_MIN: f32 = 8.0;
/// La plantilla incluye algo de contorno: sin él, un objeto liso no tendría nada que correlacionar.
const CONTEXT: f32 = 1.3;
/// Radio de búsqueda en píxeles de plantilla.
const SEARCH: usize = 26;
const SEARCH_LOST: usize = 96;
const REFINE: usize = 3;
const LOST_SCORE: f32 = 0.55;
const FOUND_SCORE: f32 = 0.72;
/// Penalización de la posición más lejana a la prevista.
const MOTION_PRIOR: f32 = 0.12;
const SCALE_STEP: f32 = 1.05;
const SCALE_GAIN: f32 = 0.008;
/// Mezcla por cuadro de la plantilla: aspecto actual y ancla con el aspecto inicial.
const LEARN: f32 = 0.08;
const ANCHOR: f32 = 0.02;
/// Desviación típica mínima (niveles de gris) para que una zona tenga textura.
const MIN_STD: f32 = 1.5;
const MAX_LEVELS: usize = 6;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Track {
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
    pub confidence: f32,
}

pub struct Tracker {
    frame_w: usize,
    frame_h: usize,
    /// Centro y tamaño en píxeles del cuadro original; el centro del píxel (0, 0) es (0, 0).
    cx: f32,
    cy: f32,
    box_w: f32,
    box_h: f32,
    vx: f32,
    vy: f32,
    /// Píxeles del cuadro por píxel de plantilla, sin contar `scale`.
    unit: f32,
    scale: f32,
    tw: usize,
    th: usize,
    initial: Vec<f32>,
    current: Vec<f32>,
    lost: bool,
}

impl Tracker {
    /// `region` es `[x, y, w, h]` normalizada. Falla si queda fuera de la imagen o si no hay textura que seguir.
    pub fn new(rgba: &[u8], w: usize, h: usize, region: [f32; 4]) -> Result<Self, CoreError> {
        let pyramid = build_pyramid(to_gray(rgba, w, h)?);
        if region.iter().any(|v| !v.is_finite()) {
            return Err(CoreError::BadArgs);
        }
        let (fw, fh) = (w as f32, h as f32);
        let x0 = region[0].clamp(0.0, 1.0) * fw;
        let y0 = region[1].clamp(0.0, 1.0) * fh;
        let x1 = (region[0] + region[2]).clamp(0.0, 1.0) * fw;
        let y1 = (region[1] + region[3]).clamp(0.0, 1.0) * fh;
        let (box_w, box_h) = (x1 - x0, y1 - y0);
        if box_w < 4.0 || box_h < 4.0 {
            return Err(CoreError::BadArgs);
        }
        let (ww, wh) = (box_w * CONTEXT, box_h * CONTEXT);
        let unit = ww.max(wh) / ww.max(wh).clamp(12.0, TEMPLATE_SIDE);
        let tw = (ww / unit).round().max(TEMPLATE_MIN) as usize;
        let th = (wh / unit).round().max(TEMPLATE_MIN) as usize;
        let (cx, cy) = ((x0 + x1) / 2.0 - 0.5, (y0 + y1) / 2.0 - 0.5);
        let initial: Vec<f32> = sample(&pyramid, cx, cy, unit, tw, th).into_iter().map(f32::from).collect();
        if Template::new(&initial).is_none() {
            return Err(CoreError::BadArgs);
        }
        Ok(Tracker {
            frame_w: w,
            frame_h: h,
            cx,
            cy,
            box_w,
            box_h,
            vx: 0.0,
            vy: 0.0,
            unit,
            scale: 1.0,
            tw,
            th,
            current: initial.clone(),
            initial,
            lost: false,
        })
    }

    /// `Ok(None)` significa objeto perdido. Un cuadro de otro tamaño es un error: hay que iniciar de nuevo.
    pub fn update(&mut self, rgba: &[u8], w: usize, h: usize) -> Result<Option<Track>, CoreError> {
        if (w, h) != (self.frame_w, self.frame_h) {
            return Err(CoreError::BadSize);
        }
        let pyramid = build_pyramid(to_gray(rgba, w, h)?);
        let Some(template) = Template::new(&self.current) else {
            return Ok(None);
        };

        let unit = self.unit * self.scale;
        let (px, py) = (self.cx + self.vx, self.cy + self.vy);
        let (radius, stride, prior) = if self.lost { (SEARCH_LOST, 2, 0.0) } else { (SEARCH, 1, MOTION_PRIOR) };
        let coarse = self.search(&pyramid, &template, px, py, unit, radius, stride, prior);
        let (nx, ny) = (px + coarse.dx * unit, py + coarse.dy * unit);

        let mut best = self.search(&pyramid, &template, nx, ny, unit, REFINE, 1, 0.0);
        let mut best_unit = unit;
        for factor in [1.0 / SCALE_STEP, SCALE_STEP] {
            let scaled = self.scale * factor;
            if !(0.2..=5.0).contains(&scaled) {
                continue;
            }
            let found = self.search(&pyramid, &template, nx, ny, unit * factor, REFINE, 1, 0.0);
            let needed = if best_unit == unit { SCALE_GAIN } else { 0.0 };
            if found.score > best.score + needed {
                best = found;
                best_unit = unit * factor;
            }
        }

        let (cx, cy) = (nx + best.dx * best_unit, ny + best.dy * best_unit);
        let inside = cx >= 0.0 && cy >= 0.0 && cx < w as f32 && cy < h as f32;
        let needed = if self.lost { FOUND_SCORE } else { LOST_SCORE };
        if !inside || best.score < needed {
            self.lost = true;
            self.vx = 0.0;
            self.vy = 0.0;
            return Ok(None);
        }

        if self.lost {
            self.lost = false;
        } else {
            self.vx = 0.5 * (self.vx + cx - self.cx);
            self.vy = 0.5 * (self.vy + cy - self.cy);
        }
        self.cx = cx;
        self.cy = cy;
        self.scale = best_unit / self.unit;
        self.learn(&pyramid, best_unit);

        let (bw, bh) = (self.box_w * self.scale, self.box_h * self.scale);
        let (fw, fh) = (w as f32, h as f32);
        let x0 = ((cx + 0.5 - bw / 2.0) / fw).clamp(0.0, 1.0);
        let y0 = ((cy + 0.5 - bh / 2.0) / fh).clamp(0.0, 1.0);
        let x1 = ((cx + 0.5 + bw / 2.0) / fw).clamp(0.0, 1.0);
        let y1 = ((cy + 0.5 + bh / 2.0) / fh).clamp(0.0, 1.0);
        // Una segunda zona con más del 80 % del parecido resta hasta un 40 % de confianza.
        let rival = ((coarse.second / coarse.score.max(1e-3) - 0.8) / 0.2).clamp(0.0, 1.0);
        let confidence = (best.score * (1.0 - 0.4 * rival)).clamp(0.0, 1.0);
        Ok(Some(Track { x: x0, y: y0, w: x1 - x0, h: y1 - y0, confidence }))
    }

    fn learn(&mut self, pyramid: &[Gray], unit: f32) {
        let now = sample(pyramid, self.cx, self.cy, unit, self.tw, self.th);
        for ((c, n), i) in self.current.iter_mut().zip(now).zip(&self.initial) {
            *c = (1.0 - LEARN - ANCHOR) * *c + LEARN * f32::from(n) + ANCHOR * *i;
        }
    }

    /// Correlación de la plantilla en todos los desplazamientos de `-radius..=radius` alrededor de (cx, cy).
    #[allow(clippy::too_many_arguments)]
    fn search(
        &self,
        pyramid: &[Gray],
        template: &Template,
        cx: f32,
        cy: f32,
        unit: f32,
        radius: usize,
        stride: usize,
        prior: f32,
    ) -> Match {
        let (tw, th) = (self.tw, self.th);
        let (pw, ph) = (tw + 2 * radius, th + 2 * radius);
        let patch = sample(pyramid, cx, cy, unit, pw, ph);
        let sums = Integral::new(&patch, pw, ph);
        let side = 2 * radius / stride + 1;
        let mut map = vec![0f32; side * side];
        for j in 0..side {
            for i in 0..side {
                map[j * side + i] = template.ncc(&patch, pw, &sums, i * stride, j * stride, tw, th);
            }
        }

        let offset = |i: usize| (i * stride) as f32 - radius as f32;
        let reach = (2 * radius * radius).max(1) as f32;
        let (mut bi, mut bj, mut top) = (0, 0, f32::MIN);
        for j in 0..side {
            for i in 0..side {
                let (dx, dy) = (offset(i), offset(j));
                let value = map[j * side + i] - prior * (dx * dx + dy * dy) / reach;
                if value > top {
                    (bi, bj, top) = (i, j, value);
                }
            }
        }

        let score = map[bj * side + bi];
        let mut second = 0f32;
        for j in 0..side {
            for i in 0..side {
                let far = i.abs_diff(bi) * stride > tw / 2 || j.abs_diff(bj) * stride > th / 2;
                if far {
                    second = second.max(map[j * side + i]);
                }
            }
        }

        let (mut fx, mut fy) = (0.0, 0.0);
        if stride == 1 {
            if bi > 0 && bi + 1 < side {
                fx = vertex(map[bj * side + bi - 1], score, map[bj * side + bi + 1]);
            }
            if bj > 0 && bj + 1 < side {
                fy = vertex(map[(bj - 1) * side + bi], score, map[(bj + 1) * side + bi]);
            }
        }
        Match { dx: offset(bi) + fx, dy: offset(bj) + fy, score, second }
    }
}

struct Match {
    /// Desplazamiento en píxeles de plantilla.
    dx: f32,
    dy: f32,
    score: f32,
    /// Mejor correlación fuera del entorno del máximo.
    second: f32,
}

/// Posición del vértice de la parábola que pasa por tres muestras, entre -0,5 y 0,5.
fn vertex(left: f32, center: f32, right: f32) -> f32 {
    let curvature = left - 2.0 * center + right;
    if curvature > -1e-6 {
        0.0
    } else {
        (0.5 * (left - right) / curvature).clamp(-0.5, 0.5)
    }
}

/// Plantilla de media casi nula en enteros: la suma de productos es exacta y se vectoriza.
struct Template {
    values: Vec<i16>,
    sum: f64,
    norm: f64,
}

impl Template {
    /// `None` si la zona es demasiado lisa.
    fn new(pixels: &[f32]) -> Option<Self> {
        let n = pixels.len() as f32;
        let mean = pixels.iter().sum::<f32>() / n;
        let variance = pixels.iter().map(|p| (p - mean).powi(2)).sum::<f32>() / n;
        if variance < MIN_STD * MIN_STD {
            return None;
        }
        let values: Vec<i16> = pixels.iter().map(|p| ((p - mean) * 4.0).round() as i16).collect();
        let sum: f64 = values.iter().map(|&v| f64::from(v)).sum();
        let squares: f64 = values.iter().map(|&v| f64::from(v).powi(2)).sum();
        let norm = (squares - sum * sum / f64::from(n)).sqrt();
        Some(Template { values, sum, norm })
    }

    #[allow(clippy::too_many_arguments)]
    fn ncc(&self, patch: &[u8], pw: usize, sums: &Integral, x: usize, y: usize, tw: usize, th: usize) -> f32 {
        let n = (tw * th) as f64;
        let (sum, squares) = sums.window(x, y, tw, th);
        let energy = squares - sum * sum / n;
        if energy < n * f64::from(MIN_STD * MIN_STD) {
            return 0.0;
        }
        // Cota: 32x32 productos de |1020| x 255 caben de sobra en i32.
        let mut dot = 0i32;
        for (row, t) in self.values.chunks_exact(tw).enumerate() {
            let start = (y + row) * pw + x;
            let line = &patch[start..start + tw];
            dot += t.iter().zip(line).map(|(&a, &b)| i32::from(a) * i32::from(b)).sum::<i32>();
        }
        ((f64::from(dot) - self.sum * sum / n) / (self.norm * energy.sqrt())) as f32
    }
}

/// Sumas acumuladas de la imagen y de sus cuadrados.
struct Integral {
    stride: usize,
    sum: Vec<u32>,
    squares: Vec<u64>,
}

impl Integral {
    fn new(patch: &[u8], w: usize, h: usize) -> Self {
        let stride = w + 1;
        let mut sum = vec![0u32; stride * (h + 1)];
        let mut squares = vec![0u64; stride * (h + 1)];
        for y in 0..h {
            let (mut s, mut q) = (0u32, 0u64);
            for x in 0..w {
                let v = u32::from(patch[y * w + x]);
                s += v;
                q += u64::from(v * v);
                let i = (y + 1) * stride + x + 1;
                sum[i] = sum[i - stride] + s;
                squares[i] = squares[i - stride] + q;
            }
        }
        Integral { stride, sum, squares }
    }

    fn window(&self, x: usize, y: usize, w: usize, h: usize) -> (f64, f64) {
        let (a, b) = (y * self.stride + x, y * self.stride + x + w);
        let (c, d) = (a + h * self.stride, b + h * self.stride);
        let s = self.sum[d] + self.sum[a] - self.sum[b] - self.sum[c];
        let q = self.squares[d] + self.squares[a] - self.squares[b] - self.squares[c];
        (f64::from(s), q as f64)
    }
}

fn build_pyramid(gray: Gray) -> Vec<Gray> {
    let mut levels = vec![gray];
    while levels.len() < MAX_LEVELS {
        let last = &levels[levels.len() - 1];
        if last.w < 32 || last.h < 32 {
            break;
        }
        let next = half(last);
        levels.push(next);
    }
    levels
}

/// Muestrea una rejilla de `w`x`h` puntos separados `unit` píxeles y centrada en (cx, cy), con interpolación bilineal en
/// el nivel de la pirámide que evita el solapamiento de frecuencias. Fuera de la imagen repite el borde.
fn sample(pyramid: &[Gray], cx: f32, cy: f32, unit: f32, w: usize, h: usize) -> Vec<u8> {
    let mut level = 0;
    let mut size = 1.0f32;
    while level + 1 < pyramid.len() && unit >= 2.0 * size {
        level += 1;
        size *= 2.0;
    }
    let img = &pyramid[level];
    let axis = |center: f32, n: usize, limit: usize| -> Vec<(usize, usize, f32)> {
        (0..n)
            .map(|i| {
                let full = center + (i as f32 - (n - 1) as f32 / 2.0) * unit;
                let p = ((full + 0.5) / size - 0.5).clamp(0.0, (limit - 1) as f32);
                let base = p as usize;
                (base, (base + 1).min(limit - 1), p - base as f32)
            })
            .collect()
    };
    let columns = axis(cx, w, img.w);
    let mut out = Vec::with_capacity(w * h);
    for (y0, y1, fy) in axis(cy, h, img.h) {
        let a = &img.data[y0 * img.w..(y0 + 1) * img.w];
        let b = &img.data[y1 * img.w..(y1 + 1) * img.w];
        out.extend(columns.iter().map(|&(x0, x1, fx)| {
            let top = f32::from(a[x0]) * (1.0 - fx) + f32::from(a[x1]) * fx;
            let low = f32::from(b[x0]) * (1.0 - fx) + f32::from(b[x1]) * fx;
            (top * (1.0 - fy) + low * fy + 0.5) as u8
        }));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testutil::{Canvas, Rng};

    const W: usize = 640;
    const H: usize = 360;

    /// Fondo de parches suaves, para que no sea liso, con ruido distinto en cada cuadro.
    fn scene(seed: u32) -> Canvas {
        let mut c = Canvas::new(W, H, [120, 120, 120]);
        let mut rng = Rng(77);
        for j in 0..6 {
            for i in 0..10 {
                let v = (120 + rng.around(25)) as u8;
                c.rect(i * 64, j * 60, 64, 60, [v, v, v]);
            }
        }
        c.noise(6, &mut Rng(seed));
        c
    }

    /// Objeto con dibujo propio, de `w`x`h` píxeles, con la esquina en (x, y).
    fn draw(c: &mut Canvas, x: i32, y: i32, w: i32, h: i32) {
        let mut rng = Rng(5);
        let mut cells = [[0u8; 6]; 5];
        for v in cells.iter_mut().flatten() {
            *v = (rng.next() % 256) as u8;
        }
        for yy in 0..h {
            for xx in 0..w {
                let v = cells[(yy * 5 / h) as usize][(xx * 6 / w) as usize];
                c.set(x + xx, y + yy, [v, v, v]);
            }
        }
    }

    fn norm(x: i32, y: i32, w: i32, h: i32) -> [f32; 4] {
        [x as f32 / W as f32, y as f32 / H as f32, w as f32 / W as f32, h as f32 / H as f32]
    }

    fn path(i: i32) -> (i32, i32) {
        let t = i as f32 * 0.1;
        (280 + (200.0 * t.sin()) as i32, 140 + (100.0 * (1.7 * t).sin()) as i32)
    }

    fn start(x: i32, y: i32, w: i32, h: i32) -> Tracker {
        let mut c = scene(1);
        draw(&mut c, x, y, w, h);
        Tracker::new(&c.px, W, H, norm(x, y, w, h)).unwrap()
    }

    #[test]
    fn sigue_una_trayectoria_conocida() {
        let (x, y) = path(0);
        let mut t = start(x, y, 72, 60);
        for i in 1..80 {
            let (x, y) = path(i);
            let mut c = scene(i as u32 + 1);
            draw(&mut c, x, y, 72, 60);
            let r = t.update(&c.px, W, H).unwrap().unwrap_or_else(|| panic!("perdido en {i}"));
            let ex = (r.x + r.w / 2.0) * W as f32 - (x + 36) as f32;
            let ey = (r.y + r.h / 2.0) * H as f32 - (y + 30) as f32;
            assert!(ex.abs() < 3.0 && ey.abs() < 3.0, "cuadro {i}: error {ex}, {ey}");
            assert!((r.w * W as f32 - 72.0).abs() < 8.0, "cuadro {i}: ancho {}", r.w * W as f32);
            assert!(r.confidence > 0.7, "cuadro {i}: confianza {}", r.confidence);
        }
    }

    #[test]
    fn sigue_el_cambio_de_tamano() {
        let mut t = start(270, 140, 72, 60);
        let mut width = 0.0;
        for i in 1..60 {
            let k = 1.0 + i as f32 * 0.012;
            let (w, h) = ((72.0 * k) as i32, (60.0 * k) as i32);
            let mut c = scene(i as u32 + 1);
            draw(&mut c, 306 - w / 2, 170 - h / 2, w, h);
            width = t.update(&c.px, W, H).unwrap().expect("perdido").w * W as f32;
        }
        assert!((width - 123.0).abs() < 13.0, "ancho {width}");
    }

    #[test]
    fn declara_la_perdida_y_recupera_al_reaparecer() {
        let mut t = start(280, 140, 72, 60);
        for i in 0..5 {
            let mut c = scene(i + 2);
            draw(&mut c, 280, 140, 72, 60);
            assert!(t.update(&c.px, W, H).unwrap().is_some());
        }
        for i in 0..10 {
            assert_eq!(t.update(&scene(i + 20).px, W, H), Ok(None), "cuadro {i}");
        }
        let mut c = scene(50);
        draw(&mut c, 330, 170, 72, 60);
        let r = t.update(&c.px, W, H).unwrap().expect("no lo recupera");
        assert!((r.x * W as f32 - 330.0).abs() < 4.0 && (r.y * H as f32 - 170.0).abs() < 4.0, "{r:?}");
    }

    #[test]
    fn sigue_un_objeto_liso_por_su_contorno() {
        let mut c = Canvas::new(W, H, [30, 30, 30]);
        c.rect(200, 100, 50, 50, [220, 220, 220]);
        let mut t = Tracker::new(&c.px, W, H, norm(200, 100, 50, 50)).unwrap();
        for i in 1..20 {
            let mut c = Canvas::new(W, H, [30, 30, 30]);
            c.rect(200 + 6 * i, 100, 50, 50, [220, 220, 220]);
            let r = t.update(&c.px, W, H).unwrap().expect("perdido");
            assert!((r.x * W as f32 - (200 + 6 * i) as f32).abs() < 2.5, "cuadro {i}: {r:?}");
        }
    }

    #[test]
    fn rechaza_entradas_sin_sentido() {
        let flat = Canvas::new(W, H, [90, 90, 90]);
        assert!(Tracker::new(&flat.px, W, H, [0.4, 0.4, 0.2, 0.2]).is_err(), "sin textura");
        let c = scene(1);
        assert!(Tracker::new(&c.px, W, H, [0.5, 0.5, 0.0, 0.0]).is_err());
        assert!(Tracker::new(&c.px, W, H, [2.0, 2.0, 0.5, 0.5]).is_err());
        assert!(Tracker::new(&c.px, W, H, [f32::NAN, 0.0, 0.5, 0.5]).is_err());
        assert!(Tracker::new(&c.px[..100], W, H, [0.4, 0.4, 0.2, 0.2]).is_err());
        assert!(Tracker::new(&[], 0, 0, [0.4, 0.4, 0.2, 0.2]).is_err());
        let mut t = start(280, 140, 72, 60);
        assert_eq!(t.update(&c.px, H, W), Err(CoreError::BadSize));
        assert_eq!(t.update(&[], W, H), Err(CoreError::BadSize));
    }

    /// Orientativa: `cargo test --release -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn tiempos_en_960x540() {
        let mut c = Canvas::new(960, 540, [200, 200, 200]);
        for i in 0..8 {
            c.circle(100 + i * 100, 270, 40, [30, 60, 90]);
        }
        c.noise(8, &mut Rng(1));
        let mut out = vec![0; 960 * 540];
        let mut t = Tracker::new(&c.px, 960, 540, [0.3, 0.4, 0.1, 0.2]).unwrap();
        let time = |name: &str, f: &mut dyn FnMut()| {
            let start = std::time::Instant::now();
            for _ in 0..20 {
                f();
            }
            println!("{name}: {:.2} ms", start.elapsed().as_secs_f64() * 50.0);
        };
        time("bordes", &mut || crate::edges::edges_into(&c.px, 960, 540, 30, &mut out).unwrap());
        time("piezas", &mut || drop(crate::blobs::count_blobs(&c.px, 960, 540, 0.001).unwrap()));
        time("seguimiento", &mut || assert!(t.update(&c.px, 960, 540).is_ok()));
    }
}
