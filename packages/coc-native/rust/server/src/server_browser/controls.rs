//! What the user does to the simulator of a chat's app beside touching its
//! screen: buttons, turning, pictures, recordings and settings. The pinned
//! `serve-sim`, which shows the screen, takes the buttons over the WebSocket of
//! its own page and records; Apple's `simctl` does the rest.

use std::path::Path;
use std::sync::{Mutex, PoisonError};
use std::time::Duration;

use coc_native_core::ralph::json::Js;
use futures_util::{SinkExt, StreamExt};
use hyper::header::{HeaderValue, ORIGIN};
use reqwest::{Client, Method, Response};
use serde::de::DeserializeOwned;
use serde::Deserialize;
use serde_json::{json, Value};
use tokio::io::AsyncWriteExt;
use tokio::net::TcpStream;
use tokio::time::{timeout, Instant};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::{client_async, WebSocketStream};

use super::simulator::{simctl, Device};
use super::{js, number, text};

/// How long a button may take; Home first waits for the app to leave.
const ANSWER: Duration = Duration::from_secs(10);
/// Input that comes this long after the user's own is somebody else's.
const OWN_INPUT: Duration = Duration::from_millis(1500);
/// How long the agent counts as busy with the simulator after its input.
pub const AGENT_BUSY: Duration = Duration::from_secs(4);
/// The most of a screen that an element without a name may cover; a larger one
/// only holds others.
const MOST_UNNAMED: f64 = 0.9;

/// What starts a message that serve-sim's page and its server exchange.
mod kind {
    pub const BUTTON: u8 = 0x04;
    pub const TURN: u8 = 0x07;
    pub const DEBUG: u8 = 0x08;
    pub const MEMORY_WARNING: u8 = 0x09;
    pub const KEYBOARD: u8 = 0x0c;
    pub const FOLD: u8 = 0x0e;
    pub const SCREEN: u8 = 0x82;
    pub const DONE: u8 = 0x84;
}

/// Each a quarter turn to the left of the one before. The names say where the
/// Home button is: `landscape_right` has the top of the phone at the left.
const TURNS: [&str; 4] = ["portrait", "landscape_right", "portrait_upside_down", "landscape_left"];

#[derive(Clone, Copy, Deserialize)]
struct Frame {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

/// A part of the screen as Apple's accessibility tools describe it.
#[derive(Deserialize)]
struct Node {
    #[serde(rename = "AXUniqueId")]
    id: Option<String>,
    #[serde(rename = "AXLabel")]
    label: Option<String>,
    #[serde(rename = "AXValue")]
    value: Option<String>,
    role_description: Option<String>,
    frame: Frame,
    #[serde(default)]
    children: Vec<Node>,
}

impl Node {
    /// Itself and all it holds, parents first, placed by fractions of `screen`.
    /// `turned` is how the phone is held around an app that stays upright on it.
    fn list(&self, screen: Frame, turned: &str, into: &mut Vec<Js>) {
        let Frame { x, y, width, height } = self.frame;
        let (x, y) = ((x - screen.x) / screen.width, (y - screen.y) / screen.height);
        let (width, height) = (width / screen.width, height / screen.height);
        let (x, y, width, height) = match turned {
            "landscape_right" => (y, 1.0 - x - width, height, width),
            "landscape_left" => (1.0 - y - height, x, height, width),
            _ => (x, y, width, height),
        };
        let named = [&self.id, &self.label, &self.value]
            .into_iter()
            .flatten()
            .any(|name| !name.trim().is_empty());
        if width > 0.0 && height > 0.0 && (named || width * height < MOST_UNNAMED) {
            into.push(js!({
                "id": self.id, "label": self.label, "value": self.value,
                "role": self.role_description,
                "x": x, "y": y, "width": width, "height": height,
            }));
        }
        for child in &self.children {
            child.list(screen, turned, into);
        }
    }
}

/// A simulator while serve-sim shows it on `port`.
pub struct Controls {
    xcrun: String,
    pub device: Device,
    port: u16,
    http: Client,
    /// When the user last used it.
    used: Mutex<Option<Instant>>,
    /// What stops the recording that runs.
    recording: tokio::sync::Mutex<Option<String>>,
}

type Channel = WebSocketStream<TcpStream>;

fn silent(error: impl std::fmt::Display) -> String {
    format!("The simulator's viewer did not answer: {error}")
}

fn body<T: DeserializeOwned>(message: &[u8]) -> Option<T> {
    serde_json::from_slice(message.get(1..)?).ok()
}

/// The next message of this kind.
async fn next(channel: &mut Channel, kind: u8) -> Result<Value, String> {
    let wanted = async {
        while let Some(message) = channel.next().await {
            let message = message.map_err(silent)?.into_data();
            if message.first() == Some(&kind) {
                return Ok(body(&message).unwrap_or_default());
            }
        }
        Err(silent("it closed the connection"))
    };
    timeout(ANSWER, wanted).await.map_err(silent)?
}

async fn send(channel: &mut Channel, kind: u8, body: &Value) -> Result<(), String> {
    let mut message = vec![kind];
    message.extend(body.to_string().into_bytes());
    channel.send(Message::binary(message)).await.map_err(silent)
}

impl Controls {
    pub fn new(xcrun: &str, device: Device, port: u16) -> Self {
        let http = Client::builder().no_proxy().build().expect("a plain HTTP client");
        Self {
            xcrun: xcrun.to_owned(),
            device,
            port,
            http,
            used: Mutex::default(),
            recording: tokio::sync::Mutex::default(),
        }
    }

