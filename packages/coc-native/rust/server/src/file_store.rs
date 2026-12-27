//! Where the stores are that are files under the data directory: `comments`
//! (web page comments), `schedules` and `accounts`. The RPC handlers use one
//! once it is opened. Every change is one read-modify-write step on the files;
//! nothing is kept in memory.

use std::sync::{Arc, OnceLock};

/// The data directory of a store of files.
#[derive(Clone, Debug, Default)]
pub struct FileStore {
    data_dir: Arc<OnceLock<String>>,
}

impl FileStore {
    /// `None` until it is opened.
    pub fn data_dir(&self) -> Option<&str> {
        self.data_dir.get().map(String::as_str)
    }

    /// Set the data directory; false when it already is another one.
    pub fn open(&self, data_dir: &str) -> bool {
        self.data_dir.get_or_init(|| data_dir.to_owned()) == data_dir
    }
}
