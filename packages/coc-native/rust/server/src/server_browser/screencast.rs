//! Streams a page to its viewers. A viewer that is behind gets only the newest
//! frame, and Chromium renders the next one only after somebody has drawn the
//! last, so slow links never queue frames. Moving pages are sent at one pixel
//! per point; a still one is sent again at the viewer's own scale. Chromium
//! also sends frames when nothing changed, such as after each picture; those
//! go no further.

use std::future::Future;
use std::sync::{Arc, MutexGuard, PoisonError};
use std::time::Duration;

use base64::prelude::{Engine, BASE64_STANDARD};
use bytes::Bytes;
use coc_native_core::ralph::json::Js;
use tokio::sync::mpsc::UnboundedSender;
use tokio::time::Instant;
use tokio_tungstenite::tungstenite::Message;

use super::tab::Tab;
use super::{js, number, text};

/// Shortest time between two frames.
const FRAME_TIME: Duration = Duration::from_millis(50);
/// How long the page must stay still before a sharp picture replaces the last frame.
const STILL: Duration = Duration::from_millis(250);

/// One watch of a viewer. The next frame waits until the viewer has drawn the last.
pub struct FrameViewer {
    /// The viewer's pixel ratio.
    pub scale: f64,
    /// Tells its frames from those of the viewer's other watches.
    pub mark: u8,
    pub send: UnboundedSender<Message>,
}

impl FrameViewer {
    fn show(&self, jpeg: &[u8]) {
        let mut frame = Vec::with_capacity(1 + jpeg.len());
        frame.push(self.mark);
        frame.extend_from_slice(jpeg);
        let _ = self.send.send(Message::binary(frame));
    }
}

struct Watching {
    viewer: Arc<FrameViewer>,
    busy: bool,
    next: Option<Bytes>,
}

impl Watching {
    fn offer(&mut self, frame: &Bytes) {
        if self.busy {
            self.next = Some(frame.clone());
        } else {
            self.busy = true;
            self.viewer.show(frame);
        }
    }
}

#[derive(Default)]
pub struct Cast {
    viewers: Vec<Watching>,
    latest: Option<Bytes>,
    received: Option<Instant>,
    /// The last frame that Chromium was not told about.
    unacknowledged: Option<Js>,
    /// Counts the waits for a still page; only the newest one goes on.
    still: u64,
}

impl Cast {
    pub fn close(&mut self) {
        self.viewers.clear();
        self.still += 1;
    }

    fn offer(&mut self, frame: &Bytes) {
        for watching in &mut self.viewers {
            watching.offer(frame);
        }
    }
}

