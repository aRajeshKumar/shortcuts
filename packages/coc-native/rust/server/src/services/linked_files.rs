//! Copies in a project's files of files kept elsewhere: in a connected cloud
//! storage account, or an artifact. A copy is read again when a page asks
//! (`RefreshFiles`) and every 15 minutes, and written when its source changed.
//! Nothing is ever written to the source.
//!
//! The list of copies is `coc_native_core::workspaces::linked_files`.

use std::path::Path;
use std::time::Duration;

use coc_api::v1::FileSource;
use coc_native_core::canvas::file::artifact_file;
use coc_native_core::canvas::CanvasStore;
use coc_native_core::cloud_storage::onedrive::file_name;
use coc_native_core::dreams::{iso_from_millis, now_millis};
use coc_native_core::workspaces::linked_files::{self, Copied, Link, Source};
use coc_native_core::workspaces::project_files::{resolve, MAX_BYTES};
use coc_native_core::workspaces::OpError;

use super::file_artifacts::{document, field, revision, unusable};
use super::file_projects::{refused, Folder};
use super::file_roots::Roots;
use super::file_service::{blocking, invalid};
use super::project_upkeep::every;
use super::share_service::{no_own_files, storage_refused};
use super::{failed, Answer, Code, ConnectError};
use crate::rpc::Upstream;
use crate::storage_accounts::ConnectedStorage;

const FIRST_REFRESH: Duration = Duration::from_secs(60);
const REFRESH_EVERY: Duration = Duration::from_secs(15 * 60);
const CHANGED_HERE: &str =
    "This copy was changed in the project, so it is no longer updated. Remove it and add it again.";

#[derive(Clone)]
pub struct LinkedFiles {
    roots: Roots,
    storage: ConnectedStorage,
}

/// A source as it is now.
struct Read {
    name: String,
    version: String,
    web_url: String,
    /// `None` when the version is the one asked about.
    bytes: Option<Vec<u8>>,
}

impl LinkedFiles {
    pub fn new(node: &Upstream, storage: &ConnectedStorage) -> Self {
        Self { roots: Roots::new(node.clone()), storage: storage.clone() }
    }

    /// Refreshes every project's copies regularly.
    pub fn start(self) {
        every(FIRST_REFRESH, REFRESH_EVERY, "refreshing linked project files", move || {
            let linked = self.clone();
            async move { linked.refresh_all().await }
        });
    }

    async fn refresh_all(&self) -> Result<(), Answer> {
        let data_dir = self.roots.data_dir().await?;
        for project in blocking(move || Ok(linked_files::projects(&data_dir))).await? {
            if let Err(Answer::Error(error)) = self.refresh(project.clone(), String::new()).await {
                eprintln!("[coc-server] linked files of {project}: {}", error.message);
            }
        }
        Ok(())
    }

    /// Adds a copy to `folder` and answers its path. A copy of the same source
    /// that is there already is brought up to date.
    pub async fn add(
        &self,
        project: String,
        folder: String,
        source: FileSource,
    ) -> Result<String, Answer> {
        let source = self.source(source).await?;
        let read = self.read(&source, None).await?;
        let bytes = read.bytes.unwrap_or_default();
        let data_dir = self.roots.data_dir().await?;
        blocking(move || {
            let of = Folder::open(data_dir, project)?;
            let path = match folder.as_str() {
                "" => read.name,
                folder => format!("{folder}/{}", read.name),
            };
            let added = linked_files::change(&of.data_dir, &of.id, |links| {
                let target = resolve(&of.root, &path)?;
                let known = links.iter().any(|link| link.path == target.relative && link.source == source);
                if !known && std::fs::symlink_metadata(&target.absolute).is_ok() {
                    return Err(OpError::new("taken", format!("{path} already exists")));
                }
                let sha256 = linked_files::write(&of.root, &target.relative, &bytes)?;
                linked_files::removed(links, &target.relative);
                links.push(Link {
                    path: target.relative.clone(),
                    source,
                    web_url: read.web_url,
                    version: read.version,
                    sha256,
                    checked_at: now(),
                    error: None,
                });
                Ok(target.relative)
            });
            added.map_err(refused)
        })
        .await
    }

    /// Brings the copies at or under `path` ("" = all) up to date. What can't be
    /// read is noted at its copy.
    pub async fn refresh(&self, project: String, path: String) -> Result<(), Answer> {
        let data_dir = self.roots.data_dir().await?;
        let (of, links) = blocking(move || {
            let of = Folder::open(data_dir, project)?;
            let mut links = linked_files::read(&of.data_dir, &of.id).map_err(refused)?;
            if !path.is_empty() {
                let under: Vec<Link> = linked_files::under(&links, &path).cloned().collect();
                links = under;
            }
            Ok((of, links))
        })
        .await?;
        for link in links {
            let read = self.read(&link.source, Some(&link.version)).await;
            let of = of.clone();
            blocking(move || update(&of, &link, read).map_err(refused)).await?;
        }
        Ok(())
    }

