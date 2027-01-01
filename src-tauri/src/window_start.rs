//! What the window opens with that `tauri-plugin-window-state` does not keep, in
//! one small file beside the vault: the theme's background, painted before the
//! page exists, where a web view is white, and the size in the page's own pixels,
//! because that plugin's is in the screen's, and a screen of another scale halves
//! or doubles the window.
//!
//! No lane shows the first frame, a window under Wayland, where GTK draws its title bar and
//! shadow, or two screens of different scales. The first two are checked by hand:
//! `gnome-shell --headless` gives a container a Wayland desktop. The last needs a device.

use std::path::Path;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::window::Color;
use tauri::{
    AppHandle, Listener, LogicalSize, Manager, RunEvent, Runtime, WebviewWindow, WindowEvent,
};
use tauri_plugin_window_state::{AppHandleExt, StateFlags};

use crate::main_thread;

const FILE: &str = "window-start.json";

/// `rememberWindowBackground`'s (`src/lib/platform/window.ts`): `[r, g, b]`, on
/// every theme the page puts on, so first once the page is up.
const BACKGROUND_EVENT: &str = "window-background";

#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
struct Start {
    background: Option<[u8; 3]>,
    size: Option<(f64, f64)>,
    /// Of the screen that `tauri-plugin-window-state`'s size is for. None in a file from before it
    /// was kept.
    scale: Option<f64>,
}

