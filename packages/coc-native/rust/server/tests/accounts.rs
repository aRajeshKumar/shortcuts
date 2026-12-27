//! The connected accounts served by the front: the
//! `SettingService` account methods. The answers are kept in the snapshots of coc's
//! `rust-front-accounts.conformance.test.ts`.

use crate::common::Front;
use serde_json::{json, Value};

fn account(login: &str) -> Value {
    json!({
        "id": login, "provider": "github", "host": "github.com", "login": login,
        "source": "pat", "scopes": ["repo"], "addedAt": "then",
    })
}

async fn start(dir: &tempfile::TempDir) -> Front {
    let front = Front::start("SettingService").await;
    front.open_files("accounts", dir.path());
    front
}

#[tokio::test]
async fn the_list_is_answered_here_and_node_hears_of_changes() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("accounts.json");
    let front = Front::start("SettingService").await;
    front.open_files("accounts", dir.path());
    front.node_got();
    assert_eq!(front.rpc("SettingService/ListAccounts", json!({})).await, json!({}));

    let stored = json!({
        "version": 1, "accounts": [account("me"), account("you")],
        "defaults": { "github.com": "me" },
    });
    std::fs::write(&file, stored.to_string()).unwrap();
    let listed = front.rpc("SettingService/ListAccounts", json!({})).await;
    assert_eq!(listed["accounts"][0]["isDefault"], true);
    assert_eq!(listed["accounts"][1]["login"], "you");
    assert!(front.node_got().is_empty());

    let update =
        |id: &str| json!({ "account": { "id": id, "isDefault": true }, "updateMask": "isDefault" });
    assert_eq!(
        front.rpc("SettingService/UpdateAccount", update("you")).await["account"]["isDefault"],
        true
    );
    let changed = ("/event/accounts-changed".to_owned(), "{}".to_owned());
    assert_eq!(front.node_got(), [changed]);
    let gone = front.rpc("SettingService/UpdateAccount", update("none")).await;
    assert_eq!(gone, json!({ "code": "not_found", "message": "Unknown account" }));
}

#[tokio::test]
async fn an_unknown_sign_in_is_an_error_here() {
    let dir = tempfile::tempdir().unwrap();
    let front = start(&dir).await;
    for method in ["GetAccountSignIn", "DeleteAccountSignIn"] {
        let refused = front.rpc(&format!("SettingService/{method}"), json!({ "id": "x" })).await;
        assert_eq!(refused, json!({ "code": "not_found", "message": "Unknown sign-in" }));
    }
    assert!(front.node_got().is_empty());
}

#[tokio::test]
async fn a_damaged_file_is_an_error_here_and_node_hears_of_damage_and_repair() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("accounts.json");
    let front = start(&dir).await;
    let changed = ("/event/accounts-changed".to_owned(), "{}".to_owned());

    std::fs::write(&file, "{").unwrap();
    let requests = [
        ("ListAccounts", json!({})),
        ("ListAccounts", json!({ "verify": true })),
        (
            "UpdateAccount",
            json!({ "account": { "id": "me", "isDefault": true }, "updateMask": "isDefault" }),
        ),
        ("CreateAccount", json!({ "githubToken": { "token": "ghp_x" } })),
        ("DeleteAccount", json!({ "id": "me" })),
        ("CheckAccountAccess", json!({ "id": "me" })),
    ];
    for (method, request) in requests {
        let refused = front.rpc(&format!("SettingService/{method}"), request).await;
        assert_eq!(refused["code"], "internal", "{method}: {refused}");
        assert!(refused["message"].as_str().unwrap().contains("is damaged"), "{method}: {refused}");
    }
    assert_eq!(std::fs::read_to_string(&file).unwrap(), "{");
    // Told once, not for every refused call.
    assert_eq!(front.node_got(), std::slice::from_ref(&changed));

    std::fs::remove_file(&file).unwrap();
    for _ in 0..2 {
        assert_eq!(front.rpc("SettingService/ListAccounts", json!({})).await, json!({}));
    }
    assert_eq!(front.node_got(), [changed]);
}

#[tokio::test]
async fn an_entry_that_cannot_be_read_is_an_error() {
    let dir = tempfile::tempdir().unwrap();
    let front = start(&dir).await;
    let file = json!({ "accounts": [], "rules": [{ "pattern": 5 }] });
    std::fs::write(dir.path().join("accounts.json"), file.to_string()).unwrap();
    let refused = front.rpc("SettingService/ListAccounts", json!({})).await;
    assert_eq!(refused["message"], "accounts.json has an entry that can't be read", "{refused}");
}

#[tokio::test]
async fn account_methods_say_when_the_store_is_not_open() {
    let front = Front::start("SettingService").await;
    for (method, request) in [
        ("ListAccounts", json!({})),
        ("CreateAccount", json!({ "githubToken": { "token": "ghp_x" } })),
        ("CreateAccount", json!({ "githubSignIn": {} })),
        ("CreateAccount", json!({ "githubCliImport": {} })),
        ("CheckAccountAccess", json!({ "id": "me" })),
        (
            "UpdateAccount",
            json!({ "account": { "id": "me", "isDefault": true }, "updateMask": "isDefault" }),
        ),
        ("DeleteAccount", json!({ "id": "me" })),
    ] {
        let answer = front.rpc(&format!("SettingService/{method}"), request).await;
        assert_eq!(answer["code"], "unavailable", "{method}: {answer}");
    }
}
