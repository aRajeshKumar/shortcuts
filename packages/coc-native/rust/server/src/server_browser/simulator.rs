//! The Mac's simulators, for the chats' App tabs. An app whose command names
//! `{simulator}` gets one that CoC made for that, unless the user attached
//! another. `serve-sim` then serves its screen as a web page on the app's port,
//! so that the rest is as for any other app; what else it does for the
//! simulator is asked in [`controls`](super::controls).
//!
//! CoC shuts down what it booted once no chat uses it. What somebody else
//! booted stays.

use std::collections::HashMap;
use std::process::Stdio;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use coc_native_core::child_process::spawn_error_message;
use coc_native_core::ralph::json::Js;
use tokio::process::Command;
use tokio::sync::Mutex as Queue;
use tokio::time::{sleep, timeout};
use tokio_util::sync::CancellationToken;

use super::controls::Controls;
use super::{js, ToJs};
use crate::sandbox_setup::memory;

/// Stands for the simulator's id in a command.
pub const PLACEHOLDER: &str = "{simulator}";
const NAME: &str = "CoC Preview";
/// A first boot takes minutes on a busy Mac.
const BOOT_LIMIT: Duration = Duration::from_secs(10 * 60);
/// How often a booting one's home screen is looked at.
const HOME_POLL: Duration = Duration::from_secs(5);
/// A healthy boot launches the home screen once. Without a display it crashes
/// and is launched again and again, and the boot never ends.
const HOME_RUNS: u32 = 4;
const HOME_SCREEN: &str = "user/foreground/com.apple.SpringBoard";
/// How long one that CoC booted stays on after a chat detached it.
const LINGER: Duration = Duration::from_secs(10 * 60);
/// The memory a Mac should have for each running simulator.
const MEMORY_EACH: f64 = 8.0 * 1024.0 * 1024.0 * 1024.0;
/// Runs instead of Apple's `xcrun`, for tests on other systems.
const XCRUN_ENV: &str = "COC_XCRUN";
/// The agent is told the same one (`app_preview` in `definitions.json`).
const VIEWER: &str = "npx --yes serve-sim@0.1.50";
/// Where that page shows the device's screen, or null on any other page.
pub const SCREEN: &str = r"(() => {
    const screen = document.querySelector('[data-device-screen]')?.getBoundingClientRect();
    return screen?.width && screen.height ? {
        x: screen.x, y: screen.y, width: screen.width, height: screen.height,
        page: { width: innerWidth, height: innerHeight },
    } : null;
})()";

pub struct Simulators {
    /// Runs Apple's tools; `None` where there are none.
    xcrun: Option<String>,
    /// How many may run before CoC boots none of its own accord.
    most: usize,
    held: Arc<Mutex<HashMap<String, Held>>>,
    /// Choosing and booting, one at a time.
    choosing: Queue<()>,
}

impl Default for Simulators {
    fn default() -> Self {
        let own = std::env::var(XCRUN_ENV).ok().filter(|own| !own.is_empty());
        let xcrun = own.or_else(|| cfg!(target_os = "macos").then(|| "xcrun".to_owned()));
        let most = (memory().0 / MEMORY_EACH).round().max(1.0) as usize;
        Self { xcrun, most, held: Arc::default(), choosing: Queue::default() }
    }
}

/// A simulator that chats use, or that CoC booted.
#[derive(Default)]
struct Held {
    users: usize,
    booted: bool,
    /// Counts the times it was taken, so that a shutdown that waited sees it.
    taken: u64,
}

fn lock(held: &Mutex<HashMap<String, Held>>) -> MutexGuard<'_, HashMap<String, Held>> {
    held.lock().unwrap_or_else(PoisonError::into_inner)
}

/// One simulator of this Mac.
#[derive(Clone, Debug, PartialEq)]
pub struct Device {
    pub udid: String,
    pub name: String,
    /// `iOS 26.0`.
    pub os: String,
    /// `phone`, `tablet`, `duo`, `tv` or `vision`.
    pub family: &'static str,
    pub running: bool,
}

