//! `PullRequestService` in this process, with a stand-in for the rest of the server
//! and a fake GitHub: which calls each request makes to either. The answers are
//! checked in coc's `test/conformance`.

mod common;

use std::sync::{Arc, Mutex};

use axum::http::header::CONTENT_TYPE;
use axum::http::{HeaderMap, Uri};
use axum::Router;
use coc_native_core::sqlite::{Database, Parameters, Value as SqlValue};
use coc_native_core::store::process_ops::insert_process_json;
use common::{Front, NodeAnswer};
use serde_json::{json, Value};

const SCOPE: &str = "/query/pull-request-scope";

type Calls = Arc<Mutex<Vec<String>>>;

/// The rest of the server's `pull-request-scope`: the repo `github` or `ado`; no
/// other id is registered.
fn pull_request_scope(body: &str, data_dir: &str) -> Value {
    let id = serde_json::from_str::<Value>(body).unwrap()["repoId"].as_str().unwrap().to_owned();
    let remote = match id.as_str() {
        "github" => "https://github.com/acme/app.git",
        "ado" => "https://dev.azure.com/acme/web/_git/app",
        // A query that fails.
        "broken" => return serde_json::json!({ "error": { "code": "internal" } }),
        _ => return serde_json::json!({ "result": null }),
    };
    serde_json::json!({ "result": {
        "dataDir": data_dir,
        "tokenStore": {
            "namespace": "test", "file": format!("{data_dir}/tokens.json"),
            "coordinationDirectory": data_dir, "osStore": false,
        },
        "context": { "remoteUrl": remote, "repoId": id },
        "localPath": "", "storageOriginId": id,
    } })
}

/// A front that keeps its data in `data_dir`.
async fn front(data_dir: &str) -> Front {
    let owned = data_dir.to_owned();
    let scope = NodeAnswer::reply(move |body| pull_request_scope(body, &owned).to_string());
    let answers =
        [("data-dir", json!({ "dataDir": data_dir }).into()), ("pull-request-scope", scope)];
    Front::start_answering("PullRequestService", answers).await
}

/// GitHub with one open pull request; answers its address and its calls.
async fn github() -> (String, Calls) {
    let calls = Calls::default();
    let record = Arc::clone(&calls);
    let app = Router::new().fallback(move |uri: Uri, headers: HeaderMap| async move {
        let accept = headers.get("accept").map(|v| v.to_str().unwrap().to_owned());
        let wants_diff = accept.unwrap_or_default().contains("diff");
        let path = uri.path().to_owned();
        let signed_in = headers
            .get("authorization")
            .is_some_and(|value| value.to_str().unwrap().ends_with("fake-token"));
        assert!(signed_in);
        let pull = json!({
            "id": 1, "number": 7, "title": "Seven", "state": "open", "user": { "id": 1, "login": "me" },
            "head": { "sha": "bbb", "ref": "topic" }, "base": { "sha": "aaa", "ref": "main" },
            "created_at": "2026-01-01T00:00:00Z", "updated_at": "2026-01-01T00:00:00Z",
        });
        let body = match path.as_str() {
            "/user" => json!({ "id": 1, "login": "me" }).to_string(),
            "/repos/acme/app/pulls" => json!([pull]).to_string(),
            "/repos/acme/app/pulls/7" if wants_diff => {
                "diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-1\n+2\n".to_owned()
            }
            "/repos/acme/app/pulls/7" => pull.to_string(),
            "/repos/acme/app/issues/7/comments" => json!([
                { "id": 5, "body": "mine", "user": { "id": 1, "login": "me" },
                  "created_at": "2026-01-02T00:00:00Z", "updated_at": "2026-01-02T00:00:00Z" },
                { "id": 6, "body": "theirs", "user": { "id": 2, "login": "bob" },
                  "created_at": "2026-01-03T00:00:00Z", "updated_at": "2026-01-03T00:00:00Z" },
            ])
            .to_string(),
            "/repos/acme/app/issues/7/timeline" => json!([
                { "event": "labeled", "actor": { "id": 1, "login": "me" }, "label": { "name": "ui" },
                  "created_at": "2026-01-02T00:00:00Z" },
                { "event": "subscribed", "actor": { "id": 1, "login": "me" } },
            ])
            .to_string(),
            "/graphql" => json!({ "data": { "repository": { "pullRequest": { "reactionGroups": [
                { "content": "HEART", "viewerHasReacted": true, "reactors": { "totalCount": 1 } },
            ] } } } })
            .to_string(),
            path if path.ends_with("/status") => {
                json!({ "state": "success", "statuses": [] }).to_string()
            }
            path if path.ends_with("/check-runs") => {
                json!({ "total_count": 0, "check_runs": [] }).to_string()
            }
            _ => "[]".to_owned(),
        };
        record
            .lock()
            .unwrap()
            .push(format!("{path}{}", if wants_diff { ".diff" } else { "" }));
        ([(CONTENT_TYPE, "application/json")], body)
    });
    let url = format!("http://{}", common::serve(app).await);
    (url, calls)
}