struct State {
    start: Start,
    /// Whether the window has the kept size, so that its own may be kept again.
    sized: bool,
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

/// A window that is maximized, minimized or in full screen has no size of its own.
fn has_own_size<R: Runtime>(window: &WebviewWindow<R>) -> bool {
    !window.is_maximized().unwrap_or(true)
        && !window.is_minimized().unwrap_or(true)
        && !window.is_fullscreen().unwrap_or(true)
}

/// Registered after `tauri-plugin-window-state`, whose size it sets right.
pub fn plugin<R: Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri::plugin::Builder::new("window-start")
        .setup(|app, _| {
            let dir = crate::app_paths::resolve_app_data_dir(app)?;
            app.manage(Mutex::new(State {
                start: read(&dir),
                sized: false,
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
            let start = webview.state::<Mutex<State>>().lock().unwrap().start;
            // GTK counts in the page's own pixels on every screen, so the size need not wait for the
            // page, and a window that opens maximized gets it too.
            #[cfg(target_os = "linux")]
            if let Some((width, height)) = start.size
                && let Err(e) = webview.window().set_size(LogicalSize::new(width, height))
            {
                tracing::warn!(error = %e, "could not size the empty window");
            }
            let Some([r, g, b]) = start.background else {
                return;
            };
            let color = Some(Color(r, g, b, 255));
            // GTK shows the window before the web view has drawn anything.
            #[cfg(target_os = "linux")]
            let painted = webview
                .window()
                .set_background_color(color)
                .and_then(|()| webview.set_background_color(color));
            #[cfg(not(target_os = "linux"))]
            let painted = webview.set_background_color(color);
            if let Err(e) = painted {
                tracing::warn!(error = %e, "could not paint the empty window");
            }
        })
        .on_event(|app, event| {
            // A window that closes for good is gone at the exit. Quit closes none, and keeps the
            // size itself (`tray::quit`).
            if matches!(
                event,
                RunEvent::Exit
                    | RunEvent::WindowEvent {
                        event: WindowEvent::CloseRequested { .. },
                        ..
                    }
            ) {
                keep_size(app);
            }
        })
        .build()
}

fn page_shows<R: Runtime>(app: &AppHandle<R>, background: [u8; 3]) {
    let state = app.state::<Mutex<State>>();
    let kept = {
        let mut state = state.lock().unwrap();
        let first = !std::mem::replace(&mut state.sized, true);
        first.then_some(state.start)
    };
    if let (Some(kept), Some(window)) = (kept, app.get_webview_window("main"))
        && let Some(size) = kept.size
    {
        let sized = if has_own_size(&window) {
            set_size(&window, size)
        } else {
            size_under_maximized(app, &window, size, kept.scale)
        };
        if let Err(e) = sized {
            tracing::warn!(error = %e, "could not size the window for this screen");
        }
    }
    keep(app, |start| start.background = Some(background));
}

/// A maximized window goes back to the size `tauri-plugin-window-state` gave it, in the screen's
/// pixels. On a screen of another scale it leaves that state for a moment to get its kept size.
fn size_under_maximized<R: Runtime>(
    app: &AppHandle<R>,
    window: &WebviewWindow<R>,
    size: (f64, f64),
    kept_scale: Option<f64>,
) -> tauri::Result<()> {
    let scale = window.scale_factor()?;
    // Linux has the size from the start (`on_webview_ready`), and macOS zooms only after this has
    // returned, so there the window would end up not maximized.
    if !cfg!(windows) || !other_scale(kept_scale, scale) || !window.is_maximized()? {
        return Ok(());
    }
    window.unmaximize()?;
    // The plugin hears of a new size only once the window is maximized again, when it has none.
    let sized = set_size(window, size);
    let saved = app.save_window_state(StateFlags::SIZE);
    window.maximize()?;
    sized?;
    match saved {
        Ok(()) => keep(app, |start| start.scale = Some(scale)),
        Err(e) => tracing::warn!(error = %e, "could not keep the window's new size"),
    }
    Ok(())
}

/// Not where the file says no scale: the window then opens as it did before one was kept.
fn other_scale(kept: Option<f64>, now: f64) -> bool {
    kept.is_some_and(|kept| (kept - now).abs() > f64::EPSILON)
}

/// No larger than the screen has room for.
fn set_size<R: Runtime>(window: &WebviewWindow<R>, size: (f64, f64)) -> tauri::Result<()> {
    let (mut width, mut height) = size;
    if let Some(screen) = window.current_monitor()? {
        let room = screen
            .work_area()
            .size
            .to_logical::<f64>(screen.scale_factor());
        width = width.min(room.width);
        height = height.min(room.height);
    }
    window.set_size(LogicalSize::new(width, height))
}

pub fn keep_size<R: Runtime>(app: &AppHandle<R>) {
    let sized = app
        .try_state::<Mutex<State>>()
        .is_some_and(|state| state.lock().unwrap().sized);
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    if !sized || !has_own_size(&window) {
        return;
    }
    match size_to_set(&window).and_then(|size| Ok((size, window.scale_factor()?))) {
        Ok((size, scale)) => keep(app, |start| {
            start.size = Some(size);
            start.scale = Some(scale);
        }),
        Err(e) => tracing::warn!(error = %e, "could not read the window's size"),
    }
}

/// The size that `set_size` makes the window this large with.
fn size_to_set<R: Runtime>(window: &WebviewWindow<R>) -> tauri::Result<(f64, f64)> {
    // Under Wayland `inner_size` counts the title bar and the shadow, which `set_size` does not,
    // so the window grew by them at every start.
    #[cfg(target_os = "linux")]
    {
        use gtk::prelude::GtkWindowExt;
        let (width, height) = window.gtk_window()?.size();
        Ok((width.into(), height.into()))
    }
    #[cfg(not(target_os = "linux"))]
    {
        let size = window
            .inner_size()?
            .to_logical::<f64>(window.scale_factor()?);
        Ok((size.width, size.height))
    }
}

fn keep<R: Runtime>(app: &AppHandle<R>, change: impl FnOnce(&mut Start)) {
    let state = app.state::<Mutex<State>>();
    let mut state = state.lock().unwrap();
    let before = state.start;
    change(&mut state.start);
    if state.start == before {
        return;
    }
    let written =
        crate::app_paths::resolve_app_data_dir(app).and_then(|dir| write(&dir, &state.start));
    if let Err(e) = written {
        tracing::warn!(error = %e, "could not keep what the window opens with");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_was_written_is_read_again_and_a_broken_file_is_none() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(read(dir.path()), Start::default());
        let start = Start {
            background: Some([12, 34, 56]),
            size: Some((900.0, 650.0)),
            scale: Some(1.5),
        };
        write(dir.path(), &start).unwrap();
        assert_eq!(read(dir.path()), start);
        std::fs::write(dir.path().join(FILE), "{").unwrap();
        assert_eq!(read(dir.path()), Start::default());
    }

    #[test]
    fn a_file_from_before_the_scale_keeps_its_size_and_asks_for_no_other() {
        let dir = tempfile::tempdir().unwrap();
        // `later` stands for a field that an older build does not know.
        let file = r#"{"background":null,"size":[900.0,650.0],"later":1}"#;
        std::fs::write(dir.path().join(FILE), file).unwrap();
        let start = read(dir.path());
        assert_eq!((start.size, start.scale), (Some((900.0, 650.0)), None));
        assert!(!other_scale(start.scale, 2.0));
    }

    #[test]
    fn only_a_screen_of_another_scale_asks_for_the_kept_size() {
        assert!(other_scale(Some(2.0), 1.0));
        assert!(other_scale(Some(1.25), 1.5));
        assert!(!other_scale(Some(1.5), 1.5));
    }
}