impl ToJs for Device {
    fn to_js(&self) -> Js {
        js!({
            "udid": self.udid, "name": self.name, "os": self.os, "family": self.family,
            "running": self.running,
        })
    }
}

/// The simulator of an app that runs.
pub struct Simulator {
    xcrun: String,
    pub device: Device,
    held: Arc<Mutex<HashMap<String, Held>>>,
}

/// What becomes of a simulator that a chat leaves.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Leave {
    /// Shut down if CoC booted it.
    Now,
    /// The same, a while later.
    Later,
    /// Shut down whoever booted it.
    Off,
}

pub fn items(value: &Js) -> &[Js] {
    match value {
        Js::Arr(items) => items,
        _ => &[],
    }
}

pub async fn simctl(xcrun: &str, args: &[&str]) -> Result<String, String> {
    let mut command = Command::new(xcrun);
    command.arg("simctl").args(args).stdin(Stdio::null()).kill_on_drop(true);
    let ran = command.output().await.map_err(|error| spawn_error_message(xcrun, &error))?;
    if !ran.status.success() {
        let said = String::from_utf8_lossy(&ran.stderr);
        return Err(format!("simctl {} failed: {}", args[0], said.trim()));
    }
    Ok(String::from_utf8_lossy(&ran.stdout).trim().to_owned())
}

async fn listed(xcrun: &str, what: &str) -> Result<Js, String> {
    let text = simctl(xcrun, &["list", what, "--json"]).await?;
    let all = Js::parse(&text).ok_or("simctl did not answer JSON")?;
    Ok(all.prop(what))
}

/// `com.apple.CoreSimulator.SimRuntime.iOS-26-0` as `iOS 26.0`; `None` for a
/// system whose screen is not shown.
fn system(runtime: &str) -> Option<String> {
    let (platform, version) = runtime.rsplit('.').next()?.split_once('-')?;
    let platform = match platform {
        "iOS" | "tvOS" => platform,
        "xrOS" | "visionOS" => "visionOS",
        _ => return None,
    };
    Some(format!("{platform} {}", version.replace('-', ".")))
}

fn family(os: &str, kind: &str) -> &'static str {
    match os.split(' ').next() {
        Some("tvOS") => "tv",
        Some("visionOS") => "vision",
        _ if kind.contains("iPad") => "tablet",
        _ if kind.contains("Duo") => "duo",
        _ => "phone",
    }
}

async fn devices(xcrun: &str) -> Result<Vec<Device>, String> {
    let mut found = Vec::new();
    for (runtime, devices) in listed(xcrun, "devices").await?.spread_entries() {
        let Some(os) = system(&runtime) else { continue };
        for device in items(&devices).iter().filter(|device| device.prop("isAvailable").truthy()) {
            let text = |key: &str| device.prop(key).js_string();
            found.push(Device {
                udid: text("udid"),
                name: text("name"),
                family: family(&os, &text("deviceTypeIdentifier")),
                os: os.clone(),
                running: text("state") != "Shutdown",
            });
        }
    }
    Ok(found)
}

fn version(runtime: &Js) -> Vec<u32> {
    let version = runtime.prop("version").js_string();
    version.split('.').map(|part| part.parse().unwrap_or(0)).collect()
}

/// The installed versions of iOS, newest first.
fn installed(runtimes: &Js) -> Vec<Js> {
    let is_ios = |runtime: &&Js| {
        runtime.prop("platform").js_string() == "iOS" && runtime.prop("isAvailable").truthy()
    };
    let mut ios: Vec<Js> = items(runtimes).iter().filter(is_ios).cloned().collect();
    ios.sort_by_key(|runtime| std::cmp::Reverse(version(runtime)));
    ios
}

