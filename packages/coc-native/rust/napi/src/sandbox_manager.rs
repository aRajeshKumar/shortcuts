use coc_native_core::sandbox_manager as core;
use napi_derive::napi;

/// Whether writing `bytes` leaves `reserve` free (`held` taken by others).
#[napi]
pub fn sandbox_fits_disk(free: f64, held: f64, bytes: f64, reserve: f64) -> bool {
    core::fits_disk(free, held, bytes, reserve)
}
