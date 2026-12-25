//! Validación de cuadros RGBA y conversión a gris.

/// Lado máximo admitido. Evita desbordes y reservas absurdas si llegan dimensiones corruptas.
pub const MAX_SIDE: usize = 8192;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CoreError {
    /// Dimensiones nulas o excesivas, o un búfer que no alcanza para ellas.
    BadSize,
    /// Parámetros sin sentido (caja vacía, valores no finitos).
    BadArgs,
}

/// Devuelve exactamente `w * h * 4` bytes, o un error si las dimensiones no cuadran con el búfer.
pub fn checked_rgba(rgba: &[u8], w: usize, h: usize) -> Result<&[u8], CoreError> {
    if w == 0 || h == 0 || w > MAX_SIDE || h > MAX_SIDE {
        return Err(CoreError::BadSize);
    }
    rgba.get(..w * h * 4).ok_or(CoreError::BadSize)
}

#[derive(Debug, Clone)]
pub struct Gray {
    pub w: usize,
    pub h: usize,
    pub data: Vec<u8>,
}

/// Luminancia BT.601 en punto fijo (los pesos suman 256).
pub fn to_gray(rgba: &[u8], w: usize, h: usize) -> Result<Gray, CoreError> {
    let px = checked_rgba(rgba, w, h)?;
    let data = px
        .chunks_exact(4)
        .map(|p| ((77 * u32::from(p[0]) + 150 * u32::from(p[1]) + 29 * u32::from(p[2])) >> 8) as u8)
        .collect();
    Ok(Gray { w, h, data })
}

/// Mitad de resolución promediando bloques de 2x2. Descarta la última fila o columna si es impar.
pub fn half(src: &Gray) -> Gray {
    let (w, h) = (src.w / 2, src.h / 2);
    let mut data = Vec::with_capacity(w * h);
    for y in 0..h {
        let a = &src.data[2 * y * src.w..(2 * y + 1) * src.w];
        let b = &src.data[(2 * y + 1) * src.w..(2 * y + 2) * src.w];
        data.extend(a.chunks_exact(2).zip(b.chunks_exact(2)).map(|(p, q)| {
            ((u32::from(p[0]) + u32::from(p[1]) + u32::from(q[0]) + u32::from(q[1]) + 2) >> 2) as u8
        }));
    }
    Gray { w, h, data }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rechaza_dimensiones_que_no_cuadran() {
        assert_eq!(checked_rgba(&[], 0, 0), Err(CoreError::BadSize));
        assert_eq!(checked_rgba(&[0; 15], 2, 2), Err(CoreError::BadSize));
        assert_eq!(checked_rgba(&[0; 16], 9000, 1), Err(CoreError::BadSize));
        assert_eq!(checked_rgba(&[0; 20], 2, 2).map(<[u8]>::len), Ok(16));
    }

    #[test]
    fn gris_conserva_blanco_y_negro() {
        let g = to_gray(&[0, 0, 0, 255, 255, 255, 255, 255], 2, 1).unwrap();
        assert_eq!(g.data, vec![0, 255]);
    }

    #[test]
    fn mitad_promedia_y_admite_lados_impares() {
        let g = Gray { w: 3, h: 3, data: vec![0, 4, 99, 8, 12, 99, 99, 99, 99] };
        let m = half(&g);
        assert_eq!((m.w, m.h, m.data), (1, 1, vec![6]));
    }
}