/// The newest "iPhone N Pro" that the newest installed iOS runs, and that iOS.
fn newest_phone(runtimes: &Js) -> Option<(String, String)> {
    let number = |phone: &Js| -> Option<u32> {
        phone.prop("name").js_string().strip_prefix("iPhone ")?.strip_suffix(" Pro")?.parse().ok()
    };
    let ios = installed(runtimes).into_iter().next()?;
    let phones = ios.prop("supportedDeviceTypes");
    let phone = items(&phones)
        .iter()
        .filter(|phone| number(phone).is_some())
        .max_by_key(|phone| number(phone))?;
    let id = |of: &Js| of.prop("identifier").js_string();
    Some((id(phone), id(&ios)))
}

impl Simulators {
    fn xcrun(&self) -> Result<&str, String> {
        self.xcrun.as_deref().ok_or_else(|| "A simulator runs only on a Mac with Xcode".into())
    }

    /// Whether this machine can have any.
    pub fn exist(&self) -> bool {
        self.xcrun.is_some()
    }

    /// `{ devices, setup? }`; `setup` says what a Mac without any lacks.
    pub async fn list(&self) -> Result<Js, String> {
        let xcrun = self.xcrun()?;
        let devices = match devices(xcrun).await {
            Ok(devices) => devices,
            // The Command Line Tools alone have no `simctl`.
            Err(_) => {
                return Ok(js!({
                    "devices": Vec::<Js>::new(), "setup": js!({ "xcode": false, "ios": false }),
                }))
            }
        };
        let setup = if devices.is_empty() {
            let ios = !installed(&listed(xcrun, "runtimes").await?).is_empty();
            Some(js!({ "xcode": true, "ios": ios }))
        } else {
            None
        };
        Ok(js!({ "devices": devices, "setup": setup }))
    }

    /// What a new simulator can be: `[{ id, name, kinds: [{ id, name }] }]`.
    pub async fn kinds(&self) -> Result<Js, String> {
        let runtimes = listed(self.xcrun()?, "runtimes").await?;
        let all = installed(&runtimes).into_iter().map(|ios| {
            let named = |of: &Js| js!({ "id": of.prop("identifier"), "name": of.prop("name") });
            let mut one = named(&ios);
            // Apple lists the oldest first.
            let kinds = ios.prop("supportedDeviceTypes");
            one.set("kinds", Js::Arr(items(&kinds).iter().rev().map(named).collect()));
            one
        });
        Ok(Js::Arr(all.collect()))
    }

    /// Makes one, and answers its id.
    pub async fn add(&self, name: &str, kind: &str, os: &str) -> Result<String, String> {
        let plain = |text: &str| !text.trim().is_empty() && !text.starts_with('-');
        if ![name, kind, os].into_iter().all(plain) {
            return Err("A new simulator needs a name, a device type and an iOS version".into());
        }
        simctl(self.xcrun()?, &["create", name.trim(), kind, os]).await
    }

    /// Takes the simulator `wanted`, by its id or name, else one that CoC
    /// keeps for its chats, and boots it if it is off. `None` once `stop`
    /// fires.
    pub async fn start(
        &self,
        wanted: Option<&str>,
        stop: &CancellationToken,
    ) -> Result<Option<Simulator>, String> {
        let xcrun = self.xcrun()?.to_owned();
        let choosing = self.choosing.lock().await;
        let all = devices(&xcrun).await?;
        let device = match wanted {
            // Of several with one name, the one that runs.
            Some(wanted) => all
                .iter()
                .filter(|device| device.udid == wanted || device.name == wanted)
                .max_by_key(|device| (device.udid == wanted, device.running))
                .cloned()
                .ok_or_else(|| format!("This Mac has no simulator {wanted}"))?,
            None => self.own(&xcrun, &all).await?,
        };
        {
            let mut held = lock(&self.held);
            let held = held.entry(device.udid.clone()).or_default();
            held.users += 1;
            held.taken += 1;
            held.booted |= !device.running;
        }
        let mut simulator = Simulator { xcrun, device, held: Arc::clone(&self.held) };
        drop(choosing);
        // Boots it, and waits until it is ready.
        let boot = ["bootstatus", &simulator.device.udid, "-b"];
        let ready = tokio::select! {
            ready = timeout(BOOT_LIMIT, simctl(&simulator.xcrun, &boot)) => match ready {
                Ok(ready) => ready.map(|_| true),
                Err(_) => Err("The simulator did not start within 10 minutes".into()),
            },
            () = home_screen_crashes(&simulator.xcrun, &simulator.device.udid) => {
                Err("The simulator's home screen kept crashing while it started. Try again".into())
            }
            () = stop.cancelled() => Ok(false),
        };
        if ready != Ok(true) {
            simulator.leave(Leave::Now).await;
            return ready.map(|_| None);
        }
        simulator.device.running = true;
        Ok(Some(simulator))
    }

