//! What the window opens with that `tauri-plugin-window-state` does not keep, in
//! one small file beside the vault: the theme's background, painted before the
//! page exists, where a web view is white, and the screen's scale, because that
//! plugin keeps the size in physical pixels.

use std::path::Path;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::window::Color;
use tauri::{AppHandle, Listener, Manager, PhysicalSize, RunEvent, Runtime, WindowEvent};

use crate::main_thread;

const FILE: &str = "window-start.json";

/// `rememberWindowBackground`'s (`src/lib/platform/window.ts`): `[r, g, b]`, on
/// every theme the page puts on, so first once the page is up.
const BACKGROUND_EVENT: &str = "window-background";

#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
struct Start {
    background: Option<[u8; 3]>,
    scale: Option<f64>,
}

struct State {
    now: Start,
    /// The scale the restored size was kept at, until the window is set right.
    size_kept_at: Option<f64>,
}

fn read(dir: &Path) -> Start {
    std::fs::read(dir.join(FILE))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

fn write(dir: &Path, start: &Start) -> std::io::Result<()> {
    std::fs::write(dir.join(FILE), serde_json::to_vec(start)?)
}

/// The physical size at scale `now` of a window that was `size` at scale `was`,
/// no larger than the screen. `None` where nothing is to change.
fn rescaled(
    size: PhysicalSize<u32>,
    was: f64,
    now: f64,
    screen: Option<PhysicalSize<u32>>,
) -> Option<PhysicalSize<u32>> {
    let same = (was - now).abs() < 0.01;
    if same || !(0.5..=8.0).contains(&was) {
        return None;
    }
    let size = size.to_logical::<f64>(was).to_physical::<u32>(now);
    Some(match screen {
        Some(screen) => {
            PhysicalSize::new(size.width.min(screen.width), size.height.min(screen.height))
        }
        None => size,
    })
}

/// Registered after `tauri-plugin-window-state`, whose size it sets right.
pub fn plugin<R: Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri::plugin::Builder::new("window-start")
        .setup(|app, _| {
            let dir = crate::app_paths::resolve_app_data_dir(app)?;
            let now = read(&dir);
            app.manage(Mutex::new(State {
                now,
                size_kept_at: now.scale,
            }));
            let page = app.clone();
            app.listen(BACKGROUND_EVENT, move |event| {
                let Ok(background) = serde_json::from_str(event.payload()) else {
                    return tracing::warn!(payload = event.payload(), "no colour");
                };
                let app = page.clone();
                main_thread::run(&page, move || page_shows(&app, background));
            });
            Ok(())
        })
        .on_webview_ready(|webview| {
            let background = webview
                .state::<Mutex<State>>()
                .lock()
                .unwrap()
                .now
                .background;
            if let Some([r, g, b]) = background
                && let Err(e) = webview.set_background_color(Some(Color(r, g, b, 255)))
            {
                tracing::warn!(error = %e, "could not paint the empty window");
            }
        })
        .on_event(|app, event| {
            if let RunEvent::WindowEvent {
                event: WindowEvent::ScaleFactorChanged { scale_factor, .. },
                ..
            } = event
            {
                keep(app, |start| start.scale = Some(*scale_factor));
            }
        })
        .build()
}

fn page_shows<R: Runtime>(app: &AppHandle<R>, background: [u8; 3]) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let was = app
        .state::<Mutex<State>>()
        .lock()
        .unwrap()
        .size_kept_at
        .take();
    let Ok(now) = window.scale_factor() else {
        return;
    };
    let free = !window.is_maximized().unwrap_or(true) && !window.is_fullscreen().unwrap_or(true);
    if let (Some(was), true, Ok(size)) = (was, free, window.inner_size()) {
        let screen = window.current_monitor().ok().flatten().map(|m| *m.size());
        if let Some(size) = rescaled(size, was, now, screen)
            && let Err(e) = window.set_size(size)
        {
            tracing::warn!(error = %e, "could not size the window for this screen");
        }
    }
    keep(app, |start| {
        *start = Start {
            background: Some(background),
            scale: Some(now),
        };
    });
}

fn keep<R: Runtime>(app: &AppHandle<R>, change: impl FnOnce(&mut Start)) {
    let state = app.state::<Mutex<State>>();
    let mut state = state.lock().unwrap();
    let before = state.now;
    change(&mut state.now);
    if state.now == before {
        return;
    }
    let written =
        crate::app_paths::resolve_app_data_dir(app).and_then(|dir| write(&dir, &state.now));
    if let Err(e) = written {
        tracing::warn!(error = %e, "could not keep what the window opens with");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const fn size(width: u32, height: u32) -> PhysicalSize<u32> {
        PhysicalSize::new(width, height)
    }

    #[test]
    fn a_window_keeps_its_logical_size_on_a_screen_of_another_scale() {
        assert_eq!(
            rescaled(size(900, 650), 1.0, 2.0, None),
            Some(size(1800, 1300))
        );
        assert_eq!(
            rescaled(size(1800, 1300), 2.0, 1.0, None),
            Some(size(900, 650))
        );
    }

    #[test]
    fn it_grows_no_larger_than_the_screen() {
        assert_eq!(
            rescaled(size(1400, 900), 1.0, 2.0, Some(size(2560, 1600))),
            Some(size(2560, 1600))
        );
    }

    #[test]
    fn the_same_scale_or_one_no_screen_has_changes_nothing() {
        assert_eq!(rescaled(size(900, 650), 1.25, 1.25, None), None);
        assert_eq!(rescaled(size(900, 650), 0.0, 1.0, None), None);
    }

    #[test]
    fn what_was_written_is_read_again_and_a_broken_file_is_none() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(read(dir.path()), Start::default());
        let start = Start {
            background: Some([12, 34, 56]),
            scale: Some(2.0),
        };
        write(dir.path(), &start).unwrap();
        assert_eq!(read(dir.path()), start);
        std::fs::write(dir.path().join(FILE), "{").unwrap();
        assert_eq!(read(dir.path()), Start::default());
    }
}
