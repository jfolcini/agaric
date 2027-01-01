//! *Keep running when I close the window*: one device-local switch in
//! `app_settings`, and the tray icon that stands for it.
//!
//! The icon decides what closing does: the window hides only while the icon
//! exists, so an icon that could not be made can never leave the app running
//! with nothing on screen to say so. The frontend turns the switch on at every
//! start, because the menu's words live in its catalogs; a window closed before
//! that quits.
//!
//! Without the icon, closing ends the app as *Quit* does: the window hides at
//! once, and the app ends when the frontend says that every save is answered,
//! because a save can wait in the page behind another one. `SIGTERM` does the
//! same, and so does macOS's `terminate:` (the Dock's *Quit*, logging out,
//! shutting down), which `macos_terminate` holds back.
//!
//! A Windows or Linux session first asks whether it may end, and the user or
//! another app can still keep it. So the page saves and the app goes on
//! (`save_and_go_on`): `windows_session` holds the answer back meanwhile, and
//! `linux_session` gives it once the page has saved. The session then ends the
//! app itself: Windows through `tao`, at `WM_ENDSESSION`, and a Linux desktop
//! with `SIGTERM`, which the page's process gets too. When that process ends and
//! the app does not, the page is loaded again (`page_process_ended`).
//!
//! On Linux the icon speaks StatusNotifierItem over D-Bus (Tauri's `linux-ksni`)
//! and loads no system library. The default backend panics when libappindicator
//! is missing, which `panic = "abort"` turns into the end of the app. A desktop
//! that shows no such icons reports no error: starting Agaric again is the way
//! back there.

use serde::{Deserialize, Serialize};
use specta::Type;
use sqlx::SqlitePool;

use agaric_core::error::AppError;

/// `app_settings` key: `'1'` when closing the window keeps the app running,
/// anything else off.
const KEEP_RUNNING_KEY: &str = "tray.keep_running";

/// The menu's words, in the UI language.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TrayText {
    pub open: String,
    pub capture: String,
    pub today: String,
    pub quit: String,
}

/// Read the switch; an absent row reads as off.
pub async fn keep_running(pool: &SqlitePool) -> Result<bool, AppError> {
    let value = sqlx::query_scalar!(
        "SELECT value FROM app_settings WHERE key = ?",
        KEEP_RUNNING_KEY
    )
    .fetch_optional(pool)
    .await?;
    Ok(value.as_deref() == Some("1"))
}

/// Store the switch, then let `set_icon` make or remove the icon. A failure
/// there stores off and is returned.
pub async fn set_keep_running(
    pool: &SqlitePool,
    enabled: bool,
    set_icon: impl FnOnce() -> Result<(), AppError>,
) -> Result<(), AppError> {
    store(pool, enabled).await?;
    if let Err(e) = set_icon() {
        store(pool, false).await?;
        return Err(e);
    }
    Ok(())
}

async fn store(pool: &SqlitePool, enabled: bool) -> Result<(), AppError> {
    let value = if enabled { "1" } else { "0" };
    let now = crate::db::now_ms();
    sqlx::query!(
        "INSERT INTO app_settings (key, value, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET
             value = excluded.value,
             updated_at = excluded.updated_at",
        KEEP_RUNNING_KEY,
        value,
        now,
    )
    .execute(pool)
    .await?;
    Ok(())
}

#[cfg(desktop)]
pub use desktop::{plugin, set_icon, show_window};

#[cfg(target_os = "macos")]
pub use desktop::app_menu;

#[cfg(desktop)]
mod desktop {
    use std::sync::Mutex;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::time::Duration;
    #[cfg(any(target_os = "linux", test))]
    use std::time::Instant;

    use tauri::menu::MenuBuilder;
    #[cfg(target_os = "macos")]
    use tauri::menu::{Menu, MenuItem};
    use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
    use tauri::webview::PageLoadEvent;
    #[cfg(target_os = "linux")]
    use tauri::webview::Webview;
    use tauri::{AppHandle, Listener, Manager, RunEvent, Runtime, WindowEvent};
    use tauri_plugin_window_state::{AppHandleExt, StateFlags};

    use super::{AppError, TrayText};
    use crate::main_thread;