fn taken(calls: &Calls) -> Vec<String> {
    let mut calls = std::mem::take(&mut *calls.lock().unwrap());
    calls.sort();
    calls
}

/// What the front asked the rest of the server, by path.
fn asked(front: &Front) -> Vec<String> {
    front.node_got().into_iter().map(|(path, _)| path).collect()
}

// One test: the fake GitHub's address is this process's environment.
#[tokio::test]
async fn reads_and_writes_go_to_the_provider_and_only_the_repo_is_nodes() {
    let (url, calls) = github().await;
    std::env::set_var("COC_TEST_GITHUB_API", &url);
    let provider_url = url;
    #[cfg(unix)]
    let azure_cli = common::AzureCli::on_path();
    let data_dir = tempfile::tempdir().unwrap();
    let providers =
        json!({ "github": { "token": "fake-token" }, "ado": { "orgUrl": provider_url } });
    let providers = json!({ "providers": providers }).to_string();
    std::fs::write(data_dir.path().join("providers.json"), providers).unwrap();
    let front = front(data_dir.path().to_str().unwrap()).await;
    let rpc = |method: &'static str, body: Value| {
        let front = &front;
        async move { front.rpc(&format!("PullRequestService/{method}"), body).await }
    };
    let seven = json!({ "repoId": "github", "number": 7 });

    let list = rpc("ListPullRequests", json!({ "repoId": "github" })).await;
    let listed = &list["pullRequests"][0];
    assert_eq!((&listed["number"], &listed["diffStats"]["additions"]), (&json!(7), &json!(1)));
    assert_eq!(taken(&calls), ["/repos/acme/app/pulls", "/repos/acme/app/pulls/7.diff"]);
    assert_eq!(asked(&front), [SCOPE]);

    // The diff is the one the list read; only the detail is new.
    let diff = rpc("GetPullRequestDiff", seven.clone()).await;
    assert!(diff["diff"].as_str().unwrap().contains("+2"));
    assert_eq!(taken(&calls), ["/repos/acme/app/pulls/7"]);
    let pull = rpc("GetPullRequest", seven.clone()).await;
    assert_eq!(pull["pullRequest"]["viewerIsAuthor"], true);
    assert_eq!(taken(&calls), ["/user"]);
    rpc("GetPullRequest", seven.clone()).await;
    assert_eq!(taken(&calls), Vec::<String>::new());
    assert_eq!(asked(&front), [SCOPE; 3]);

    // An edit goes to GitHub, then the detail is read again past the cache.
    let edit = json!({ "repoId": "github", "number": 7, "title": " Eight ", "closed": false });
    let edited = rpc("UpdatePullRequest", edit).await;
    assert_eq!(edited["pullRequest"]["number"], 7, "{edited}");
    let read = taken(&calls);
    assert_eq!(read.iter().filter(|path| *path == "/repos/acme/app/pulls/7").count(), 2);
    let nothing = rpc("UpdatePullRequest", seven.clone()).await;
    assert_eq!(nothing["code"], "invalid_argument", "{nothing}");
    let blank = rpc("UpdatePullRequest", json!({ "repoId": "github", "number": 7, "title": " " }));
    assert_eq!(blank.await["code"], "invalid_argument");
    assert_eq!(taken(&calls), Vec::<String>::new());
    front.node_got();

    // Reviewers are asked, taken back and found on GitHub.
    let ask = json!({ "repoId": "github", "number": 7, "reviewers": ["bob", " bob "] });
    let asked_for = rpc("AddReviewers", ask).await;
    assert!(asked_for.get("code").is_none(), "{asked_for}");
    let read = taken(&calls);
    assert!(read.contains(&"/repos/acme/app/pulls/7/requested_reviewers".to_owned()), "{read:?}");
    assert!(read.contains(&"/repos/acme/app/pulls/7/reviews".to_owned()), "{read:?}");
    let taken_back = json!({ "repoId": "github", "number": 7, "reviewer": "bob" });
    let removed = rpc("RemoveReviewer", taken_back).await;
    assert!(removed.get("code").is_none(), "{removed}");
    taken(&calls);
    let people = rpc("ListPeople", json!({ "repoId": "github", "query": "b" })).await;
    assert!(people.get("code").is_none(), "{people}");
    assert_eq!(taken(&calls), ["/repos/acme/app/assignees"]);
    let none = rpc("AddReviewers", seven.clone()).await;
    assert_eq!(none["code"], "invalid_argument");
    front.node_got();

    // Your own comments are edited and deleted where GitHub keeps them.
    let place = json!({ "repoId": "github", "number": 7, "threadId": "comment-5", "commentId": "comment-5" });
    let mut edit = place.clone();
    edit["body"] = json!("new");
    let edited = rpc("UpdateReviewComment", edit).await;
    assert!(edited["comment"].is_object(), "{edited}");
    let deleted = rpc("DeleteReviewComment", place.clone()).await;
    assert!(deleted.get("code").is_none(), "{deleted}");
    assert_eq!(taken(&calls), ["/repos/acme/app/issues/comments/5"; 2]);
    let blank = rpc("UpdateReviewComment", place).await;
    assert_eq!(blank["code"], "invalid_argument");
    // Each comment says whether the server's own account wrote it.
    let threads = rpc("ListReviewThreads", seven.clone()).await;
    let wrote: Vec<_> = threads["threads"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|thread| thread["comments"].as_array().unwrap().clone())
        .map(|comment| (comment["body"].clone(), comment["viewerWrote"].clone()))
        .collect();
    assert!(wrote.contains(&(json!("mine"), json!(true))), "{threads}");
    assert!(wrote.contains(&(json!("theirs"), Value::Null)), "{threads}");
    taken(&calls);
    // Timeline events come from GitHub's issue timeline, read fresh.
    let events = rpc("ListPullRequestEvents", seven.clone()).await;
    let labeled = &events["events"][0];
    assert_eq!(
        (&labeled["kind"], &labeled["label"]),
        (&json!("labeled"), &json!("ui")),
        "{events}"
    );
    assert_eq!(labeled["actor"]["login"], "me");
    assert_eq!(events["events"].as_array().unwrap().len(), 1);
    assert_eq!(taken(&calls), ["/repos/acme/app/issues/7/timeline"]);
    // Reactions are read in one GraphQL query; a reaction needs both ids or neither.
    let reactions = rpc("ListPullRequestReactions", seven.clone()).await;
    let heart = json!([{ "content": "heart", "count": 1, "viewerReacted": true }]);
    assert_eq!(reactions["description"], heart, "{reactions}");
    assert_eq!(taken(&calls), ["/graphql"]);
    let half = json!({ "repoId": "github", "number": 7, "threadId": "5", "content": "+1", "reacted": true });
    assert_eq!(rpc("SetPullRequestReaction", half).await["code"], "invalid_argument");
    let blank = json!({ "repoId": "github", "number": 7, "reacted": true });
    assert_eq!(rpc("SetPullRequestReaction", blank).await["code"], "invalid_argument");
    assert_eq!(taken(&calls), Vec::<String>::new());
    // Update branch goes to GitHub; a check that isn't there isn't run; GitHub has no
    // branch policies.
    let update = json!({ "repoId": "github", "number": 7, "expectedHeadSha": "bbb" });
    let updated = rpc("UpdatePullRequestBranch", update).await;
    assert!(updated.get("code").is_none(), "{updated}");
    assert!(taken(&calls).contains(&"/repos/acme/app/pulls/7/update-branch".to_owned()));
    let rerun = json!({ "repoId": "github", "number": 7, "checkId": "check-11" });
    assert_eq!(rpc("RerunCheck", rerun).await["code"], "not_found");
    assert_eq!(rpc("RerunCheck", seven.clone()).await["code"], "invalid_argument");
    assert_eq!(rpc("ListBranchPolicies", seven.clone()).await["code"], "unimplemented");
    taken(&calls);
    // A pull request opens from a pushed branch, not into itself.
    let open = json!({ "repoId": "github", "sourceBranch": "feat", "targetBranch": "main", "title": "New" });
    let opened = rpc("CreatePullRequest", open).await;
    assert!(opened.get("code").is_none(), "{opened}");
    assert_eq!(taken(&calls), ["/repos/acme/app/pulls"]);
    let same = json!({ "repoId": "github", "sourceBranch": "main", "targetBranch": " main ", "title": "x" });
    assert_eq!(rpc("CreatePullRequest", same).await["code"], "invalid_argument");
    // Only a comment on lines suggests a change.
    let said = json!({ "repoId": "github", "number": 7, "threadId": "comment-5", "commentId": "comment-5" });
    assert_eq!(rpc("ApplySuggestion", said).await["code"], "failed_precondition");
    assert_eq!(rpc("ApplySuggestion", seven.clone()).await["code"], "invalid_argument");
    assert_eq!(taken(&calls), Vec::<String>::new());
    let review =
        json!({ "repoId": "github", "number": 7, "threadId": "review-9", "commentId": "review-9" });
    let refused = rpc("DeleteReviewComment", review).await;
    assert_eq!(refused["code"], "failed_precondition", "{refused}");
    assert_eq!(taken(&calls), Vec::<String>::new());
    front.node_got();

    // The list of a repo that a page shows is read ahead; the diff of the same
    // commits is not read again.
    front.store("pull_requests/read-ahead", json!({ "repoIds": ["github"] })).await;
    let mut read = Vec::new();
    while read.is_empty() {
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        read = taken(&calls);
    }
    assert_eq!(read, ["/repos/acme/app/pulls"]);
    front.store("pull_requests/read-ahead", json!({ "repoIds": [] })).await;
    front.node_got();

    // What waits for the checks gets them past the caches, with the pull request read
    // before and after them. The rest of the server names the repo, asked for nothing
    // more.
    let ask = |id: &str| {
        let scope = pull_request_scope(
            &json!({ "repoId": id }).to_string(),
            data_dir.path().to_str().unwrap(),
        );
        json!({ "repoId": id, "scope": scope["result"], "number": "7" })
    };
    let answer = front.store("pull_requests/checks", ask("github")).await;
    let checks = &answer["result"];
    assert!(checks.is_object(), "{answer}");
    assert_eq!((&checks["prNumber"], &checks["checks"]), (&json!(7), &json!([])));
    assert_eq!((&checks["headRef"], &checks["checksHeadSha"]), (&json!("topic"), &json!("bbb")));
    let read = taken(&calls);
    assert_eq!(read.iter().filter(|path| *path == "/repos/acme/app/pulls/7").count(), 2);
    assert!(read.iter().any(|path| path.ends_with("/bbb/check-runs")), "{read:?}");
    assert_eq!(asked(&front), Vec::<String>::new());

    // Without a connected account an Azure DevOps repo uses the Azure CLI's
    // active one, and fails when there is none.
    #[cfg(unix)]
    {
        let ado = json!({ "repoId": "ado", "number": 7 });
        let refused = rpc("GetPullRequest", ado.clone()).await;
        assert_eq!(refused["code"], "unauthenticated", "{refused}");
        let refused = front.store("pull_requests/checks", ask("ado")).await;
        assert!(refused["error"]["message"].is_string(), "{refused}");
        assert_eq!(taken(&calls), Vec::<String>::new());
        azure_cli.sign_in("az-fake-token");
        // The fake GitHub takes only that token, and is no Azure DevOps.
        let read = rpc("GetPullRequest", ado.clone()).await;
        assert_ne!(read["code"], "unauthenticated", "{read}");
        assert_ne!(taken(&calls), Vec::<String>::new());
        rpc("ListPullRequests", json!({ "repoId": "ado", "refresh": true })).await;
        assert_ne!(taken(&calls), Vec::<String>::new());
        assert_eq!(asked(&front), [SCOPE; 3]);
    }
    // This front has not opened the chat database.
    assert_eq!(rpc("ListPullRequestChats", seven).await["code"], "unavailable");
    assert_eq!(asked(&front), Vec::<String>::new());
    let gone = rpc("GetPullRequest", json!({ "repoId": "gone", "number": 1 })).await;
    assert_eq!(gone["message"], "Repo gone not found");
    // A failed query is an error, not a call for the rest of the server to answer.
    front.node_got();
    let broken = rpc("GetPullRequest", json!({ "repoId": "broken", "number": 1 })).await;
    assert_eq!(broken["code"], "internal");
    assert_eq!(asked(&front), [SCOPE]);
    assert_eq!(taken(&calls), Vec::<String>::new());
}

