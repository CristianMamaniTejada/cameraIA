//! Conteo de piezas separadas del fondo.
//!
//! 1. Se reduce la imagen a 480 px de lado como máximo.
//! 2. El color del fondo se modela con un plano por canal ajustado a los píxeles del borde de la imagen. Así da igual
//!    si el fondo es claro u oscuro, y se toleran sombras o luces graduales.
//! 3. La distancia al fondo se umbraliza con Otsu, con un mínimo que depende del ruido medido en el borde.
//! 4. Las piezas que se tocan se separan por la transformada de distancia: dos cimas son piezas distintas si el cuello
//!    que las une baja lo suficiente respecto a la menor de ellas.
//!
//! Es una estimación: piezas del color del fondo, muy solapadas o con forma de pesa pueden contarse mal.

use crate::image::{checked_rgba, CoreError};

const WORK_SIDE: usize = 480;
/// Los contrastes mayores se igualan, para que una pieza muy marcada no oculte a otra tenue.
const CONTRAST_CAP: usize = 64;
const MIN_CONTRAST: f32 = 12.0;
/// Bajada relativa del cuello para considerar dos piezas.
const NECK_DROP: f32 = 0.25;
/// Área mínima en píxeles de trabajo, aunque se pida menos.
const MIN_PIXELS: f32 = 12.0;
/// Una región que ocupa casi toda la imagen no es una pieza.
const MAX_FRACTION: f32 = 0.8;
pub const MAX_BLOBS: usize = 1024;

/// Caja normalizada 0..1.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Blob {
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
}

struct Small {
    w: usize,
    h: usize,
    px: Vec<[f32; 3]>,
}

/// Cajas de las piezas, ordenadas de arriba abajo y de izquierda a derecha.
pub fn count_blobs(rgba: &[u8], w: usize, h: usize, min_area: f32) -> Result<Vec<Blob>, CoreError> {
    let px = checked_rgba(rgba, w, h)?;
    if !min_area.is_finite() {
        return Err(CoreError::BadArgs);
    }
    let factor = w.max(h).div_ceil(WORK_SIDE);
    let (sw, sh) = (w / factor, h / factor);
    if sw < 8 || sh < 8 {
        return Ok(Vec::new());
    }
    let small = shrink(px, w, sw, sh, factor);
    let (background, noise) = fit_background(&small);
    let dist = distance_to_background(&small, &background);
    let threshold = otsu(&dist).max(MIN_CONTRAST).max(3.0 * noise + 8.0);
    if threshold >= CONTRAST_CAP as f32 {
        return Ok(Vec::new());
    }
    let mask = clean_mask(&dist, sw, sh, threshold);
    let depth = distance_transform(&mask, sw, sh);
    let total = (sw * sh) as f32;
    let limits = (min_area * total).max(MIN_PIXELS)..=MAX_FRACTION * total;

    let (fx, fy) = (factor as f32 / w as f32, factor as f32 / h as f32);
    let mut regions = split_regions(&depth, sw, sh);
    regions.retain(|r| limits.contains(&(r.count as f32)));
    regions.sort_by_key(|r| (r.y0, r.x0));
    regions.truncate(MAX_BLOBS);
    Ok(regions
        .iter()
        .map(|r| Blob {
            x: r.x0 as f32 * fx,
            y: r.y0 as f32 * fy,
            w: (r.x1 - r.x0 + 1) as f32 * fx,
            h: (r.y1 - r.y0 + 1) as f32 * fy,
        })
        .collect())
}

/// Promedia bloques de `f`x`f` píxeles.
fn shrink(px: &[u8], w: usize, sw: usize, sh: usize, f: usize) -> Small {
    let mut out = Vec::with_capacity(sw * sh);
    let mut acc = vec![[0u32; 3]; sw];
    let scale = 1.0 / (f * f) as f32;
    for sy in 0..sh {
        acc.fill([0; 3]);
        for y in sy * f..(sy + 1) * f {
            let row = &px[y * w * 4..(y * w + sw * f) * 4];
            for (a, block) in acc.iter_mut().zip(row.chunks_exact(4 * f)) {
                for p in block.chunks_exact(4) {
                    a[0] += u32::from(p[0]);
                    a[1] += u32::from(p[1]);
                    a[2] += u32::from(p[2]);
                }
            }
        }
        out.extend(acc.iter().map(|a| a.map(|v| v as f32 * scale)));
    }
    Small { w: sw, h: sh, px: out }
}

