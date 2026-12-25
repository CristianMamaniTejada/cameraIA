//! Frontera con WebAssembly: funciones con ABI de C para `wasm32-unknown-unknown`, sin wasm-bindgen.
//!
//! Es la única parte con `unsafe`. Quien llama reserva memoria con [`cam_alloc`], copia ahí el cuadro RGBA y lee el
//! resultado del búfer de salida; la devuelve con [`cam_free`] y el mismo tamaño.
//!
//! Valores de retorno: 0 o más es un resultado; -1, argumentos o tamaños incorrectos. Un panic en WebAssembly detiene
//! el módulo con una trampa: el worker que lo usa la recoge y vuelve a crear la instancia.
//!
//! El estado (un seguidor) vive aquí tras un `Mutex`, así que cada instancia del módulo sigue un solo objeto.

use std::alloc::{alloc, dealloc, Layout};
use std::sync::{Mutex, MutexGuard};

use crate::blobs::count_blobs;
use crate::edges::edges_into;
use crate::image::MAX_SIDE;
use crate::tracker::Tracker;

const BAD_INPUT: i32 = -1;
/// Alineación de todo lo que se reserva: basta para `u32` y `f32`.
const ALIGN: usize = 8;

static TRACKER: Mutex<Option<Tracker>> = Mutex::new(None);

/// Un panic anterior no debe inutilizar el estado: se sigue con lo que haya.
fn tracker() -> MutexGuard<'static, Option<Tracker>> {
    TRACKER.lock().unwrap_or_else(|e| e.into_inner())
}

fn layout(bytes: usize) -> Option<Layout> {
    if bytes == 0 {
        return None;
    }
    Layout::from_size_align(bytes, ALIGN).ok()
}

fn checked(f: impl FnOnce() -> Option<i32>) -> i32 {
    f().unwrap_or(BAD_INPUT)
}

/// Los primeros `count` valores de 32 bits de una región de `bytes` bytes, si caben y está alineada.
///
/// # Safety
/// La región debe seguir viva y sin otros accesos durante `'a`. `T` debe ser `u32` o `f32`.
unsafe fn words<'a, T>(start: *mut u8, bytes: usize, count: usize) -> Option<&'a mut [T]> {
    let fits = count.checked_mul(4)? <= bytes;
    if start.is_null() || !fits || std::mem::size_of::<T>() != 4 || start as usize % std::mem::align_of::<T>() != 0 {
        return None;
    }
    Some(std::slice::from_raw_parts_mut(start.cast::<T>(), count))
}

fn overlaps(a: *const u8, a_bytes: usize, b: *const u8, b_bytes: usize) -> bool {
    let (a, b) = (a as usize, b as usize);
    a < b.saturating_add(b_bytes) && b < a.saturating_add(a_bytes)
}

/// Cuadro RGBA de entrada, si las medidas son admisibles y caben en `bytes`.
///
/// # Safety
/// `input` debe apuntar a `bytes` bytes legibles que nadie modifique mientras dure la llamada.
unsafe fn frame<'a>(input: *const u8, bytes: usize, w: u32, h: u32) -> Option<(&'a [u8], usize, usize)> {
    let (w, h) = (usize::try_from(w).ok()?, usize::try_from(h).ok()?);
    let valid = (1..=MAX_SIDE).contains(&w) && (1..=MAX_SIDE).contains(&h);
    if input.is_null() || !valid || bytes < w * h * 4 {
        return None;
    }
    Some((std::slice::from_raw_parts(input, w * h * 4), w, h))
}

/// Reserva `bytes` bytes alineados a 8, o devuelve nulo si no se puede.
#[no_mangle]
pub extern "C" fn cam_alloc(bytes: usize) -> *mut u8 {
    match layout(bytes) {
        // SAFETY: el tamaño no es cero.
        Some(l) => unsafe { alloc(l) },
        None => std::ptr::null_mut(),
    }
}

/// Libera lo que reservó [`cam_alloc`]. Un puntero nulo no hace nada.
///
/// # Safety
/// `start` debe venir de `cam_alloc(bytes)` con el mismo `bytes`, y no haberse liberado antes.
#[no_mangle]
pub unsafe extern "C" fn cam_free(start: *mut u8, bytes: usize) {
    if let (false, Some(l)) = (start.is_null(), layout(bytes)) {
        dealloc(start, l);
    }
}

