//! A project's copies of files kept elsewhere, from choosing one at the mock
//! OneDrive (`mock-onedrive`) to following its changes.

use std::path::PathBuf;
use std::sync::Arc;

use crate::common::{Answers, Front};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use coc_native_core::canvas::{edits, CanvasStore};
use coc_native_core::cloud_storage::buckets::Service;
use coc_native_core::transcripts::json::{field_str, Json};
use coc_server::storage_accounts::microsoft::App;
use coc_server::storage_accounts::provider::StorageApp;
use coc_server::storage_accounts::{buckets, ConnectedStorage};
use coc_server::stores::Stores;
use mock_onedrive::{MockOneDrive, PERSONAL, WORK};
use serde_json::{json, Value};

const PROJECT: &str = "group-launch";

struct Server {
    front: Front,
    mock: MockOneDrive,
    dir: tempfile::TempDir,
}

impl Server {
    async fn start() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let mock = MockOneDrive::start(0).await.unwrap();
        std::fs::create_dir_all(dir.path().join("repos").join(PROJECT)).unwrap();
        let group = json!({ "name": "Launch", "members": [] }).to_string();
        std::fs::write(dir.path().join("repos").join(PROJECT).join("group.json"), group).unwrap();
        let apps: Vec<Arc<dyn StorageApp>> = vec![
            Arc::new(App::of_mock(mock.address())),
            Arc::new(buckets::App::of_mock(Service::S3, mock.address())),
        ];
        let stores = Stores { storage: ConnectedStorage::new(apps), ..Stores::default() };
        let answers = Answers::from([("data-dir", json!({ "dataDir": dir.path() }).into())]);
        let front = Front::start_with("FileService", stores, answers, None).await;
        Self { front, mock, dir }
    }

    /// Connects the person's account, and answers its id.
    async fn connect(&self) -> Value {
        let asked = json!({ "providerId": "onedrive" });
        let sign_in = self.front.rpc("ShareService/CreateStorageSignIn", asked).await;
        let sign_in = &sign_in["signIn"];
        assert!(self.mock.state().answer(sign_in["userCode"].as_str().unwrap(), Some(&PERSONAL)));
        loop {
            let asked = json!({ "id": sign_in["id"] });
            let now = self.front.rpc("ShareService/GetStorageSignIn", asked).await;
            if now["signIn"]["account"].is_object() {
                return now["signIn"]["account"]["id"].clone();
            }
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
    }

    async fn files(&self, method: &str, mut request: Value) -> Value {
        request["root"] = json!({ "kind": "ROOT_KIND_PROJECT_FILES", "id": PROJECT });
        self.front.rpc(&format!("FileService/{method}"), request).await
    }

    async fn add(&self, folder: &str, source: Value) -> Value {
        self.files("CreateFile", json!({ "path": folder, "source": source })).await
    }

    /// The only file at `path` in the listing of its folder.
    async fn file(&self, path: &str) -> Value {
        let folder = path.rsplit_once('/').map_or("", |(folder, _)| folder);
        let listed = self.files("ListFiles", json!({ "path": folder })).await;
        let files = listed["files"].as_array().cloned().unwrap_or_default();
        files.into_iter().find(|file| file["path"] == path).unwrap_or(Value::Null)
    }

    async fn refresh(&self) {
        assert_eq!(self.files("RefreshFiles", json!({})).await, json!({}));
    }

    fn path(&self, path: &str) -> PathBuf {
        self.dir.path().join("repos").join(PROJECT).join("files").join(path)
    }

    fn text(&self, path: &str) -> String {
        std::fs::read_to_string(self.path(path)).unwrap()
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn files_are_chosen_from_the_connected_account() {
    let server = Server::start().await;
    let folder = {
        let mut state = server.mock.state();
        let folder = state.put_folder(&PERSONAL, None, "Launch");
        state.put_file(&PERSONAL, Some(&folder), "Brief.md", b"# Brief");
        state.put_file(&WORK, None, "Not mine.md", b"x");
        folder
    };
    let account = server.connect().await;
    let list = |asked: Value| {
        let mut asked = asked;
        asked["accountId"] = account.clone();
        server.front.rpc("ShareService/ListStorageFiles", asked)
    };
    let top = list(json!({})).await;
    assert_eq!(top["files"].as_array().unwrap().len(), 1, "{top}");
    assert_eq!(top["files"][0]["name"], "Launch");
    assert_eq!(
        (&top["files"][0]["isDir"], &top["files"][0]["childCount"]),
        (&json!(true), &json!(1))
    );
    let inner = list(json!({ "folderId": folder })).await;
    assert_eq!(
        (&inner["files"][0]["name"], &inner["files"][0]["size"]),
        (&json!("Brief.md"), &json!("7"))
    );
    assert_eq!(list(json!({ "query": "brief" })).await, inner);
    let both = list(json!({ "query": "brief", "folderId": folder })).await;
    assert_eq!(both["code"], "invalid_argument");

    let known = server.front.rpc("ShareService/ListStorageAccounts", json!({})).await;
    let with_files = known["providers"].as_array().unwrap().iter();
    let with_files: Vec<_> = with_files.filter(|provider| provider["hasFiles"] == true).collect();
    assert_eq!(with_files.len(), 1, "{known}");
    assert_eq!(with_files[0]["id"], "onedrive");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_copy_follows_its_file() {
    let server = Server::start().await;
    let file = server.mock.state().put_file(&PERSONAL, None, "Brief.md", b"One");
    let account = server.connect().await;
    let source = json!({ "accountId": account, "storageFileId": file });
    let added = server.add("docs", source.clone()).await["file"].clone();
    assert_eq!(
        (&added["path"], &added["source"]["providerId"]),
        (&json!("docs/Brief.md"), &json!("onedrive"))
    );
    let web_url = added["source"]["webUrl"].as_str().unwrap();
    assert!(web_url.starts_with(server.mock.address()), "{web_url}");
    assert!(added["source"]["checkedAt"].is_string());
    assert_eq!(server.text("docs/Brief.md"), "One");
    let got = server.files("GetFile", json!({ "path": "docs/Brief.md" })).await;
    assert_eq!((&got["content"], &got["file"]["source"]), (&json!("One"), &added["source"]));

    // Only its source changes it.
    let change = json!({ "path": "docs/Brief.md", "content": "Mine", "updateMask": "content" });
    let refused = server.files("UpdateFile", change).await;
    assert_eq!(refused["code"], "failed_precondition", "{refused}");

    server.mock.state().change_file(&file, b"Two");
    server.mock.state().expire_tokens();
    server.refresh().await;
    assert_eq!(server.text("docs/Brief.md"), "Two");

    // It keeps following after a move, of itself or its folder.
    let moved = json!({ "path": "docs", "file": { "path": "old/docs" }, "updateMask": "path" });
    server.files("UpdateFile", moved).await;
    server.mock.state().change_file(&file, b"Three");
    server.refresh().await;
    assert_eq!(server.text("old/docs/Brief.md"), "Three");

    // Added again, it is brought up to date; something else there stays.
    server.mock.state().change_file(&file, b"Four");
    server.add("old/docs", source.clone()).await;
    assert_eq!(server.text("old/docs/Brief.md"), "Four");
    server.files("CreateFile", json!({ "path": "Brief.md", "content": "Mine" })).await;
    assert_eq!(server.add("", source).await["code"], "already_exists");
    assert_eq!(server.text("Brief.md"), "Mine");

    // The copy outlives its file, and says so.
    server.mock.state().delete_file(&file);
    server.refresh().await;
    let kept = server.file("old/docs/Brief.md").await;
    let error = kept["source"]["error"].as_str().unwrap_or_else(|| panic!("{kept}"));
    assert!(error.starts_with("OneDrive no longer has the file"), "{error}");
    assert_eq!(server.text("old/docs/Brief.md"), "Four");

    assert_eq!(server.files("DeleteFile", json!({ "path": "old" })).await, json!({}));
    assert!(!server.path("old").exists());
    let list = server.dir.path().join("repos").join(PROJECT).join("linked-files.json");
    assert!(!std::fs::read_to_string(list).unwrap().contains("Brief"));
}

#[tokio::test(flavor = "multi_thread")]
async fn what_someone_did_to_a_copy_is_not_undone() {
    let server = Server::start().await;
    let [edited, deleted] = ["Edited.md", "Deleted.md"]
        .map(|name| server.mock.state().put_file(&PERSONAL, None, name, b"One"));
    let account = server.connect().await;
    for file in [&edited, &deleted] {
        server.add("", json!({ "accountId": account, "storageFileId": file })).await;
        server.mock.state().change_file(file, b"Two");
    }
    // As an editor saves: a new file in its place.
    std::fs::write(server.path("new"), "Mine").unwrap();
    std::fs::remove_file(server.path("Edited.md")).unwrap();
    std::fs::rename(server.path("new"), server.path("Edited.md")).unwrap();
    std::fs::remove_file(server.path("Deleted.md")).unwrap();
    server.refresh().await;
    assert_eq!(server.text("Edited.md"), "Mine");
    let error = server.file("Edited.md").await["source"]["error"].clone();
    assert!(error.as_str().unwrap().starts_with("This copy was changed in the project"), "{error}");
    assert!(!server.path("Deleted.md").exists());

    // A new file of that name is the project's own.
    let made = json!({ "path": "Deleted.md", "content": "Mine" });
    server.files("CreateFile", made).await;
    server.refresh().await;
    assert_eq!(server.file("Deleted.md").await["source"], Value::Null);
    assert_eq!(server.text("Deleted.md"), "Mine");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_disconnected_account_leaves_its_copies() {
    let server = Server::start().await;
    let file = server.mock.state().put_file(&PERSONAL, None, "Brief.md", b"One");
    let account = server.connect().await;
    let source = json!({ "accountId": account, "storageFileId": file });
    server.add("", source.clone()).await;
    server.front.rpc("ShareService/DeleteStorageAccount", json!({ "id": account })).await;
    server.refresh().await;
    let kept = server.file("Brief.md").await;
    let error = "The storage account isn't connected. Connect it again.";
    assert_eq!(kept["source"]["error"], error, "{kept}");
    assert_eq!(server.text("Brief.md"), "One");
    assert_eq!(server.add("other", source).await["code"], "failed_precondition");

    // Connected again, it goes on.
    server.mock.state().change_file(&file, b"Two");
    assert_eq!(server.connect().await, account);
    server.refresh().await;
    assert_eq!(server.text("Brief.md"), "Two");
    assert_eq!(server.file("Brief.md").await["source"]["error"], Value::Null);
}

#[tokio::test(flavor = "multi_thread")]
async fn an_artifact_is_followed_too() {
    let server = Server::start().await;
    let store = CanvasStore::new(server.dir.path().to_str().unwrap());
    let made = r#"{"workspaceId":"repo","type":"markdown","title":"Plan: a/b","content":"One","editor":"user"}"#;
    let now = "2026-12-24T00:00:00.000Z";
    let record = store.create_canvas(&Json::parse(made).unwrap(), now).unwrap();
    let id = field_str(Some(&record), "id").unwrap();
    let document = URL_SAFE_NO_PAD.encode(json!(["a", "repo", id]).to_string());
    let added = server.add("", json!({ "documentId": document })).await["file"].clone();
    assert_eq!(
        (&added["path"], &added["source"]["documentId"]),
        (&json!("Plan a b.md"), &json!(document))
    );
    let change = Json::parse(r#"{"content":"Two"}"#).unwrap();
    edits::save(&store, "repo", id, &change, now).unwrap();
    server.refresh().await;
    assert_eq!(server.text("Plan a b.md"), "Two");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_source_that_cannot_be_added_is_refused() {
    let server = Server::start().await;
    let folder = server.mock.state().put_folder(&PERSONAL, None, "Launch");
    let account = server.connect().await;
    for (source, code) in [
        (json!({}), "invalid_argument"),
        (json!({ "accountId": account }), "invalid_argument"),
        (json!({ "accountId": account, "storageFileId": folder }), "invalid_argument"),
        (json!({ "accountId": account, "storageFileId": "gone" }), "not_found"),
        (json!({ "accountId": "other", "storageFileId": "x" }), "failed_precondition"),
        (json!({ "documentId": "x" }), "invalid_argument"),
    ] {
        assert_eq!(server.add("", source.clone()).await["code"], code, "{source}");
    }
    let file = server.mock.state().put_file(&PERSONAL, None, "Brief.md", b"One");
    let source = json!({ "accountId": account, "storageFileId": file });
    assert_eq!(server.add("../out", source.clone()).await["code"], "invalid_argument");
    let elsewhere = json!({
        "root": { "kind": "ROOT_KIND_REPO", "id": "repo" }, "path": "x", "source": source,
    });
    let refused = server.front.rpc("FileService/CreateFile", elsewhere).await;
    assert_eq!(refused["code"], "invalid_argument");
}
