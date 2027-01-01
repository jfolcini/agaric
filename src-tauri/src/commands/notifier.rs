//! OS-notification command handlers.
//!
//! Provides the minimal backend path for surfacing a due / scheduled task
//! as a native OS notification through the platform notification backend
//! (D-Bus directly on Linux, `tauri-plugin-notification` elsewhere).
//! [`notify_task`] fires one notification right now; it is the dispatch
//! path for both the Settings "send test notification" button and the
//! desktop reminder job in [`crate::reminders`], which owns the
//! *when* and the fired ledger while this module owns only the *how*.
//! [`get_reminder_settings`] / [`set_reminder_settings`] expose that job's
//! device-local preferences to the Settings tab, and [`set_reminder_text`]
//! takes its notification's words in the UI language. [`hand_over_reminders`]
//! names the reminders Android announces while the app is not on screen.
//!
//! ## Why the desktop fires now rather than scheduling
//!
//! `tauri-plugin-notification`'s `schedule` API is implemented on Android only:
//! on desktop a scheduled notification fires immediately. The web layer sets
//! Android's alarms, because of the plugin's commands only `batch` stores what
//! it schedules, and an alarm that is not stored is gone after a restart and
//! cannot be cancelled.
//!
//! ## Permissions
//!
//! Desktop fires immediately once the capability grants
//! `notification:default`.  Android 13+ requires the `POST_NOTIFICATIONS`
//! runtime grant, which the frontend requests via the plugin's JS
//! permission API (`requestPermission`) before invoking this command; the
//! command itself does not block on the grant (a denied permission simply
//! results in the OS swallowing the notification).

use serde::{Deserialize, Serialize};
use specta::Type;
// Linux calls the notification daemon itself (see `dispatch_linux_notification`).
#[cfg(not(target_os = "linux"))]
use tauri_plugin_notification::NotificationExt;

use crate::commands::sanitize_internal_error;
use crate::db::{ReadPool, WritePool};
use crate::reminders::{self, ReminderSettings, ReminderText, ScheduledReminder};
use agaric_core::error::AppError;

/// Payload describing the notification to fire for a due / scheduled task.
///
/// `title` is required and non-empty; `body` is optional (a notification
/// with only a title is valid on every platform).  `block_id` is carried
/// purely so the frontend / a future scheduler can correlate the
/// notification with the originating block for dedupe — it is not surfaced
/// to the OS.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TaskNotification {
    /// The notification title (e.g. the task's text). Must be non-empty.
    pub title: String,
    /// Optional notification body (e.g. "Due 09:00" / "Scheduled in 10m").
    #[serde(default)]
    pub body: Option<String>,
    /// ULID of the originating block, for caller-side dedupe correlation.
    /// Optional — a free-form notification need not reference a block.
    #[serde(default)]
    pub block_id: Option<String>,
    /// Name of the Android channel the notification posts to, in the UI
    /// language. Absent means [`reminders::DEFAULT_CHANNEL_NAME`].
    #[serde(default)]
    pub channel_name: Option<String>,
}

/// Validate a [`TaskNotification`] before handing it to the OS.
///
/// Returns the trimmed `(title, body)` pair to display, or an
/// [`AppError::Validation`] if the title is blank.  Split out from the
/// command so the validation contract is unit-testable without a live
/// `AppHandle` / OS notification backend.
pub(crate) fn prepare_notification(
    notification: &TaskNotification,
) -> Result<(String, Option<String>), AppError> {
    let title = notification.title.trim();
    if title.is_empty() {
        return Err(AppError::validation(
            "notification title must not be empty".to_string(),
        ));
    }
    let body = notification
        .body
        .as_deref()
        .map(str::trim)
        .filter(|b| !b.is_empty())
        .map(str::to_string);
    Ok((title.to_string(), body))
}

/// Tauri command: fire an OS notification for a due / scheduled task.
///
/// Validates the payload via `prepare_notification`, then dispatches it
/// through the platform notification backend. A dispatch failure surfaces as
/// [`AppError::InvalidOperation`]; a blank title surfaces as
/// [`AppError::Validation`].
#[tauri::command]
pub async fn notify_task<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    notification: TaskNotification,
) -> Result<(), AppError> {
    notify_task_inner(&app, &notification)
        .await
        .map_err(sanitize_internal_error)
}