/// Escribe `w * h` píxeles RGBA (transparentes donde no hay borde) en `output`. Devuelve 0.
///
/// # Safety
/// Cada puntero debe apuntar a tantos bytes válidos como dice su tamaño.
#[no_mangle]
pub unsafe extern "C" fn cam_edges(
    input: *const u8,
    input_bytes: usize,
    w: u32,
    h: u32,
    threshold: i32,
    output: *mut u8,
    output_bytes: usize,
) -> i32 {
    checked(|| {
        let (rgba, w, h) = frame(input, input_bytes, w, h)?;
        if overlaps(input, input_bytes, output, output_bytes) {
            return None;
        }
        let out = words::<u32>(output, output_bytes, w * h)?;
        edges_into(rgba, w, h, threshold, out).ok()?;
        // El cálculo entrega 0xAARRGGBB; ImageData espera los bytes en orden R, G, B, A.
        for px in out {
            *px = u32::from_ne_bytes(px.rotate_left(8).to_be_bytes());
        }
        Some(0)
    })
}

/// Escribe cajas `[x, y, w, h]` en coma flotante (0 a 1) en `output`. Devuelve cuántas.
///
/// # Safety
/// Cada puntero debe apuntar a tantos bytes válidos como dice su tamaño.
#[no_mangle]
pub unsafe extern "C" fn cam_blobs(
    input: *const u8,
    input_bytes: usize,
    w: u32,
    h: u32,
    min_area: f32,
    output: *mut u8,
    output_bytes: usize,
) -> i32 {
    checked(|| {
        let (rgba, w, h) = frame(input, input_bytes, w, h)?;
        if overlaps(input, input_bytes, output, output_bytes) {
            return None;
        }
        let found = count_blobs(rgba, w, h, min_area).ok()?;
        let out = words::<f32>(output, output_bytes, found.len() * 4)?;
        for (slot, b) in out.chunks_exact_mut(4).zip(&found) {
            slot.copy_from_slice(&[b.x, b.y, b.w, b.h]);
        }
        i32::try_from(found.len()).ok()
    })
}

/// Empieza a seguir lo que hay en la caja `x, y, bw, bh` (0 a 1). Devuelve 0, o -1 si ahí no hay nada que seguir.
///
/// # Safety
/// `input` debe apuntar a `input_bytes` bytes válidos.
#[no_mangle]
pub unsafe extern "C" fn cam_tracker_init(
    input: *const u8,
    input_bytes: usize,
    w: u32,
    h: u32,
    x: f32,
    y: f32,
    bw: f32,
    bh: f32,
) -> i32 {
    checked(|| {
        let mut slot = tracker();
        // Si el inicio falla no debe quedar activo el objeto anterior.
        *slot = None;
        let (rgba, w, h) = frame(input, input_bytes, w, h)?;
        *slot = Some(Tracker::new(rgba, w, h, [x, y, bw, bh]).ok()?);
        Some(0)
    })
}