    /// The user touches the screen, or uses a control.
    pub fn used(&self) {
        *self.used.lock().unwrap_or_else(PoisonError::into_inner) = Some(Instant::now());
    }

    fn just_used(&self) -> bool {
        let used = *self.used.lock().unwrap_or_else(PoisonError::into_inner);
        used.is_some_and(|used| used.elapsed() < OWN_INPUT)
    }

    fn address(&self) -> String {
        format!("localhost:{}", self.port)
    }

    async fn channel(&self) -> Result<Channel, String> {
        let address = self.address();
        let opened = async {
            let url = format!("ws://{address}/helper/{}/ws", self.device.udid);
            let mut request = url.into_client_request().map_err(silent)?;
            let origin = HeaderValue::from_str(&format!("http://{address}")).map_err(silent)?;
            request.headers_mut().insert(ORIGIN, origin);
            let stream = TcpStream::connect(&address).await.map_err(silent)?;
            Ok(client_async(request, stream).await.map_err(silent)?.0)
        };
        timeout(ANSWER, opened).await.map_err(silent)?
    }

    async fn tell(&self, kind: u8, body: &Value) -> Result<(), String> {
        let mut channel = self.channel().await?;
        send(&mut channel, kind, body).await?;
        channel.close(None).await.map_err(silent)
    }

    async fn ask(&self, method: Method, path: &str) -> Result<Response, String> {
        let url = format!("http://{}/helper/{}/{path}", self.address(), self.device.udid);
        let response = self.http.request(method, url).send().await.map_err(silent)?;
        if response.status().is_success() {
            return Ok(response);
        }
        let said: Value = parsed(response).await.unwrap_or_default();
        let why = said["message"].as_str().or(said["error"].as_str()).unwrap_or("no reason given");
        Err(format!("The simulator's viewer refused: {why}"))
    }

    async fn simctl(&self, action: &str, args: &[&str]) -> Result<String, String> {
        let args = [&[action, &self.device.udid], args].concat();
        simctl(&self.xcrun, &args).await
    }