/// Validate and dispatch the notification through the platform backend.
///
/// Split from the `#[tauri::command]` wrapper so the dispatch path is one
/// unit and the wrapper can funnel errors through
/// [`sanitize_internal_error`] (per the IPC error-sanitization convention).
#[tracing::instrument(skip(app, notification), err(level = "info"))]
pub(crate) async fn notify_task_inner<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    notification: &TaskNotification,
) -> Result<(), AppError> {
    let (title, body) = prepare_notification(notification)?;

    #[cfg(target_os = "linux")]
    {
        let _ = app; // plugin handle unused on this path
        dispatch_linux_notification(title, body).await
    }

    #[cfg(not(target_os = "linux"))]
    {
        let mut builder = app.notification().builder().title(title);
        if let Some(body) = body {
            builder = builder.body(body);
        }
        #[cfg(target_os = "android")]
        {
            let channel_name = notification
                .channel_name
                .as_deref()
                .unwrap_or(reminders::DEFAULT_CHANNEL_NAME);
            create_reminder_channel(app, channel_name)?;
            builder = builder
                .channel_id(REMINDER_CHANNEL_ID)
                .icon(NOTIFICATION_ICON);
        }
        builder.show().map_err(|e| {
            AppError::InvalidOperation(format!("failed to dispatch OS notification: {e}"))
        })?;
        Ok(())
    }
}

/// Android shows a notification at its channel's importance, and the plugin's
/// own `default` channel is `IMPORTANCE_DEFAULT`: a status-bar icon and no
/// banner, so a reminder posted there passes unseen. Reminders get a channel
/// of their own at `High`, which pops up. Android never lets an app raise an
/// existing channel's importance, so changing it means a new id.
#[cfg(target_os = "android")]
const REMINDER_CHANNEL_ID: &str = "reminders";

/// The drawable in the status bar and on the notification. Without one the
/// plugin shows Android's own "i" in a circle. A reminder set as an alarm
/// names it in `src/hooks/useAndroidReminders.ts`.
#[cfg(target_os = "android")]
const NOTIFICATION_ICON: &str = "ic_notification";

/// Create the reminder channel. Creating one that exists changes nothing the
/// user set, only its name, so it runs before every notification instead of
/// tracking a first run, and a language change renames the channel at the next
/// one.
#[cfg(target_os = "android")]
fn create_reminder_channel<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    name: &str,
) -> Result<(), AppError> {
    use tauri_plugin_notification::{Channel, Importance};
    app.notification()
        .create_channel(
            Channel::builder(REMINDER_CHANNEL_ID, name)
                .importance(Importance::High)
                .build(),
        )
        .map_err(|e| {
            AppError::InvalidOperation(format!("failed to create the reminder channel: {e}"))
        })
}

/// Tauri command: read the device-local reminder preferences (#4554).
#[tauri::command]
#[tracing::instrument(skip(pool), err(level = "info"))]
pub async fn get_reminder_settings(
    pool: tauri::State<'_, ReadPool>,
) -> Result<ReminderSettings, AppError> {
    reminders::get_settings(&pool.0)
        .await
        .map_err(sanitize_internal_error)
}

/// Tauri command: persist the device-local reminder preferences (#4554).
/// A `time` that is not `HH:MM` surfaces as [`AppError::Validation`].
#[tauri::command]
#[tracing::instrument(skip(pool), err(level = "info"))]
pub async fn set_reminder_settings(
    pool: tauri::State<'_, WritePool>,
    settings: ReminderSettings,
) -> Result<(), AppError> {
    reminders::set_settings(&pool.0, &settings)
        .await
        .map_err(sanitize_internal_error)
}

/// Tauri command: persist the reminder notification's words in the UI
/// language. A blank string surfaces as [`AppError::Validation`].
#[tauri::command]
#[tracing::instrument(skip(pool), err(level = "info"))]
pub async fn set_reminder_text(
    pool: tauri::State<'_, WritePool>,
    text: ReminderText,
) -> Result<(), AppError> {
    reminders::set_text(&pool.0, &text)
        .await
        .map_err(sanitize_internal_error)
}

