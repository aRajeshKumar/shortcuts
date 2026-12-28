use std::sync::atomic::{AtomicBool, Ordering};

use super::*;

struct TestHost {
    record: Mutex<Js>,
    busy: AtomicBool,
    parked_client: AtomicBool,
    fail_before_move: bool,
    wait: Option<(Arc<tokio::sync::Notify>, Arc<tokio::sync::Notify>)>,
    #[cfg(windows)]
    child: Mutex<Option<std::process::Child>>,
}

impl Host for TestHost {
    fn call<'a>(&'a self, op: &'a str, args: Vec<Js>) -> HostFuture<'a> {
        Box::pin(async move {
            match op {
                "record" => Ok(lock(&self.record).clone()),
                "putRecord" => {
                    *lock(&self.record) = args[0].clone();
                    Ok(Js::Undef)
                }
                "now" => Ok(Js::str("2026-01-01T00:00:00.000Z")),
                "isBusy" => Ok(Js::Bool(self.busy.load(Ordering::SeqCst))),
                "git" => {
                    let list = string_list(&args[0]);
                    let list: Vec<&str> = list.iter().map(String::as_str).collect();
                    moving::tests::run(Path::new(&args[1].js_string()), &list, &[])
                        .map(Js::Str)
                        .map_err(ToolError::new)
                }
                "beforeMove" => {
                    let root = text(&args[0], "rootPath");
                    assert!(Path::new(&root).exists());
                    if self.fail_before_move {
                        return Err(ToolError::new("cleanup failed"));
                    }
                    if let Some((started, finished)) = &self.wait {
                        started.notify_one();
                        finished.notified().await;
                    }
                    assert!(self.parked_client.swap(false, Ordering::SeqCst));
                    #[cfg(windows)]
                    if let Some(mut child) = lock(&self.child).take() {
                        child.kill().map_err(|error| ToolError::new(error.to_string()))?;
                        child.wait().map_err(|error| ToolError::new(error.to_string()))?;
                    }
                    Ok(Js::Undef)
                }

                _ => Ok(Js::Undef),
            }
        })
    }
}

#[tokio::test]
async fn unpushed_commits_refuse_before_a_parked_client_is_ended() {
    let temp = tempfile::tempdir().unwrap();
    moving::tests::remote(temp.path());
    let computer =
        moving::tests::Computer::new(temp.path(), "home", "sb123456789abc", "coc/task").await;
    fs::write(computer.app().join("a.txt"), "unpublished\n").unwrap();
    moving::tests::git(&computer.app(), &["add", "a.txt"]);
    moving::tests::git(&computer.app(), &["commit", "-q", "-m", "unpublished"]);
    let record = computer.engine.0.record("sb123456789abc").await.unwrap().unwrap();
    let host = TestHost {
        record: Mutex::new(record),
        busy: AtomicBool::new(false),
        parked_client: AtomicBool::new(true),
        fail_before_move: false,
        wait: None,
        #[cfg(windows)]
        child: Mutex::new(None),
    };
    let engine = Engine::new(temp.path().join("data").to_string_lossy().into_owned(), host);
    let args = Js::obj(vec![("id", Js::str("sb123456789abc"))]);
    let error = engine.call("release", args).await.unwrap_err();
    assert!(error.message.contains("never pushed"), "{}", error.message);
    assert!(engine.0.host.parked_client.load(Ordering::SeqCst));
    assert!(computer.app().exists());
}