#[tokio::test]
async fn keeps_chats_progress_and_recents_by_origin() {
    let front = Front::start("PullRequestService").await;
    let data = tempfile::tempdir().unwrap();
    front.open(data.path()).await;
    let node_side = Database::open(data.path().join("processes.db"), false).unwrap();
    // `clone` is the same repo as `app`; its remote is only in its checkout.
    let checkout = data.path().join("clone");
    std::fs::create_dir_all(&checkout).unwrap();
    for args in [&["init", "-q"][..], &["remote", "add", "origin", "https://github.com/acme/app"]] {
        let git = std::process::Command::new("git").current_dir(&checkout).args(args).status();
        assert!(git.unwrap().success());
    }
    let root = checkout.to_str().unwrap().replace('\'', "''");
    node_side
        .exec(&format!(
            "INSERT INTO workspaces (id, name, root_path, remote_url) VALUES
             ('app', 'App', '/nowhere', 'https://github.com/acme/app.git'),
             ('clone', 'Clone', '{root}', NULL), ('other', 'Other', '/nowhere', NULL);
             INSERT INTO pull_request_chat_bindings (workspace_id, pr_id, task_id, created_at)
             VALUES ('clone', '12', 'old', '2026-01-01T00:00:00.000Z')"
        ))
        .unwrap();
    let chat = json!({
        "id": "queue_seven", "type": "chat", "status": "completed", "promptPreview": "x",
        "fullPrompt": "x", "startTime": "2026-01-01T00:00:00.000Z",
    });
    insert_process_json(&node_side, &chat.to_string(), "[]").unwrap();
    front.node_got();
    let rpc = |method: &'static str, body: Value| {
        let front = &front;
        async move { front.rpc(&format!("PullRequestService/{method}"), body).await }
    };

    let bind = |chat: &str| json!({ "repoId": "app", "number": 7, "chatId": chat });
    assert_eq!(rpc("UpdatePullRequestChat", bind("queue_seven")).await, json!({}));
    let chats = rpc("ListPullRequestChats", json!({ "repoId": "clone" })).await;
    let bound = |at: usize| (&chats["chats"][at]["number"], &chats["chats"][at]["chatId"]);
    assert_eq!(bound(0), (&json!(7), &json!("seven")));
    assert_eq!(bound(1), (&json!(12), &json!("old")), "a row kept under a clone's id moves in");
    assert_eq!(rpc("ListPullRequestChats", json!({ "repoId": "other" })).await, json!({}));
    let of_chat = json!({ "repoId": "app", "chatId": "queue_seven", "number": 12 });
    assert_eq!(rpc("ListPullRequestChats", of_chat).await, json!({}));
    let remote = node_side.prepare("SELECT remote_url FROM workspaces WHERE id = 'clone'");
    let remote = remote.get(&Parameters::Positional(vec![])).unwrap().unwrap();
    let found = SqlValue::Text("https://github.com/acme/app".into());
    assert_eq!(remote.get("remote_url"), Some(&found));

    let mine =
        json!({ "repoId": "app", "number": 7, "headSha": "h1", "reviewedFiles": ["a", "a"] });
    let saved = rpc("UpdateReviewProgress", json!({ "progress": mine })).await;
    assert_eq!(saved["progress"]["reviewedFiles"], json!(["a"]));
    let at = |head: &str| json!({ "repoId": "clone", "number": 7, "headSha": head });
    let read = rpc("GetReviewProgress", at("h1")).await;
    assert_eq!(read["progress"]["reviewedFiles"], json!(["a"]));
    assert_eq!(rpc("GetReviewProgress", at("h2")).await["progress"]["reviewedFiles"], Value::Null);

    let add = json!({ "repoId": "app", "add": { "number": 7, "title": " Seven " } });
    let added = rpc("UpdateRecentPullRequests", add).await;
    assert_eq!(added["pullRequests"][0]["title"], "Seven");
    let listed = rpc("ListRecentPullRequests", json!({ "repoId": "clone" })).await;
    assert_eq!(listed, added);
    let gone = rpc("ListRecentPullRequests", json!({ "repoId": "gone" })).await;
    assert_eq!(
        (&gone["code"], &gone["message"]),
        (&json!("not_found"), &json!("Repo gone not found"))
    );
    assert_eq!(asked(&front), Vec::<String>::new(), "the rest of the server was asked nothing");

    // Starting over archives the chat, which is stored with its queue prefix.
    let fresh = json!({ "repoId": "clone", "number": 7, "archiveBoundChat": true });
    let archived = rpc("UpdatePullRequestChat", fresh.clone()).await;
    assert_eq!(archived["archivedChatId"], "seven");
    let row = node_side.prepare("SELECT archived FROM processes WHERE id = 'queue_seven'");
    let row = row.get(&Parameters::Positional(vec![])).unwrap().unwrap();
    assert_eq!(row.get("archived"), Some(&SqlValue::Integer(1)));
    let told = front.node_got();
    assert!(told.len() == 1 && told[0].0.ends_with("/event/chat-changed"), "{told:?}");
    assert!(told[0].1.contains("queue_seven"));
    assert_eq!(rpc("UpdatePullRequestChat", fresh).await["message"], "Binding not found");
}