/// Coeficientes `[a, b, c]` de `a + b·x + c·y` por canal, con x e y en -1..1.
type Plane = [[f32; 3]; 3];

fn unit(i: usize, n: usize) -> f32 {
    2.0 * i as f32 / (n - 1) as f32 - 1.0
}

fn eval(p: &[f32; 3], x: f32, y: f32) -> f32 {
    p[0] + p[1] * x + p[2] * y
}

fn median(values: &mut [f32]) -> f32 {
    let mid = values.len() / 2;
    *values.select_nth_unstable_by(mid, f32::total_cmp).1
}

/// Ajusta el fondo al marco de la imagen descartando lo que se aparta (piezas que tocan el borde).
/// Devuelve también el residuo mediano, que mide el ruido.
fn fit_background(img: &Small) -> (Plane, f32) {
    let mut samples: Vec<(f32, f32, [f32; 3])> = Vec::new();
    for y in 0..img.h {
        let full_row = y < 2 || y >= img.h - 2;
        for x in 0..img.w {
            if full_row || x < 2 || x >= img.w - 2 {
                samples.push((unit(x, img.w), unit(y, img.h), img.px[y * img.w + x]));
            }
        }
    }
    let mut plane: Plane = [[0.0; 3]; 3];
    for (c, p) in plane.iter_mut().enumerate() {
        p[0] = median(&mut samples.iter().map(|s| s.2[c]).collect::<Vec<_>>());
    }
    let mut spread = 0.0;
    for step in 0..5 {
        let residuals: Vec<f32> = samples
            .iter()
            .map(|(x, y, rgb)| {
                (0..3).map(|c| (rgb[c] - eval(&plane[c], *x, *y)).abs()).fold(0.0, f32::max)
            })
            .collect();
        spread = median(&mut residuals.clone());
        if step == 4 {
            break;
        }
        let limit = 3.0 * spread + 6.0;
        let kept = samples.iter().zip(&residuals).filter(|(_, r)| **r <= limit).map(|(s, _)| s);
        plane = least_squares(kept, plane);
    }
    (plane, spread)
}

/// Ecuaciones normales resueltas por Cramer. Si están mal condicionadas conserva `previous`.
fn least_squares<'a>(samples: impl Iterator<Item = &'a (f32, f32, [f32; 3])>, previous: Plane) -> Plane {
    let mut m = [[0f64; 3]; 3];
    let mut rhs = [[0f64; 3]; 3];
    for (x, y, rgb) in samples {
        let basis = [1.0, f64::from(*x), f64::from(*y)];
        for i in 0..3 {
            for j in 0..3 {
                m[i][j] += basis[i] * basis[j];
            }
            for (c, r) in rhs.iter_mut().enumerate() {
                r[i] += basis[i] * f64::from(rgb[c]);
            }
        }
    }
    let n = m[0][0];
    let d = det(&m);
    if d <= 1e-3 * n * n * n {
        return previous;
    }
    let mut out = previous;
    for (plane, r) in out.iter_mut().zip(&rhs) {
        for (k, value) in plane.iter_mut().enumerate() {
            let mut a = m;
            for i in 0..3 {
                a[i][k] = r[i];
            }
            *value = (det(&a) / d) as f32;
        }
    }
    out
}

fn det(m: &[[f64; 3]; 3]) -> f64 {
    m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0])
        + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0])
}

