//! Ephemeral control grants and the latest helper image of an active turn.
//! No provider sessions or desktop contents are retained after the turn.

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, LazyLock, Mutex, Weak};
use std::time::{Duration, Instant};

use serde_json::Value;

type Key = (String, String);
static ACTIVE: LazyLock<Mutex<HashMap<Key, Weak<Control>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));
const MAX_IMAGE: usize = 4 * 1024 * 1024;
const IMAGE_TTL: Duration = Duration::from_secs(30);

#[derive(Default)]
struct View {
    active: bool,
    approved: bool,
    image: Option<(String, String, Instant)>,
    calls: HashSet<String>,
}

pub(crate) struct Control {
    key: Key,
    pub(crate) all_apps: tokio::sync::Mutex<bool>,
    view: Mutex<View>,
}

pub(crate) struct Snapshot {
    pub active: bool,
    pub approved: bool,
    pub mime_type: String,
    pub image: String,
}

impl Control {
    pub(crate) fn begin(workspace: String, chat: String) -> Arc<Self> {
        let control = Arc::new(Self {
            key: (workspace, chat),
            all_apps: tokio::sync::Mutex::new(false),
            view: Mutex::new(View { active: true, ..View::default() }),
        });
        ACTIVE
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(control.key.clone(), Arc::downgrade(&control));
        control
    }

    pub(crate) fn approved(&self) {
        let mut view = self.view.lock().unwrap_or_else(|e| e.into_inner());
        view.approved = view.active;
    }

    pub(crate) fn revoke(&self) {
        *self.view.lock().unwrap_or_else(|e| e.into_inner()) = View::default();
    }

    pub(crate) fn event(&self, kind: &str, data: &Value) {
        let Some(id) = data["toolCallId"].as_str() else { return };
        let mut view = self.view.lock().unwrap_or_else(|e| e.into_inner());
        if !view.active {
            return;
        }
        if kind == "tool.execution_start" {
            if matches!(
                data["toolName"].as_str(),
                Some("computer-use-exec_js" | "computer-use.exec_js")
            ) && view.calls.len() < 64
            {
                view.calls.insert(id.to_owned());
            }
        } else if kind == "tool.execution_complete" && view.calls.remove(id) && view.approved {
            let result = &data["result"];
            for key in ["contents", "binaryResultsForLlm"] {
                for image in result[key].as_array().into_iter().flatten() {
                    let mime = image["mimeType"].as_str().unwrap_or_default();
                    let Some(bytes) = image["data"].as_str() else { continue };
                    if image["type"] == "image"
                        && matches!(mime, "image/png" | "image/jpeg")
                        && bytes.len() <= MAX_IMAGE
                    {
                        view.image = Some((mime.into(), bytes.into(), Instant::now()));
                    }
                }
            }
        }
    }
}

impl Drop for Control {
    fn drop(&mut self) {
        let mut active = ACTIVE.lock().unwrap_or_else(|e| e.into_inner());
        if active.get(&self.key).is_some_and(|entry| std::ptr::eq(entry.as_ptr(), self)) {
            active.remove(&self.key);
        }
    }
}

pub(crate) fn snapshot(workspace: &str, chat: &str) -> Snapshot {
    let control = ACTIVE
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(&(workspace.into(), chat.into()))
        .and_then(Weak::upgrade);
    let Some(control) = control else {
        return Snapshot {
            active: false,
            approved: false,
            mime_type: String::new(),
            image: String::new(),
        };
    };
    let view = control.view.lock().unwrap_or_else(|e| e.into_inner());
    let (mime_type, image) = view
        .image
        .as_ref()
        .filter(|(_, _, at)| at.elapsed() < IMAGE_TTL)
        .map(|(mime, image, _)| (mime.clone(), image.clone()))
        .unwrap_or_default();
    Snapshot { active: view.active, approved: view.approved, mime_type, image }
}

/// Accept only the helper's app-access form, never a generic MCP or URL prompt.
pub(crate) fn app_request(request: &Value) -> Option<&str> {
    let message = request["message"].as_str()?;
    let app = message.strip_prefix("Copilot Computer Use wants to use ")?.strip_suffix('.')?;
    let schema = &request["requestedSchema"];
    let choices = schema["properties"]["choice"]["enum"].as_array()?;
    (request["elicitationSource"] == "computer-use"
        && request["url"].is_null()
        && request["mode"].as_str().is_none_or(|mode| mode == "form")
        && schema["type"] == "object"
        && schema["properties"].as_object()?.len() == 1
        && schema["properties"]["choice"]["type"] == "string"
        && choices.iter().any(|choice| choice == "allow")
        && choices.iter().all(|choice| choice == "allow" || choice == "always")
        && !app.trim().is_empty()
        && message.len() <= 4096)
        .then_some(message)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn form() -> Value {
        json!({"elicitationSource":"computer-use","message":"Copilot Computer Use wants to use Calculator.",
            "requestedSchema":{"type":"object","properties":{"choice":{"type":"string","enum":["allow","always"]}}}})
    }

    #[test]
    fn accepts_only_the_app_consent_form() {
        assert!(app_request(&form()).is_some());
        for (key, value) in [
            ("elicitationSource", json!("other")),
            ("url", json!("https://example.com")),
            ("message", json!("Approve a purchase")),
        ] {
            let mut request = form();
            request[key] = value;
            assert!(app_request(&request).is_none());
        }
        let mut request = form();
        request["requestedSchema"]["properties"]["secret"] = json!({"type":"string"});
        assert!(app_request(&request).is_none());
    }

    #[test]
    fn images_require_app_consent_and_the_exact_tool_and_owner() {
        let control = Control::begin("workspace".into(), "chat".into());
        let start = json!({"toolCallId":"one","toolName":"computer-use-exec_js"});
        let complete = json!({"toolCallId":"one","result":{"contents":[{"type":"image","mimeType":"image/png","data":"YQ=="}]}});
        control.event("tool.execution_start", &start);
        control.event("tool.execution_complete", &complete);
        assert!(snapshot("workspace", "chat").image.is_empty());
        control.approved();
        control.event("tool.execution_start", &start);
        control.event("tool.execution_complete", &complete);
        assert_eq!(snapshot("workspace", "chat").image, "YQ==");
        assert!(!snapshot("other", "chat").active);
        control.revoke();
        control.approved();
        assert!(!snapshot("workspace", "chat").active);
        assert!(!snapshot("workspace", "chat").approved);
        assert!(snapshot("workspace", "chat").image.is_empty());
        drop(control);
        assert!(!snapshot("workspace", "chat").active);
    }

    #[test]
    fn snapshots_expire_and_unrelated_tool_images_are_not_shown() {
        let control = Control::begin("workspace".into(), "expiry-test".into());
        control.approved();
        control.view.lock().unwrap().image =
            Some(("image/png".into(), "YQ==".into(), Instant::now() - IMAGE_TTL));
        assert!(snapshot("workspace", "expiry-test").image.is_empty());
        control.event(
            "tool.execution_start",
            &json!({"toolCallId":"other","toolName":"another-tool"}),
        );
        control.event("tool.execution_complete", &json!({"toolCallId":"other","result":{"contents":[{"type":"image","mimeType":"image/png","data":"Yg=="}]}}));
        assert!(snapshot("workspace", "expiry-test").image.is_empty());
    }
}
