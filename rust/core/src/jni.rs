//! Capa JNI escrita a mano. Es la única parte con `unsafe`.
//!
//! Los datos viajan en `java.nio.ByteBuffer` directos que reserva Kotlin, y las funciones devuelven un entero. Así solo
//! hacen falta dos funciones de JNIEnv, ninguna crea objetos y ninguna deja excepciones pendientes. Índices en la tabla
//! `JNINativeInterface` según la especificación JNI, capítulo 4, "NIO Support" (campo LINKAGE):
//!
//! | Función | Índice | Error |
//! |---|---|---|
//! | `GetDirectBufferAddress` | 230 | nulo |
//! | `GetDirectBufferCapacity` | 231 | -1 |
//!
//! <https://docs.oracle.com/en/java/javase/21/docs/specs/jni/functions.html>
//!
//! Valores de retorno: 0 o más es un resultado; -1, argumentos o tamaños incorrectos; -2, un panic detenido aquí.
//! El estado (un seguidor y las series suavizadas) vive en este módulo tras un `Mutex`: no se entregan punteros a la JVM.

use std::ffi::c_void;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::{Mutex, MutexGuard, OnceLock};

use crate::blobs::count_blobs;
use crate::edges::edges_into;
use crate::image::MAX_SIDE;
use crate::one_euro::OneEuroBank;
use crate::tracker::Tracker;

const GET_DIRECT_BUFFER_ADDRESS: usize = 230;
const GET_DIRECT_BUFFER_CAPACITY: usize = 231;

const BAD_INPUT: i32 = -1;
const PANICKED: i32 = -2;
/// Valores por serie como máximo: la cara tiene 478 puntos de tres coordenadas.
const MAX_VALUES: usize = 4096;

type Table = *const *const c_void;
/// `JNIEnv*`: puntero a un puntero a la tabla de funciones.
type Env = *mut Table;
type Object = *mut c_void;

type AddressFn = unsafe extern "system" fn(Env, Object) -> *mut c_void;
type CapacityFn = unsafe extern "system" fn(Env, Object) -> i64;

static TRACKER: Mutex<Option<Tracker>> = Mutex::new(None);

fn filters() -> &'static Mutex<OneEuroBank> {
    static FILTERS: OnceLock<Mutex<OneEuroBank>> = OnceLock::new();
    FILTERS.get_or_init(Mutex::default)
}

/// Un panic anterior no debe inutilizar el estado: se sigue con lo que haya.
fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

fn guarded(f: impl FnOnce() -> Option<i32>) -> i32 {
    catch_unwind(AssertUnwindSafe(f)).unwrap_or(Some(PANICKED)).unwrap_or(BAD_INPUT)
}

/// Dirección y capacidad en bytes de un ByteBuffer directo.
///
/// # Safety
/// `env` debe ser el JNIEnv del hilo actual y `buffer` una referencia local válida o nula.
unsafe fn region(env: Env, buffer: Object) -> Option<(*mut u8, usize)> {
    if env.is_null() || buffer.is_null() {
        return None;
    }
    let table: Table = *env;
    if table.is_null() {
        return None;
    }
    let address: AddressFn = std::mem::transmute::<*const c_void, AddressFn>(*table.add(GET_DIRECT_BUFFER_ADDRESS));
    let capacity: CapacityFn = std::mem::transmute::<*const c_void, CapacityFn>(*table.add(GET_DIRECT_BUFFER_CAPACITY));
    let start = address(env, buffer).cast::<u8>();
    let length = usize::try_from(capacity(env, buffer)).ok()?;
    if start.is_null() || length > isize::MAX as usize {
        return None;
    }
    Some((start, length))
}

/// Los primeros `count` valores de 32 bits de una región, si caben y está alineada.
///
/// # Safety
/// La región debe seguir viva y sin otros accesos durante `'a`. `T` debe ser `u32` o `f32`.
unsafe fn words<'a, T>((start, length): (*mut u8, usize), count: usize) -> Option<&'a mut [T]> {
    let fits = count.checked_mul(4)? <= length;
    if !fits || std::mem::size_of::<T>() != 4 || start as usize % std::mem::align_of::<T>() != 0 {
        return None;
    }
    Some(std::slice::from_raw_parts_mut(start.cast::<T>(), count))
}