/// The dispatcher the reminders announce through.
pub(crate) fn reminder_notifier<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
) -> Box<reminders::NotifyFn> {
    Box::new(move |notification| {
        let app = app.clone();
        Box::pin(async move { notify_task_inner(&app, &notification).await })
    })
}

/// Tauri command, for Android: the reminders its `AlarmManager` is to announce
/// from now on, for the caller to set through the plugin's `batch`. `cancelled`
/// are the numbers of the alarms the caller has just cancelled. See
/// [`reminders::hand_over`].
#[tauri::command]
#[tracing::instrument(skip(app, pool), err(level = "info"))]
pub async fn hand_over_reminders<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    pool: tauri::State<'_, WritePool>,
    cancelled: Vec<i32>,
    on_screen: bool,
) -> Result<Vec<ScheduledReminder>, AppError> {
    // An alarm posts to the channel without going through `notify_task_inner`.
    #[cfg(target_os = "android")]
    {
        let text = reminders::get_text(&pool.0)
            .await
            .map_err(sanitize_internal_error)?;
        create_reminder_channel(&app, &text.channel_name).map_err(sanitize_internal_error)?;
    }
    reminders::hand_over(
        &pool.0,
        chrono::Local::now(),
        &cancelled,
        on_screen,
        &*reminder_notifier(app),
    )
    .await
    .map_err(sanitize_internal_error)
}

/// How long the notification daemon may take to answer. #702: a hung one must
/// not hold up the reminder job or the Settings button.
#[cfg(target_os = "linux")]
const LINUX_NOTIFY_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(5);

/// The session-bus connection every notification is sent on, kept until Agaric
/// exits. GNOME removes an app's notifications as soon as the connection that
/// sent them is gone, so one opened per notification showed it for a few
/// milliseconds. Quitting Agaric takes them away for the same reason; hiding
/// the window does not.
#[cfg(target_os = "linux")]
static SESSION_BUS: tokio::sync::Mutex<Option<zbus::Connection>> =
    tokio::sync::Mutex::const_new(None);

/// [`SESSION_BUS`], opened on first use and again once the bus has closed it.
#[cfg(target_os = "linux")]
async fn session_bus() -> zbus::Result<zbus::Connection> {
    let mut kept = SESSION_BUS.lock().await;
    if let Some(bus) = kept.as_ref().filter(|bus| !bus.is_closed()) {
        return Ok(bus.clone());
    }
    Ok(kept.insert(zbus::Connection::session().await?).clone())
}

/// Send a notification to the Linux desktop's daemon.
///
/// Not through the plugin: it keeps a connection too, but it drops the daemon's
/// error, never reconnects, and names no desktop file.
#[cfg(target_os = "linux")]
async fn dispatch_linux_notification(title: String, body: Option<String>) -> Result<(), AppError> {
    let desktop_file = desktop_file_id(
        std::env::var_os("SNAP_NAME").as_deref(),
        std::env::var_os("APPIMAGE").as_deref(),
    );
    let hints = std::collections::HashMap::from([(
        "desktop-entry",
        zbus::zvariant::Value::from(desktop_file),
    )]);
    // app_name, replaces_id, app_icon, summary, body, actions, hints, expire_timeout
    let notification = (
        "Agaric",
        0_u32,
        "",
        title,
        body.unwrap_or_default(),
        Vec::<&str>::new(),
        hints,
        -1_i32,
    );
    let sent = tokio::time::timeout(LINUX_NOTIFY_TIMEOUT, async {
        session_bus()
            .await?
            .call_method(
                Some("org.freedesktop.Notifications"),
                "/org/freedesktop/Notifications",
                Some("org.freedesktop.Notifications"),
                "Notify",
                &notification,
            )
            .await
    })
    .await;
    match sent {
        Ok(Ok(_)) => Ok(()),
        Ok(Err(e)) => Err(AppError::InvalidOperation(format!(
            "failed to dispatch OS notification: {e}"
        ))),
        Err(_) => Err(AppError::InvalidOperation(
            "notification dispatch timed out".into(),
        )),
    }
}

