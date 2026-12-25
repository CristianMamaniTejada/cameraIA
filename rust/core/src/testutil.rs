//! Lienzo sintético para las pruebas: imágenes de respuesta conocida.

pub struct Canvas {
    pub w: usize,
    pub h: usize,
    pub px: Vec<u8>,
}

/// Generador congruencial: basta para ruido repetible en pruebas.
pub struct Rng(pub u32);

impl Rng {
    pub fn next(&mut self) -> u32 {
        self.0 = self.0.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        self.0 >> 16
    }

    /// Entero uniforme en `-amp..=amp`.
    pub fn around(&mut self, amp: i32) -> i32 {
        (self.next() % (2 * amp as u32 + 1)) as i32 - amp
    }
}

impl Canvas {
    pub fn new(w: usize, h: usize, c: [u8; 3]) -> Self {
        let mut px = Vec::with_capacity(w * h * 4);
        for _ in 0..w * h {
            px.extend_from_slice(&[c[0], c[1], c[2], 255]);
        }
        Canvas { w, h, px }
    }

    /// Pinta un píxel; ignora lo que cae fuera.
    pub fn set(&mut self, x: i32, y: i32, c: [u8; 3]) {
        if x >= 0 && y >= 0 && (x as usize) < self.w && (y as usize) < self.h {
            let i = (y as usize * self.w + x as usize) * 4;
            self.px[i..i + 3].copy_from_slice(&c);
        }
    }

    pub fn rect(&mut self, x: i32, y: i32, w: i32, h: i32, c: [u8; 3]) {
        for yy in y..y + h {
            for xx in x..x + w {
                self.set(xx, yy, c);
            }
        }
    }

    pub fn circle(&mut self, cx: i32, cy: i32, r: i32, c: [u8; 3]) {
        for y in -r..=r {
            for x in -r..=r {
                if x * x + y * y <= r * r {
                    self.set(cx + x, cy + y, c);
                }
            }
        }
    }

    /// Suma a cada canal un valor (rampa horizontal de `from` a `to`), con saturación.
    pub fn ramp_x(&mut self, from: f32, to: f32) {
        let w = self.w;
        for (i, p) in self.px.chunks_exact_mut(4).enumerate() {
            let t = (i % w) as f32 / (w - 1) as f32;
            let d = from + (to - from) * t;
            for v in &mut p[..3] {
                *v = (f32::from(*v) + d).clamp(0.0, 255.0) as u8;
            }
        }
    }

    pub fn noise(&mut self, amp: i32, rng: &mut Rng) {
        for p in self.px.chunks_exact_mut(4) {
            for v in &mut p[..3] {
                *v = (i32::from(*v) + rng.around(amp)).clamp(0, 255) as u8;
            }
        }
    }
}
