//! N-API bindings for the remote CoC servers this machine knows
//! (`core::remote_servers`). `src/remote-servers.ts` wraps them. Values cross
//! as JSON text.

use coc_native_core::remote_servers::identity;
use napi::{Error, Result};
use napi_derive::napi;

/// This installation's identity, made the first time.
#[napi]
pub fn server_identity(data_dir: String) -> Result<String> {
    identity::get_or_create(&data_dir).map_err(Error::from_reason)
}