fn overlaps(a: (*mut u8, usize), b: (*mut u8, usize)) -> bool {
    let (a0, b0) = (a.0 as usize, b.0 as usize);
    a0 < b0 + b.1 && b0 < a0 + a.1
}

/// Ancho y alto dentro de los límites admitidos.
fn sides(w: i32, h: i32) -> Option<(usize, usize)> {
    let (w, h) = (usize::try_from(w).ok()?, usize::try_from(h).ok()?);
    ((1..=MAX_SIDE).contains(&w) && (1..=MAX_SIDE).contains(&h)).then_some((w, h))
}

/// Cuadro RGBA de entrada.
///
/// # Safety
/// Igual que [`region`], y el búfer no debe modificarse mientras dure la llamada.
unsafe fn frame<'a>(env: Env, buffer: Object, w: i32, h: i32) -> Option<(&'a [u8], usize, usize)> {
    let (w, h) = sides(w, h)?;
    let (start, length) = region(env, buffer)?;
    let bytes = w * h * 4;
    if length < bytes {
        return None;
    }
    Some((std::slice::from_raw_parts(start, bytes), w, h))
}

/// `nEdges(input, w, h, threshold, output)`: escribe `w * h` enteros ARGB nativos en `output`. Devuelve 0.
///
/// # Safety
/// Solo debe llamarla la JVM.
#[no_mangle]
pub unsafe extern "system" fn Java_com_cameraia_app_motion_NativeCore_nEdges(
    env: Env,
    _this: Object,
    input: Object,
    w: i32,
    h: i32,
    threshold: i32,
    output: Object,
) -> i32 {
    guarded(|| {
        let (rgba, w, h) = frame(env, input, w, h)?;
        let target = region(env, output)?;
        if overlaps((rgba.as_ptr().cast_mut(), rgba.len()), target) {
            return None;
        }
        let out = words::<u32>(target, w * h)?;
        edges_into(rgba, w, h, threshold, out).ok()?;
        Some(0)
    })
}

/// `nBlobs(input, w, h, minArea, output)`: escribe cajas `[x, y, w, h]` en coma flotante. Devuelve cuántas.
///
/// # Safety
/// Solo debe llamarla la JVM.
#[no_mangle]
pub unsafe extern "system" fn Java_com_cameraia_app_motion_NativeCore_nBlobs(
    env: Env,
    _this: Object,
    input: Object,
    w: i32,
    h: i32,
    min_area: f32,
    output: Object,
) -> i32 {
    guarded(|| {
        let (rgba, w, h) = frame(env, input, w, h)?;
        let found = count_blobs(rgba, w, h, min_area).ok()?;
        let target = region(env, output)?;
        if overlaps((rgba.as_ptr().cast_mut(), rgba.len()), target) {
            return None;
        }
        let out = words::<f32>(target, found.len() * 4)?;
        for (slot, b) in out.chunks_exact_mut(4).zip(&found) {
            slot.copy_from_slice(&[b.x, b.y, b.w, b.h]);
        }
        Some(found.len() as i32)
    })
}

/// `nTrackerInit(input, w, h, x, y, bw, bh)`: devuelve 0, o un error si no hay nada que seguir en esa caja.
///
/// # Safety
/// Solo debe llamarla la JVM.
#[no_mangle]
pub unsafe extern "system" fn Java_com_cameraia_app_motion_NativeCore_nTrackerInit(
    env: Env,
    _this: Object,
    input: Object,
    w: i32,
    h: i32,
    x: f32,
    y: f32,
    bw: f32,
    bh: f32,
) -> i32 {
    guarded(|| {
        let mut slot = lock(&TRACKER);
        // Si el inicio falla no debe quedar activo el objeto anterior.
        *slot = None;
        let (rgba, w, h) = frame(env, input, w, h)?;
        *slot = Some(Tracker::new(rgba, w, h, [x, y, bw, bh]).ok()?);
        Some(0)
    })
}

