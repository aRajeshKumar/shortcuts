//! One page of the server's Chromium. Its top-level document is always one
//! its window may show (or blank).

use std::collections::HashSet;
use std::future::Future;
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError};
use std::time::Duration;

use coc_native_core::ralph::json::Js;
use coc_native_core::server_browser;
use futures_util::future::join_all;
use tokio::sync::{mpsc, watch, Mutex as Queue, OwnedMutexGuard};
use tokio::time::sleep;
use tokio_util::sync::CancellationToken;

use super::annotation::Mode;
use super::chromium::Chromium;
use super::frames::Frames;
use super::page::{self, Outcome, Page};
use super::public_proxy;
use super::screencast::Cast;
use super::{js, json_text, number, platform, text};

pub const BLANK: &str = "about:blank";
/// How long an agent's command may take.
const COMMAND_LIMIT: Duration = Duration::from_secs(60);
const STEP: Duration = Duration::from_millis(25);
/// How long back, forward or reload may take to replace the document.
const NAVIGATION_STEPS: u32 = 80;
/// A blinking caret would repaint, and so send, every focused page twice a second.
const STEADY_CARET: &str = "const sheet = new CSSStyleSheet(); sheet.replaceSync(':root { caret-animation: manual }'); document.adoptedStyleSheets.push(sheet);";
/// Pastes text into a page where nothing has the focus, and says whether it did.
const PASTE: &str = "text => {
    const { activeElement, body } = document;
    if (activeElement && activeElement !== body) return false;
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', text);
    const paste = new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true });
    (body ?? document).dispatchEvent(paste);
    return true;
}";

/// The pages a window's tabs may show at the top level: this machine's, plus
/// the sites whose sign-in was shared with it; or only public websites.
#[derive(Default)]
pub struct Policy {
    sites: Mutex<Vec<String>>,
    outside: bool,
}

impl Policy {
    pub fn outside() -> Self {
        Self { outside: true, ..Self::default() }
    }

    fn sites(&self) -> Vec<String> {
        self.sites.lock().unwrap_or_else(PoisonError::into_inner).clone()
    }

    pub fn add(&self, site: String) {
        let mut sites = self.sites.lock().unwrap_or_else(PoisonError::into_inner);
        if !sites.contains(&site) {
            sites.push(site);
        }
    }

    fn ask(&self, op: &str, url: &str) -> Js {
        let asked = js!({ "op": op, "url": url, "sites": self.sites() });
        server_browser::run(&asked).unwrap_or_default()
    }

    /// That a window with these sites may show `url`.
    pub fn check(&self, url: &str) -> Result<(), String> {
        let op = if self.outside { "outsideAllowed" } else { "pageAllowed" };
        if self.ask(op, url) == Js::Bool(true) {
            Ok(())
        } else {
            Err(self.refusal(url))
        }
    }

    fn refusal(&self, url: &str) -> String {
        let op = if self.outside { "outsideRefusal" } else { "pageRefusal" };
        self.ask(op, url).js_string()
    }
}

/// Stops a command: nothing new starts, but what Chromium was already asked is
/// waited for.
#[derive(Default)]
pub struct Cancel {
    token: CancellationToken,
    why: OnceLock<String>,
}

impl Cancel {
    pub fn stop(&self, why: &str) {
        let _ = self.why.set(why.to_owned());
        self.token.cancel();
    }

    pub async fn stopped(&self) -> String {
        self.token.cancelled().await;
        self.why.get().cloned().unwrap_or_default()
    }

    pub fn check(&self) -> Result<(), String> {
        self.why.get().cloned().map_or(Ok(()), Err)
    }

    pub async fn sleep(&self, time: Duration) -> Result<(), String> {
        tokio::select! {
            why = self.stopped() => Err(why),
            () = sleep(time) => Ok(()),
        }
    }
}

/// What an agent's commands on one page remember.
#[derive(Default)]
pub struct Kept {
    pub next_ref: u64,
    /// Which documents each read that goes on was of.
    pub read_documents: Vec<(String, String)>,
}