    /// One of CoC's own that no chat uses.
    async fn own(&self, xcrun: &str, all: &[Device]) -> Result<Device, String> {
        let used =
            |device: &Device| lock(&self.held).get(&device.udid).is_some_and(|held| held.users > 0);
        let own: Vec<_> = all.iter().filter(|device| device.name.starts_with(NAME)).collect();
        let free = own.iter().filter(|device| !used(device)).max_by_key(|device| device.running);
        if let Some(free) = free.filter(|free| free.running) {
            return Ok((*free).clone());
        }
        let running: Vec<_> = all.iter().filter(|device| device.running).collect();
        if running.len() >= self.most {
            let names: Vec<_> = running.iter().map(|device| &*device.name).collect();
            return Err(format!(
                "This Mac has memory for {} running simulator(s), and there are: {}. Attach one of \
                 them, or shut one down",
                self.most,
                names.join(", "),
            ));
        }
        if let Some(free) = free {
            return Ok((*free).clone());
        }
        let runtimes = listed(xcrun, "runtimes").await?;
        let (phone, ios) = newest_phone(&runtimes)
            .ok_or("Xcode has no iOS simulator installed (Xcode > Settings > Components)")?;
        let name = if own.is_empty() { NAME.into() } else { format!("{NAME} {}", own.len() + 1) };
        let udid = simctl(xcrun, &["create", &name, &phone, &ios]).await?;
        let os = system(&ios).unwrap_or_default();
        Ok(Device { udid, name, family: family(&os, &phone), os, running: false })
    }

    /// Empties one that is off.
    pub async fn erase(&self, udid: &str) -> Result<(), String> {
        simctl(self.xcrun()?, &["erase", udid]).await.map(drop)
    }

    /// Shuts down what still lingers. One in use goes off with its app.
    pub async fn shut_down_all(&self) {
        let Some(xcrun) = &self.xcrun else { return };
        let unused: Vec<_> = lock(&self.held).extract_if(|_, held| held.users == 0).collect();
        let booted = unused.into_iter().filter(|(_, held)| held.booted);
        for (udid, _) in booted {
            shut_down(xcrun, &udid).await;
        }
    }
}

/// Ends once a booting simulator's home screen was launched [`HOME_RUNS`]
/// times. simctl can't tell before the simulator is far enough.
async fn home_screen_crashes(xcrun: &str, udid: &str) {
    loop {
        sleep(HOME_POLL).await;
        let said = simctl(xcrun, &["spawn", udid, "launchctl", "print", HOME_SCREEN]).await;
        let runs = said.ok().and_then(|said| {
            said.lines().find_map(|line| line.trim().strip_prefix("runs = ")?.parse::<u32>().ok())
        });
        if runs.is_some_and(|runs| runs >= HOME_RUNS) {
            return;
        }
    }
}

async fn shut_down(xcrun: &str, udid: &str) {
    if let Err(error) = simctl(xcrun, &["shutdown", udid]).await {
        eprintln!("[coc-server] {error}");
    }
}

impl Simulator {
    /// What controls it while serve-sim shows it on `port`.
    pub fn controls(&self, port: u16) -> Controls {
        Controls::new(&self.xcrun, self.device.clone(), port)
    }

    /// `command`, if any, and then what serves the screen on `{port}`.
    pub fn command(&self, command: Option<&str>) -> String {
        let udid = &self.device.udid;
        let viewer = format!("exec {VIEWER} --port {{port}} --panes none --fit {udid}");
        match command {
            Some(command) => format!("({}\n) && {viewer}", command.replace(PLACEHOLDER, udid)),
            None => viewer,
        }
    }