impl Tab {
    fn cast(&self) -> MutexGuard<'_, Cast> {
        self.cast.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Watches from now on; the answer tells whether frames could be started.
    pub fn watch(
        &self,
        viewer: &Arc<FrameViewer>,
    ) -> impl Future<Output = Result<(), String>> + Send + 'static {
        let mut cast = self.cast();
        let mut watching = Watching { viewer: Arc::clone(viewer), busy: false, next: None };
        if let Some(latest) = &cast.latest {
            watching.offer(latest);
        }
        cast.viewers.push(watching);
        // Sent under the lock, so a start and a stop keep their order.
        let started = (cast.viewers.len() == 1)
            .then(|| self.cdp("Page.startScreencast", js!({ "format": "jpeg", "quality": 60.0 })));
        async move {
            match started {
                Some(started) => started.await.map(drop),
                None => Ok(()),
            }
        }
    }

    pub fn unwatch(self: &Arc<Self>, viewer: &Arc<FrameViewer>) {
        let mut cast = self.cast();
        let before = cast.viewers.len();
        cast.viewers.retain(|watching| !Arc::ptr_eq(&watching.viewer, viewer));
        if cast.viewers.len() == before {
            return;
        }
        if !cast.viewers.is_empty() {
            return self.acknowledge(&mut cast);
        }
        cast.still += 1;
        cast.latest = None;
        cast.unacknowledged = None;
        drop(self.cdp("Page.stopScreencast", js!({})));
    }

    pub fn drawn(self: &Arc<Self>, viewer: &Arc<FrameViewer>) {
        let mut cast = self.cast();
        let own = |watching: &&mut Watching| Arc::ptr_eq(&watching.viewer, viewer);
        let Some(watching) = cast.viewers.iter_mut().find(own) else { return };
        watching.busy = false;
        if let Some(next) = watching.next.take() {
            watching.offer(&next);
        }
        self.acknowledge(&mut cast);
    }

    pub(super) fn cast_frame(self: &Arc<Self>, params: &Js) {
        let (width, height) = self.size();
        let mut cast = self.cast();
        cast.unacknowledged = Some(params.prop("sessionId"));
        cast.received = Some(Instant::now());
        let data = BASE64_STANDARD.decode(text(params, "data").unwrap_or_default());
        let frame = Bytes::from(data.unwrap_or_default());
        // While Chromium takes a picture, its frames show the picture's view instead of the page's.
        let shown = params.prop("metadata");
        let of_page =
            number(&shown, "deviceWidth") == width && number(&shown, "deviceHeight") == height;
        if !of_page || cast.latest.as_ref() == Some(&frame) {
            return self.acknowledge(&mut cast);
        }
        cast.latest = Some(frame.clone());
        cast.offer(&frame);
        self.sharpen_when_still(&mut cast);
    }

    fn acknowledge(self: &Arc<Self>, cast: &mut Cast) {
        let Some(session) = cast.unacknowledged.take() else { return };
        let (tab, received) = (Arc::clone(self), cast.received);
        tokio::spawn(async move {
            if let Some(received) = received {
                tokio::time::sleep_until(received + FRAME_TIME).await;
            }
            drop(tab.cdp("Page.screencastFrameAck", js!({ "sessionId": session })));
        });
    }

    fn sharpen_when_still(self: &Arc<Self>, cast: &mut Cast) {
        cast.still += 1;
        let (tab, still) = (Arc::clone(self), cast.still);
        tokio::spawn(async move {
            tokio::time::sleep(STILL).await;
            tab.sharpen(still).await;
        });
    }

    async fn sharpen(self: &Arc<Self>, still: u64) {
        let (scale, shown) = {
            let mut cast = self.cast();
            if cast.still != still || cast.viewers.is_empty() {
                return;
            }
            if cast.viewers.iter().any(|watching| watching.busy) {
                return self.sharpen_when_still(&mut cast);
            }
            let scales = cast.viewers.iter().map(|watching| watching.viewer.scale);
            (scales.fold(1.0, f64::max), cast.latest.clone())
        };
        let (width, height) = self.size();
        let Ok((x, y)) = self.viewport_position().await else { return };
        let clip = js!({ "x": x, "y": y, "width": width, "height": height, "scale": scale });
        let picture = js!({ "format": "jpeg", "quality": 80.0, "clip": clip });
        // Fails when the page went away or is navigating; its next frame shows it.
        let Ok(data) = self.picture(picture).await else { return };
        let Ok(sharp) = BASE64_STANDARD.decode(data) else { return };
        let Ok(position) = self.viewport_position().await else { return };
        let mut cast = self.cast();
        // A page that moved on meanwhile gets its own sharp picture once it is still.
        if cast.still != still || cast.latest != shown || cast.viewers.is_empty() {
            return;
        }
        if position == (x, y) && self.size() == (width, height) {
            cast.offer(&Bytes::from(sharp));
        } else {
            self.sharpen_when_still(&mut cast);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::server_browser::chromium::Chromium;
    use crate::server_browser::tab::Policy;
    use tokio::sync::mpsc::{self, UnboundedReceiver};

    struct Fake {
        chromium: Arc<Chromium>,
        commands: UnboundedReceiver<String>,
        tab: Arc<Tab>,
        frames: UnboundedReceiver<Message>,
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
            let (send, frames) = mpsc::unbounded_channel();
            let viewer = Arc::new(FrameViewer { scale: 2.0, mark: 7, send });
            let mut cast = tab.cast();
            cast.viewers.push(Watching { viewer, busy: false, next: None });
            cast.latest = Some(Bytes::from_static(b"frame"));
            cast.still = 1;
            drop(cast);
            Self { chromium, commands, tab, frames }
        }

        async fn command(&mut self, method: &str) -> Js {
            let command = tokio::time::timeout(Duration::from_secs(2), self.commands.recv())
                .await
                .unwrap()
                .unwrap();
            let command = Js::parse(&command).unwrap();
            assert_eq!(text(&command, "method"), Some(method));
            command
        }

        fn viewport(&self, command: &Js, x: f64, y: f64) {
            let shown = js!({ "pageX": x, "pageY": y });
            self.chromium.answer(command, js!({ "cssVisualViewport": shown }));
        }
    }

    async fn capture(fake: &mut Fake) -> tokio::task::JoinHandle<()> {
        let tab = Arc::clone(&fake.tab);
        let task = tokio::spawn(async move { tab.sharpen(1).await });
        let metrics = fake.command("Page.getLayoutMetrics").await;
        fake.viewport(&metrics, 12.0, 640.0);
        let picture = fake.command("Page.captureScreenshot").await;
        let clip = picture.prop("params").prop("clip");
        assert_eq!(
            (
                number(&clip, "x"),
                number(&clip, "y"),
                number(&clip, "width"),
                number(&clip, "height"),
                number(&clip, "scale")
            ),
            (12.0, 640.0, 1280.0, 800.0, 2.0)
        );
        fake.chromium.answer(&picture, js!({ "data": "c2hhcnA=" }));
        task
    }

    #[tokio::test]
    async fn sharp_picture_uses_the_scrolled_viewport() {
        let mut fake = Fake::new();
        let task = capture(&mut fake).await;
        let metrics = fake.command("Page.getLayoutMetrics").await;
        fake.viewport(&metrics, 12.0, 640.0);
        task.await.unwrap();
        assert_eq!(fake.frames.try_recv().unwrap().into_data().as_ref(), b"\x07sharp");
    }

    #[tokio::test]
    async fn a_resize_waits_for_the_picture_being_taken() {
        let mut fake = Fake::new();
        let taking = Arc::clone(&fake.tab);
        let taking = tokio::spawn(async move { taking.picture(js!({})).await });
        let picture = fake.command("Page.captureScreenshot").await;
        let resized = Arc::clone(&fake.tab);
        let resizing = tokio::spawn(async move { resized.resize(402.0, 874.0).await });
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(fake.commands.try_recv().is_err());
        fake.chromium.answer(&picture, js!({ "data": "c2hhcnA=" }));
        let resize = fake.command("Emulation.setDeviceMetricsOverride").await;
        assert_eq!(number(&resize.prop("params"), "width"), 402.0);
        fake.chromium.answer(&resize, js!({}));
        assert!(taking.await.unwrap().is_ok() && resizing.await.unwrap().is_ok());
    }

    #[tokio::test]
    async fn sharp_picture_is_discarded_if_the_page_moves_on() {
        for changed_frame in [false, true] {
            let mut fake = Fake::new();
            let task = capture(&mut fake).await;
            let metrics = fake.command("Page.getLayoutMetrics").await;
            if changed_frame {
                fake.tab.cast().latest = Some(Bytes::from_static(b"new frame"));
            }
            fake.viewport(&metrics, 12.0, if changed_frame { 640.0 } else { 900.0 });
            task.await.unwrap();
            assert!(fake.frames.try_recv().is_err());
        }
    }
}
