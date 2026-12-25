//! Núcleo de cálculo de cameraIA: bordes, conteo de piezas y seguimiento de una caja.
//!
//! Los módulos de cálculo son Rust seguro y sin dependencias. Todo el código `unsafe` está en [`wasm`].

pub mod blobs;
pub mod edges;
pub mod image;
pub mod tracker;
pub mod wasm;

#[cfg(test)]
mod testutil;
