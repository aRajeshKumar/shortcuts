//! Which chat a commit, a pull request or a note belongs to.

use coc_native_core::sqlite::Database;
use coc_native_core::store::chat_bindings::{BoundTo, ChatBinding, ChatBindings};
use coc_native_core::store::{note_chat, schema};

use crate::chat_database;

fn database() -> Database {
    let database = chat_database::open();
    schema::initialize(&database).unwrap();
    database
}

fn bindings(to: BoundTo) -> ChatBindings {
    ChatBindings::new(database(), to)
}

/// What a scope has, as `key=chat`, by key.
fn listed(found: Vec<ChatBinding>) -> Vec<String> {
    let mut found: Vec<_> = found.iter().map(|b| format!("{}={}", b.key, b.task_id)).collect();
    found.sort();
    found
}

const JANUARY: &str = "2024-01-01T00:00:00.000Z";
const JUNE: &str = "2024-06-01T00:00:00.000Z";

#[test]
fn a_binding_belongs_to_its_scope_and_the_last_one_wins() {
    for to in [BoundTo::Commit, BoundTo::PullRequest] {
        let store = bindings(to);
        assert!(store.list("one").unwrap().is_empty());
        store.bind("one", "a", "task-1", JANUARY).unwrap();
        store.bind("one", "b", "task-2", JANUARY).unwrap();
        store.bind("two", "a", "task-3", JANUARY).unwrap();
        store.bind("one", "a", "task-4", JUNE).unwrap();
        assert_eq!(listed(store.list("one").unwrap()), ["a=task-4", "b=task-2"]);
        assert_eq!(listed(store.list("two").unwrap()), ["a=task-3"]);
        assert_eq!(store.get("one", "a").unwrap().unwrap().created_at, JUNE);
        assert!(store.unbind("one", "a").unwrap());
        assert!(!store.unbind("one", "a").unwrap());
        assert_eq!(store.get("one", "a").unwrap(), None);
        assert_eq!(listed(store.list("two").unwrap()), ["a=task-3"]);
    }
}

#[test]
fn a_chat_finds_its_pull_requests_in_one_scope() {
    let store = bindings(BoundTo::PullRequest);
    store.bind("here", "142", "task-1", JANUARY).unwrap();
    store.bind("here", "143", "task-1", JANUARY).unwrap();
    store.bind("here", "144", "task-2", JANUARY).unwrap();
    store.bind("there", "150", "task-1", JANUARY).unwrap();
    let of = |scope, task| listed(store.list_by_task(scope, task).unwrap());
    assert_eq!(of("here", "task-1"), ["142=task-1", "143=task-1"]);
    assert_eq!(of("there", "task-1"), ["150=task-1"]);
    store.bind("here", "142", "task-2", JUNE).unwrap();
    assert_eq!(of("here", "task-1"), ["143=task-1"]);
    assert_eq!(of("here", "task-2"), ["142=task-2", "144=task-2"]);
}

#[test]
fn an_amended_commit_takes_its_chat_along() {
    let store = bindings(BoundTo::Commit);
    store.bind("ws", "old", "task-old", JANUARY).unwrap();
    store.bind("ws", "new", "task-new", JUNE).unwrap();
    assert!(!store.rebind("ws", "missing", "new").unwrap());
    assert!(store.rebind("ws", "new", "new").unwrap());
    assert_eq!(listed(store.list("ws").unwrap()), ["new=task-new", "old=task-old"]);
    assert!(store.rebind("ws", "old", "new").unwrap());
    assert_eq!(listed(store.list("ws").unwrap()), ["new=task-old"]);
    assert_eq!(store.get("ws", "new").unwrap().unwrap().created_at, JANUARY);
}

#[test]
fn older_scopes_move_into_the_new_one_for_good() {
    let store = bindings(BoundTo::PullRequest);
    let old = |ids: &[&str]| ids.iter().map(|id| id.to_string()).collect::<Vec<_>>();
    store.bind("origin", "1", "kept", JANUARY).unwrap();
    store.bind("ws-a", "1", "legacy", JUNE).unwrap();
    store.bind("ws-a", "2", "older", JANUARY).unwrap();
    store.bind("ws-b", "2", "newer", JUNE).unwrap();
    store.bind("ws-a", "3", "only", JANUARY).unwrap();
    store.migrate("origin", &old(&["  ", "origin"])).unwrap();
    assert_eq!(listed(store.list("origin").unwrap()), ["1=kept"]);

    store.migrate("origin", &old(&["ws-a", "ws-b", "ws-a"])).unwrap();
    assert_eq!(listed(store.list("origin").unwrap()), ["1=kept", "2=newer", "3=only"]);
    assert_eq!(store.get("origin", "2").unwrap().unwrap().created_at, JUNE);
    assert!(store.list("ws-a").unwrap().is_empty() && store.list("ws-b").unwrap().is_empty());

    // A binding removed afterwards does not come back.
    assert!(store.unbind("origin", "3").unwrap());
    store.migrate("origin", &old(&["ws-a", "ws-b"])).unwrap();
    assert_eq!(store.get("origin", "3").unwrap(), None);
}

#[test]
fn the_same_note_has_its_own_chat_in_each_workspace() {
    let database = database();
    for (workspace, task) in [("ws1", "task-1"), ("ws2", "task-2")] {
        note_chat::bind(&database, workspace, "shared.md", task, JANUARY).unwrap();
    }
    let chat = |workspace| {
        note_chat::get(&database, workspace, "shared.md").unwrap().map(|bound| bound.task_id)
    };
    assert_eq!((chat("ws1"), chat("ws2")), (Some("task-1".into()), Some("task-2".into())));
    assert!(note_chat::unbind(&database, "ws1", "shared.md").unwrap());
    assert_eq!((chat("ws1"), chat("ws2")), (None, Some("task-2".into())));
}