#[tokio::test]
async fn close_ends_a_parked_client_only_after_refusal_checks() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("sb123456789abc");
    fs::create_dir(&root).unwrap();
    let record = Js::obj(vec![
        ("id", Js::str("sb123456789abc")),
        ("workspaceId", Js::str("sandbox-sb123456789abc")),
        ("rootPath", Js::Str(root.to_string_lossy().into_owned())),
        ("status", Js::str("ready")),
        ("repos", Js::Arr(vec![])),
    ]);
    let started = Arc::new(tokio::sync::Notify::new());
    let finished = Arc::new(tokio::sync::Notify::new());
    let host = TestHost {
        record: Mutex::new(record),
        busy: AtomicBool::new(true),
        parked_client: AtomicBool::new(true),
        fail_before_move: false,
        wait: Some((started.clone(), finished.clone())),
        #[cfg(windows)]
        child: Mutex::new(None),
    };
    let engine = Engine::new(temp.path().join("data").to_string_lossy().into_owned(), host);
    let args = Js::obj(vec![
        ("id", Js::str("sb123456789abc")),
        ("options", Js::obj(vec![("force", Js::Bool(true))])),
    ]);
    assert!(engine.call("release", args.clone()).await.is_err());
    assert!(engine.0.host.parked_client.load(Ordering::SeqCst));
    assert!(root.exists());

    engine.0.host.busy.store(false, Ordering::SeqCst);
    let closing = {
        let engine = engine.clone();
        tokio::spawn(async move { engine.call("release", args).await })
    };
    started.notified().await;
    assert!(root.exists());
    assert!(engine.0.host.parked_client.load(Ordering::SeqCst));
    finished.notify_one();
    closing.await.unwrap().unwrap();
    assert!(!engine.0.host.parked_client.load(Ordering::SeqCst));
    assert!(!root.exists());
    engine.call("settleDeletes", Js::Undef).await.unwrap();
}

#[tokio::test]
async fn close_continues_if_resource_cleanup_fails() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("sb123456789abc");
    fs::create_dir(&root).unwrap();
    let record = Js::obj(vec![
        ("id", Js::str("sb123456789abc")),
        ("workspaceId", Js::str("sandbox-sb123456789abc")),
        ("rootPath", Js::Str(root.to_string_lossy().into_owned())),
        ("status", Js::str("ready")),
        ("repos", Js::Arr(vec![])),
    ]);
    let host = TestHost {
        record: Mutex::new(record),
        busy: AtomicBool::new(false),
        parked_client: AtomicBool::new(true),
        fail_before_move: true,
        wait: None,
        #[cfg(windows)]
        child: Mutex::new(None),
    };
    let engine = Engine::new(temp.path().join("data").to_string_lossy().into_owned(), host);
    let options = Js::obj(vec![("force", Js::Bool(true))]);
    engine
        .call("release", Js::obj(vec![("id", Js::str("sb123456789abc")), ("options", options)]))
        .await
        .unwrap();
    assert!(!root.exists());
    engine.call("settleDeletes", Js::Undef).await.unwrap();
}

#[cfg(windows)]
#[tokio::test]
async fn close_waits_for_a_child_whose_current_directory_is_the_sandbox() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("sb123456789abc");
    fs::create_dir(&root).unwrap();
    let child = std::process::Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-Command", "Start-Sleep -Seconds 60"])
        .current_dir(&root)
        .spawn()
        .unwrap();
    let record = Js::obj(vec![
        ("id", Js::str("sb123456789abc")),
        ("workspaceId", Js::str("sandbox-sb123456789abc")),
        ("rootPath", Js::Str(root.to_string_lossy().into_owned())),
        ("status", Js::str("ready")),
        ("repos", Js::Arr(vec![])),
    ]);
    let host = TestHost {
        record: Mutex::new(record),
        busy: AtomicBool::new(false),
        parked_client: AtomicBool::new(true),
        fail_before_move: false,
        wait: None,
        child: Mutex::new(Some(child)),
    };
    let engine = Engine::new(temp.path().join("data").to_string_lossy().into_owned(), host);
    let options = Js::obj(vec![("force", Js::Bool(true))]);
    engine
        .call("release", Js::obj(vec![("id", Js::str("sb123456789abc")), ("options", options)]))
        .await
        .unwrap();
    assert!(!root.exists());
    engine.call("settleDeletes", Js::Undef).await.unwrap();
}
