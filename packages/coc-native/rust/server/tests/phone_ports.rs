//! The phones' ports and their gate (`phone_ports`).

use std::net::Ipv4Addr;
use std::path::Path;
use std::sync::atomic::{AtomicU16, Ordering::Relaxed};
use std::sync::{Arc, OnceLock};
use std::time::Duration;

use axum::http::{HeaderMap, HeaderValue, Method};
use coc_api::v1::{CreateDeviceRequest, CreateDeviceResponse};
use coc_server::pairings::{Files, PhonePairings};
use coc_server::phone_ports::{PhonePorts, PhoneUse};
use coc_server::phones::WaysIn;
use coc_server::proxy::{Front, Readiness};
use coc_server::services::Registry;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::watch;

const TAILSCALE: &str = "X-Coc-Device: dev-ts secret\r\n";
const TUNNEL: &str = "X-Coc-Device: dev-tunnel secret\r\n";
const SERVICE: &str = "/rpc/coc.v1.ServerService";
/// When the phones of [`devices`] paired and were last seen.
const PAIRED: &str = "2026-12-24T00:00:00.000Z";

/// What a request gets that passes the gate: only two addresses have anything.
const PASSED: u16 = 404;
/// What a `GET` of a call that is here answers, once it passed.
const CALLED: u16 = 405;

/// `/api/mark` answers what marks a phone, and `CreateDevice` a device's
/// secret, once they have the whole request.
fn answers() -> Registry {
    let mut registry = Registry::default();
    let mark = |headers: HeaderMap| async move {
        let mark = |name: &str| headers.get(name).map(|v| v.to_str().unwrap().to_owned());
        format!("{:?} {:?}", mark("x-coc-device"), mark("x-coc-phone"))
    };
    registry.serve(Method::GET, "/api/mark", mark, ());
    let create = "coc.v1.ServerService/CreateDevice";
    registry.register_unary(create, |_: CreateDeviceRequest| async {
        Ok(CreateDeviceResponse { device_secret: "new".into(), ..Default::default() })
    });
    registry
}

/// A free port with free ones after it, below those that systems hand out, so
/// that no other test gets it in the meantime.
async fn free_port() -> u16 {
    static NEXT: AtomicU16 = AtomicU16::new(0);
    loop {
        let port = 20_000 + (std::process::id() % 400) as u16 * 25 + NEXT.fetch_add(25, Relaxed);
        if TcpListener::bind(("127.0.0.1", port)).await.is_ok() {
            return port;
        }
    }
}

struct Doors {
    ports: PhonePorts,
    /// The port CoC says it has.
    main: u16,
    data: tempfile::TempDir,
    _ready: watch::Sender<Readiness>,
}

fn devices(data: &Path, modes: &[(&str, &str)]) {
    let secret_hash: String =
        Sha256::digest("secret").iter().map(|byte| format!("{byte:02x}")).collect();
    let devices: Vec<Value> = modes
        .iter()
        .map(|(id, mode)| {
            json!({ "id": id, "name": id, "mode": mode, "secretHash": secret_hash,
                    "pairedAt": PAIRED, "lastSeenAt": PAIRED })
        })
        .collect();
    std::fs::write(data.join("devices.json"), json!({ "devices": devices }).to_string()).unwrap();
}

impl Doors {
    async fn new(address: fn() -> Option<Ipv4Addr>) -> Self {
        let (ready, starting) = watch::channel(Readiness::Ready);
        let ports = PhonePorts::with_address(address);
        let answers = Arc::new(OnceLock::from(answers()));
        ports.connect(&Front::new(starting, answers, ports.gate(), None));
        let main = free_port().await;
        let data = tempfile::tempdir().unwrap();
        Self { ports, main, data, _ready: ready }
    }

    async fn open(address: fn() -> Option<Ipv4Addr>) -> Self {
        let doors = Self::new(address).await;
        devices(doors.data.path(), &[("dev-ts", "tailscale"), ("dev-tunnel", "tunnel")]);
        doors.open_at("127.0.0.9").await.unwrap();
        doors
    }

    async fn open_at(&self, host: &str) -> Result<(), String> {
        self.ports.open(self.data.path().to_owned(), host, self.main, true).await
    }

    async fn port(&self, way: &str) -> u16 {
        self.way(way).await.unwrap()
    }