    /// The chat uses it no more.
    pub async fn leave(self, how: Leave) {
        let udid = self.device.udid;
        let taken = {
            let mut all = lock(&self.held);
            let Some(held) = all.get_mut(&udid) else { return };
            held.users = held.users.saturating_sub(1);
            if how != Leave::Off && (held.users > 0 || !held.booted) {
                return;
            }
            held.taken
        };
        if how != Leave::Later {
            lock(&self.held).remove(&udid);
            return shut_down(&self.xcrun, &udid).await;
        }
        tokio::spawn(async move {
            sleep(LINGER).await;
            let unused = {
                let mut all = lock(&self.held);
                let unused = all.get(&udid).is_some_and(|held| held.taken == taken);
                unused && all.remove(&udid).is_some()
            };
            if unused {
                shut_down(&self.xcrun, &udid).await;
            }
        });
    }
}

#[cfg(all(test, unix))]
pub(super) mod tests {
    use std::path::Path;

    use super::*;
    use crate::server_browser::json_text;

    /// Apple's tools as far as they are used, with their state in a folder.
    const XCRUN: &str = r#"#!/bin/sh
cd "$(dirname "$0")"
shift
echo "$*" >> said
case "$1 $2" in
    "list devices") cat devices.json ;;
    "list runtimes") cat runtimes.json ;;
    "create "*)
        echo '{"devices":{"com.apple.CoreSimulator.SimRuntime.iOS-26-0":[{"name":"CoC Preview","udid":"OWN","state":"Shutdown","isAvailable":true}]}}' > devices.json
        echo OWN ;;
    "bootstatus "*) [ ! -e slow ] || exec sleep 60; [ ! -e broken ] || { echo no room >&2; exit 1; } ;;
    "spawn "*) [ -e runs ] || exit 149; printf '\tstate = running\n\truns = %s\n' "$(cat runs)" ;;