    const TRAY_ID: &str = "agaric";
    const OPEN: &str = "tray-open";
    const CAPTURE: &str = "tray-capture";
    const TODAY: &str = "tray-today";
    const QUIT: &str = "tray-quit";

    /// Tells the frontend what happened: `useTray` answers each payload.
    const TRAY_EVENT: &str = "tray";

    /// `useTray`'s: whether it hears [`TRAY_EVENT`], and that everything is saved.
    const LISTENING_EVENT: &str = "tray-listening";
    const SAVED_EVENT: &str = "tray-saved";

    /// Off until the page is up, and again while it reloads, on the crash screen
    /// and once the page was asked: nobody would answer *Quit* there, or a second
    /// one is meant, so the app ends at once.
    struct PageListens(AtomicBool);

    /// When the app ends although the frontend has not said so: it hangs, or a
    /// save is still unanswered. Two waits for the database's write lock
    /// (`busy_timeout`) fit in it.
    pub(super) const QUIT_LIMIT: Duration = Duration::from_secs(10);

    /// The [`QUIT_LIMIT`] of this app, shorter in a test that waits it out.
    struct QuitLimit(Duration);

    /// When the page's process last ended.
    #[cfg(any(target_os = "linux", test))]
    #[derive(Default)]
    struct PageEnded(Mutex<Option<Instant>>);

    /// A page that ends again this soon would only end once more.
    #[cfg(any(target_os = "linux", test))]
    const RELOAD_LIMIT: Duration = Duration::from_secs(10);

    /// The end of a session sends `SIGTERM` to the page's process and to the app:
    /// how long the app's may come after the page's.
    #[cfg(any(target_os = "linux", test))]
    const SESSION_END: Duration = Duration::from_secs(1);

    /// Lets macOS end the app, once, while it waits for that.
    #[cfg(any(target_os = "macos", test))]
    #[derive(Default)]
    struct LetGo(Mutex<Option<Box<dyn FnOnce() + Send>>>);

    /// What runs once the page has saved for a session that only asked.
    #[cfg(any(not(target_os = "macos"), test))]
    #[derive(Default)]
    struct Saved(Mutex<Option<Box<dyn FnOnce() + Send>>>);

    /// Make the icon, put new words on its menu, or (`None`) remove it.
    pub fn set_icon<R: Runtime>(
        app: &AppHandle<R>,
        text: Option<&TrayText>,
    ) -> Result<(), AppError> {
        let Some(text) = text else {
            app.remove_tray_by_id(TRAY_ID);
            return Ok(());
        };
        make_icon(app, text)
            .map_err(|e| AppError::InvalidOperation(format!("could not set up the tray icon: {e}")))
    }

    fn make_icon<R: Runtime>(app: &AppHandle<R>, text: &TrayText) -> tauri::Result<()> {
        let menu = MenuBuilder::new(app)
            .text(OPEN, &text.open)
            .text(CAPTURE, &text.capture)
            .text(TODAY, &text.today)
            .separator()
            .text(QUIT, &text.quit)
            .build()?;
        if let Some(icon) = app.tray_by_id(TRAY_ID) {
            return icon.set_menu(Some(menu));
        }
        TrayIconBuilder::with_id(TRAY_ID)
            .icon(tauri::include_image!("icons/32x32.png"))
            .tooltip("Agaric")
            .menu(&menu)
            .show_menu_on_left_click(false)
            .build(app)?;
        Ok(())
    }