/// The name, without `.desktop`, of the desktop file this copy of Agaric is
/// installed with. While the window is hidden GNOME finds the app by this, for
/// the notification's name, icon and what a click on it opens; the app name it
/// tries next fits only the `.deb` and the `.rpm`.
#[cfg(target_os = "linux")]
fn desktop_file_id(
    snap_name: Option<&std::ffi::OsStr>,
    appimage: Option<&std::ffi::OsStr>,
) -> &'static str {
    if crate::is_agaric_snap(snap_name) {
        // snapd puts the snap's name before that of `packaging/snap/agaric.desktop`.
        "agaric_agaric"
    } else if appimage.is_some_and(|path| !path.is_empty()) {
        // `appimage_integration` writes it.
        "agaric"
    } else {
        // The `.deb` and the `.rpm` name it after `productName`.
        "Agaric"
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn n(title: &str, body: Option<&str>) -> TaskNotification {
        TaskNotification {
            title: title.to_string(),
            body: body.map(str::to_string),
            block_id: None,
            channel_name: None,
        }
    }

    #[test]
    fn prepare_keeps_title_and_body() {
        let (title, body) = prepare_notification(&n("Buy groceries", Some("Due 09:00")))
            .expect("valid notification");
        assert_eq!(title, "Buy groceries");
        assert_eq!(body.as_deref(), Some("Due 09:00"));
    }

    #[test]
    fn prepare_trims_whitespace() {
        let (title, body) = prepare_notification(&n("  Buy groceries  ", Some("  Due 09:00  ")))
            .expect("valid notification");
        assert_eq!(title, "Buy groceries");
        assert_eq!(body.as_deref(), Some("Due 09:00"));
    }

    #[test]
    fn prepare_allows_missing_body() {
        let (title, body) = prepare_notification(&n("Standup", None)).expect("valid");
        assert_eq!(title, "Standup");
        assert_eq!(body, None);
    }

    #[test]
    fn prepare_drops_blank_body() {
        let (_, body) = prepare_notification(&n("Standup", Some("   "))).expect("valid title");
        assert_eq!(body, None, "whitespace-only body should be dropped");
    }

    #[test]
    fn prepare_rejects_empty_title() {
        let err = prepare_notification(&n("", Some("body"))).unwrap_err();
        assert!(matches!(err, AppError::Validation { .. }), "got {err:?}");
    }

    #[test]
    fn prepare_rejects_whitespace_only_title() {
        let err = prepare_notification(&n("   ", None)).unwrap_err();
        assert!(matches!(err, AppError::Validation { .. }), "got {err:?}");
    }

    #[tokio::test]
    async fn a_blank_title_is_refused_before_anything_is_dispatched() {
        let app = tauri::test::mock_app();
        let err = notify_task_inner(app.handle(), &n(" \t", Some("body")))
            .await
            .unwrap_err();
        assert!(matches!(err, AppError::Validation { .. }), "got {err:?}");
    }

    /// What Android sets its alarms from.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn the_hand_over_command_answers_the_reminders() {
        use tauri::Manager as _;
        let dir = tempfile::TempDir::new().unwrap();
        let pool = crate::db::init_pool(&dir.path().join("test.db"))
            .await
            .unwrap();
        let on = ReminderSettings {
            enabled: true,
            ..Default::default()
        };
        reminders::set_settings(&pool, &on).await.unwrap();
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, position, due_date)
             VALUES ('01SOON', 'content', 'Pay rent', 1, date('now', 'localtime', '+3 days'))",
        )
        .execute(&pool)
        .await
        .unwrap();
        let app = tauri::test::mock_app();
        app.manage(WritePool(pool));

        let answered = hand_over_reminders(app.handle().clone(), app.state(), vec![], false)
            .await
            .unwrap();

        let titles: Vec<&str> = answered.iter().map(|r| r.title.as_str()).collect();
        assert_eq!(titles, ["Pay rent"]);
    }

    #[test]
    fn block_id_round_trips_through_serde() {
        let json = r#"{"title":"t","body":"b","blockId":"01ABC"}"#;
        let parsed: TaskNotification = serde_json::from_str(json).expect("deserialize");
        assert_eq!(parsed.block_id.as_deref(), Some("01ABC"));
        assert_eq!(parsed.title, "t");
    }

    #[test]
    fn body_defaults_to_none_when_absent() {
        let json = r#"{"title":"t"}"#;
        let parsed: TaskNotification = serde_json::from_str(json).expect("deserialize");
        assert_eq!(parsed.body, None);
        assert_eq!(parsed.block_id, None);
    }

    // -- Linux: the session bus ------------------------------------------

    /// The bus is `dbus-daemon`, and the test is the notification daemon on it.
    #[cfg(target_os = "linux")]
    mod on_a_session_bus {
        use super::*;
        use futures_util::StreamExt as _;
        use std::collections::HashMap;
        use std::io::BufRead as _;
        use std::process::{Child, Command, Stdio};
        use zbus::zvariant::OwnedValue;
        use zbus::{Connection, Message, MessageStream};

        /// `Notify`'s arguments.
        type Notify = (
            String,
            u32,
            String,
            String,
            String,
            Vec<String>,
            HashMap<String, OwnedValue>,
            i32,
        );

        /// Run `scenario`, the body of `test`, in a process of its own: the bus
        /// address comes from the environment, which the other tests share.
        fn in_its_own_process(test: &str, scenario: impl Future<Output = ()>) {
            const CHILD: &str = "AGARIC_TEST_NOTIFIER_CHILD";
            const PASSED: i32 = 7;
            if std::env::var_os(CHILD).is_some() {
                tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                    .unwrap()
                    .block_on(scenario);
                std::process::exit(PASSED);
            }
            let dir = tempfile::tempdir().unwrap();
            let child = Command::new(std::env::current_exe().unwrap())
                .args(["--exact", "--nocapture"])
                .arg(format!(
                    "commands::notifier::tests::on_a_session_bus::{test}"
                ))
                .env(CHILD, "1")
                .env(
                    "DBUS_SESSION_BUS_ADDRESS",
                    format!("unix:path={}", dir.path().join("bus").display()),
                )
                .env_remove("SNAP_NAME")
                .env_remove("APPIMAGE")
                .status()
                .unwrap();
            assert_eq!(child.code(), Some(PASSED), "{test}: {child}");
        }

        /// Stops when dropped.
        struct Bus(Child);

        impl Drop for Bus {
            fn drop(&mut self) {
                self.0.kill().unwrap();
                self.0.wait().unwrap();
            }
        }

        impl Bus {
            fn start() -> Self {
                let address = std::env::var("DBUS_SESSION_BUS_ADDRESS").unwrap();
                let mut daemon = Command::new("dbus-daemon")
                    .args(["--session", "--nofork", "--print-address"])
                    .arg(format!("--address={address}"))
                    .stdout(Stdio::piped())
                    .spawn()
                    .expect("dbus-daemon, from the Debian package of that name");
                // It says its address once it listens.
                let mut said = String::new();
                std::io::BufReader::new(daemon.stdout.take().unwrap())
                    .read_line(&mut said)
                    .unwrap();
                assert!(said.starts_with("unix:path="), "dbus-daemon said {said:?}");
                Self(daemon)
            }
        }

        /// The connection that is the notification daemon, and what it receives.
        async fn notification_daemon() -> (Connection, MessageStream) {
            let daemon = Connection::session().await.unwrap();
            let received = MessageStream::from(&daemon);
            daemon
                .request_name("org.freedesktop.Notifications")
                .await
                .unwrap();
            (daemon, received)
        }

        async fn next_notify(received: &mut MessageStream) -> Message {
            loop {
                let message = received.next().await.unwrap().unwrap();
                if message.header().member().is_some_and(|m| m == "Notify") {
                    return message;
                }
            }
        }

        async fn notify(title: &str) -> Result<(), AppError> {
            let app = tauri::test::mock_app();
            notify_task_inner(app.handle(), &n(title, Some("Due today"))).await
        }

        /// Notify `title`, have the daemon answer, and say who sent it.
        async fn notify_answered(
            title: &str,
            daemon: &Connection,
            received: &mut MessageStream,
        ) -> (String, Notify) {
            let ((), message) = tokio::try_join!(notify(title), async {
                let message = next_notify(received).await;
                daemon.reply(&message.header(), &1_u32).await.unwrap();
                Ok(message)
            })
            .unwrap();
            let sender = message.header().sender().unwrap().to_string();
            (sender, message.body().deserialize().unwrap())
        }

        #[test]
        fn a_notification_keeps_its_sender_on_the_bus() {
            in_its_own_process("a_notification_keeps_its_sender_on_the_bus", async {
                let _bus = Bus::start();
                let (daemon, mut received) = notification_daemon().await;

                let (first, notification) =
                    notify_answered("Pay rent", &daemon, &mut received).await;
                let (second, _) = notify_answered("Water plants", &daemon, &mut received).await;

                // The bus gives no name out twice, so this is one connection.
                assert_eq!(first, second);
                let owned = zbus::fdo::DBusProxy::new(&daemon)
                    .await
                    .unwrap()
                    .name_has_owner(first.as_str().try_into().unwrap())
                    .await
                    .unwrap();
                assert!(owned, "{first} left the bus, and GNOME its notifications");

                let (_, _, _, summary, body, _, hints, expires) = notification;
                assert_eq!((summary.as_str(), body.as_str()), ("Pay rent", "Due today"));
                let desktop_file: &str = hints["desktop-entry"].downcast_ref().unwrap();
                assert_eq!(desktop_file, "Agaric");
                // -1: for as long as the desktop keeps one.
                assert_eq!(expires, -1);
            });
        }

        #[test]
        fn notifications_go_on_after_the_bus_or_the_daemon_restarts() {
            in_its_own_process(
                "notifications_go_on_after_the_bus_or_the_daemon_restarts",
                async {
                    let bus = Bus::start();
                    let (daemon, mut received) = notification_daemon().await;
                    notify_answered("Pay rent", &daemon, &mut received).await;
                    let kept = SESSION_BUS.lock().await.clone().unwrap();
                    drop(bus);
                    kept.closed().await;

                    let _bus = Bus::start();
                    let (daemon, mut received) = notification_daemon().await;
                    notify_answered("Water plants", &daemon, &mut received).await;

                    daemon
                        .release_name("org.freedesktop.Notifications")
                        .await
                        .unwrap();
                    let (daemon, mut received) = notification_daemon().await;
                    let (sent, ()) = tokio::join!(notify("Refused"), async {
                        let message = next_notify(&mut received).await;
                        daemon
                            .reply_error(
                                &message.header(),
                                "org.freedesktop.DBus.Error.Failed",
                                &"no screen",
                            )
                            .await
                            .unwrap();
                    });
                    let error = sent.unwrap_err();
                    assert!(
                        matches!(&error, AppError::InvalidOperation(m) if m.contains("no screen")),
                        "got {error:?}"
                    );
                },
            );
        }

        #[test]
        fn a_daemon_that_hangs_is_given_up_on() {
            in_its_own_process("a_daemon_that_hangs_is_given_up_on", async {
                let _bus = Bus::start();
                let (_daemon, mut received) = notification_daemon().await;
                let (sent, ()) = tokio::join!(notify("Pay rent"), async {
                    next_notify(&mut received).await;
                    tokio::time::pause();
                });
                let error = sent.unwrap_err();
                assert!(
                    matches!(&error, AppError::InvalidOperation(m) if m.contains("timed out")),
                    "got {error:?}"
                );
            });
        }
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn each_linux_package_names_its_own_desktop_file() {
        let id = |snap: Option<&str>, appimage: Option<&str>| {
            desktop_file_id(snap.map(AsRef::as_ref), appimage.map(AsRef::as_ref))
        };
        assert_eq!(id(None, None), "Agaric");
        assert_eq!(id(None, Some("/home/u/Agaric.AppImage")), "agaric");
        assert_eq!(id(Some("agaric"), None), "agaric_agaric");
        // Started from a terminal in another snap.
        assert_eq!(id(Some("code"), None), "Agaric");
    }
}
