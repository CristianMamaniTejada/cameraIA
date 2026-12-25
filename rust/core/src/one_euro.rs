//! Filtro One Euro (Casiez, Roussel y Vogel, 2012): quita temblor en reposo y sigue los movimientos rápidos.

use std::collections::HashMap;
use std::f32::consts::PI;

/// Frecuencia de corte en reposo, en Hz.
const MIN_CUTOFF: f32 = 1.2;
/// Hz de corte que se suman por cada unidad por segundo. Ajustado para coordenadas normalizadas 0..1.
const BETA: f32 = 8.0;
/// Corte del filtro de la velocidad, en Hz.
const D_CUTOFF: f32 = 1.0;
/// Tras un hueco mayor (o un salto atrás del reloj), la serie empieza de nuevo.
const MAX_GAP_S: f32 = 0.5;
/// Series simultáneas como máximo; al pasarse se olvida la menos reciente.
const MAX_KEYS: usize = 256;

struct Series {
    t_ns: i64,
    x: Vec<f32>,
    dx: Vec<f32>,
}

#[derive(Default)]
pub struct OneEuroBank {
    series: HashMap<i32, Series>,
}

fn alpha(cutoff: f32, dt: f32) -> f32 {
    let r = 2.0 * PI * cutoff * dt;
    r / (r + 1.0)
}

impl OneEuroBank {
    /// Suaviza `values` en el sitio. Los valores no finitos se devuelven tal cual y no entran en el estado.
    pub fn smooth(&mut self, key: i32, t_ns: i64, values: &mut [f32]) {
        if values.is_empty() {
            return;
        }
        if let Some(s) = self.series.get_mut(&key) {
            let dt = t_ns.saturating_sub(s.t_ns) as f32 * 1e-9;
            if s.x.len() == values.len() && dt.abs() <= MAX_GAP_S {
                if dt <= 0.0 {
                    // Cuadro repetido o fuera de orden: se repite la última salida.
                    values.copy_from_slice(&s.x);
                    return;
                }
                s.t_ns = t_ns;
                let ad = alpha(D_CUTOFF, dt);
                for ((v, x), dx) in values.iter_mut().zip(&mut s.x).zip(&mut s.dx) {
                    if !v.is_finite() {
                        continue;
                    }
                    if !x.is_finite() {
                        *x = *v;
                        continue;
                    }
                    *dx += ad * ((*v - *x) / dt - *dx);
                    *x += alpha(MIN_CUTOFF + BETA * dx.abs(), dt) * (*v - *x);
                    *v = *x;
                }
                return;
            }
        }
        if self.series.len() >= MAX_KEYS && !self.series.contains_key(&key) {
            if let Some(oldest) = self.series.iter().min_by_key(|(_, s)| s.t_ns).map(|(k, _)| *k) {
                self.series.remove(&oldest);
            }
        }
        self.series.insert(key, Series { t_ns, x: values.to_vec(), dx: vec![0.0; values.len()] });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testutil::Rng;

    const DT: i64 = 33_333_333;

    #[test]
    fn el_primer_valor_y_los_constantes_pasan_intactos() {
        let mut b = OneEuroBank::default();
        for i in 0..20 {
            let mut v = [0.25, 0.75];
            b.smooth(1, i * DT, &mut v);
            assert_eq!(v, [0.25, 0.75]);
        }
    }

    #[test]
    fn reduce_el_temblor_en_reposo() {
        let (mut b, mut rng) = (OneEuroBank::default(), Rng(7));
        let (mut raw, mut out) = (0.0f32, 0.0f32);
        for i in 0..300 {
            let n = rng.around(100) as f32 * 0.00003;
            let mut v = [0.5 + n];
            b.smooth(1, i * DT, &mut v);
            if i > 30 {
                raw += n * n;
                out += (v[0] - 0.5).powi(2);
            }
        }
        assert!(out < raw * 0.35, "varianza {out} frente a {raw}");
    }

    #[test]
    fn sigue_un_movimiento_rapido_con_poco_retraso() {
        let mut b = OneEuroBank::default();
        let mut last = 0.0;
        for i in 0..30 {
            let mut v = [i as f32 * 0.03]; // 0,9 anchos por segundo
            b.smooth(1, i * DT, &mut v);
            last = v[0];
        }
        assert!((29.0 * 0.03 - last).abs() < 0.03, "salida {last}");
    }

    #[test]
    fn las_claves_son_independientes_y_un_hueco_reinicia() {
        let mut b = OneEuroBank::default();
        b.smooth(1, 0, &mut [0.0]);
        let mut v = [1.0];
        b.smooth(2, DT, &mut v);
        assert_eq!(v, [1.0]);
        let mut v = [1.0];
        b.smooth(1, DT, &mut v);
        assert!(v[0] < 1.0);
        let mut v = [0.3];
        b.smooth(1, 2_000_000_000, &mut v);
        assert_eq!(v, [0.3]);
        let mut v = [0.3, 0.4];
        b.smooth(1, 2_000_000_000 + DT, &mut v);
        assert_eq!(v, [0.3, 0.4]);
    }

    #[test]
    fn tolera_tiempos_repetidos_y_valores_no_finitos() {
        let mut b = OneEuroBank::default();
        b.smooth(1, DT, &mut [0.5]);
        let mut v = [0.9];
        b.smooth(1, DT, &mut v);
        assert_eq!(v, [0.5]);
        let mut v = [f32::NAN];
        b.smooth(1, 2 * DT, &mut v);
        assert!(v[0].is_nan());
        let mut v = [0.5];
        b.smooth(1, 3 * DT, &mut v);
        assert_eq!(v, [0.5]);
        b.smooth(1, i64::MIN, &mut [0.5]);
        b.smooth(1, i64::MAX, &mut [0.5]);
        b.smooth(1, 0, &mut []);
    }

    #[test]
    fn olvida_la_serie_mas_antigua() {
        let mut b = OneEuroBank::default();
        for k in 0..400 {
            b.smooth(k, i64::from(k), &mut [0.0]);
        }
        assert_eq!(b.series.len(), MAX_KEYS);
        assert!(b.series.contains_key(&399) && !b.series.contains_key(&0));
    }
}