struct State {
    /// The panel view this page shows in, when a viewer opened it; other pages
    /// go by their own id. Empty while viewers must not see it.
    view: String,
    /// Counts where viewers sent the page, so that only the last one counts.
    sent: u64,
    size: (f64, f64),
    can_go_back: bool,
    can_go_forward: bool,
    title: String,
    url: String,
    loading: bool,
    navigations: u64,
    blocked: Option<String>,
    /// Sessions of the page's frames in other processes; other sessions are
    /// not this tab's.
    frame_sessions: HashSet<String>,
    /// Counts what is learned about the address, so that a late answer never
    /// replaces a newer one.
    asked: u64,
    known: u64,
}

pub struct Tab {
    chromium: Arc<Chromium>,
    pub id: String,
    session: String,
    chat: String,
    changed: mpsc::UnboundedSender<String>,
    policy: Arc<Policy>,
    state: Mutex<State>,
    /// Agents' commands and entering comment mode, one at a time.
    queue: Arc<Queue<Kept>>,
    /// Chromium moves the page's view to the clip while it takes a picture, so
    /// two at once spoil each other's.
    pictures: Queue<()>,
    /// Whose turn it is to play an input.
    inputs: Queue<()>,
    /// Inputs already sent, whose answers have not yet arrived.
    pending_inputs: watch::Sender<usize>,
    /// Dialog openings and whether one is still open.
    dialog: watch::Sender<(u64, bool)>,
    closed: Cancel,
    pub(super) frames: Mutex<Frames>,
    pub(super) cast: Mutex<Cast>,
    /// The comment mode that is open on the page.
    pub(super) comments: Mutex<Option<Arc<Mode>>>,
    /// Where saved comments' pins were last drawn.
    pub(super) pins: Mutex<Option<i64>>,
}

/// Whether back or forward may go there; the tab's own starting page is not
/// somewhere to go back to.
fn is_step(entry: Option<&Js>) -> bool {
    entry.and_then(|entry| text(entry, "url")).is_some_and(|url| !url.is_empty() && url != BLANK)
}

impl Tab {
    pub fn new(
        chromium: Arc<Chromium>,
        id: &str,
        session: &str,
        chat: &str,
        policy: Arc<Policy>,
        changed: mpsc::UnboundedSender<String>,
    ) -> Arc<Self> {
        let state = State {
            view: id.to_owned(),
            sent: 0,
            // Until somebody watches the page in a panel of another size.
            size: (1280.0, 800.0),
            can_go_back: false,
            can_go_forward: false,
            title: String::new(),
            url: BLANK.to_owned(),
            loading: false,
            navigations: 0,
            blocked: None,
            frame_sessions: HashSet::new(),
            asked: 0,
            known: 0,
        };
        Arc::new(Self {
            chromium,
            id: id.to_owned(),
            session: session.to_owned(),
            chat: chat.to_owned(),
            changed,
            policy,
            state: Mutex::new(state),
            queue: Arc::default(),
            pictures: Queue::default(),
            inputs: Queue::default(),
            pending_inputs: watch::Sender::new(0),
            dialog: watch::Sender::new((0, false)),
            closed: Cancel::default(),
            frames: Mutex::default(),
            cast: Mutex::default(),
            comments: Mutex::default(),
            pins: Mutex::default(),
        })
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn changed(&self) {
        let _ = self.changed.send(self.chat.clone());
    }

    /// Runs a DevTools command on the page or one of its frames. Sent at once.
    pub fn send(
        &self,
        method: &str,
        params: &Js,
        session: Option<&str>,
    ) -> impl Future<Output = Result<Js, String>> + Send + 'static {
        self.chromium.send(method, params, Some(session.unwrap_or(&self.session)))
    }