    /// Tauri's own menu with a *Quit* (and `Cmd+Q`) that goes to [`quit`]. Tauri's
    /// calls `terminate:`, and while `AppKit` waits there for the last saves, it
    /// does not hear the menu's second *Quit*.
    #[cfg(target_os = "macos")]
    pub fn app_menu<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
        let menu = Menu::default(app)?;
        if let Some(agaric) = menu.items()?.first().and_then(|item| item.as_submenu())
            && let Some(terminate) = agaric.items()?.last()
        {
            agaric.remove(terminate)?;
            agaric.append(&MenuItem::with_id(
                app,
                QUIT,
                "Quit Agaric",
                true,
                Some("Cmd+Q"),
            )?)?;
        }
        Ok(menu)
    }

    /// Bring the window back from hidden or minimized.
    pub fn show_window<R: Runtime>(app: &AppHandle<R>) {
        let Some(window) = app.get_webview_window("main") else {
            return;
        };
        for (step, result) in [
            ("unminimize", window.unminimize()),
            ("show", window.show()),
            ("focus", window.set_focus()),
        ] {
            if let Err(e) = result {
                tracing::warn!(error = %e, step, "could not bring the window forward");
            }
        }
    }

    fn hide_window<R: Runtime>(app: &AppHandle<R>) {
        let Some(window) = app.get_webview_window("main") else {
            return;
        };
        #[cfg(target_os = "linux")]
        let place = window.outer_position();
        if let Err(e) = window.hide() {
            tracing::warn!(error = %e, "could not hide the window");
        }
        // An X11 window manager places a window that comes back as a new one,
        // unless it asks for its place.
        #[cfg(target_os = "linux")]
        if let Err(e) = place.and_then(|at| window.set_position(at)) {
            tracing::warn!(error = %e, "could not keep the window's place");
        }
    }

    /// Closing, `SIGTERM`, macOS's `terminate:`, the menus, a click on the icon and the macOS dock icon.
    /// The menus and the icon are answered here and not on the builder, whose
    /// listeners outlive the icon they came with.
    pub fn plugin<R: Runtime>() -> tauri::plugin::TauriPlugin<R> {
        plugin_quitting_within(QUIT_LIMIT)
    }

    pub(super) fn plugin_quitting_within<R: Runtime>(
        limit: Duration,
    ) -> tauri::plugin::TauriPlugin<R> {
        // Not "tray": Tauri's own plugin of that name would replace this one.
        tauri::plugin::Builder::new("keep-running")
            .setup(move |app, _| {
                app.manage(QuitLimit(limit));
                listen(app);
                Ok(())
            })
            .on_window_ready(|_window| {
                #[cfg(windows)]
                if _window.label() == "main"
                    && let Ok(handle) = _window.hwnd()
                {
                    let app = _window.app_handle().clone();
                    crate::windows_session::ask_first(handle, move |saved| {
                        save_and_go_on(&app, saved)
                    });
                }
            })
            .on_webview_ready(|_webview| {
                #[cfg(target_os = "linux")]
                watch_page_process(&_webview);
            })
            .on_page_load(|webview, payload| {
                if payload.event() == PageLoadEvent::Started {
                    webview
                        .state::<PageListens>()
                        .0
                        .store(false, Ordering::Relaxed);
                }
            })
            .on_event(|app, event| match event {
                RunEvent::WindowEvent {
                    event: WindowEvent::CloseRequested { api, .. },
                    ..
                } => {
                    api.prevent_close();
                    if app.tray_by_id(TRAY_ID).is_some() {
                        main_thread::emit(app, TRAY_EVENT, "hide");
                        hide_window(app);
                    } else {
                        quit(app);
                    }
                }
                RunEvent::MenuEvent(event) => on_menu(app, event.id().as_ref()),
                RunEvent::TrayIconEvent(TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                }) => show_window(app),
                #[cfg(target_os = "macos")]
                RunEvent::Reopen { .. } => show_window(app),
                #[cfg(any(target_os = "macos", test))]
                RunEvent::ExitRequested { .. } => let_macos_go(app),
                _ => {}
            })
            .build()
    }

    /// What the page says, `SIGTERM`, and what each system has in place of it.
    fn listen<R: Runtime>(app: &AppHandle<R>) {
        app.manage(PageListens(AtomicBool::new(false)));
        let page = app.clone();
        app.listen(LISTENING_EVENT, move |event| {
            page.state::<PageListens>()
                .0
                .store(event.payload() == "true", Ordering::Relaxed);
        });
        let page = app.clone();
        app.listen(SAVED_EVENT, move |_event| {
            #[cfg(any(not(target_os = "macos"), test))]
            if _event.payload() == "\"save\"" {
                let saved = page.state::<Saved>().0.lock().unwrap().take();
                return saved.into_iter().for_each(|saved| saved());
            }
            end(&page);
        });
        // The palette's *Quit Agaric*, and its key.
        let quitting = app.clone();
        app.listen(QUIT, move |_event| {
            let app = quitting.clone();
            main_thread::run(&quitting, move || quit(&app));
        });
        #[cfg(any(not(target_os = "macos"), test))]
        app.manage(Saved::default());
        #[cfg(any(target_os = "linux", test))]
        app.manage(PageEnded::default());
        #[cfg(unix)]
        tauri::async_runtime::spawn(quit_on_sigterm(app.clone()));
        #[cfg(any(target_os = "macos", test))]
        app.manage(LetGo::default());
        #[cfg(target_os = "macos")]
        {
            let app = app.clone();
            crate::macos_terminate::ask_first(move || {
                may_terminate(&app, crate::macos_terminate::let_go)
            });
        }
        // Not in a test: the session bus there is the developer's own.
        #[cfg(all(target_os = "linux", not(test)))]
        {
            let app = app.clone();
            crate::linux_session::ask_first(move |saved| save_and_go_on(&app, saved));
        }
    }

    fn on_menu<R: Runtime>(app: &AppHandle<R>, id: &str) {
        match id {
            OPEN => show_window(app),
            CAPTURE => {
                // A page that listens brings the window forward itself, to put it back after the
                // capture (`useQuickCaptureShortcut`).
                if !app.state::<PageListens>().0.load(Ordering::Relaxed) {
                    show_window(app);
                }
                main_thread::emit(app, TRAY_EVENT, "capture");
            }
            TODAY => {
                show_window(app);
                main_thread::emit(app, TRAY_EVENT, "today");
            }
            QUIT => quit(app),
            _ => {}
        }
    }

    #[cfg(target_os = "linux")]
    fn watch_page_process<R: Runtime>(webview: &Webview<R>) {
        use webkit2gtk::WebViewExt as _;
        let app = webview.app_handle().clone();
        if let Err(e) = webview.with_webview(move |page| {
            page.inner()
                .connect_web_process_terminated(move |_, reason| {
                    tracing::warn!(?reason, "the page's process ended");
                    page_process_ended(&app);
                });
        }) {
            tracing::warn!(error = %e, "could not watch the page's process");
        }
    }

    /// Load the page again, unless nobody listens: the page was asked to save and
    /// is gone, so the logout would wait for [`QUIT_LIMIT`], or it ends before it
    /// is up. One that ends again within [`RELOAD_LIMIT`] ends the app too.
    #[cfg(any(target_os = "linux", test))]
    pub(super) fn page_process_ended<R: Runtime>(app: &AppHandle<R>) {
        let listened = app.state::<PageListens>().0.swap(false, Ordering::Relaxed);
        let before = app
            .state::<PageEnded>()
            .0
            .lock()
            .unwrap()
            .replace(Instant::now());
        if !listened || before.is_some_and(|at| at.elapsed() < RELOAD_LIMIT) {
            return end(app);
        }
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(SESSION_END).await;
            if let Some(window) = app.get_webview_window("main")
                && let Err(e) = window.reload()
            {
                tracing::warn!(error = %e, "could not load the page again");
            }
        });
    }

    #[cfg(unix)]
    async fn quit_on_sigterm<R: Runtime>(app: AppHandle<R>) {
        use tokio::signal::unix::{SignalKind, signal};
        let mut asked = match signal(SignalKind::terminate()) {
            Ok(asked) => asked,
            Err(e) => return tracing::warn!(error = %e, "SIGTERM ends the app without saving"),
        };
        while asked.recv().await.is_some() {
            let quitting = app.clone();
            main_thread::run(&app, move || quit(&quitting));
        }
    }

    pub(super) fn quit_limit<R: Runtime>(app: &AppHandle<R>) -> Duration {
        app.state::<QuitLimit>().0
    }

    /// End the app once `useTray` says that everything typed is saved, or at once
    /// when asked again.
    pub(super) fn quit<R: Runtime>(app: &AppHandle<R>) {
        if !app.state::<PageListens>().0.swap(false, Ordering::Relaxed) {
            return end(app);
        }
        main_thread::emit(app, TRAY_EVENT, "quit");
        remember_window(app);
        hide_window(app);
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(quit_limit(&app)).await;
            end(&app);
        });
    }

    /// A session that asks whether it may end can still be kept, by the user or
    /// by another app: the page saves and the app goes on. `saved` runs once the
    /// page says so, and the caller sets the limit. `false` while nobody listens:
    /// the page is not asked. A question asked before the page has answered
    /// takes the earlier one's place, whose asker goes on at its own limit.
    #[cfg(any(not(target_os = "macos"), test))]
    pub fn save_and_go_on<R: Runtime>(
        app: &AppHandle<R>,
        saved: impl FnOnce() + Send + 'static,
    ) -> bool {
        let listens = app.state::<PageListens>().0.load(Ordering::Relaxed);
        tracing::info!(listens, "the session asks whether it may end");
        if listens {
            *app.state::<Saved>().0.lock().unwrap() = Some(Box::new(saved));
            main_thread::emit(app, TRAY_EVENT, "save");
        }
        listens
    }

    /// Whether macOS may end the app now. If not, `let_go` runs once the app would
    /// end by itself, and at the latest after [`QUIT_LIMIT`], whatever became of
    /// the page and the window: macOS waits for it with the whole logout. Asked
    /// again meanwhile, `let_go` runs at once.
    #[cfg(any(target_os = "macos", test))]
    pub fn may_terminate<R: Runtime>(
        app: &AppHandle<R>,
        let_go: impl FnOnce() + Send + 'static,
    ) -> bool {
        let wait = app.state::<PageListens>().0.load(Ordering::Relaxed);
        tracing::info!(wait, "macOS asks the app to end");
        if wait {
            *app.state::<LetGo>().0.lock().unwrap() = Some(Box::new(let_go));
            quit(app);
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(quit_limit(&app)).await;
                let_macos_go(&app);
            });
        } else {
            let_macos_go(app);
        }
        !wait
    }

    #[cfg(any(target_os = "macos", test))]
    fn let_macos_go<R: Runtime>(app: &AppHandle<R>) {
        let let_go = app.state::<LetGo>().0.lock().unwrap().take();
        if let Some(let_go) = let_go {
            let_go();
        }
    }

    /// A hidden window may no longer read as maximized, so its state is kept
    /// before it hides.
    fn remember_window<R: Runtime>(app: &AppHandle<R>) {
        let shown = app
            .get_webview_window("main")
            .is_some_and(|window| window.is_visible().unwrap_or(false));
        if !shown {
            return;
        }
        crate::window_start::keep_size(app);
        if let Err(e) = app.save_window_state(StateFlags::all()) {
            tracing::warn!(error = %e, "could not keep the window's state");
        }
    }

    /// Destroy the last window, which ends the app. `exit` would have
    /// `tauri-plugin-window-state` read the hidden window again.
    fn end<R: Runtime>(app: &AppHandle<R>) {
        let Some(window) = app.get_webview_window("main") else {
            return;
        };
        if let Err(e) = window.destroy() {
            tracing::warn!(error = %e, "could not destroy the window");
            app.exit(0);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::init_pool;
    #[cfg(desktop)]
    use tauri::RunEvent;
    use tempfile::TempDir;

    async fn test_pool() -> (SqlitePool, TempDir) {
        let dir = TempDir::new().unwrap();
        let pool = init_pool(&dir.path().join("test.db")).await.unwrap();
        (pool, dir)
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn the_switch_is_off_until_it_is_turned_on_and_off_again_after() {
        let (pool, _dir) = test_pool().await;
        assert!(!keep_running(&pool).await.unwrap());

        set_keep_running(&pool, true, || Ok(())).await.unwrap();
        assert!(keep_running(&pool).await.unwrap());

        set_keep_running(&pool, false, || Ok(())).await.unwrap();
        assert!(!keep_running(&pool).await.unwrap());
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn an_icon_that_cannot_be_made_leaves_the_switch_off() {
        let (pool, _dir) = test_pool().await;

        let err = set_keep_running(&pool, true, || {
            Err(AppError::InvalidOperation("no session bus".into()))
        })
        .await
        .unwrap_err();

        assert!(err.to_string().contains("no session bus"), "{err}");
        assert!(!keep_running(&pool).await.unwrap());
    }

    #[cfg(desktop)]
    fn mock_app() -> tauri::App<tauri::test::MockRuntime> {
        mock_app_with(plugin())
    }

    #[cfg(desktop)]
    fn mock_app_with(
        keep_running: tauri::plugin::TauriPlugin<tauri::test::MockRuntime>,
    ) -> tauri::App<tauri::test::MockRuntime> {
        tauri::test::mock_builder()
            .plugin(tauri_plugin_window_state::Builder::default().build())
            .plugin(keep_running)
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap()
    }

    /// What happens, in order, to an app whose page has `said` those events when
    /// `ask` runs: what the page hears, then the end or `over`.
    #[cfg(desktop)]
    fn happens(
        said: &'static [(&'static str, bool)],
        ask: fn(&tauri::AppHandle<tauri::test::MockRuntime>),
    ) -> Vec<String> {
        use std::time::Duration;
        use tauri::Listener as _;
        let (tx, happened) = std::sync::mpsc::channel();
        // The mock runtime handles one message a second, and one from the thread
        // it was made on at once.
        std::thread::spawn(move || {
            let app = with_window(mock_app());
            let asked = tx.clone();
            app.listen("tray", move |event| {
                asked.send(event.payload().to_owned()).unwrap();
            });
            let mut first_message = true;
            app.run(move |app, event| match event {
                RunEvent::Ready => {
                    for (event, payload) in said {
                        crate::main_thread::emit(app, event, payload);
                    }
                    ask(app);
                }
                RunEvent::ExitRequested { .. } => tx.send("ended".to_owned()).unwrap(),
                // Queued behind the end of the window, if that was asked for.
                RunEvent::MainEventsCleared if std::mem::take(&mut first_message) => {
                    let (app, tx) = (app.clone(), tx.clone());
                    std::thread::spawn(move || {
                        // Fails once the app has ended.
                        let _ = app.run_on_main_thread(move || tx.send("over".to_owned()).unwrap());
                    });
                }
                _ => {}
            });
        });
        let mut heard = Vec::new();
        while heard
            .last()
            .is_none_or(|last| last != "ended" && last != "over")
        {
            heard.push(happened.recv_timeout(Duration::from_secs(10)).unwrap());
        }
        heard
    }

    #[cfg(desktop)]
    fn close(app: &tauri::AppHandle<tauri::test::MockRuntime>) {
        use tauri::Manager as _;
        app.get_webview_window("main").unwrap().close().unwrap();
    }

    #[cfg(desktop)]
    #[test]
    fn closing_without_an_icon_lets_the_page_save_first() {
        assert_eq!(
            happens(&[("tray-listening", true)], close),
            ["\"quit\"", "over"]
        );
    }

    #[cfg(desktop)]
    #[test]
    fn quitting_a_second_time_does_not_wait_for_the_page() {
        let twice = |app: &tauri::AppHandle<_>| {
            desktop::quit(app);
            desktop::quit(app);
        };
        assert_eq!(
            happens(&[("tray-listening", true)], twice),
            ["\"quit\"", "ended"]
        );
    }

    #[cfg(desktop)]
    #[test]
    fn a_page_whose_process_ends_keeps_the_app_unless_it_ends_again_at_once() {
        use desktop::page_process_ended;
        assert_eq!(
            happens(&[("tray-listening", true)], page_process_ended),
            ["over"]
        );
        fn twice(app: &tauri::AppHandle<tauri::test::MockRuntime>) {
            page_process_ended(app);
            crate::main_thread::emit(app, "tray-listening", true);
            page_process_ended(app);
        }
        assert_eq!(happens(&[("tray-listening", true)], twice), ["ended"]);
    }

    #[cfg(desktop)]
    #[test]
    fn a_page_whose_process_ends_while_the_app_quits_is_not_loaded_again() {
        fn quits(app: &tauri::AppHandle<tauri::test::MockRuntime>) {
            desktop::quit(app);
            desktop::page_process_ended(app);
        }
        assert_eq!(
            happens(&[("tray-listening", true)], quits),
            [r#""quit""#, "ended"]
        );
    }

    #[cfg(desktop)]
    #[test]
    fn closing_ends_the_app_at_once_before_a_page_listens() {
        assert_eq!(happens(&[], close), ["ended"]);
    }

    #[cfg(desktop)]
    #[test]
    fn closing_ends_the_app_at_once_when_the_page_no_longer_listens() {
        assert_eq!(
            happens(
                &[("tray-listening", true), ("tray-listening", false)],
                close
            ),
            ["ended"]
        );
    }

    #[cfg(desktop)]
    #[test]
    fn the_app_ends_when_the_page_has_saved() {
        let saves = |app: &tauri::AppHandle<_>| {
            desktop::quit(app);
            crate::main_thread::emit(app, "tray-saved", true);
        };
        assert_eq!(
            happens(&[("tray-listening", true)], saves),
            ["\"quit\"", "ended"]
        );
    }

    /// What macOS hears when it asks an app to end, and how long after it asked:
    /// `now`, or `wait` and later `go`.
    #[cfg(desktop)]
    struct MacOs {
        app: tauri::AppHandle<tauri::test::MockRuntime>,
        asked: std::time::Instant,
        hears: std::sync::mpsc::Sender<(&'static str, std::time::Duration)>,
        heard: std::sync::mpsc::Receiver<(&'static str, std::time::Duration)>,
    }

    #[cfg(desktop)]
    impl MacOs {
        /// Runs the app, and returns once it runs: a window destroyed before that
        /// leaves the mock without ending it.
        fn with(app: tauri::App<tauri::test::MockRuntime>, page_listens: bool) -> Self {
            let handle = app.handle().clone();
            crate::main_thread::emit(&handle, "tray-listening", page_listens);
            let (tx, ready) = std::sync::mpsc::channel();
            std::thread::spawn(move || {
                app.run(move |_, event| {
                    if matches!(event, RunEvent::Ready) {
                        tx.send(()).unwrap();
                    }
                });
            });
            ready.recv().unwrap();
            let (hears, heard) = std::sync::mpsc::channel();
            Self {
                app: handle,
                asked: std::time::Instant::now(),
                hears,
                heard,
            }
        }

        fn asks(&self) {
            let (asked, hears) = (self.asked, self.hears.clone());
            let now = desktop::may_terminate(&self.app, move || {
                hears.send(("go", asked.elapsed())).unwrap();
            });
            let answer = if now { "now" } else { "wait" };
            self.hears.send((answer, self.asked.elapsed())).unwrap();
        }

        /// The first `count` things it heard, or fewer when they take longer than
        /// [`desktop::QUIT_LIMIT`] and some.
        fn hears(self, count: usize) -> Vec<(&'static str, std::time::Duration)> {
            let limit = std::time::Duration::from_secs(13);
            std::iter::from_fn(|| self.heard.recv_timeout(limit).ok())
                .take(count)
                .collect()
        }
    }

    /// The limit of [`mock_app_quitting_soon`].
    #[cfg(desktop)]
    const SOON: std::time::Duration = std::time::Duration::from_millis(500);

    /// An app whose page gets [`SOON`], not ten seconds, to answer.
    #[cfg(desktop)]
    fn mock_app_quitting_soon() -> tauri::App<tauri::test::MockRuntime> {
        mock_app_with(desktop::plugin_quitting_within(SOON))
    }

    #[cfg(desktop)]
    fn assert_let_go_at_the_limit(heard: &[(&str, std::time::Duration)]) {
        assert!(
            matches!(heard, [("wait", _), ("go", at)] if *at >= SOON && *at < desktop::QUIT_LIMIT),
            "{heard:?}"
        );
    }

    /// Before the app's own limit could have answered.
    #[cfg(desktop)]
    fn assert_heard_before_the_limit(heard: &[(&str, std::time::Duration)], what: &[&str]) {
        assert!(
            heard.iter().map(|(said, _)| *said).eq(what.iter().copied())
                && heard.iter().all(|(_, at)| *at < desktop::QUIT_LIMIT),
            "{heard:?}"
        );
    }

    #[cfg(desktop)]
    fn with_window(
        app: tauri::App<tauri::test::MockRuntime>,
    ) -> tauri::App<tauri::test::MockRuntime> {
        tauri::WebviewWindowBuilder::new(&app, "main", tauri::WebviewUrl::default())
            .build()
            .unwrap();
        app
    }

    #[cfg(desktop)]
    #[test]
    fn macos_waits_until_the_page_has_saved() {
        let macos = MacOs::with(with_window(mock_app()), true);
        macos.asks();
        crate::main_thread::emit(&macos.app, "tray-saved", ());
        assert_heard_before_the_limit(&macos.hears(2), &["wait", "go"]);
    }

    #[cfg(desktop)]
    #[test]
    fn macos_waits_the_limit_for_a_page_that_never_answers() {
        let macos = MacOs::with(with_window(mock_app_quitting_soon()), true);
        macos.asks();
        assert_let_go_at_the_limit(&macos.hears(2));
    }

    #[cfg(desktop)]
    #[test]
    fn the_app_gives_the_page_ten_seconds() {
        assert_eq!(
            desktop::quit_limit(mock_app().handle()),
            std::time::Duration::from_secs(10)
        );
    }

    /// No window is destroyed here, so nothing but the limit can answer.
    #[cfg(desktop)]
    #[test]
    fn macos_is_answered_though_the_app_does_not_end() {
        let macos = MacOs::with(mock_app_quitting_soon(), true);
        macos.asks();
        assert_let_go_at_the_limit(&macos.hears(2));
    }

    #[cfg(desktop)]
    #[test]
    fn macos_does_not_wait_while_no_page_listens() {
        let macos = MacOs::with(with_window(mock_app()), false);
        macos.asks();
        assert_heard_before_the_limit(&macos.hears(1), &["now"]);
    }

    #[cfg(desktop)]
    #[test]
    fn a_second_quit_lets_macos_go_at_once() {
        let macos = MacOs::with(with_window(mock_app()), true);
        macos.asks();
        macos.asks();
        assert_heard_before_the_limit(&macos.hears(3), &["wait", "go", "now"]);
    }

    /// Says `event` as the page does, without the main thread a test may not run yet.
    #[cfg(desktop)]
    fn page_says(
        app: &tauri::AppHandle<tauri::test::MockRuntime>,
        event: &str,
        payload: impl serde::Serialize + Clone,
    ) {
        #[expect(clippy::disallowed_methods, reason = "the mock webview runs no script")]
        tauri::Emitter::emit(app, event, payload).unwrap();
    }

    #[cfg(desktop)]
    #[test]
    fn a_session_that_only_asks_has_the_page_save_and_the_app_goes_on() {
        use std::time::Duration;
        use tauri::Listener as _;
        let app = with_window(mock_app());
        let handle = app.handle().clone();
        let (tx, happened) = std::sync::mpsc::channel();
        let next = || happened.recv_timeout(Duration::from_secs(10)).unwrap();
        let asked = tx.clone();
        app.listen("tray", move |event| {
            asked.send(event.payload().to_owned()).unwrap();
        });
        page_says(&handle, "tray-listening", true);

        let saved = tx.clone();
        let waits = desktop::save_and_go_on(&handle, move || {
            saved.send("saved".to_owned()).unwrap();
        });

        assert!(waits);
        assert_eq!(next(), "\"save\"");
        let running = tx.clone();
        std::thread::spawn(move || {
            app.run(move |_, event| match event {
                RunEvent::Ready => tx.send("ready".to_owned()).unwrap(),
                RunEvent::ExitRequested { .. } => tx.send("ended".to_owned()).unwrap(),
                _ => {}
            });
        });
        assert_eq!(next(), "ready");
        page_says(&handle, "tray-saved", "save");
        assert_eq!(next(), "saved");
        // From another thread this waits in the runtime's queue, behind the end
        // of the window if the app were ending.
        let queue = handle.clone();
        std::thread::spawn(move || {
            queue
                .run_on_main_thread(move || running.send("goes on".to_owned()).unwrap())
                .unwrap();
        });
        assert_eq!(next(), "goes on");
        assert!(desktop::save_and_go_on(&handle, || {}), "the page listens");
    }

    #[cfg(desktop)]
    #[test]
    fn a_session_that_only_asks_does_not_wait_while_no_page_listens() {
        let app = with_window(mock_app());
        assert!(!desktop::save_and_go_on(app.handle(), || {}));

        page_says(app.handle(), "tray-listening", true);
        page_says(app.handle(), "tray-listening", false);
        assert!(!desktop::save_and_go_on(app.handle(), || {}));
    }
}