    /// The source a caller names, checked.
    async fn source(&self, asked: FileSource) -> Result<Source, Answer> {
        let (account, file) = (asked.account_id, asked.storage_file_id);
        match (account.is_empty(), file.is_empty(), asked.document_id.is_empty()) {
            (true, true, false) => Ok(Source::Artifact { document: asked.document_id }),
            (false, false, true) => {
                let provider = self.account(&account).await?.provider;
                Ok(Source::Storage { provider, account, file })
            }
            _ => Err(invalid("source is account_id and storage_file_id, or document_id")),
        }
    }

    async fn account(&self, id: &str) -> Result<crate::storage_accounts::StorageAccount, Answer> {
        let accounts = self.accounts().await?;
        let found = accounts.find(id).map_err(|error| failed("reading the accounts", error))?;
        found.ok_or_else(|| {
            let message = "The storage account isn't connected. Connect it again.";
            ConnectError::new(Code::FailedPrecondition, message).into()
        })
    }

    async fn accounts(
        &self,
    ) -> Result<std::sync::Arc<crate::storage_accounts::StorageAccounts>, Answer> {
        let data_dir = self.roots.data_dir().await?;
        let accounts = self.storage.accounts(Path::new(&data_dir)).await;
        accounts.map_err(|error| failed("opening the storage accounts", error))
    }

    /// Reads a source, without its content when it still has version `known`.
    async fn read(&self, source: &Source, known: Option<&str>) -> Result<Read, Answer> {
        match source {
            Source::Storage { account, file, .. } => {
                let account = self.account(account).await?;
                let storage = self.accounts().await?.storage(&account).await;
                let storage = storage.map_err(storage_refused)?;
                let files = storage.own_files().ok_or_else(no_own_files)?;
                let item = files.item(file).await.map_err(storage_refused)?;
                if item.is_dir {
                    return Err(invalid("Folders can't be added"));
                }
                if item.size > MAX_BYTES as u64 {
                    return Err(too_large());
                }
                let bytes = if known == Some(item.version.as_str()) {
                    None
                } else {
                    Some(files.download(file, MAX_BYTES).await.map_err(storage_refused)?)
                };
                Ok(Read { name: item.name, version: item.version, web_url: item.web_url, bytes })
            }
            Source::Artifact { document: id } => {
                let (workspace, artifact) =
                    document(id).ok_or_else(|| invalid("document_id is not an artifact's"))?;
                let data_dir = self.roots.data_dir().await?;
                let known = known.map(str::to_owned);
                blocking(move || {
                    let record = CanvasStore::new(&data_dir).get_canvas(&workspace, &artifact);
                    let gone = || ConnectError::new(Code::NotFound, "The artifact was deleted");
                    let record = record.map_err(unusable)?.ok_or_else(gone)?;
                    let content = artifact_file(&record)
                        .ok_or_else(|| invalid("This can't be added as a file"))?;
                    if content.bytes.len() > MAX_BYTES {
                        return Err(too_large());
                    }
                    let version = revision(&record);
                    Ok(Read {
                        name: file_name(field(&record, "title"), content.extension),
                        web_url: String::new(),
                        bytes: (known.as_ref() != Some(&version)).then_some(content.bytes),
                        version,
                    })
                })
                .await
            }
        }
    }
}

/// Stores what was read of the source of `link`, unless the copy was moved or
/// removed meanwhile.
fn update(of: &Folder, link: &Link, read: Result<Read, Answer>) -> Result<(), OpError> {
    linked_files::change(&of.data_dir, &of.id, |links| {
        let Some(at) = links.iter().position(|one| one.path == link.path && one.source == link.source)
        else {
            return Ok(());
        };
        let link = &mut links[at];
        match linked_files::state(&of.root, link)? {
            // Deleted by hand, so it is not brought back.
            Copied::Missing => {
                links.remove(at);
                return Ok(());
            }
            Copied::Changed => {
                link.error = Some(CHANGED_HERE.to_owned());
                return Ok(());
            }
            Copied::AsWritten => {}
        }
        match read {
            Ok(read) => {
                if let Some(bytes) = read.bytes {
                    link.sha256 = linked_files::write(&of.root, &link.path, &bytes)?;
                    link.version = read.version;
                }
                link.web_url = read.web_url;
                link.checked_at = now();
                link.error = None;
            }
            Err(answer) => link.error = Some(why(answer)),
        }
        Ok(())
    })
}

fn why(answer: Answer) -> String {
    match answer {
        Answer::Error(error) => error.message,
        _ => "The source can't be read".to_owned(),
    }
}

fn too_large() -> Answer {
    invalid(format!("Files can be at most {} MB", MAX_BYTES / (1024 * 1024)))
}

fn now() -> String {
    iso_from_millis(now_millis())
}
