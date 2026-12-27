//! Calls, plain routes and pages end to end through the front.

use std::net::SocketAddr;
use std::sync::{Arc, Mutex};

use crate::common::{self, front_of};
use axum::extract::{Path, Query, State};
use axum::Router;
use bytes::Bytes;
use coc_api::v1::{
    CheckClaudeProxyRequest, GetFileRequest, GetFileResponse, ListReposRequest, ListReposResponse,
    Repo, Root, RootKind,
};
use coc_api::Message;
use coc_server::proxy;
use coc_server::rpc::Upstream;
use coc_server::services::{self, Registry};
use coc_server::stores::Stores;
use http_body_util::{BodyExt, Full};
use hyper::{Method, Request, StatusCode, Uri};
use hyper_util::rt::TokioIo;
use tokio::net::{TcpListener, TcpStream};

/// The path of each request that the other parts of the server got.
type Seen = Arc<Mutex<Vec<String>>>;

const CHECK: &str = "/rpc/coc.v1.SettingService/CheckClaudeProxy";
const LIST_REPOS: &str = "/rpc/coc.v1.ProjectService/ListRepos";
const LIST_FILES: &str = "/rpc/coc.v1.FileService/ListFiles";
const GET_FILE: &str = "/rpc/coc.v1.FileService/GetFile";

/// Stand-ins for the other parts: `ListRepos` answers `repos`, and the rest no
/// JSON.
fn others(repos: Vec<Repo>) -> (Router, Seen) {
    let seen = Seen::default();
    let record = Arc::clone(&seen);
    let app = Router::new().fallback(move |uri: Uri, body: Bytes| async move {
        record.lock().unwrap().push(uri.path().to_owned());
        if uri.path() == LIST_REPOS {
            let ids = ListReposRequest::decode(body).unwrap().ids;
            let repos = repos.into_iter().filter(|repo| ids.contains(&repo.id)).collect();
            ListReposResponse { repos, ..Default::default() }.encode_to_vec()
        } else {
            b"no JSON".to_vec()
        }
    });
    (app, seen)
}

/// A front with one service, which asks `others`.
async fn serving(service: &str, others: Router) -> SocketAddr {
    let node = Upstream::new(others);
    front_of(Registry::serving(&[service], &node, &Stores::default())).await
}

async fn settings() -> SocketAddr {
    serving("SettingService", others(Vec::new()).0).await
}

async fn files(repo: Repo) -> (SocketAddr, Seen) {
    let (others, seen) = others(vec![repo]);
    (serving("FileService", others).await, seen)
}

struct Answer {
    status: StatusCode,
    headers: hyper::HeaderMap,
    body: String,
}

async fn post(addr: SocketAddr, path: &str, headers: &[(&str, &str)], body: Vec<u8>) -> Answer {
    let stream = TcpStream::connect(addr).await.unwrap();
    let (mut sender, conn) =
        hyper::client::conn::http1::handshake(TokioIo::new(stream)).await.unwrap();
    tokio::spawn(conn);
    let mut req = Request::post(path).header("host", addr.to_string());
    for (name, value) in headers {
        req = req.header(*name, *value);
    }
    let res = sender.send_request(req.body(Full::new(Bytes::from(body))).unwrap()).await.unwrap();
    let status = res.status();
    let headers = res.headers().clone();
    let body = res.into_body().collect().await.unwrap().to_bytes();
    Answer { status, headers, body: String::from_utf8_lossy(&body).into_owned() }
}

const JSON: (&str, &str) = ("content-type", "application/json");