/// Mayor diferencia entre canales, recortada a `CONTRAST_CAP`.
fn distance_to_background(img: &Small, plane: &Plane) -> Vec<u8> {
    let mut out = Vec::with_capacity(img.px.len());
    for (y, row) in img.px.chunks_exact(img.w).enumerate() {
        let v = unit(y, img.h);
        let step = 2.0 / (img.w - 1) as f32;
        let base = plane.map(|p| eval(&p, -1.0, v));
        out.extend(row.iter().enumerate().map(|(x, rgb)| {
            let mut d = 0f32;
            for c in 0..3 {
                d = d.max((rgb[c] - base[c] - plane[c][1] * step * x as f32).abs());
            }
            (d + 0.5).min(CONTRAST_CAP as f32) as u8
        }));
    }
    out
}

/// Umbral de Otsu. Con varios cortes igual de buenos toma el del medio.
fn otsu(dist: &[u8]) -> f32 {
    let mut hist = [0u32; CONTRAST_CAP + 1];
    for &d in dist {
        hist[usize::from(d)] += 1;
    }
    let total = dist.len() as f64;
    let sum: f64 = hist.iter().enumerate().map(|(i, &n)| i as f64 * f64::from(n)).sum();
    let (mut w0, mut s0, mut best) = (0f64, 0f64, 0f64);
    let (mut first, mut last) = (0usize, 0usize);
    for (i, &n) in hist.iter().enumerate() {
        w0 += f64::from(n);
        s0 += i as f64 * f64::from(n);
        let w1 = total - w0;
        if w0 == 0.0 || w1 == 0.0 {
            continue;
        }
        let between = w0 * w1 * (s0 / w0 - (sum - s0) / w1).powi(2);
        if between > best * (1.0 + 1e-9) {
            best = between;
            first = i;
            last = i;
        } else if between >= best * (1.0 - 1e-9) {
            last = i;
        }
    }
    (first + last) as f32 / 2.0
}

/// Umbraliza y aplica un filtro de mayoría de 3x3, que borra puntos sueltos y alisa el contorno.
fn clean_mask(dist: &[u8], w: usize, h: usize, threshold: f32) -> Vec<bool> {
    let raw: Vec<u8> = dist.iter().map(|&d| u8::from(f32::from(d) > threshold)).collect();
    let mut out = vec![false; w * h];
    for y in 0..h {
        for x in 0..w {
            let mut n = 0;
            let mut cells = 0;
            for yy in y.saturating_sub(1)..(y + 2).min(h) {
                for xx in x.saturating_sub(1)..(x + 2).min(w) {
                    n += raw[yy * w + xx];
                    cells += 1;
                }
            }
            out[y * w + x] = 2 * n > cells;
        }
    }
    out
}

/// Distancia al fondo por chaflán 3-4: tres unidades equivalen a un píxel. Fuera de la imagen cuenta como fondo.
fn distance_transform(mask: &[bool], w: usize, h: usize) -> Vec<u16> {
    let (pw, ph) = (w + 2, h + 2);
    let mut d = vec![0u16; pw * ph];
    for y in 0..h {
        for x in 0..w {
            if mask[y * w + x] {
                let i = (y + 1) * pw + x + 1;
                let near = (d[i - 1] + 3).min(d[i - pw] + 3).min(d[i - pw - 1] + 4).min(d[i - pw + 1] + 4);
                d[i] = near;
            }
        }
    }
    for y in (0..h).rev() {
        for x in (0..w).rev() {
            let i = (y + 1) * pw + x + 1;
            if d[i] > 0 {
                let near = (d[i + 1] + 3).min(d[i + pw] + 3).min(d[i + pw + 1] + 4).min(d[i + pw - 1] + 4);
                d[i] = d[i].min(near);
            }
        }
    }
    let mut out = Vec::with_capacity(w * h);
    for y in 1..=h {
        out.extend_from_slice(&d[y * pw + 1..y * pw + 1 + w]);
    }
    out
}

struct Region {
    x0: usize,
    y0: usize,
    x1: usize,
    y1: usize,
    count: usize,
}

const NONE: u32 = u32::MAX;

