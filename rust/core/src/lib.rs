//! Núcleo de cálculo de cameraIA: bordes, conteo de piezas, seguimiento de una caja y suavizado.
//!
//! Los módulos de cálculo son Rust seguro y sin dependencias. Todo el código `unsafe` está en [`jni`].

pub mod blobs;
pub mod edges;
pub mod image;
pub mod jni;
pub mod one_euro;
pub mod tracker;

#[cfg(test)]
mod testutil;