#[tokio::test]
async fn a_method_answers_in_the_form_of_its_call() {
    let addr = settings().await;
    let res = post(addr, CHECK, &[JSON], b"{}".to_vec()).await;
    assert_eq!(res.status, StatusCode::BAD_REQUEST);
    assert_eq!(
        res.body,
        r#"{"code":"invalid_argument","message":"Enter the proxy address first."}"#
    );
    assert_eq!(res.headers["content-type"], "application/json");
    assert!(res.headers.get("access-control-allow-origin").is_none());
    assert_eq!(
        res.headers["access-control-allow-methods"],
        "GET, POST, PUT, PATCH, DELETE, OPTIONS"
    );

    let origin = ("origin", "http://localhost:4000");
    let res = post(addr, CHECK, &[JSON, origin], br#"{"baseUrl":"ftp://x"}"#.to_vec()).await;
    assert_eq!(res.status, StatusCode::BAD_REQUEST);
    assert!(res.body.contains("Enter an https:// address"), "{}", res.body);
    assert_eq!(res.headers["access-control-allow-origin"], "http://localhost:4000");
    assert_eq!(res.headers["access-control-allow-credentials"], "true");

    // Binary proto: a port nothing listens on.
    let dead = TcpListener::bind("127.0.0.1:0").await.unwrap().local_addr().unwrap();
    let base_url = format!("http://127.0.0.1:{}", dead.port());
    let body = CheckClaudeProxyRequest { base_url: base_url.clone() }.encode_to_vec();
    let res = post(addr, CHECK, &[("content-type", "application/proto")], body).await;
    assert_eq!(res.status, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(
        res.body,
        format!(
            r#"{{"code":"unavailable","message":"Nothing answered at {base_url}. Check that the proxy is running."}}"#
        )
    );
}

#[tokio::test]
async fn checks_the_proxy_health_address() {
    let addr = settings().await;
    // Something that answers 200 on /health.
    let (app, proxy_seen) = others(Vec::new());
    let proxy = common::serve(app).await;
    let body = format!(r#"{{"baseUrl":"http://127.0.0.1:{}//"}}"#, proxy.port());
    let res = post(addr, CHECK, &[JSON], body.into_bytes()).await;
    assert_eq!((res.status, res.body.as_str()), (StatusCode::OK, "{}"));
    assert_eq!(proxy_seen.lock().unwrap()[0], "/health");
    let res = post(
        addr,
        CHECK,
        &[("content-type", "application/proto")],
        CheckClaudeProxyRequest { base_url: format!("http://localhost:{}", proxy.port()) }
            .encode_to_vec(),
    )
    .await;
    assert_eq!((res.status, res.body.as_str()), (StatusCode::OK, ""));
    assert_eq!(res.headers["content-type"], "application/proto");
}

/// The page's browser keeps the answer from it.
#[tokio::test]
async fn pages_of_other_machines_may_not_read_the_answer() {
    let addr = settings().await;
    for origin in ["http://192.168.1.10:4000", "null"] {
        let res = post(addr, CHECK, &[JSON, ("origin", origin)], b"{}".to_vec()).await;
        assert!(res.body.contains("Enter the proxy address first"), "{}", res.body);
        assert!(!res.headers.contains_key("access-control-allow-origin"), "{origin}");
        assert!(!res.headers.contains_key("access-control-allow-credentials"), "{origin}");
    }
}

/// The answers are those of connect-node, which
/// `rust-front-services.conformance.test.ts` compares.
#[tokio::test]
async fn wrong_calls_are_refused() {
    let addr = settings().await;
    let gzip = ("content-encoding", "gzip");
    type Case<'a> = (Vec<(&'a str, &'a str)>, &'a [u8], u16, &'a str);
    let cases: Vec<Case> = vec![
        (vec![("content-type", "application/connect+json")], b"{}", 415, ""),
        (vec![("content-type", "text/plain")], b"{}", 415, ""),
        (vec![("content-type", "application/grpc-web+proto")], b"{}", 415, ""),
        (vec![JSON, gzip], b"{}", 400, "decompression failed"),
        (vec![JSON, ("content-encoding", "zstd")], b"{}", 501, "supported encodings are gzip,br"),
        (vec![JSON, ("connect-timeout-ms", "soon")], b"{}", 400, "invalid connect timeout"),
        (vec![JSON], br#"{"baseUrl":5}"#, 400, "cannot decode field"),
        (vec![JSON], b"[]", 400, "cannot decode message"),
        (vec![JSON], b"not json", 400, "cannot decode message"),
        (
            vec![("content-type", "application/proto")],
            b"\x0a\x05\xff\xfe\xfd\xfc\xfb",
            500,
            "parse binary",
        ),
    ];
    for (headers, body, status, message) in cases {
        let res = post(addr, CHECK, &headers, body.to_vec()).await;
        assert_eq!(res.status, status, "{headers:?}");
        assert!(res.body.contains(message), "{headers:?}: {}", res.body);
    }
    let big = vec![b' '; services::MAX_BODY as usize + 1];
    let res = post(addr, CHECK, &[JSON], big).await;
    assert_eq!(res.status, StatusCode::PAYLOAD_TOO_LARGE);
}

/// A repo folder removed when dropped.
struct Folder(std::path::PathBuf);

impl Folder {
    fn new(name: &str) -> Folder {
        let path = std::env::temp_dir().join(format!("coc-server-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&path);
        std::fs::create_dir_all(path.join("src")).unwrap();
        std::fs::write(path.join("src/a.txt"), "héllo").unwrap();
        Folder(path)
    }

    fn repo(&self, id: &str) -> Repo {
        let root_path = self.0.to_str().unwrap().to_owned();
        Repo { id: id.to_owned(), root_path, ..Default::default() }
    }
}

impl Drop for Folder {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn paths(seen: &Seen) -> Vec<String> {
    seen.lock().unwrap().drain(..).collect()
}

#[tokio::test]
async fn reads_repo_files_in_the_folder_of_the_repo() {
    let folder = Folder::new("reads");
    let (addr, seen) = files(folder.repo("r")).await;
    let list = |body: &'static str| post(addr, LIST_FILES, &[JSON], body.as_bytes().to_vec());

    let res = list(r#"{"root":{"kind":"ROOT_KIND_REPO","id":"r"},"depth":2}"#).await;
    assert_eq!(res.status, StatusCode::OK);
    assert_eq!(
        res.body,
        r#"{"files":[{"path":"src","name":"src","isDir":true},{"path":"src/a.txt","name":"a.txt","size":"6"}]}"#
    );
    // The folder is asked for on every call.
    let res =
        list(r#"{"root":{"kind":"ROOT_KIND_REPO","id":"r"},"path":"/src/","recursive":true}"#)
            .await;
    assert_eq!(res.body, r#"{"files":[{"path":"src/a.txt","name":"a.txt"}]}"#);
    assert_eq!(paths(&seen), [LIST_REPOS, LIST_REPOS]);

    let root = Root { kind: RootKind::Repo as i32, id: "r".into(), name: String::new() };
    let req = GetFileRequest { root: Some(root), path: "src/a.txt".into(), ..Default::default() };
    let proto = [("content-type", "application/proto")];
    let res = post(addr, GET_FILE, &proto, req.encode_to_vec()).await;
    let res = GetFileResponse::decode(res.body.as_bytes()).unwrap();
    assert_eq!((res.content.as_str(), res.mime_type.as_str()), ("héllo", "text/plain"));
    assert_eq!(res.file.unwrap().size, 6);

    let res = list(r#"{"root":{"kind":"ROOT_KIND_REPO","id":"other"}}"#).await;
    assert_eq!(res.status, StatusCode::NOT_FOUND);
    assert_eq!(res.body, r#"{"code":"not_found","message":"Unknown repo: other"}"#);
    assert_eq!(paths(&seen), [LIST_REPOS, LIST_REPOS]);
}

#[tokio::test]
async fn refuses_paths_that_leave_the_repo() {
    let folder = Folder::new("refuses");
    let (addr, seen) = files(folder.repo("r")).await;
    for path in ["..", "../x", "src/../../x", r"src\\..\\a", "/.."] {
        for method in [LIST_FILES, GET_FILE] {
            let body =
                format!(r#"{{"root":{{"kind":"ROOT_KIND_REPO","id":"r"}},"path":"{path}"}}"#);
            let res = post(addr, method, &[JSON], body.into_bytes()).await;
            assert_eq!(res.status, StatusCode::BAD_REQUEST, "{method} {path}: {}", res.body);
            assert!(res.body.contains("directory traversal not allowed"), "{}", res.body);
        }
    }
    assert!(paths(&seen).is_empty(), "refused before the repo is looked up");
}

#[tokio::test]
async fn every_kind_of_file_request_is_answered() {
    let folder = Folder::new("answered");
    let (addr, _) = files(folder.repo("r")).await;
    for (method, body) in [
        (LIST_FILES, r#"{"root":{"kind":"ROOT_KIND_NOTES","id":"r"}}"#),
        (LIST_FILES, r#"{"root":{"kind":"ROOT_KIND_PROJECT_FILES","id":"r"}}"#),
        (LIST_FILES, r#"{"root":{"kind":"ROOT_KIND_TASKS","id":"r"}}"#),
        (LIST_FILES, r#"{"root":{"kind":"ROOT_KIND_ARTIFACTS","id":"r"}}"#),
        (LIST_FILES, r#"{"root":{"kind":"ROOT_KIND_REPO","id":"r"},"noteChats":true}"#),
        (LIST_FILES, r#"{"root":{"kind":"ROOT_KIND_REPO","id":"r"},"recursive":true}"#),
        (LIST_FILES, r#"{"root":{"kind":"ROOT_KIND_REPO","id":"r"},"path":"/.","recursive":true}"#),
        (LIST_FILES, "{}"),
        (LIST_FILES, r#"{"root":{"kind":"ROOT_KIND_REPO"}}"#),
        // A kind this version of the messages does not have.
        (LIST_FILES, r#"{"root":{"kind":99,"id":"r"}}"#),
        (GET_FILE, r#"{"root":{"kind":"ROOT_KIND_REPO","id":"r"},"path":"/"}"#),
        (
            GET_FILE,
            r#"{"root":{"kind":"ROOT_KIND_REPO","id":"r"},"path":"a","view":"FILE_VIEW_PREVIEW"}"#,
        ),
        (GET_FILE, r#"{"root":{"kind":"ROOT_KIND_SERVER"},"path":"/etc/hosts"}"#),
        ("/rpc/coc.v1.FileService/UpdateFile", r#"{"root":{"kind":"ROOT_KIND_NOTES","id":"r"}}"#),
        ("/rpc/coc.v1.FileService/RevealFile", r#"{"root":{"kind":"ROOT_KIND_REPO","id":"r"}}"#),
    ] {
        let res = post(addr, method, &[JSON], body.as_bytes().to_vec()).await;
        assert!(!res.body.is_empty(), "{body}");
    }
}

#[tokio::test]
async fn a_repo_folder_needs_the_list_of_repos() {
    let body = br#"{"root":{"kind":"ROOT_KIND_REPO","id":"r"}}"#.to_vec();
    let broken = Router::new().fallback(|| async { "no message" });
    let addr = serving("FileService", broken).await;
    let res = post(addr, LIST_FILES, &[JSON], body).await;
    assert_eq!(res.status, StatusCode::INTERNAL_SERVER_ERROR);
    assert!(res.body.contains("looking up the repo folder failed"), "{}", res.body);
}

#[tokio::test]
async fn a_plain_route_takes_only_its_own_requests() {
    let mut registry = Registry::default();
    let handler = |State(greeting): State<&'static str>,
                   Path((a, b)): Path<(String, String)>,
                   Query(query): Query<Vec<(String, String)>>,
                   proxy::Whole(body): proxy::Whole| async move {
        format!("{greeting} {a} {b} {query:?} {}", body.len())
    };
    registry.serve(Method::POST, "/api/x/{a}/y/{b}", handler, "hello");
    assert_eq!(registry.methods(), ["POST /api/x/{a}/y/{b}"]);
    let tally = registry.tally();
    let addr = front_of(registry).await;

    let origin = ("origin", "http://localhost:4000");
    let res = post(addr, "/api/x/a%2Fb/y/c?q=1&q=2", &[origin], b"four".to_vec()).await;
    assert_eq!(res.body, r#"hello a/b c [("q", "1"), ("q", "2")] 4"#);
    assert_eq!(res.headers["access-control-allow-origin"], "http://localhost:4000");
    assert_eq!(res.headers["access-control-allow-headers"], "Authorization, Content-Type");
    // More than axum takes unless told otherwise.
    let res = post(addr, "/api/x/a/y/c", &[], vec![b' '; 3 << 20]).await;
    assert_eq!(res.body, "hello a c [] 3145728");
    let big = vec![b' '; services::MAX_BODY as usize + 1];
    let res = post(addr, "/api/x/a/y/c", &[], big).await;
    assert_eq!(res.status, StatusCode::PAYLOAD_TOO_LARGE);
    assert_eq!(tally.summary().unwrap(), "3 calls (POST /api/x/{a}/y/{b} 3)");

    for path in ["/api/x/a/y/c/", "/api/x/a/y", "/api/x/a/z/c"] {
        let res = post(addr, path, &[origin], Vec::new()).await;
        assert_eq!(res.status, StatusCode::NOT_FOUND, "{path}");
        assert_eq!(res.body, format!(r#"{{"error":"API route not found: {path}"}}"#));
        assert_eq!(res.headers["access-control-allow-origin"], "http://localhost:4000");
    }
    for (path, status) in [("/a/b", 404), ("/%", 400), ("/rpc/coc.v1.X/Y", 404)] {
        assert_eq!(post(addr, path, &[], Vec::new()).await.status, status, "{path}");
    }
    let upgrade = [("connection", "upgrade"), ("upgrade", "other")];
    let res = post(addr, "/api/x/a/y/c", &upgrade, Vec::new()).await;
    assert_eq!(res.status, StatusCode::NOT_FOUND);
    assert!(tally.summary().is_none());
}

#[tokio::test]
async fn other_methods_of_a_plain_route_are_refused() {
    let mut registry = Registry::default();
    registry.serve(Method::GET, "/api/x", || async { "here" }, ());
    let addr = front_of(registry).await;
    for (method, status) in
        [("GET", 200), ("HEAD", 404), ("POST", 404), ("OPTIONS", 204), ("DELETE", 404)]
    {
        let url = format!("http://{addr}/api/x");
        let method = reqwest::Method::from_bytes(method.as_bytes()).unwrap();
        let asked = reqwest::Client::new().request(method.clone(), url).send().await.unwrap();
        assert_eq!(asked.status(), status, "{method}");
        assert_eq!(asked.headers().get("allow"), None, "{method}");
    }
}

/// `/mcp` has every method, also `HEAD`, and no page may read it. The
/// dashboard is at each address that no API has.
#[tokio::test]
async fn programs_and_pages_are_answered_in_their_own_way() {
    let mut registry = Registry::default();
    for method in [Method::GET, Method::HEAD] {
        registry.serve_programs(
            method,
            "/mcp",
            |method: Method| async move { method.to_string() },
            (),
        );
    }
    registry.serve_pages(|uri: hyper::Uri| async move { format!("page {}", uri.path()) }, ());
    assert_eq!(registry.methods(), ["GET /*", "GET /mcp", "HEAD /mcp"]);
    let addr = front_of(registry).await;
    let ask = |method: reqwest::Method, path: &'static str| async move {
        let asked = reqwest::Client::new().request(method, format!("http://{addr}{path}"));
        let res = asked.header("origin", "http://localhost:4000").send().await.unwrap();
        let headers = res.headers().clone();
        let length = headers["content-length"].to_str().unwrap().to_owned();
        let for_pages = headers.contains_key("access-control-allow-origin");
        (length, for_pages, res.text().await.unwrap())
    };
    let answer = |length: &str, for_pages, body: &str| (length.into(), for_pages, body.into());
    assert_eq!(ask(reqwest::Method::GET, "/mcp").await, answer("3", false, "GET"));
    assert_eq!(ask(reqwest::Method::HEAD, "/mcp").await, answer("4", false, ""));
    assert_eq!(ask(reqwest::Method::GET, "/a/b").await, answer("9", true, "page /a/b"));
    assert_eq!(ask(reqwest::Method::HEAD, "/a/b").await, answer("9", true, ""));
}