    /// Does what a viewer asks. An answer goes back to it.
    pub async fn act(&self, action: &str, message: &Js) -> Result<Option<Js>, String> {
        self.used();
        let value = || text(message, "value").unwrap_or_default();
        match action {
            "press" => self.press(value()).await?,
            "rotate" => self.rotate(value() == "left").await?,
            "fold" => {
                let mut channel = self.channel().await?;
                let angle = number(message, "angle").clamp(0.0, 180.0);
                send(&mut channel, kind::FOLD, &json!({ "hinge": angle })).await?;
                let done = next(&mut channel, kind::FOLD).await?;
                if done["ok"] != true {
                    return Err("The simulator did not fold".into());
                }
            }
            "keyboard" => self.tell(kind::KEYBOARD, &json!({})).await?,
            "memoryWarning" => self.tell(kind::MEMORY_WARNING, &json!({})).await?,
            "shake" => {
                let shake = ["notifyutil", "-p", "com.apple.UIKit.SimulatorShake"];
                self.simctl("spawn", &shake).await?;
            }
            "setting" => {
                self.set(text(message, "name").unwrap_or_default(), value()).await?;
                return self.settings().await.map(Some);
            }
            "settings" => return self.settings().await.map(Some),
            "openUrl" => {
                let url = url::Url::parse(value().trim());
                let url = url.map_err(|_| format!("Not an address: {}", value()))?;
                self.simctl("openurl", &[url.as_str()]).await?;
            }
            "location" => {
                let (lat, lng) = (number(message, "latitude"), number(message, "longitude"));
                if lat.is_nan() && lng.is_nan() {
                    self.simctl("location", &["clear"]).await?;
                } else if lat.abs() <= 90.0 && lng.abs() <= 180.0 {
                    self.simctl("location", &["set", &format!("{lat},{lng}")]).await?;
                } else {
                    return Err("Not a place on the earth".into());
                }
            }
            "copy" => {
                let copied = self.simctl("pbpaste", &[]).await?;
                return Ok(Some(js!({ "type": "simulatorText", "text": copied })));
            }
            "elements" => {
                let elements = self.elements().await?;
                return Ok(Some(js!({ "type": "simulatorElements", "elements": elements })));
            }
            _ => return Err(format!("Unknown simulator action: {action}")),
        }
        Ok(None)
    }

    async fn press(&self, button: &str) -> Result<(), String> {
        let pressed = match button {
            "home" | "lock" | "app_switcher" => json!({ "button": button, "ack": 1 }),
            // Their numbers on a keyboard's page of media keys.
            "volume_up" | "volume_down" => {
                let usage = if button == "volume_up" { 0xe9 } else { 0xea };
                json!({ "button": button, "page": 0x0c, "usage": usage, "ack": 1 })
            }
            _ => return Err(format!("Unknown button: {button}")),
        };
        let mut channel = self.channel().await?;
        send(&mut channel, kind::BUTTON, &pressed).await?;
        let done = next(&mut channel, kind::DONE).await?;
        if done["ok"] == true {
            return Ok(());
        }
        Err(done["error"].as_str().unwrap_or("The simulator did not take the button").to_owned())
    }

    async fn rotate(&self, left: bool) -> Result<(), String> {
        let mut channel = self.channel().await?;
        // It says how the screen is as soon as it is connected.
        let screen = next(&mut channel, kind::SCREEN).await?;
        let now = TURNS.iter().position(|turn| screen["orientation"] == **turn).unwrap_or(0);
        let turn = TURNS[(now + if left { 1 } else { 3 }) % 4];
        send(&mut channel, kind::TURN, &json!({ "orientation": turn })).await?;
        while next(&mut channel, kind::SCREEN).await?["orientation"] != turn {}
        Ok(())
    }

    async fn set(&self, name: &str, value: &str) -> Result<(), String> {
        let on = value == "on";
        match name {
            "appearance" if matches!(value, "light" | "dark") => {
                self.simctl("ui", &["appearance", value]).await?;
            }
            "textSize" if !value.starts_with('-') => {
                self.simctl("ui", &["content_size", value]).await?;
            }
            "contrast" => {
                let contrast = if on { "enabled" } else { "disabled" };
                self.simctl("ui", &["increase_contrast", contrast]).await?;
            }
            "slowAnimations" => {
                let slow = json!({ "option": "debug_slow_animations", "enabled": on });
                self.tell(kind::DEBUG, &slow).await?;
            }
            _ => return Err(format!("Unknown simulator setting: {name} {value}")),
        }
        Ok(())
    }

    async fn settings(&self) -> Result<Js, String> {
        let ask = |name| async move { self.simctl("ui", &[name]).await };
        let (appearance, size, contrast) =
            tokio::try_join!(ask("appearance"), ask("content_size"), ask("increase_contrast"))?;
        Ok(js!({
            "type": "simulatorSettings", "appearance": appearance, "textSize": size.to_lowercase(),
            "contrast": contrast == "enabled",
        }))
    }