/// Busca el objeto en un cuadro nuevo: 1 y `[x, y, w, h, confianza]` en `output`, o 0 si está perdido.
///
/// # Safety
/// Cada puntero debe apuntar a tantos bytes válidos como dice su tamaño.
#[no_mangle]
pub unsafe extern "C" fn cam_tracker_update(
    input: *const u8,
    input_bytes: usize,
    w: u32,
    h: u32,
    output: *mut u8,
    output_bytes: usize,
) -> i32 {
    checked(|| {
        let mut slot = tracker();
        let tracker = slot.as_mut()?;
        let (rgba, w, h) = frame(input, input_bytes, w, h)?;
        if overlaps(input, input_bytes, output, output_bytes) {
            return None;
        }
        let out = words::<f32>(output, output_bytes, 5)?;
        let Some(t) = tracker.update(rgba, w, h).ok()? else {
            return Some(0);
        };
        out.copy_from_slice(&[t.x, t.y, t.w, t.h, t.confidence]);
        Some(1)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testutil::Canvas;

    /// Memoria pedida con `cam_alloc`, como hace el navegador.
    struct Buffer {
        start: *mut u8,
        bytes: usize,
    }

    impl Buffer {
        fn new(bytes: usize) -> Self {
            let start = cam_alloc(bytes);
            assert!(!start.is_null() && start as usize % ALIGN == 0);
            unsafe { start.write_bytes(0, bytes) };
            Buffer { start, bytes }
        }

        fn of(px: &[u8]) -> Self {
            let b = Buffer::new(px.len());
            unsafe { std::ptr::copy_nonoverlapping(px.as_ptr(), b.start, px.len()) };
            b
        }

        fn as_bytes(&self) -> &[u8] {
            unsafe { std::slice::from_raw_parts(self.start, self.bytes) }
        }

        fn floats(&self) -> Vec<f32> {
            self.as_bytes().chunks_exact(4).map(|b| f32::from_ne_bytes([b[0], b[1], b[2], b[3]])).collect()
        }
    }

    impl Drop for Buffer {
        fn drop(&mut self) {
            unsafe { cam_free(self.start, self.bytes) };
        }
    }

    #[test]
    fn la_reserva_tolera_cero_y_nulo() {
        assert!(cam_alloc(0).is_null());
        assert!(cam_alloc(usize::MAX).is_null());
        unsafe { cam_free(std::ptr::null_mut(), 16) };
    }

    #[test]
    fn bordes_valida_tamanos_y_escribe_rgba() {
        let mut c = Canvas::new(32, 16, [0, 0, 0]);
        c.rect(16, 0, 16, 16, [255, 255, 255]);
        let (i, o) = (Buffer::of(&c.px), Buffer::new(32 * 16 * 4));
        let null = std::ptr::null_mut();
        unsafe {
            assert_eq!(cam_edges(i.start, i.bytes, 32, 16, 50, o.start, o.bytes), 0);
            assert_eq!(cam_edges(i.start, i.bytes, 33, 16, 50, o.start, o.bytes), BAD_INPUT);
            assert_eq!(cam_edges(i.start, i.bytes, 0, 0, 50, o.start, o.bytes), BAD_INPUT);
            assert_eq!(cam_edges(i.start, i.bytes, u32::MAX, u32::MAX, 50, o.start, o.bytes), BAD_INPUT);
            assert_eq!(cam_edges(i.start, i.bytes, 32, 16, 50, o.start, o.bytes - 1), BAD_INPUT);
            assert_eq!(cam_edges(i.start, i.bytes, 32, 16, 50, o.start.add(1), o.bytes - 1), BAD_INPUT);
            assert_eq!(cam_edges(i.start, i.bytes, 32, 16, 50, i.start, i.bytes), BAD_INPUT);
            assert_eq!(cam_edges(i.start, i.bytes, 32, 16, 50, null, o.bytes), BAD_INPUT);
            assert_eq!(cam_edges(null, i.bytes, 32, 16, 50, o.start, o.bytes), BAD_INPUT);
        }
        let at = |x: usize, y: usize| &o.as_bytes()[(y * 32 + x) * 4..][..4];
        assert_eq!(at(15, 5)[..3], [0x5E, 0xEA, 0xD4]);
        assert_ne!(at(15, 5)[3], 0);
        assert_eq!(at(4, 5)[3], 0);
    }

    #[test]
    fn piezas() {
        let mut c = Canvas::new(320, 200, [255, 255, 255]);
        c.circle(80, 100, 30, [0, 0, 0]);
        c.circle(220, 100, 30, [0, 0, 0]);
        let (i, o) = (Buffer::of(&c.px), Buffer::new(256));
        unsafe {
            assert_eq!(cam_blobs(i.start, i.bytes, 320, 200, 0.001, o.start, o.bytes), 2);
            assert_eq!(cam_blobs(i.start, i.bytes, 320, 200, 0.001, o.start, 16), BAD_INPUT);
            assert_eq!(cam_blobs(i.start, i.bytes, 320, 200, f32::NAN, o.start, o.bytes), BAD_INPUT);
        }
        assert!((o.floats()[0] - 50.0 / 320.0).abs() < 0.01);
    }

    #[test]
    fn el_seguidor_guarda_su_estado_entre_llamadas() {
        let mut a = Canvas::new(320, 200, [40, 40, 40]);
        a.circle(100, 100, 20, [250, 250, 250]);
        let mut b = Canvas::new(320, 200, [40, 40, 40]);
        b.circle(108, 104, 20, [250, 250, 250]);
        let (a, b, o) = (Buffer::of(&a.px), Buffer::of(&b.px), Buffer::new(20));
        let (x, y, w, h) = (80.0 / 320.0, 80.0 / 200.0, 41.0 / 320.0, 41.0 / 200.0);
        unsafe {
            assert_eq!(cam_tracker_init(a.start, a.bytes, 320, 200, x, y, w, h), 0);
            assert_eq!(cam_tracker_update(b.start, b.bytes, 320, 200, o.start, o.bytes), 1);
            // Un inicio fallido olvida el objeto anterior.
            assert_eq!(cam_tracker_init(a.start, a.bytes, 320, 200, x, y, 0.0, 0.0), BAD_INPUT);
            assert_eq!(cam_tracker_update(b.start, b.bytes, 320, 200, o.start, o.bytes), BAD_INPUT);
        }
        let out = o.floats();
        assert!((out[0] - 88.0 / 320.0).abs() < 0.01 && (out[1] - 84.0 / 200.0).abs() < 0.01, "{out:?}");
        assert!(out[4] > 0.8);
    }
}