fn find(parent: &mut [u32], mut a: u32) -> u32 {
    while parent[a as usize] != a {
        let up = parent[parent[a as usize] as usize];
        parent[a as usize] = up;
        a = up;
    }
    a
}

/// Inunda el relieve de distancias desde las cimas hacia abajo. Dos cuencas que se encuentran se funden si el cuello
/// apenas baja respecto a la cima menor, y siguen separadas si baja más.
fn split_regions(depth: &[u16], w: usize, h: usize) -> Vec<Region> {
    let top = usize::from(depth.iter().copied().max().unwrap_or(0));
    if top == 0 {
        return Vec::new();
    }
    // Orden descendente por profundidad (ordenación por cubetas).
    let mut start = vec![0usize; top + 2];
    for &d in depth {
        start[top - usize::from(d) + 1] += 1;
    }
    for i in 1..start.len() {
        start[i] += start[i - 1];
    }
    let inside = start[top];
    let mut order = vec![0u32; depth.len()];
    for (i, &d) in depth.iter().enumerate() {
        let slot = &mut start[top - usize::from(d)];
        order[*slot] = i as u32;
        *slot += 1;
    }

    let mut label = vec![NONE; depth.len()];
    let mut parent: Vec<u32> = Vec::new();
    let mut peak: Vec<u16> = Vec::new();
    for &index in &order[..inside] {
        let i = index as usize;
        let (x, y, d) = (i % w, i / w, depth[i]);
        let mut roots = [NONE; 8];
        let mut n = 0;
        for yy in y.saturating_sub(1)..(y + 2).min(h) {
            for xx in x.saturating_sub(1)..(x + 2).min(w) {
                let l = label[yy * w + xx];
                if l != NONE {
                    let r = find(&mut parent, l);
                    if !roots[..n].contains(&r) {
                        roots[n] = r;
                        n += 1;
                    }
                }
            }
        }
        if n == 0 {
            label[i] = parent.len() as u32;
            parent.push(parent.len() as u32);
            peak.push(d);
            continue;
        }
        let mut best = roots[0];
        for &r in &roots[1..n] {
            if peak[r as usize] > peak[best as usize] {
                best = r;
            }
        }
        for &r in &roots[..n] {
            let p = peak[r as usize];
            if r != best && f32::from(p - d) < (NECK_DROP * f32::from(p)).max(4.0) {
                parent[r as usize] = best;
            }
        }
        label[i] = best;
    }

    let mut slots = vec![usize::MAX; parent.len()];
    let mut regions: Vec<Region> = Vec::new();
    for (i, &l) in label.iter().enumerate() {
        if l == NONE {
            continue;
        }
        let root = find(&mut parent, l) as usize;
        let (x, y) = (i % w, i / w);
        if slots[root] == usize::MAX {
            slots[root] = regions.len();
            regions.push(Region { x0: x, y0: y, x1: x, y1: y, count: 0 });
        }
        let r = &mut regions[slots[root]];
        r.x0 = r.x0.min(x);
        r.x1 = r.x1.max(x);
        r.y1 = r.y1.max(y);
        r.count += 1;
    }
    regions
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testutil::{Canvas, Rng};

    fn count(c: &Canvas, min_area: f32) -> Vec<Blob> {
        count_blobs(&c.px, c.w, c.h, min_area).unwrap()
    }

    /// Doce círculos en rejilla de 4x3 sobre 960x540.
    fn grid(background: [u8; 3], piece: [u8; 3]) -> Canvas {
        let mut c = Canvas::new(960, 540, background);
        for j in 0..3 {
            for i in 0..4 {
                c.circle(150 + i * 220, 100 + j * 170, 40, piece);
            }
        }
        c
    }

    #[test]
    fn cuenta_circulos_con_cualquier_polaridad() {
        assert_eq!(count(&grid([235, 235, 235], [30, 30, 30]), 0.001).len(), 12);
        assert_eq!(count(&grid([15, 15, 15], [240, 240, 240]), 0.001).len(), 12);
        // Misma luminancia, distinto color.
        assert_eq!(count(&grid([200, 60, 60], [40, 142, 60]), 0.001).len(), 12);
    }

    #[test]
    fn las_cajas_coinciden_con_los_circulos() {
        let found = count(&grid([235, 235, 235], [30, 30, 30]), 0.001);
        for (k, b) in found.iter().enumerate() {
            let (i, j) = (k % 4, k / 4);
            let (x, y) = ((110 + i * 220) as f32 / 960.0, (60 + j * 170) as f32 / 540.0);
            assert!((b.x - x).abs() < 0.005 && (b.y - y).abs() < 0.008, "{k}: {b:?}");
            assert!((b.w - 81.0 / 960.0).abs() < 0.007 && (b.h - 81.0 / 540.0).abs() < 0.012, "{k}: {b:?}");
        }
    }

    #[test]
    fn resiste_ruido_y_luz_desigual() {
        let mut c = grid([170, 170, 170], [70, 70, 70]);
        c.ramp_x(-50.0, 50.0);
        c.noise(18, &mut Rng(3));
        assert_eq!(count(&c, 0.001).len(), 12);
    }

    #[test]
    fn separa_piezas_que_se_tocan() {
        let mut c = Canvas::new(960, 540, [240, 240, 240]);
        for i in 0..3 {
            c.circle(300 + i * 95, 270, 50, [20, 60, 120]);
        }
        assert_eq!(count(&c, 0.001).len(), 3);
    }

    #[test]
    fn no_parte_piezas_alargadas_ni_en_angulo() {
        let mut c = Canvas::new(960, 540, [240, 240, 240]);
        c.rect(60, 60, 400, 50, [20, 20, 20]);
        c.rect(600, 60, 60, 300, [20, 20, 20]);
        c.rect(600, 300, 250, 60, [20, 20, 20]);
        c.rect(100, 300, 120, 120, [20, 20, 20]);
        assert_eq!(count(&c, 0.001).len(), 3);
    }

    #[test]
    fn descarta_piezas_menores_que_el_minimo() {
        let mut c = Canvas::new(960, 540, [240, 240, 240]);
        c.circle(200, 200, 60, [20, 20, 20]);
        c.circle(600, 200, 10, [20, 20, 20]);
        assert_eq!(count(&c, 0.0001).len(), 2);
        assert_eq!(count(&c, 0.005).len(), 1);
    }

    #[test]
    fn una_pieza_en_el_borde_no_estropea_el_fondo() {
        let mut c = Canvas::new(960, 540, [240, 240, 240]);
        c.rect(0, 100, 120, 200, [20, 20, 20]);
        c.circle(600, 300, 60, [20, 20, 20]);
        assert_eq!(count(&c, 0.001).len(), 2);
    }

    #[test]
    fn una_escena_vacia_da_cero_piezas() {
        assert!(count(&Canvas::new(960, 540, [128, 128, 128]), 0.0001).is_empty());
        let mut c = Canvas::new(960, 540, [128, 128, 128]);
        c.noise(15, &mut Rng(9));
        assert!(count(&c, 0.0001).is_empty());
        c.ramp_x(-60.0, 60.0);
        assert!(count(&c, 0.0001).is_empty());
    }

    #[test]
    fn entradas_invalidas() {
        assert_eq!(count_blobs(&[], 0, 0, 0.1), Err(CoreError::BadSize));
        assert_eq!(count_blobs(&[0; 100], 100, 100, 0.1), Err(CoreError::BadSize));
        assert_eq!(count_blobs(&[0; 400], 10, 10, f32::NAN), Err(CoreError::BadArgs));
        assert_eq!(count_blobs(&[0; 16], 2, 2, 0.1), Ok(vec![]));
        assert_eq!(count_blobs(&[0; 4 * 2000], 2000, 1, 0.1), Ok(vec![]));
        assert!(count(&Canvas::new(100, 100, [1, 2, 3]), -5.0).is_empty());
    }
}
