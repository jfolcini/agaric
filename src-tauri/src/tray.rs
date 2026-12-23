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
//! once, and the frontend ends the process when every save is answered, because
//! a save can wait in the page behind another one.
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

#[cfg(desktop)]
mod desktop {
    use std::time::Duration;

    use tauri::menu::MenuBuilder;
    use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
    use tauri::{AppHandle, Manager, RunEvent, Runtime, WindowEvent};

    use super::{AppError, TrayText};
    use crate::main_thread;

    const TRAY_ID: &str = "agaric";
    const OPEN: &str = "tray-open";
    const CAPTURE: &str = "tray-capture";
    const TODAY: &str = "tray-today";
    const QUIT: &str = "tray-quit";

    /// Tells the frontend what happened: `useTray` answers each payload.
    const TRAY_EVENT: &str = "tray";

    /// When the app ends although the frontend has not ended it: it hangs, or a
    /// save is still unanswered. Two waits for the database's write lock
    /// (`busy_timeout`) fit in it.
    const QUIT_LIMIT: Duration = Duration::from_secs(10);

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

    /// Closing, the menu, a click on the icon and the macOS dock icon. The menu
    /// and the icon are answered here and not on the builder, whose listeners
    /// outlive the icon they came with.
    pub fn plugin<R: Runtime>() -> tauri::plugin::TauriPlugin<R> {
        // Not "tray": Tauri's own plugin of that name would replace this one.
        tauri::plugin::Builder::new("keep-running")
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
                _ => {}
            })
            .build()
    }

    fn on_menu<R: Runtime>(app: &AppHandle<R>, id: &str) {
        match id {
            OPEN => show_window(app),
            CAPTURE => {
                show_window(app);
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

    /// `useTray` ends the app once everything typed is saved.
    fn quit<R: Runtime>(app: &AppHandle<R>) {
        main_thread::emit(app, TRAY_EVENT, "quit");
        hide_window(app);
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(QUIT_LIMIT).await;
            app.exit(0);
        });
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
    #[test]
    fn closing_without_an_icon_lets_the_frontend_save_and_end_the_app() {
        use tauri::Listener as _;
        let app = tauri::test::mock_builder()
            .plugin(plugin())
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        let window = tauri::WebviewWindowBuilder::new(&app, "main", tauri::WebviewUrl::default())
            .build()
            .unwrap();
        let (tx, happened) = std::sync::mpsc::channel();
        let asked = tx.clone();
        app.listen("tray", move |event| {
            asked.send(event.payload().to_owned()).unwrap();
        });
        std::thread::spawn(move || {
            app.run(move |_, event| match event {
                RunEvent::Ready => window.close().unwrap(),
                RunEvent::ExitRequested { .. } => tx.send("ended".to_owned()).unwrap(),
                _ => {}
            });
        });

        // The mock runtime has no `exit`; `keep-running.e2e.ts` shows the app ending.
        let first = happened.recv_timeout(std::time::Duration::from_secs(10));
        assert_eq!(first.as_deref(), Ok("\"quit\""));
        let second = happened.recv_timeout(std::time::Duration::from_millis(200));
        assert!(second.is_err(), "the app ended under its saves: {second:?}");
    }
}