/// `nTrackerUpdate(input, w, h, output)`: 1 y `[x, y, w, h, confianza]` en `output`, o 0 si el objeto está perdido.
///
/// # Safety
/// Solo debe llamarla la JVM.
#[no_mangle]
pub unsafe extern "system" fn Java_com_cameraia_app_motion_NativeCore_nTrackerUpdate(
    env: Env,
    _this: Object,
    input: Object,
    w: i32,
    h: i32,
    output: Object,
) -> i32 {
    guarded(|| {
        let mut slot = lock(&TRACKER);
        let tracker = slot.as_mut()?;
        let (rgba, w, h) = frame(env, input, w, h)?;
        let Some(t) = tracker.update(rgba, w, h).ok()? else {
            return Some(0);
        };
        let target = region(env, output)?;
        if overlaps((rgba.as_ptr().cast_mut(), rgba.len()), target) {
            return None;
        }
        words::<f32>(target, 5)?.copy_from_slice(&[t.x, t.y, t.w, t.h, t.confidence]);
        Some(1)
    })
}

/// `nSmooth(key, tNs, values, count)`: suaviza en el sitio `count` valores en coma flotante. Devuelve 0.
///
/// # Safety
/// Solo debe llamarla la JVM.
#[no_mangle]
pub unsafe extern "system" fn Java_com_cameraia_app_motion_NativeCore_nSmooth(
    env: Env,
    _this: Object,
    key: i32,
    t_ns: i64,
    values: Object,
    count: i32,
) -> i32 {
    guarded(|| {
        let count = usize::try_from(count).ok().filter(|n| *n <= MAX_VALUES)?;
        let data = words::<f32>(region(env, values)?, count)?;
        lock(filters()).smooth(key, t_ns, data);
        Some(0)
    })
}

#[cfg(test)]
mod tests {
    //! Se llama a las funciones exportadas con una JNIEnv simulada. Comprueba validaciones y conversiones; que los
    //! índices 230 y 231 son los de la JVM real solo lo confirma la especificación y la prueba en el teléfono.
    use super::*;
    use crate::testutil::Canvas;

    /// Hace de ByteBuffer: los "objetos" de la prueba son punteros a esto.
    struct Fake {
        address: *mut c_void,
        capacity: i64,
    }

    unsafe extern "system" fn fake_address(_: Env, o: Object) -> *mut c_void {
        (*o.cast::<Fake>()).address
    }

    unsafe extern "system" fn fake_capacity(_: Env, o: Object) -> i64 {
        (*o.cast::<Fake>()).capacity
    }

    fn table() -> Vec<*const c_void> {
        let mut t = vec![std::ptr::null(); 235];
        t[230] = fake_address as *const c_void;
        t[231] = fake_capacity as *const c_void;
        t
    }

    fn fake<T>(data: &mut [T]) -> Fake {
        Fake { address: data.as_mut_ptr().cast(), capacity: (data.len() * std::mem::size_of::<T>()) as i64 }
    }

    fn object(f: &mut Fake) -> Object {
        (f as *mut Fake).cast()
    }

    const NO: Object = std::ptr::null_mut();

    #[test]
    fn bordes_valida_tamanos_y_escribe() {
        let t = table();
        let mut head = t.as_ptr();
        let env: Env = &mut head;
        let mut c = Canvas::new(32, 16, [0, 0, 0]);
        c.rect(16, 0, 16, 16, [255, 255, 255]);
        let mut out = vec![0u32; 32 * 16];
        let (mut i, mut o) = (fake(&mut c.px), fake(&mut out));
        let mut short = Fake { address: o.address, capacity: o.capacity - 1 };
        let mut heap = Fake { address: std::ptr::null_mut(), capacity: -1 };
        let mut odd = Fake { address: o.address.cast::<u8>().wrapping_add(1).cast(), capacity: o.capacity };
        let mut same = Fake { address: i.address, capacity: i.capacity };
        unsafe {
            let f = Java_com_cameraia_app_motion_NativeCore_nEdges;
            assert_eq!(f(env, NO, object(&mut i), 32, 16, 50, object(&mut o)), 0);
            assert_eq!(f(env, NO, object(&mut i), 33, 16, 50, object(&mut o)), BAD_INPUT);
            assert_eq!(f(env, NO, object(&mut i), -32, 16, 50, object(&mut o)), BAD_INPUT);
            assert_eq!(f(env, NO, object(&mut i), 0, 0, 50, object(&mut o)), BAD_INPUT);
            assert_eq!(f(env, NO, object(&mut i), i32::MAX, i32::MAX, 50, object(&mut o)), BAD_INPUT);
            assert_eq!(f(env, NO, object(&mut i), 32, 16, 50, object(&mut short)), BAD_INPUT);
            assert_eq!(f(env, NO, object(&mut i), 32, 16, 50, object(&mut heap)), BAD_INPUT);
            assert_eq!(f(env, NO, object(&mut i), 32, 16, 50, object(&mut odd)), BAD_INPUT);
            assert_eq!(f(env, NO, object(&mut i), 32, 16, 50, object(&mut same)), BAD_INPUT);
            assert_eq!(f(env, NO, NO, 32, 16, 50, object(&mut o)), BAD_INPUT);
            assert_eq!(f(std::ptr::null_mut(), NO, object(&mut i), 32, 16, 50, object(&mut o)), BAD_INPUT);
        }
        assert_ne!(out[5 * 32 + 15], 0);
    }