    async fn way(&self, way: &str) -> Result<u16, String> {
        match way {
            "tailnet" => self.ports.tailnet().await.map(|at| at.port()),
            "pairing" => self.ports.pairing().await,
            _ => self.ports.tunnel().await,
        }
    }

    /// Opens the pairings on this folder, which note a phone's use at most
    /// once per `every`.
    fn note_use(&self, every: Duration) {
        let pairings = PhonePairings::noting_use_every(every);
        let data = self.data.path();
        let ways = WaysIn { settings: None, ports: self.ports.clone(), identity: "id-1".into() };
        let authorized_keys = data.join("authorized_keys");
        let (data_dir, host_key_dir) = (data.to_owned(), data.to_owned());
        pairings
            .open(ways, Files { data_dir, authorized_keys, host_key_dir, window_ms: None })
            .unwrap();
        self.ports.note_use(&pairings);
    }

    fn devices_file(&self) -> Vec<u8> {
        std::fs::read(self.data.path().join("devices.json")).unwrap()
    }

    /// The `lastSeenAt` of phone `id`, once it is no longer `before`.
    async fn seen_after(&self, id: &str, before: &str) -> String {
        for _ in 0..400 {
            let list: Value = serde_json::from_slice(&self.devices_file()).unwrap();
            let phones = list["devices"].as_array().unwrap();
            let phone = phones.iter().find(|phone| phone["id"] == id).unwrap();
            let seen = phone["lastSeenAt"].as_str().unwrap();
            if seen != before {
                return seen.to_owned();
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        panic!("{id} was not seen after {before}");
    }

    fn saved(&self, file: &str) -> Option<Value> {
        let text = std::fs::read(self.data.path().join(file)).ok()?;
        Some(serde_json::from_slice(&text).unwrap())
    }
}

fn here() -> Option<Ipv4Addr> {
    Some(Ipv4Addr::LOCALHOST)
}

fn nowhere() -> Option<Ipv4Addr> {
    None
}

/// The whole answer to one request, as text.
async fn ask(port: u16, target: &str, headers: &str) -> String {
    let mut stream = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    let headers = if headers.contains("Connection:") {
        headers.to_owned()
    } else {
        format!("Connection: close\r\n{headers}")
    };
    let request = format!("GET {target} HTTP/1.1\r\nHost: phone\r\n{headers}\r\n");
    stream.write_all(request.as_bytes()).await.unwrap();
    let mut answer = vec![0; 4096];
    let mut read = 0;
    let end = async {
        while let Ok(more @ 1..) = stream.read(&mut answer[read..]).await {
            read += more;
        }
    };
    let _ = tokio::time::timeout(Duration::from_secs(2), end).await;
    String::from_utf8_lossy(&answer[..read]).into_owned()
}

/// `200`, `401`…
async fn status(port: u16, target: &str, headers: &str) -> u16 {
    ask(port, target, headers).await[9..12].parse().unwrap()
}

#[tokio::test]
async fn the_dev_tunnel_port_lets_in_its_own_phones_only() {
    let doors = Doors::open(nowhere).await;
    let port = doors.port("tunnel").await;
    assert_eq!(status(port, "/", "").await, 401);
    assert_eq!(status(port, "/", TAILSCALE).await, 401);
    assert_eq!(status(port, "/", "X-Coc-Device: dev-tunnel wrong\r\n").await, 401);
    assert_eq!(status(port, "/", TUNNEL).await, PASSED);
    // What two headers say together is no credential.
    assert_eq!(status(port, "/", &TUNNEL.repeat(2)).await, 401);
    for (open, passed) in [("CreateDevice", CALLED), ("RenewTunnelAccess", PASSED)] {
        assert_eq!(status(port, &format!("{SERVICE}/{open}"), "").await, passed);
    }
    for never in ["ListDevices", "CreatePairing", "DeletePairing", "DeleteDevice"] {
        assert_eq!(status(port, &format!("{SERVICE}/{never}"), TUNNEL).await, 403);
    }
    assert_eq!(status(port, "/rpc//coc.v1.ServerService/%4cistDevices", TUNNEL).await, 403);
    // Removing the phone cuts it off.
    devices(doors.data.path(), &[]);
    assert_eq!(status(port, "/", TUNNEL).await, 401);
}

#[tokio::test]
async fn a_phone_cannot_drop_its_mark() {
    let doors = Doors::open(nowhere).await;
    let port = doors.port("tunnel").await;
    let hidden =
        format!("{TUNNEL}X-Coc-Phone: 1\r\nConnection: close, x-coc-device, X-Coc-Phone\r\n");
    let answer = ask(port, "/api/mark", &hidden).await;
    assert!(answer.ends_with(r#"Some("dev-tunnel secret") Some("1")"#), "{answer}");
}

#[tokio::test]
async fn relayed_requests_pass_the_gate_again() {
    let doors = Doors::open(here).await;
    let relay = "/remote/http%3A%2F%2F127.0.0.1%3A4001";
    for (op, phone) in [("tunnel", TUNNEL), ("tailnet", TAILSCALE)] {
        let port = doors.port(op).await;
        assert_eq!(status(port, &format!("{relay}/api/health"), "").await, 401);
        assert_eq!(status(port, &format!("{relay}/api/health"), phone).await, PASSED);
        for method in ["ListDevices", "DeleteDevice", "CreateDevice", "renewtunnelaccess?x"] {
            let target = format!("{relay}{SERVICE}/{method}");
            assert_eq!(status(port, &target, phone).await, 403, "{method}");
        }
        assert_eq!(status(port, &format!("{relay}/api/x?a=/CreateDevice"), phone).await, 403);
        assert_eq!(status(port, &format!("{relay}/api/%5c..%5crpc"), phone).await, 403);
        assert_eq!(status(port, "/remote/nothing", phone).await, 403);
        // The target's scheme and host change nothing about the path.
        let absolute = format!("http://phone{relay}{SERVICE}/ListDevices");
        assert_eq!(status(port, &absolute, phone).await, 403);
    }
}

#[tokio::test]
async fn refusals_say_why() {
    let doors = Doors::open(nowhere).await;
    let port = doors.port("tunnel").await;
    let answer = ask(port, "/", "").await;
    assert!(answer.contains("content-type: application/json\r\n"), "{answer}");
    assert!(answer
        .ends_with(r#"{"code":"unauthenticated","message":"pair this phone with CoC first"}"#));
    let answer = ask(port, &format!("{SERVICE}/ListDevices"), TUNNEL).await;
    assert!(answer.ends_with(r#"{"code":"permission_denied","message":"phones cannot call this"}"#));
    for bad in ["/%", "/%zz", "/%ff", "/a%00b"] {
        let answer = ask(port, bad, "").await;
        assert!(answer.starts_with("HTTP/1.1 400"), "{answer}");
        assert!(answer.ends_with(r#"{"error":"Invalid request address"}"#), "{answer}");
    }
    let socket = "Connection: Upgrade\r\nUpgrade: websocket\r\n";
    for (target, code) in [("/ws", 401), ("/%", 400)] {
        let answer = ask(port, target, socket).await;
        assert!(answer.starts_with(&format!("HTTP/1.1 {code}")), "{answer}");
        assert!(answer.contains("connection: close\r\n") && answer.ends_with("\r\n\r\n"));
    }
    // An open call is still no way to a WebSocket on the pairing port.
    let port = doors.port("pairing").await;
    assert_eq!(status(port, &format!("{SERVICE}/CreateDevice"), socket).await, 403);
}

#[tokio::test]
async fn the_pairing_port_serves_one_call_until_it_closes() {
    let doors = Doors::open(nowhere).await;
    let port = doors.port("pairing").await;
    assert_eq!(doors.port("pairing").await, port);
    assert_eq!(status(port, &format!("{SERVICE}/CreateDevice"), "").await, CALLED);
    for refused in ["/", "/rpc/coc.v1.ServerService/RenewTunnelAccess", "/remote/x/api/y"] {
        assert_eq!(status(port, refused, TAILSCALE).await, 403);
        assert_eq!(status(port, refused, TUNNEL).await, 403);
    }
    let idle = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    doors.ports.close_pairing().await;
    let mut buffer = [0; 1];
    let mut idle = tokio::io::BufReader::new(idle);
    let ended = tokio::time::timeout(Duration::from_secs(5), idle.read(&mut buffer)).await;
    assert!(matches!(ended, Ok(Ok(0) | Err(_))), "an idle connection is closed");
    assert!(TcpStream::connect(("127.0.0.1", port)).await.is_err());
    // The next pairing opens one again.
    doors.port("pairing").await;
}

#[tokio::test]
async fn the_tailnet_port_stands_in_for_coc_s_own() {
    let doors = Doors::open(here).await;
    let taken = TcpListener::bind(("127.0.0.1", doors.main)).await.unwrap();
    let port = doors.port("tailnet").await;
    assert!(port > doors.main);
    assert_eq!(doors.saved("tailnet.json"), Some(json!({ "port": port })));
    assert_eq!(status(port, "/", "").await, 401);
    assert_eq!(status(port, "/", TUNNEL).await, 401);
    assert_eq!(status(port, "/", TAILSCALE).await, PASSED);
    // Renewing is for Dev Tunnel phones.
    assert_eq!(status(port, &format!("{SERVICE}/RenewTunnelAccess"), "").await, 401);
    assert_eq!(status(port, &format!("{SERVICE}/CreateDevice"), "").await, CALLED);
    drop(taken);
}

#[tokio::test]
async fn a_port_saved_by_a_run_elsewhere_is_dropped() {
    let doors = Doors::new(here).await;
    std::fs::write(doors.data.path().join("tailnet.json"), r#"{"port":1}"#).unwrap();
    devices(doors.data.path(), &[]);
    doors.open_at("127.0.0.9").await.unwrap();
    assert_eq!(doors.port("tailnet").await, doors.main);
    assert_eq!(doors.saved("tailnet.json"), None);
}

#[tokio::test]
async fn no_tailnet_port_of_its_own_where_the_public_one_is_reachable() {
    for host in ["0.0.0.0", "::", "127.0.0.1"] {
        let doors = Doors::new(here).await;
        doors.open_at(host).await.unwrap();
        assert_eq!(doors.port("tailnet").await, doors.main);
        assert!(TcpStream::connect(("127.0.0.1", doors.main)).await.is_err());
    }
    let doors = Doors::open(nowhere).await;
    let error = doors.way("tailnet").await.unwrap_err();
    assert_eq!(error, "Tailscale is not running on this server");
}

#[tokio::test]
async fn paired_phones_find_their_ports_after_a_restart() {
    let doors = Doors::new(nowhere).await;
    let kept = free_port().await;
    let saved = json!({ "port": kept }).to_string();
    std::fs::write(doors.data.path().join("tunnel-phone.json"), saved).unwrap();
    devices(doors.data.path(), &[("dev-tunnel", "tunnel")]);
    doors.open_at("127.0.0.9").await.unwrap();
    assert_eq!(status(kept, "/", TUNNEL).await, PASSED);
    assert_eq!(doors.port("tunnel").await, kept);
    // Opening again changes nothing, and never to another folder.
    doors.open_at("127.0.0.9").await.unwrap();
    doors.open_at("127.0.0.8").await.unwrap_err();
}

#[tokio::test]
async fn nothing_opens_or_passes_before_the_folder_is_named() {
    let doors = Doors::new(here).await;
    for op in ["tailnet", "pairing", "tunnel"] {
        doors.way(op).await.unwrap_err();
    }
    let peer = "100.64.0.7:5000".parse().unwrap();
    let gate = PhonePorts::default().gate();
    let create = format!("{SERVICE}/CreateDevice").parse().unwrap();
    let refusal =
        gate.refusal(None, peer, &create, &HeaderMap::new(), false, &PhoneUse::default()).unwrap();
    assert_eq!(refusal.status(), 403);
}

/// On the public port only tailnet clients are phones.
#[tokio::test]
async fn the_public_port_checks_tailnet_clients() {
    let ports = PhonePorts::with_address(nowhere);
    let data = tempfile::tempdir().unwrap();
    devices(data.path(), &[("dev-ts", "tailscale")]);
    ports.open(data.path().to_owned(), "0.0.0.0", 4000, false).await.unwrap();
    let gate = ports.gate();
    let ask = |peer: &str, credential: Option<&'static str>| {
        let mut headers = HeaderMap::new();
        if let Some(credential) = credential {
            headers.insert("x-coc-device", HeaderValue::from_static(credential));
        }
        let answer = gate.refusal(
            None,
            peer.parse().unwrap(),
            &"/".parse().unwrap(),
            &headers,
            false,
            &PhoneUse::default(),
        );
        answer.map(|answer| answer.status().as_u16())
    };
    for phone in ["100.64.0.7:1", "[::ffff:100.100.1.2]:1", "[fd7a:115c:a1e0::5]:1"] {
        assert_eq!(ask(phone, None), Some(401), "{phone}");
        assert_eq!(ask(phone, Some("dev-ts secret")), None, "{phone}");
    }
    for other in ["127.0.0.1:1", "[::1]:1", "192.168.1.7:1", "100.128.0.1:1"] {
        assert_eq!(ask(other, None), None, "{other}");
    }
}

/// The request that ends the last pairing is answered before its port closes.
#[tokio::test]
async fn a_closing_pairing_port_answers_the_request_it_is_at() {
    let doors = Doors::open(nowhere).await;
    let port = doors.port("pairing").await;
    let mut stream = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    let request =
        format!("POST {SERVICE}/CreateDevice HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: 2\r\n\r\n{{");
    stream.write_all(request.as_bytes()).await.unwrap();
    tokio::time::sleep(Duration::from_millis(100)).await;
    doors.ports.close_pairing().await;
    stream.write_all(b"}").await.unwrap();
    let mut answer = String::new();
    let read = tokio::time::timeout(Duration::from_secs(5), stream.read_to_string(&mut answer));
    read.await.unwrap().unwrap();
    assert!(answer.contains(r#"{"deviceSecret":"new"}"#), "{answer}");
}

/// A phone that gets in with its key is seen, and seen again while its
/// connection stays open, on both ways in. It ends with the connection.
#[tokio::test]
async fn a_phone_is_seen_while_its_connection_stays_open() {
    let doors = Doors::open(here).await;
    doors.note_use(Duration::from_millis(100));
    for (way, phone, id) in [("tunnel", TUNNEL, "dev-tunnel"), ("tailnet", TAILSCALE, "dev-ts")] {
        let port = doors.port(way).await;
        let mut stream = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        let request = format!("GET / HTTP/1.1\r\nHost: phone\r\n{phone}\r\n");
        stream.write_all(request.as_bytes()).await.unwrap();
        let mut answer = [0; 12];
        stream.read_exact(&mut answer).await.unwrap();
        assert_eq!(&answer[9..], PASSED.to_string().as_bytes(), "{way}");
        let first = doors.seen_after(id, PAIRED).await;
        assert!(first.as_str() > PAIRED, "{first}");
        // No more requests, but the connection is still open.
        doors.seen_after(id, &first).await;
        drop(stream);
        // A write under way may still end.
        tokio::time::sleep(Duration::from_millis(300)).await;
        let written = doors.devices_file();
        tokio::time::sleep(Duration::from_millis(500)).await;
        assert_eq!(doors.devices_file(), written, "{way}: nothing is written once it closed");
    }
}

/// Only a phone that gets in with its own key is seen.
#[tokio::test]
async fn a_refused_phone_or_an_open_call_is_not_seen() {
    let doors = Doors::open(here).await;
    doors.note_use(Duration::from_millis(100));
    let written = doors.devices_file();
    let tunnel = doors.port("tunnel").await;
    assert_eq!(status(tunnel, "/", "X-Coc-Device: dev-tunnel wrong\r\n").await, 401);
    assert_eq!(status(tunnel, "/", TAILSCALE).await, 401);
    let tailnet = doors.port("tailnet").await;
    assert_eq!(status(tailnet, "/", "X-Coc-Device: dev-ts wrong\r\n").await, 401);
    assert_eq!(status(tailnet, "/", TUNNEL).await, 401);
    // A call open to all proves nobody, whatever key it carries.
    assert_eq!(status(tunnel, &format!("{SERVICE}/CreateDevice"), TUNNEL).await, CALLED);
    assert_eq!(status(tailnet, &format!("{SERVICE}/CreateDevice"), TAILSCALE).await, CALLED);
    // Not even a phone's way to another server for a call that is refused.
    let relay = "/remote/http%3A%2F%2F127.0.0.1%3A4001";
    assert_eq!(status(tunnel, &format!("{relay}{SERVICE}/ListDevices"), TUNNEL).await, 403);
    tokio::time::sleep(Duration::from_millis(400)).await;
    assert_eq!(doors.devices_file(), written);
}