    async fn elements(&self) -> Result<Vec<Js>, String> {
        let roots: Vec<Node> = parsed(self.ask(Method::GET, "ax").await?).await?;
        let mut found = Vec::new();
        if let Some(screen) = roots.first().map(|root| root.frame) {
            let mut shown = Value::Null;
            if screen.height > screen.width {
                shown = next(&mut self.channel().await?, kind::SCREEN).await?;
            }
            let turned = shown["orientation"].as_str().unwrap_or_default();
            roots.iter().for_each(|root| root.list(screen, turned, &mut found));
        }
        Ok(found)
    }

    /// Writes a picture of the screen to `path`.
    pub async fn screenshot(&self, path: &Path) -> Result<(), String> {
        self.simctl("io", &["screenshot", "--type=png", &path.to_string_lossy()]).await.map(drop)
    }

    pub async fn record(&self) -> Result<(), String> {
        let mut recording = self.recording.lock().await;
        let started: Value = parsed(self.ask(Method::POST, "recording/start").await?).await?;
        *recording = Some(started["token"].as_str().unwrap_or_default().to_owned());
        Ok(())
    }

    /// Ends the recording and writes it to `path`.
    pub async fn stop_recording(&self, path: &Path) -> Result<(), String> {
        let token = self.recording.lock().await.take().ok_or("Nothing is being recorded")?;
        let stop = format!("recording/stop?token={token}");
        let mut film = self.ask(Method::POST, &stop).await?;
        let mut file = tokio::fs::File::create(path).await.map_err(|error| error.to_string())?;
        while let Some(part) = film.chunk().await.map_err(silent)? {
            file.write_all(&part).await.map_err(|error| error.to_string())?;
        }
        file.flush().await.map_err(|error| error.to_string())
    }

    /// Calls `on_input` for all input that is not the user's, until serve-sim ends.
    pub async fn follow_agent(&self, on_input: impl Fn()) -> Result<(), String> {
        // Only what comes from now on.
        let url = format!("http://{}/api/event-log/events?limit=1", self.address());
        let mut events = self.http.get(url).send().await.map_err(silent)?;
        let mut text = Vec::new();
        while let Some(part) = events.chunk().await.map_err(silent)? {
            text.extend_from_slice(&part);
            while let Some(end) = text.iter().position(|byte| *byte == b'\n') {
                let line: Vec<u8> = text.drain(..=end).collect();
                let Some(data) = line.strip_prefix(b"data: ") else { continue };
                let said: Value = serde_json::from_slice(data).unwrap_or_default();
                if said["event"]["source"] == "hid" && !self.just_used() {
                    on_input();
                }
            }
        }
        Ok(())
    }
}

async fn parsed<T: DeserializeOwned>(response: Response) -> Result<T, String> {
    let bytes = response.bytes().await.map_err(silent)?;
    serde_json::from_slice(&bytes).map_err(silent)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::server_browser::{json_text, ToJs};

    #[test]
    fn elements_are_placed_by_fractions_of_the_screen() {
        let button = json!({
            "AXUniqueId": "ok", "AXLabel": "OK", "AXValue": null, "role_description": "button",
            "frame": { "x": 100, "y": 200, "width": 50, "height": 50 }, "children": [],
        });
        let whole = json!({ "x": 0, "y": 0, "width": 200, "height": 400 });
        let holder = json!({ "frame": whole, "children": [button] });
        let app = json!({ "AXLabel": "App", "frame": whole, "children": [holder] });
        let app: Node = serde_json::from_value(app).unwrap();
        let listed = |turned| {
            let mut found = Vec::new();
            app.list(app.frame, turned, &mut found);
            json_text(&found.to_js())
        };
        assert_eq!(
            listed("portrait"),
            concat!(
                r#"[{"label":"App","x":0,"y":0,"width":1,"height":1},"#,
                r#"{"id":"ok","label":"OK","role":"button","x":0.5,"y":0.5,"width":0.25,"height":0.125}]"#
            )
        );
        // The app stays upright on the turned phone.
        assert!(
            listed("landscape_right").contains(r#""x":0.5,"y":0.25,"width":0.125,"height":0.25"#)
        );
        assert!(
            listed("landscape_left").contains(r#""x":0.375,"y":0.5,"width":0.125,"height":0.25"#)
        );
    }
}
