//! Pictures and films of simulators on their way to the browser that asked for
//! them, which saves them by an address that holds a secret id.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};
use std::time::Duration;

use coc_native_core::ralph::json::Js;
use tempfile::{Builder, TempPath};
use tokio::time::Instant;
use uuid::Uuid;

use super::js;

/// How long one can be fetched.
const KEPT: Duration = Duration::from_secs(10 * 60);

pub struct Capture {
    path: TempPath,
    /// The name it is saved under.
    name: String,
}

impl Capture {
    pub fn path(&self) -> &Path {
        &self.path
    }
}

#[derive(Default)]
pub struct Captures(Mutex<HashMap<String, (Instant, Capture)>>);

impl Captures {
    /// An empty file for a picture or film of `device`.
    pub fn file(&self, device: &str, ending: &str) -> Result<Capture, String> {
        let file = Builder::new().prefix("coc-simulator-").suffix(&format!(".{ending}")).tempfile();
        let path = file.map_err(|error| error.to_string())?.into_temp_path();
        let device = device.replace(|c: char| c.is_control() || "/\\:*?\"<>|".contains(c), "-");
        let now = chrono::Local::now().format("%Y-%m-%d %H.%M.%S");
        Ok(Capture { path, name: format!("{device} {now}.{ending}") })
    }

    /// Offers a written file, and forgets the old ones.
    pub fn keep(&self, file: Capture) -> Js {
        let mut kept = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        kept.retain(|_, (since, _)| since.elapsed() < KEPT);
        let id = Uuid::new_v4().to_string();
        let said = js!({ "type": "simulatorFile", "id": id, "name": file.name });
        kept.insert(id, (Instant::now(), file));
        said
    }

    pub fn get(&self, id: &str) -> Option<(PathBuf, String)> {
        let kept = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        let (_, file) = kept.get(id).filter(|(since, _)| since.elapsed() < KEPT)?;
        Some((file.path.to_path_buf(), file.name.clone()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::server_browser::text;

    #[tokio::test(start_paused = true)]
    async fn a_file_is_there_for_a_while() {
        let captures = Captures::default();
        let file = captures.file("My: iPhone/2", "png").unwrap();
        std::fs::write(file.path(), "x").unwrap();
        let path = file.path().to_owned();
        let said = captures.keep(file);
        let id = text(&said, "id").unwrap();
        let (found, name) = captures.get(id).unwrap();
        assert_eq!(found, path);
        assert!(name.starts_with("My- iPhone-2 20") && name.ends_with(".png"), "{name}");
        assert!(captures.get("other").is_none());
        tokio::time::advance(KEPT).await;
        assert!(captures.get(id).is_none());
        captures.keep(captures.file("next", "mp4").unwrap());
        assert!(!path.exists());
    }
}
