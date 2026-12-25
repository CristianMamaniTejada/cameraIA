//! Mapa de bordes: Sobel, supresión de no máximos en cuatro sentidos y umbral.

use crate::image::{to_gray, CoreError};

/// Acento de la interfaz (#5EEAD4) sin canal alfa.
const ACCENT: u32 = 0x005E_EAD4;

/// Escribe en `out` un color ARGB no premultiplicado por píxel; lo que no es borde queda transparente.
///
/// `threshold` es el salto de brillo mínimo entre los dos lados del borde, de 1 a 255: un escalón vertical u
/// horizontal de altura D da una respuesta de Sobel de 4·D. Los valores fuera de rango se recortan.
pub fn edges_into(rgba: &[u8], w: usize, h: usize, threshold: i32, out: &mut [u32]) -> Result<(), CoreError> {
    let gray = to_gray(rgba, w, h)?;
    if out.len() != w * h {
        return Err(CoreError::BadSize);
    }
    out.fill(0);
    if w < 3 || h < 3 {
        return Ok(());
    }

    let thr = threshold.clamp(1, 255) as u16 * 4;
    let mut mag = vec![0u16; w * h];
    let mut across_x = vec![0u8; w * h];
    for y in 1..h - 1 {
        let up = &gray.data[(y - 1) * w..y * w];
        let mid = &gray.data[y * w..(y + 1) * w];
        let down = &gray.data[(y + 1) * w..(y + 2) * w];
        let mags = &mut mag[y * w + 1..(y + 1) * w - 1];
        let dirs = &mut across_x[y * w + 1..(y + 1) * w - 1];
        let rows = up.windows(3).zip(mid.windows(3)).zip(down.windows(3));
        for (((u, m), d), (mg, dir)) in rows.zip(mags.iter_mut().zip(dirs.iter_mut())) {
            let (u0, u1, u2) = (i16::from(u[0]), i16::from(u[1]), i16::from(u[2]));
            let (m0, m2) = (i16::from(m[0]), i16::from(m[2]));
            let (d0, d1, d2) = (i16::from(d[0]), i16::from(d[1]), i16::from(d[2]));
            let gx = ((u2 + 2 * m2 + d2) - (u0 + 2 * m0 + d0)).unsigned_abs();
            let gy = ((d0 + 2 * d1 + d2) - (u0 + 2 * u1 + u2)).unsigned_abs();
            *mg = gx + gy;
            *dir = u8::from(gx >= gy);
        }
    }

    for y in 1..h - 1 {
        for x in 1..w - 1 {
            let i = y * w + x;
            let m = mag[i];
            if m < thr {
                continue;
            }
            // El gradiente cruza el borde: se compara con los dos vecinos en ese sentido.
            let step = if across_x[i] == 1 { 1 } else { w };
            if m > mag[i - step] && m >= mag[i + step] {
                let alpha = (128 + u32::from(m - thr) / 4).min(255);
                out[i] = (alpha << 24) | ACCENT;
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testutil::Canvas;

    fn run(c: &Canvas, thr: i32) -> Vec<u32> {
        let mut out = vec![7; c.w * c.h];
        edges_into(&c.px, c.w, c.h, thr, &mut out).unwrap();
        out
    }

    #[test]
    fn un_escalon_vertical_da_una_linea_de_un_pixel() {
        let mut c = Canvas::new(40, 20, [20, 20, 20]);
        c.rect(20, 0, 20, 20, [220, 220, 220]);
        let out = run(&c, 40);
        for y in 1..19 {
            let on: Vec<usize> = (0..40).filter(|&x| out[y * 40 + x] != 0).collect();
            assert_eq!(on, vec![19], "fila {y}");
        }
        assert_eq!(out[10 * 40 + 19] & 0x00FF_FFFF, ACCENT);
        assert!(out[10 * 40 + 19] >> 24 >= 128);
    }

    #[test]
    fn un_escalon_horizontal_tambien() {
        let mut c = Canvas::new(20, 40, [200, 200, 200]);
        c.rect(0, 25, 20, 15, [10, 10, 10]);
        let out = run(&c, 40);
        for x in 1..19 {
            assert_eq!((0..40).filter(|&y| out[y * 20 + x] != 0).count(), 1, "columna {x}");
        }
    }

    #[test]
    fn el_umbral_es_el_salto_de_brillo() {
        let mut c = Canvas::new(30, 30, [100, 100, 100]);
        c.rect(15, 0, 15, 30, [130, 130, 130]);
        assert!(run(&c, 29).iter().any(|&p| p != 0));
        assert!(run(&c, 31).iter().all(|&p| p == 0));
    }

    #[test]
    fn imagen_lisa_o_minima_no_tiene_bordes() {
        assert!(run(&Canvas::new(50, 50, [90, 10, 200]), 1).iter().all(|&p| p == 0));
        assert_eq!(run(&Canvas::new(2, 2, [0, 0, 0]), 10), vec![0; 4]);
        assert_eq!(run(&Canvas::new(1, 9, [0, 0, 0]), 10), vec![0; 9]);
    }

    #[test]
    fn tamanos_incorrectos_dan_error() {
        let mut out = vec![0; 100];
        assert_eq!(edges_into(&[0; 10], 10, 10, 10, &mut out), Err(CoreError::BadSize));
        assert_eq!(edges_into(&[0; 400], 10, 10, 10, &mut out[..99]), Err(CoreError::BadSize));
        assert_eq!(edges_into(&[], 0, 0, 10, &mut []), Err(CoreError::BadSize));
    }
}