esac
"#;

    pub fn mac(folder: &Path) -> Simulators {
        let xcrun = folder.join("xcrun");
        coc_base::programs::write_program(&xcrun, XCRUN).unwrap();
        devices(folder, &[]);
        let runtimes = r#"{"runtimes":[
            {"platform":"iOS","version":"26.0.1","name":"iOS 26.0","isAvailable":true,"identifier":"com.apple.CoreSimulator.SimRuntime.iOS-26-0","supportedDeviceTypes":[
                {"name":"iPhone 17 Pro","identifier":"17-pro"},{"name":"iPhone 9 Pro","identifier":"9-pro"},
                {"name":"iPhone 17 Pro Max","identifier":"17-max"},{"name":"iPad Pro","identifier":"ipad"}]},
            {"platform":"iOS","version":"9.3","name":"iOS 9.3","isAvailable":true,"identifier":"ios-9","supportedDeviceTypes":[]},
            {"platform":"iOS","version":"27.0","name":"iOS 27.0","isAvailable":false,"identifier":"ios-27","supportedDeviceTypes":[]},
            {"platform":"watchOS","version":"28","name":"watchOS 28","isAvailable":true,"identifier":"watch","supportedDeviceTypes":[]}]}"#;
        std::fs::write(folder.join("runtimes.json"), runtimes).unwrap();
        Simulators {
            xcrun: Some(xcrun.to_string_lossy().into_owned()),
            most: 2,
            ..Simulators::default()
        }
    }

    /// The Mac's simulators: `(system, name, id, state)`.
    fn devices(folder: &Path, all: &[(&str, &str, &str, &str)]) {
        let lists = all.iter().map(|(system, name, udid, state)| {
            format!(
                r#""com.apple.CoreSimulator.SimRuntime.{system}":[{{"name":"{name}","udid":"{udid}","state":"{state}","isAvailable":true,"deviceTypeIdentifier":"com.apple.CoreSimulator.SimDeviceType.{name}"}}]"#
            )
        });
        let lists = lists.collect::<Vec<_>>().join(",");
        std::fs::write(folder.join("devices.json"), format!(r#"{{"devices":{{{lists}}}}}"#))
            .unwrap();
    }

    /// What Apple's tools were asked since the last time.
    pub fn asked(folder: &Path) -> Vec<String> {
        let said = std::fs::read_to_string(folder.join("said")).unwrap_or_default();
        let _ = std::fs::remove_file(folder.join("said"));
        said.lines().map(str::to_owned).collect()
    }

    #[tokio::test]
    async fn an_app_gets_a_simulator_of_coc_s_own() {
        let folder = tempfile::tempdir().unwrap();
        let folder = folder.path();
        let (mac, stop) = (mac(folder), CancellationToken::new());
        let simulator = mac.start(None, &stop).await.unwrap().unwrap();
        let first = [
            "list devices --json",
            "list runtimes --json",
            "create CoC Preview 17-pro com.apple.CoreSimulator.SimRuntime.iOS-26-0",
            "bootstatus OWN -b",
        ];
        assert_eq!(asked(folder), first);
        let viewer = "exec npx --yes serve-sim@0.1.50 --port {port} --panes none --fit OWN";
        let command = simulator.command(Some("build {simulator}; run # it"));
        assert_eq!(command, format!("(build OWN; run # it\n) && {viewer}"));
        assert_eq!(simulator.command(None), viewer);
        simulator.leave(Leave::Now).await;
        assert_eq!(asked(folder), ["shutdown OWN"]);
        // The same one again.
        let again = mac.start(None, &stop).await.unwrap().unwrap();
        assert_eq!(asked(folder), ["list devices --json", "bootstatus OWN -b"]);
        // A second app gets another, as long as there is memory.
        let second = mac.start(None, &stop).await.unwrap().unwrap();
        assert_eq!(second.device.name, "CoC Preview 2");
        asked(folder);
        // One in use goes off with its app, one that lingers at once.
        mac.shut_down_all().await;
        assert!(asked(folder).is_empty());
        again.leave(Leave::Later).await;
        second.leave(Leave::Later).await;
        mac.shut_down_all().await;
        assert_eq!(asked(folder), ["shutdown OWN"]);
    }

    #[tokio::test]
    async fn the_user_s_simulators_can_be_attached_and_stay_on() {
        let folder = tempfile::tempdir().unwrap();
        let (mac, stop) = (mac(folder.path()), CancellationToken::new());
        let both =
            [("iOS-26-0", "iPhone 17", "A", "Booted"), ("tvOS-26-1", "Apple-TV", "B", "Booted")];
        devices(folder.path(), &[both[0], both[1], ("watchOS-26-0", "Watch", "C", "Booted")]);
        assert_eq!(
            json_text(&mac.list().await.unwrap()),
            r#"{"devices":[{"udid":"A","name":"iPhone 17","os":"iOS 26.0","family":"phone","running":true},{"udid":"B","name":"Apple-TV","os":"tvOS 26.1","family":"tv","running":true}]}"#
        );
        // Two are the most, so CoC boots none of its own accord.
        let refused = mac.start(None, &stop).await.err().unwrap();
        assert!(refused.contains("memory for 2") && refused.contains("iPhone 17, Apple-TV"));
        assert!(mac.start(Some("D"), &stop).await.err().unwrap().contains("no simulator D"));
        asked(folder.path());
        for how in [Leave::Now, Leave::Later, Leave::Off] {
            let attached = mac.start(Some("iPhone 17"), &stop).await.unwrap().unwrap();
            attached.leave(how).await;
        }
        let attached = ["list devices --json", "bootstatus A -b"];
        assert_eq!(
            asked(folder.path()),
            [&attached[..], &attached, &attached, &["shutdown A"]].concat()
        );
        let none = Simulators { xcrun: None, ..Simulators::default() };
        assert!(none.start(None, &stop).await.err().unwrap().contains("only on a Mac"));
    }

    #[tokio::test]
    async fn one_that_was_detached_goes_off_a_while_later_unless_it_is_taken() {
        let folder = tempfile::tempdir().unwrap();
        let (mac, stop) = (mac(folder.path()), CancellationToken::new());
        devices(folder.path(), &[("iOS-26-0", "iPhone 17", "A", "Shutdown")]);
        mac.start(Some("A"), &stop).await.unwrap().unwrap().leave(Leave::Later).await;
        let taken = mac.start(Some("A"), &stop).await.unwrap().unwrap();
        // The first shutdown waits already.
        tokio::task::yield_now().await;
        asked(folder.path());
        tokio::time::pause();
        sleep(LINGER + Duration::from_secs(1)).await;
        assert!(asked(folder.path()).is_empty());
        taken.leave(Leave::Later).await;
        sleep(LINGER + Duration::from_secs(1)).await;
        tokio::time::resume();
        sleep(Duration::from_millis(300)).await;
        assert_eq!(asked(folder.path()), ["shutdown A"]);
    }

    #[tokio::test]
    async fn a_mac_without_simulators_says_what_it_lacks_and_makes_one() {
        let folder = tempfile::tempdir().unwrap();
        let mac = mac(folder.path());
        let list = json_text(&mac.list().await.unwrap());
        assert_eq!(list, r#"{"devices":[],"setup":{"xcode":true,"ios":true}}"#);
        assert_eq!(
            json_text(&mac.kinds().await.unwrap().prop("0").prop("kinds").prop("0")),
            r#"{"id":"ipad","name":"iPad Pro"}"#
        );
        assert!(mac.add("--set", "ipad", "ios").await.is_err());
        asked(folder.path());
        assert_eq!(mac.add(" Mine ", "ipad", "ios").await.unwrap(), "OWN");
        assert_eq!(asked(folder.path()), ["create Mine ipad ios"]);
        std::fs::write(folder.path().join("devices.json"), "").unwrap();
        let list = json_text(&mac.list().await.unwrap());
        assert_eq!(list, r#"{"devices":[],"setup":{"xcode":false,"ios":false}}"#);
    }

    #[tokio::test]
    async fn one_that_does_not_start_is_shut_down() {
        let folder = tempfile::tempdir().unwrap();
        let (mac, stop) = (mac(folder.path()), CancellationToken::new());
        std::fs::write(folder.path().join("broken"), "").unwrap();
        let failed = mac.start(None, &stop).await.err().unwrap();
        assert_eq!(failed, "simctl bootstatus failed: no room");
        assert_eq!(asked(folder.path()).last().unwrap(), "shutdown OWN");
        std::fs::write(folder.path().join("slow"), "").unwrap();
        let cancel = async {
            sleep(Duration::from_millis(500)).await;
            stop.cancel();
        };
        let (started, ()) = tokio::join!(mac.start(None, &stop), cancel);
        assert!(started.unwrap().is_none());
        assert_eq!(asked(folder.path()).last().unwrap(), "shutdown OWN");
    }

    #[tokio::test]
    async fn one_whose_home_screen_keeps_crashing_is_shut_down() {
        let folder = tempfile::tempdir().unwrap();
        let (mac, stop) = (mac(folder.path()), CancellationToken::new());
        std::fs::write(folder.path().join("slow"), "").unwrap();
        // Not up yet, then launched once, as in any boot; then it crashes.
        let crash = async {
            sleep(HOME_POLL + Duration::from_secs(1)).await;
            std::fs::write(folder.path().join("runs"), "1").unwrap();
            sleep(HOME_POLL).await;
            std::fs::write(folder.path().join("runs"), HOME_RUNS.to_string()).unwrap();
        };
        let (started, ()) = tokio::join!(mac.start(None, &stop), crash);
        let failed = started.err().unwrap();
        assert_eq!(failed, "The simulator's home screen kept crashing while it started. Try again");
        let asked = asked(folder.path());
        let looked = format!("spawn OWN launchctl print {HOME_SCREEN}");
        assert_eq!(asked.iter().filter(|asked| **asked == looked).count(), 3);
        assert_eq!(asked.last().unwrap(), "shutdown OWN");
    }
}