    pub fn cdp(
        &self,
        method: &str,
        params: Js,
    ) -> impl Future<Output = Result<Js, String>> + Send + 'static {
        self.send(method, &params, None)
    }

    /// The document coordinates of the visible viewport.
    pub(super) async fn viewport_position(&self) -> Result<(f64, f64), String> {
        let metrics = self.cdp("Page.getLayoutMetrics", js!({})).await?;
        let shown = metrics
            .get("cssVisualViewport")
            .or(metrics.get("visualViewport"))
            .ok_or("Browser viewport unavailable")?;
        let position = (number(shown, "pageX"), number(shown, "pageY"));
        if !position.0.is_finite() || !position.1.is_finite() {
            return Err("Browser viewport unavailable".into());
        }
        Ok(position)
    }

    /// Takes a picture, once those asked for before are done: its base64 data.
    pub async fn picture(&self, params: Js) -> Result<String, String> {
        let _one = self.pictures.lock().await;
        let picture = self.cdp("Page.captureScreenshot", params).await?;
        let data = text(&picture, "data").filter(|data| !data.is_empty());
        Ok(data.ok_or("Browser screenshot returned no image")?.to_owned())
    }

    /// Sets up the paused page, then lets it load.
    pub fn start(&self) -> impl Future<Output = Result<(), String>> + Send + 'static {
        let documents = js!({
            "urlPattern": "*", "resourceType": "Document", "requestStage": "Request",
        });
        let steps = [
            ("Page.enable", js!({})),
            ("Fetch.enable", js!({ "patterns": vec![documents] })),
            ("Emulation.setDeviceMetricsOverride", self.metrics()),
            (
                "Page.addScriptToEvaluateOnNewDocument",
                js!({ "source": STEADY_CARET, "worldName": "coc" }),
            ),
            // Pages behave as focused whether or not anyone is watching.
            ("Emulation.setFocusEmulationEnabled", js!({ "enabled": true })),
            ("Runtime.runIfWaitingForDebugger", js!({})),
        ];
        let steps = steps.map(|(method, params)| self.cdp(method, params));
        async move { join_all(steps).await.into_iter().collect::<Result<Vec<_>, _>>().map(drop) }
    }

    pub fn view(&self) -> String {
        self.state().view.clone()
    }

    pub fn set_view(&self, view: &str) {
        self.state().view = view.to_owned();
    }

    /// Notes that a viewer sent the page somewhere; the answer tells whether
    /// that is still the last time.
    pub fn sent(self: &Arc<Self>) -> impl Fn() -> bool + Send + 'static {
        let mut state = self.state();
        state.sent += 1;
        let (tab, turn) = (Arc::clone(self), state.sent);
        move || tab.state().sent == turn
    }

    /// The key of its window.
    pub fn chat(&self) -> &str {
        &self.chat
    }

    /// Closes the page; its browser then forgets it.
    pub async fn shut(&self) -> Result<(), String> {
        self.chromium
            .send("Target.closeTarget", &js!({ "targetId": self.id }), None)
            .await
            .map(drop)
    }

    pub fn is_closed(&self) -> bool {
        self.closed.check().is_err()
    }

    /// Whether its window may show `url`.
    pub fn may_show(&self, url: &str) -> bool {
        self.policy.check(url).is_ok()
    }

    /// Whether it is in a window with somebody's sign-ins, which never leaves
    /// their sites.
    pub fn is_signed_in(&self) -> bool {
        !self.policy.sites().is_empty()
    }

    pub fn url(&self) -> String {
        self.state().url.clone()
    }

    pub fn title(&self) -> String {
        self.state().title.clone()
    }

    pub fn is_loading(&self) -> bool {
        self.state().loading
    }

    /// What viewers show about the page.
    pub fn shown(&self) -> Js {
        let sites = self.policy.sites();
        let state = self.state();
        js!({
            "id": state.view, "title": state.title, "url": state.url, "loading": state.loading,
            "canGoBack": state.can_go_back, "canGoForward": state.can_go_forward,
            "signedIn": Some(sites).filter(|sites| !sites.is_empty()),
        })
    }

    /// Reads the current title and address, which pages change without any event.
    pub fn refresh(self: &Arc<Self>) -> impl Future<Output = Result<(), String>> + Send + 'static {
        let (tab, turn, history) = {
            let mut state = self.state();
            state.asked += 1;
            (Arc::clone(self), state.asked, self.history())
        };
        async move {
            let (at, entries) = history.await?;
            let current = entries.get(at).cloned().unwrap_or_default();
            let mut state = tab.state();
            if turn <= state.known {
                return Ok(());
            }
            state.known = turn;
            // A new popup starts on an entry without an address, even just after its page arrived.
            if let Some(url) = text(&current, "url").filter(|url| !url.is_empty()) {
                state.title = current.prop("title").js_string();
                state.url = url.to_owned();
            }
            state.can_go_back = is_step(at.checked_sub(1).and_then(|at| entries.get(at)));
            state.can_go_forward = is_step(entries.get(at + 1));
            Ok(())
        }
    }

    fn history(&self) -> impl Future<Output = Result<(usize, Vec<Js>), String>> + Send + 'static {
        let history = self.cdp("Page.getNavigationHistory", js!({}));
        async move {
            let history = history.await?;
            let entries = match history.prop("entries") {
                Js::Arr(entries) => entries,
                _ => Vec::new(),
            };
            Ok((number(&history, "currentIndex") as usize, entries))
        }
    }

    /// Looks for a new title or address, and tells viewers.
    pub async fn follow(self: &Arc<Self>) {
        let before = self.shown();
        if self.refresh().await.is_ok() && self.shown() != before {
            self.changed();
        }
    }

    pub fn size(&self) -> (f64, f64) {
        self.state().size
    }

    fn metrics(&self) -> Js {
        let (width, height) = self.size();
        js!({ "width": width, "height": height, "deviceScaleFactor": 1.0, "mobile": false })
    }

    pub async fn resize(&self, width: f64, height: f64) -> Result<(), String> {
        let side = |value: f64| (value + 0.5).floor().clamp(100.0, 4000.0);
        self.state().size = (side(width), side(height));
        // Once Chromium has taken a picture, it puts back the size from before it.
        let _no_picture = self.pictures.lock().await;
        self.cdp("Emulation.setDeviceMetricsOverride", self.metrics()).await.map(drop)
    }

    /// Plays one input of a viewer, after those before it. A shortcut brings
    /// the press of its Cmd or Ctrl key, which viewers never send on its own:
    /// some pages, such as an iPhone Simulator's, go by that press.
    pub async fn input(&self, input: &Js) -> Result<(), String> {
        // Held until the input is on its way, not until the page took it.
        let turn = self.inputs.lock().await;
        let is = |key: &str, value: &str| text(input, key) == Some(value);
        if is("kind", "text") && self.paste(&input.prop("text")).await? {
            return Ok(());
        }
        let shortcut = is("kind", "key") && is("event", "down") && input.prop("primary").truthy();
        let played = if shortcut {
            let (key, code, number) = match platform() {
                "darwin" => ("Meta", "MetaLeft", 91.0),
                _ => ("Control", "ControlLeft", 17.0),
            };
            let press = |down: bool| {
                js!({
                    "kind": "key", "event": if down { "down" } else { "up" }, "key": key,
                    "code": code, "keyCode": number, "primary": down,
                })
            };
            vec![self.play(&press(true))?, self.play(input)?, self.play(&press(false))?]
        } else {
            vec![self.play(input)?]
        };
        drop(turn);
        for played in join_all(played.into_iter().flatten()).await {
            played?;
        }
        Ok(())
    }

    /// Hands text to a page where nothing has the focus as a paste, as a
    /// browser does. False when an element has it and takes the text itself.
    async fn paste(&self, pasted: &Js) -> Result<bool, String> {
        self.closed.check()?;
        let mut dialog = self.dialog.subscribe();
        let (opening, open) = *dialog.borrow_and_update();
        if open {
            return Err("Browser page has an open dialog".to_owned());
        }
        let mut pending = self.pending_inputs.subscribe();
        let work = async {
            pending.wait_for(|count| *count == 0).await.map_err(|_| "Browser input failed")?;
            let script = format!("({PASTE})({})", json_text(pasted));
            match page::evaluate(self, &script, None, None, false).await? {
                Outcome::Value(pasted) => Ok(pasted == Some(Js::Bool(true))),
                Outcome::Threw(error) => Err(error),
            }
        };
        tokio::select! {
            biased;
            why = self.closed.stopped() => Err(why),
            _ = dialog.wait_for(|(number, open)| *number != opening || *open) =>
                Err("Browser page has an open dialog".to_owned()),
            result = work => result,
        }
    }

    /// Sends one input to the page at once; `None` for one that plays nothing.
    fn play(
        &self,
        input: &Js,
    ) -> Result<Option<impl Future<Output = Result<Js, String>> + Send + 'static>, String> {
        let (width, height) = self.size();
        let size = js!({ "width": width, "height": height });
        let op = js!({ "op": "inputCall", "input": input, "size": size, "platform": platform() });
        let Js::Arr(call) = server_browser::run(&op)? else { return Ok(None) };
        let [Js::Str(method), params] = call.as_slice() else { return Ok(None) };
        let sent = self.send(method, params, None);
        self.pending_inputs.send_modify(|count| *count += 1);
        let pending = self.pending_inputs.clone();
        let closed = self.closed.token.clone();
        let task = tokio::spawn(async move {
            let answer = tokio::select! {
                answer = sent => answer,
                () = closed.cancelled() => Err("Browser tab closed".to_owned()),
            };
            pending.send_modify(|count| *count -= 1);
            answer
        });
        Ok(Some(async move { task.await.map_err(|_| "Browser input failed".to_owned())? }))
    }

    pub async fn navigate(&self, url: &str) -> Result<(), String> {
        self.policy.check(url)?;
        if self.policy.outside {
            public_proxy::check(url).await?;
        }
        self.state().blocked = None;
        let went = self.cdp("Page.navigate", js!({ "url": url })).await?;
        self.check_blocked()?;
        match text(&went, "errorText").filter(|error| !error.is_empty()) {
            Some(error) => Err(format!("Could not open {url}: {error}")),
            None => Ok(()),
        }
    }

    /// Goes `back` or `forward`, or loads the page again.
    pub async fn go(&self, action: &str) -> Result<(), String> {
        let before = self.state().navigations;
        if action == "reload" {
            self.cdp("Page.reload", js!({})).await?;
        } else {
            let (at, entries) = self.history().await?;
            let at = if action == "back" { at.checked_sub(1) } else { Some(at + 1) };
            let entry = at.and_then(|at| entries.get(at)).filter(|entry| is_step(Some(entry)));
            let entry = entry.ok_or_else(|| format!("No page to go {action} to"))?;
            let there = js!({ "entryId": entry.prop("id") });
            self.cdp("Page.navigateToHistoryEntry", there).await?;
        }
        // The reply arrives before the document changes, and a move within one
        // document never reports loading.
        for _ in 0..NAVIGATION_STEPS {
            if self.state().navigations != before {
                break;
            }
            sleep(STEP).await;
        }
        Ok(())
    }

    /// Gives a navigation started by the last input time to begin and end,
    /// then reports one that was blocked.
    pub async fn settle(&self, cancel: &Cancel) -> Result<(), String> {
        cancel.sleep(Duration::from_millis(50)).await?;
        // On a busy machine that is not always enough. The page answers in
        // order, so once it does, whatever the input started has been reported.
        // Fails when a new document replaced the page.
        let _ = self.cdp("Runtime.evaluate", js!({ "expression": "0" })).await;
        // A redirect outside is only blocked once the first server has
        // answered, which can take any time.
        while self.is_loading() {
            cancel.sleep(STEP).await?;
        }
        self.check_blocked()
    }

    /// The refusal of the last page that was blocked, once.
    pub fn take_blocked(&self) -> Option<String> {
        let url = self.state().blocked.take()?;
        Some(self.policy.refusal(&url))
    }

    fn check_blocked(&self) -> Result<(), String> {
        self.take_blocked().map_or(Ok(()), Err)
    }

    /// Runs `work` after what is already running on the page. It is stopped
    /// after a minute, when `caller` is done, or when the page is closed; its
    /// caller is told at once, while the next command waits until everything
    /// this one asked of Chromium is answered.
    pub async fn command<T, F, Done>(
        self: &Arc<Self>,
        caller: impl Future<Output = ()>,
        work: F,
    ) -> Result<T, String>
    where
        T: Send + 'static,
        F: FnOnce(Page) -> Done + Send + 'static,
        Done: Future<Output = Result<T, String>> + Send,
    {
        self.closed.check()?;
        let cancel = Arc::new(Cancel::default());
        let turn = Arc::clone(&self.queue).lock_owned();
        let (tab, stop) = (Arc::clone(self), Arc::clone(&cancel));
        let mut running = tokio::spawn(async move {
            let kept: OwnedMutexGuard<Kept> = turn.await;
            stop.check()?;
            let done = work(Page::new(tab, kept, Arc::clone(&stop))).await?;
            stop.check()?;
            Ok(done)
        });
        let why = tokio::select! {
            done = &mut running => {
                return done.unwrap_or_else(|_| Err("Browser command failed".to_owned()));
            }
            why = self.closed.stopped() => why,
            () = sleep(COMMAND_LIMIT) => "Browser command timed out after 60s".to_owned(),
            () = caller => "This operation was aborted".to_owned(),
        };
        cancel.stop(&why);
        Err(why)
    }

    /// Whether a user is commenting on the page, so nothing else may use it.
    pub fn is_commenting(&self) -> bool {
        self.comments.lock().unwrap_or_else(PoisonError::into_inner).is_some()
    }

    /// Handles an event of this page or one of its frames; false when it
    /// belongs to neither.
    pub fn receive(self: &Arc<Self>, method: &str, params: &Js, session: &str) -> bool {
        let own = session == self.session;
        {
            let mut state = self.state();
            if !own && !state.frame_sessions.contains(session) {
                return false;
            }
            let child = || params.prop("sessionId").js_string();
            match method {
                "Target.attachedToTarget" => {
                    state.frame_sessions.insert(child());
                }
                "Target.detachedFromTarget" => {
                    state.frame_sessions.remove(&child());
                }
                _ => {}
            }
        }
        let session = (!own).then_some(session);
        if own {
            self.follow_page(method, params);
        }
        self.frames.lock().unwrap_or_else(PoisonError::into_inner).event(method, params, session);
        if own {
            if method == "Page.screencastFrame" {
                self.cast_frame(params);
            }
            let mode = self.comments.lock().unwrap_or_else(PoisonError::into_inner).clone();
            if let Some(mode) = mode {
                mode.event(method, params);
            }
        }
        true
    }

    fn follow_page(self: &Arc<Self>, method: &str, params: &Js) {
        // The top-level frame has the page's own target id.
        let main = text(params, "frameId") == Some(&*self.id);
        match method {
            "Fetch.requestPaused" => self.gate(params, main),
            "Page.frameStartedLoading" if main => {
                self.state().loading = true;
                self.changed();
            }
            "Page.frameStoppedLoading" if main => {
                self.state().loading = false;
                self.announce();
            }
            "Page.navigatedWithinDocument" if main => {
                self.moved(params.prop("url").js_string());
            }
            "Page.frameNavigated" => {
                let frame = params.prop("frame");
                if text(&frame, "id") == Some(&*self.id) {
                    let fragment = text(&frame, "urlFragment").unwrap_or_default();
                    self.moved(frame.prop("url").js_string() + fragment);
                }
            }
            "Page.javascriptDialogOpening" => {
                // Nobody can answer a native dialog here, and an open one freezes the page.
                self.dialog.send_modify(|(number, open)| {
                    *number += 1;
                    *open = true;
                });
                let accept = matches!(text(params, "type"), Some("alert" | "beforeunload"));
                drop(self.cdp("Page.handleJavaScriptDialog", js!({ "accept": accept })));
            }
            "Page.javascriptDialogClosed" => self.dialog.send_modify(|(_, open)| *open = false),
            _ => {}
        }
    }

    fn moved(self: &Arc<Self>, url: String) {
        {
            let mut state = self.state();
            state.navigations += 1;
            state.url = url;
            state.known = state.asked;
        }
        self.announce();
    }

    /// Every top-level document request, redirects included, must be allowed.
    fn gate(&self, params: &Js, main: bool) {
        let url = params.prop("request").prop("url").js_string();
        let request = params.prop("requestId");
        // The answer fails only when the request is already gone.
        if main && self.policy.check(&url).is_err() {
            self.state().blocked = Some(url);
            // Aborting keeps the current page; other failures would replace it with an error page.
            let refuse = js!({ "requestId": request, "errorReason": "Aborted" });
            drop(self.cdp("Fetch.failRequest", refuse));
        } else {
            drop(self.cdp("Fetch.continueRequest", js!({ "requestId": request })));
        }
    }

    /// Reports an event once the details it lacks are read.
    fn announce(self: &Arc<Self>) {
        let (tab, refreshed) = (Arc::clone(self), self.refresh());
        tokio::spawn(async move {
            if refreshed.await.is_ok() {
                tab.changed();
            }
        });
    }

    pub fn close(self: &Arc<Self>, why: &str) {
        let mode = self.comments.lock().unwrap_or_else(PoisonError::into_inner).clone();
        if let Some(mode) = mode {
            drop(mode.stop("unavailable"));
        }
        self.closed.stop(why);
        self.cast.lock().unwrap_or_else(PoisonError::into_inner).close();
        self.frames.lock().unwrap_or_else(PoisonError::into_inner).close();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::task::Poll;
    use tokio::sync::mpsc::UnboundedReceiver;
    use tokio::task::JoinHandle;
    use tokio::time::timeout;

    struct Fake {
        chromium: Arc<Chromium>,
        tab: Arc<Tab>,
        commands: UnboundedReceiver<String>,
    }

    impl Fake {
        fn new() -> Self {
            let (chromium, commands) = Chromium::fake();
            let (changed, _) = mpsc::unbounded_channel();
            let tab = Tab::new(
                Arc::clone(&chromium),
                "tab",
                "session",
                "chat",
                Arc::new(Policy::default()),
                changed,
            );
            Self { chromium, tab, commands }
        }

        async fn command(&mut self, method: &str) -> Js {
            let message =
                timeout(Duration::from_secs(2), self.commands.recv()).await.unwrap().unwrap();
            let command = Js::parse(&message).unwrap();
            assert_eq!(text(&command, "method"), Some(method));
            command
        }

        async fn input(&self, input: Js) -> JoinHandle<Result<(), String>> {
            let tab = Arc::clone(&self.tab);
            let mut work = Box::pin(async move { tab.input(&input).await });
            let first = std::future::poll_fn(|cx| Poll::Ready(work.as_mut().poll(cx))).await;
            assert!(first.is_pending());
            tokio::spawn(work)
        }
    }

    async fn result(task: JoinHandle<Result<(), String>>) -> Result<(), String> {
        timeout(Duration::from_secs(2), task).await.unwrap().unwrap()
    }

    #[tokio::test]
    async fn paste_waits_for_all_earlier_inputs_and_keeps_its_turn() {
        let mut fake = Fake::new();
        let key = fake.input(js!({ "kind": "key", "event": "down", "key": "Tab" })).await;
        let key_call = fake.command("Input.dispatchKeyEvent").await;
        let mouse = fake.input(js!({ "kind": "mouse", "event": "move" })).await;
        let mouse_call = fake.command("Input.dispatchMouseEvent").await;
        let wheel = fake.input(js!({ "kind": "wheel", "deltaY": 1.0 })).await;
        let wheel_call = fake.command("Input.dispatchMouseEvent").await;
        let paste = fake.input(js!({ "kind": "text", "text": "pasted" })).await;
        let later = fake.input(js!({ "kind": "key", "event": "down", "key": "x" })).await;
        assert!(fake.commands.try_recv().is_err());

        fake.chromium.answer(&wheel_call, js!({}));
        result(wheel).await.unwrap();
        fake.chromium.answer(&key_call, js!({}));
        result(key).await.unwrap();
        assert!(fake.commands.try_recv().is_err());
        fake.chromium.answer(&mouse_call, js!({}));
        result(mouse).await.unwrap();

        let focus = fake.command("Runtime.evaluate").await;
        assert!(fake.commands.try_recv().is_err());
        fake.chromium.answer(&focus, js!({ "result": js!({ "value": false }) }));
        let insert = fake.command("Input.insertText").await;
        let after = fake.command("Input.dispatchKeyEvent").await;
        assert_eq!(text(&insert.prop("params"), "text"), Some("pasted"));
        fake.chromium.answer(&insert, js!({}));
        fake.chromium.answer(&after, js!({}));
        result(paste).await.unwrap();
        result(later).await.unwrap();
    }

    #[tokio::test]
    async fn paste_stops_on_close_or_dialog_even_with_unanswered_input() {
        for dialog in [false, true] {
            let mut fake = Fake::new();
            let key = fake.input(js!({ "kind": "key", "event": "down", "key": "a" })).await;
            let key_call = fake.command("Input.dispatchKeyEvent").await;
            let paste = fake.input(js!({ "kind": "text", "text": "pasted" })).await;
            if dialog {
                fake.tab.receive(
                    "Page.javascriptDialogOpening",
                    &js!({ "type": "alert" }),
                    "session",
                );
                fake.command("Page.handleJavaScriptDialog").await;
            } else {
                fake.tab.close("Tab closed");
            }
            let error = result(paste).await.unwrap_err();
            assert_eq!(
                error,
                if dialog { "Browser page has an open dialog" } else { "Tab closed" }
            );
            if dialog {
                let later = fake.input(js!({ "kind": "wheel", "deltaY": 1.0 })).await;
                let wheel = fake.command("Input.dispatchMouseEvent").await;
                fake.chromium.answer(&wheel, js!({}));
                result(later).await.unwrap();
                fake.chromium.answer(&key_call, js!({}));
                result(key).await.unwrap();
            } else {
                assert!(result(key).await.is_err());
            }
        }
    }

    #[tokio::test(start_paused = true)]
    async fn an_input_timeout_releases_a_waiting_paste() {
        let mut fake = Fake::new();
        let key = fake.input(js!({ "kind": "key", "event": "down", "key": "a" })).await;
        let key_call = fake.command("Input.dispatchKeyEvent").await;
        let paste = fake.input(js!({ "kind": "text", "text": "pasted" })).await;
        let later = fake.input(js!({ "kind": "key", "event": "down", "key": "x" })).await;
        assert!(fake.commands.try_recv().is_err());
        tokio::task::yield_now().await;
        tokio::time::advance(super::super::chromium::COMMAND_LIMIT).await;
        assert!(result(key).await.unwrap_err().contains("timed out"));

        let script = fake.command("Runtime.evaluate").await;
        fake.chromium.answer(&script, js!({ "result": js!({ "value": true }) }));
        result(paste).await.unwrap();
        let after = fake.command("Input.dispatchKeyEvent").await;
        fake.chromium.answer(&after, js!({}));
        result(later).await.unwrap();
        fake.chromium.answer(&key_call, js!({}));
    }

    #[tokio::test]
    async fn paste_stops_if_a_dialog_opens_during_its_script() {
        let mut fake = Fake::new();
        let paste = fake.input(js!({ "kind": "text", "text": "pasted" })).await;
        let script = fake.command("Runtime.evaluate").await;
        fake.tab.receive("Page.javascriptDialogOpening", &js!({ "type": "alert" }), "session");
        fake.tab.receive("Page.javascriptDialogClosed", &js!({}), "session");
        fake.command("Page.handleJavaScriptDialog").await;
        assert_eq!(result(paste).await.unwrap_err(), "Browser page has an open dialog");
        fake.chromium.answer(&script, js!({ "result": js!({ "value": true }) }));
    }
}