    #[test]
    fn piezas_y_suavizado() {
        let t = table();
        let mut head = t.as_ptr();
        let env: Env = &mut head;
        let mut c = Canvas::new(320, 200, [255, 255, 255]);
        c.circle(80, 100, 30, [0, 0, 0]);
        c.circle(220, 100, 30, [0, 0, 0]);
        let mut out = vec![0f32; 64];
        let mut values = vec![0.5f32, 0.6];
        let (mut i, mut o, mut v) = (fake(&mut c.px), fake(&mut out), fake(&mut values));
        let mut small = Fake { address: o.address, capacity: 16 };
        unsafe {
            let f = Java_com_cameraia_app_motion_NativeCore_nBlobs;
            assert_eq!(f(env, NO, object(&mut i), 320, 200, 0.001, object(&mut o)), 2);
            assert_eq!(f(env, NO, object(&mut i), 320, 200, 0.001, object(&mut small)), BAD_INPUT);
            assert_eq!(f(env, NO, object(&mut i), 320, 200, f32::NAN, object(&mut o)), BAD_INPUT);
            let s = Java_com_cameraia_app_motion_NativeCore_nSmooth;
            assert_eq!(s(env, NO, 1, 0, object(&mut v), 2), 0);
            assert_eq!(s(env, NO, 1, 0, object(&mut v), 3), BAD_INPUT);
            assert_eq!(s(env, NO, 1, 0, object(&mut v), -1), BAD_INPUT);
        }
        assert!((out[0] - 50.0 / 320.0).abs() < 0.01);
        assert_eq!(values, vec![0.5, 0.6]);
    }

    #[test]
    fn el_seguidor_guarda_su_estado_entre_llamadas() {
        let t = table();
        let mut head = t.as_ptr();
        let env: Env = &mut head;
        let mut a = Canvas::new(320, 200, [40, 40, 40]);
        a.circle(100, 100, 20, [250, 250, 250]);
        let mut b = Canvas::new(320, 200, [40, 40, 40]);
        b.circle(108, 104, 20, [250, 250, 250]);
        let mut out = vec![0f32; 5];
        let (mut fa, mut fb, mut o) = (fake(&mut a.px), fake(&mut b.px), fake(&mut out));
        unsafe {
            let init = Java_com_cameraia_app_motion_NativeCore_nTrackerInit;
            let update = Java_com_cameraia_app_motion_NativeCore_nTrackerUpdate;
            let (x, y, w, h) = (80.0 / 320.0, 80.0 / 200.0, 41.0 / 320.0, 41.0 / 200.0);
            assert_eq!(init(env, NO, object(&mut fa), 320, 200, x, y, w, h), 0);
            assert_eq!(update(env, NO, object(&mut fb), 320, 200, object(&mut o)), 1);
            // Un inicio fallido olvida el objeto anterior.
            assert_eq!(init(env, NO, object(&mut fa), 320, 200, x, y, 0.0, 0.0), BAD_INPUT);
            assert_eq!(update(env, NO, object(&mut fb), 320, 200, object(&mut o)), BAD_INPUT);
        }
        assert!((out[0] - 88.0 / 320.0).abs() < 0.01 && (out[1] - 84.0 / 200.0).abs() < 0.01, "{out:?}");
        assert!(out[4] > 0.8);
    }

    #[test]
    fn un_panic_no_cruza_la_frontera() {
        assert_eq!(guarded(|| panic!("a propósito")), PANICKED);
        assert_eq!(guarded(|| None), BAD_INPUT);
        assert_eq!(guarded(|| Some(3)), 3);
    }
}
