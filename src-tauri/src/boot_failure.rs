//! How a crash or a failed boot reaches the user: the panic report, the
//! dialogs, and the text a phone's start screen shows.

use crate::commands;
#[cfg(desktop)]
use crate::db;

/// Extract the human-readable payload + source location from a
/// [`std::panic::PanicHookInfo`].
///
/// Factored out of the panic hook so the (otherwise untestable) hook's
/// message-extraction logic can be unit-tested directly. Mirrors the
/// std default hook's payload handling: `&str` and `String` payloads are
/// rendered verbatim, anything else degrades to a fixed sentinel.
fn panic_payload_and_location(info: &std::panic::PanicHookInfo<'_>) -> (String, String) {
    let payload = if let Some(s) = info.payload().downcast_ref::<&str>() {
        (*s).to_string()
    } else if let Some(s) = info.payload().downcast_ref::<String>() {
        s.clone()
    } else {
        "unknown panic".to_string()
    };
    let location = info
        .location()
        .map_or_default(|l| format!("{}:{}:{}", l.file(), l.line(), l.column()));
    (payload, location)
}

/// Format the complete, abort-safe panic report written synchronously
/// to stderr from the panic hook.
///
/// Under the release profile's `panic = "abort"` (see `Cargo.toml`), the
/// process aborts the instant the panic hook returns, so the
/// `tracing_appender::non_blocking` worker thread never gets a chance to
/// flush the file-side `PANIC` line. This helper builds a string that the
/// hook prints with a single synchronous `eprintln!` — no background thread,
/// no buffering — so the payload, location, and backtrace survive an abort
/// and end up in any captured stderr (the copy bug reports harvest).
///
/// Pure (no I/O) so it can be unit-tested without provoking a real panic.
fn format_panic_report(payload: &str, location: &str, backtrace: &str) -> String {
    let location = if location.is_empty() {
        "<unknown location>"
    } else {
        location
    };
    format!("PANIC at {location}: {payload}\nstack backtrace:\n{backtrace}")
}

/// Whether a boot-fatal exit goes without its BLOCKING native
/// dialog, which it shows itself because the webview may not exist yet.
///
/// True, with no window, from the test binary, and on headless hosts (CI /
/// `AGARIC_HEADLESS`, or — on Linux — no `DISPLAY`/`WAYLAND_DISPLAY`), so unit
/// tests and CI never block on an un-dismissable window with no display to
/// render it. True on Android/iOS too: `rfd` has no backend there, so
/// mobile logs the error and relies on the platform to surface the crash.
fn fatal_dialog_suppressed(title: &str) -> bool {
    if cfg!(test) {
        return true;
    }
    if cfg!(mobile) {
        tracing::error!(dialog_title = %title, "fatal error (mobile: platform surfaces it, no native dialog)");
        return true;
    }
    // On Linux a GTK dialog needs a display server; treat its absence as
    // headless so we don't hang/fail trying to open one. Other platforms
    // always have a windowing system available to a running GUI app.
    let no_display = cfg!(target_os = "linux")
        && std::env::var_os("DISPLAY").is_none()
        && std::env::var_os("WAYLAND_DISPLAY").is_none();
    // `CI` is set by every major CI provider; `AGARIC_HEADLESS` is our
    // explicit manual override for automated / no-GUI runs.
    let headless = std::env::var_os("CI").is_some()
        || std::env::var_os("AGARIC_HEADLESS").is_some()
        || no_display;
    if headless {
        tracing::warn!(dialog_title = %title, "headless host: skipping fatal-error dialog");
    }
    headless
}

/// The boot-fatal dialog of a failed Tauri build (`.build(...)`) in [`crate::run`] and
/// of a snap launch that could not start ([`crate::snap_single_instance`]): the error
/// and an OK button. Best-effort: it ignores the dialog result.
pub(crate) fn show_fatal_error_dialog(title: &str, body: &str) {
    if fatal_dialog_suppressed(title) {
        return;
    }
    #[cfg(desktop)]
    {
        rfd::MessageDialog::new()
            .set_level(rfd::MessageLevel::Error)
            .set_title(title)
            .set_description(body)
            .set_buttons(rfd::MessageButtons::Ok)
            .show();
    }
    #[cfg(mobile)]
    let _ = body;
}

/// The title of the dialog a failed [`crate::boot`] shows.
pub(crate) const BOOT_FAILURE_TITLE: &str = "Agaric failed to start";

/// Where a failed [`crate::boot`] sends the user: where the backups are, how
/// to open one, and what not to do with one on a paired device.
#[cfg(desktop)]
const BOOT_RECOVERY_DOCS_URL: &str = "https://github.com/jfolcini/agaric/blob/main/docs/TROUBLESHOOTING.md#8-agaric-failed-to-start-the-vault-will-not-open";

/// [`crate::setup_app`]'s dialog for a failed [`crate::boot`]: [`boot_failure_dialog_body`],
/// with *Open data folder* and *Copy details* beside *Close*. An action
/// brings the dialog back, so the user can take both, and paste the details
/// while Agaric still owns the clipboard, which on Linux empties when the
/// process exits. Desktop only: mobile has no dialog to put them on, nor a file
/// manager to open.
pub(crate) fn show_boot_failure_dialog(app: &tauri::App, error: &dyn std::fmt::Display) {
    if fatal_dialog_suppressed(BOOT_FAILURE_TITLE) {
        return;
    }
    #[cfg(desktop)]
    {
        use tauri_plugin_clipboard_manager::ClipboardExt;
        // `None` when the folder cannot be resolved (a broken `AGARIC_DATA_DIR`
        // override, say): no folder to open, so no button for it.
        let data_dir = crate::app_paths::resolve_app_data_dir(app).ok();
        let copies = data_dir
            .as_ref()
            .and_then(|dir| db::vault_copy_names(&dir.join(db::VAULT_DB_FILE)).ok());
        let body = boot_failure_dialog_body(error, copies.as_deref());
        #[cfg(target_os = "linux")]
        let mut ask = gtk_boot_failure_dialog(app, &body, data_dir.is_some());
        #[cfg(not(target_os = "linux"))]
        let mut ask = rfd_boot_failure_dialog(&body, data_dir.is_some());
        while let Some(action) = ask() {
            match action {
                BootFailureAction::OpenDataFolder => {
                    if let Some(dir) = &data_dir
                        && let Err(e) = tauri_plugin_opener::open_path(dir, None::<&str>)
                    {
                        tracing::warn!(error = %e, "boot-failure dialog: could not open the data folder");
                    }
                }
                BootFailureAction::CopyDetails => {
                    if let Err(e) = app.clipboard().write_text(boot_failure_details(error)) {
                        tracing::warn!(error = %e, "boot-failure dialog: could not copy the details");
                    }
                }
            }
        }
    }
    #[cfg(mobile)]
    let _ = (app, error);
}

/// A button of the boot-failure dialog other than *Close*.
#[cfg(desktop)]
#[derive(Clone, Copy)]
enum BootFailureAction {
    OpenDataFolder,
    CopyDetails,
}

#[cfg(desktop)]
const OPEN_DATA_FOLDER: &str = "Open data folder";
#[cfg(desktop)]
const COPY_DETAILS: &str = "Copy details";
#[cfg(desktop)]
const CLOSE: &str = "Close";

/// The boot-failure dialog on Linux: each call of the returned closure runs it
/// until a button is pressed, and yields that action, or `None` on *Close*.
///
/// GTK's own dialog, run on this thread, not `rfd`'s: `rfd` runs a GTK dialog
/// on a thread of its own, which waits for the main context that tao's event
/// loop holds for as long as it runs, setup included, so the dialog never
/// showed and the process hung. The main window goes out of sight first, since
/// the dialog's loop would otherwise draw it behind, with no backend.
#[cfg(target_os = "linux")]
fn gtk_boot_failure_dialog(
    app: &tauri::App,
    body: &str,
    can_open: bool,
) -> impl FnMut() -> Option<BootFailureAction> {
    use gtk::prelude::*;
    use tauri::Manager;
    if let Some(window) = app.get_webview_window("main")
        && let Err(e) = window.hide()
    {
        tracing::warn!(error = %e, "boot-failure dialog: could not hide the main window");
    }
    let dialog = gtk::MessageDialog::new(
        None::<&gtk::Window>,
        gtk::DialogFlags::MODAL,
        gtk::MessageType::Error,
        gtk::ButtonsType::None,
        BOOT_FAILURE_TITLE,
    );
    dialog.set_title(BOOT_FAILURE_TITLE);
    dialog.set_secondary_text(Some(body));
    if can_open {
        dialog.add_button(OPEN_DATA_FOLDER, gtk::ResponseType::Other(0));
    }
    dialog.add_button(COPY_DETAILS, gtk::ResponseType::Other(1));
    dialog.add_button(CLOSE, gtk::ResponseType::Close);
    move || match dialog.run() {
        gtk::ResponseType::Other(0) => Some(BootFailureAction::OpenDataFolder),
        gtk::ResponseType::Other(1) => Some(BootFailureAction::CopyDetails),
        _ => {
            dialog.hide();
            None
        }
    }
}

/// The boot-failure dialog on macOS and Windows, as [`gtk_boot_failure_dialog`]
/// on Linux.
#[cfg(desktop)]
#[cfg_attr(
    target_os = "linux",
    expect(dead_code, reason = "built on Linux too, so clippy checks it there")
)]
fn rfd_boot_failure_dialog(
    body: &str,
    can_open: bool,
) -> impl FnMut() -> Option<BootFailureAction> + '_ {
    move || {
        let buttons = if can_open {
            rfd::MessageButtons::YesNoCancelCustom(
                OPEN_DATA_FOLDER.into(),
                COPY_DETAILS.into(),
                CLOSE.into(),
            )
        } else {
            rfd::MessageButtons::OkCancelCustom(COPY_DETAILS.into(), CLOSE.into())
        };
        let rfd::MessageDialogResult::Custom(label) = rfd::MessageDialog::new()
            .set_level(rfd::MessageLevel::Error)
            .set_title(BOOT_FAILURE_TITLE)
            .set_description(body)
            .set_buttons(buttons)
            .show()
        else {
            return None;
        };
        match label.as_str() {
            OPEN_DATA_FOLDER => Some(BootFailureAction::OpenDataFolder),
            COPY_DETAILS => Some(BootFailureAction::CopyDetails),
            _ => None,
        }
    }
}

/// Install a custom panic hook so panics are captured in the log file
/// AND survive `panic = "abort"` (release profile, Cargo.toml).
pub(crate) fn install_panic_hook() {
    // Two abort-safety problems the previous hook had:
    //   1. The file sink is `tracing_appender::non_blocking` — `tracing::error!`
    //      only enqueues the PANIC line onto a background worker thread that
    //      flushes on `WorkerGuard` drop. Under `abort` the process dies the
    //      instant this hook returns, so the buffered file-side PANIC line —
    //      the copy bug reports harvest — was plausibly never written.
    //   2. `set_hook` replaced the std default hook outright, so no backtrace
    //      was captured anywhere.
    //
    // Fix: (a) write the payload/location + a force-captured backtrace
    // synchronously to stderr via `eprintln!` (no worker thread, abort-safe);
    // (b) still emit the structured `tracing::error!` event for the file/JSON
    // sink on the normal (unwind / non-abort) path; (c) chain the already
    // installed hook so the std default backtrace behaviour is preserved.
    // Normal (non-panic) logging is untouched.
    let previous_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let (payload, location) = panic_payload_and_location(info);
        let backtrace = std::backtrace::Backtrace::force_capture();

        // Synchronous, abort-safe write: this reaches captured stderr even
        // when the non-blocking file worker never gets to flush.
        eprintln!(
            "{}",
            format_panic_report(&payload, &location, &backtrace.to_string())
        );

        // Structured event for the JSON file sink (delivered on the normal
        // unwind path; best-effort under abort, but the eprintln! above is
        // the durable copy).
        tracing::error!(target: "agaric", panic = %payload, location = %location, "PANIC");

        // Preserve the std default hook's behaviour (e.g. its own backtrace
        // formatting / future changes) by chaining to whatever was installed
        // before us.
        previous_hook(info);
    }));
}

/// The body of the dialog a failed [`crate::boot`] shows. `copies` names the copies
/// of the vault in the data folder ([`db::vault_copy_names`]), `None` when
/// the folder could not be read: the dialog says what is there, not what an
/// update should have left.
#[cfg(desktop)]
pub(crate) fn boot_failure_dialog_body(
    error: &dyn std::fmt::Display,
    copies: Option<&[String]>,
) -> String {
    let copies = match copies {
        None => String::new(),
        Some([]) => "The data folder holds no backup of the vault.\n\n".to_owned(),
        Some(names) => format!(
            "The data folder holds these copies of the vault (a \"pre-migration\" one was \
             taken before an update, a \"daily\" one on that day):\n{}\n\n",
            names.join("\n")
        ),
    };
    format!(
        "Agaric could not open your vault and had to close.\n\n{error}\n\n\
         This can happen after a failed or downgraded update, where an \
         older version cannot open a vault that a newer one upgraded, \
         or if the vault database is damaged.\n\n\
         {copies}\
         How to recover, and what not to do on a paired device:\n\
         {BOOT_RECOVERY_DOCS_URL}\n\n\
         Details are in the log files in the data folder \
         (the \"logs\" folder, agaric.log)."
    )
}

/// What *Copy details* in [`show_boot_failure_dialog`] copies: what a bug
/// report needs, and the recovery link, which a macOS or Windows dialog does
/// not let the user select.
#[cfg(desktop)]
fn boot_failure_details(error: &dyn std::fmt::Display) -> String {
    format!(
        "Agaric {} on {} ({})\n{error}\n\nHow to recover: {BOOT_RECOVERY_DOCS_URL}",
        env!("CARGO_PKG_VERSION"),
        std::env::consts::OS,
        std::env::consts::ARCH,
    )
}

/// Keep why [`crate::boot`] failed for the web view to ask for (`get_boot_failure`),
/// where the start screen shows it. That screen's *Retry* asks this process,
/// which starts only once, so the text says how to start again.
pub(crate) fn keep_boot_failure_for_the_web_view<R: tauri::Runtime>(
    app: &tauri::App<R>,
    error: &dyn std::fmt::Display,
) {
    use tauri::Manager;
    app.manage(commands::recovery::BootFailure(format!(
        "{error}\n\nRetry will show this again. To start Agaric again, remove it from the \
         recent apps and open it."
    )));
}

// Unit tests for the abort-safe panic-report helpers. A full
// `panic = "abort"` integration test can't run in-process (the test binary
// would die), so we test the extracted, pure formatting + payload-extraction
// logic the hook delegates to.
#[cfg(test)]
mod panic_report_tests {
    use super::{format_panic_report, panic_payload_and_location};

    #[test]
    fn report_includes_payload_location_and_backtrace() {
        let report = format_panic_report(
            "something exploded",
            "src/foo.rs:42:7",
            "0: frame_a\n1: frame_b",
        );
        assert!(
            report.contains("something exploded"),
            "report must carry the panic payload, got: {report}"
        );
        assert!(
            report.contains("src/foo.rs:42:7"),
            "report must carry the panic location, got: {report}"
        );
        assert!(
            report.contains("frame_a") && report.contains("frame_b"),
            "report must carry the captured backtrace, got: {report}"
        );
        assert!(
            report.starts_with("PANIC"),
            "report must be greppable via the PANIC marker, got: {report}"
        );
    }

    #[test]
    fn report_handles_missing_location() {
        let report = format_panic_report("boom", "", "<bt>");
        assert!(
            report.contains("<unknown location>"),
            "empty location must degrade to a sentinel, got: {report}"
        );
        assert!(
            report.contains("boom"),
            "payload must still appear: {report}"
        );
    }

    #[test]
    fn payload_extraction_reads_str_payload_and_location() {
        // `panic::catch_unwind` lets us drive `panic_payload_and_location`
        // with a real `PanicHookInfo` without aborting the test binary: we
        // install a temporary hook, capture what it extracts, then restore.
        use std::sync::Mutex;
        static CAPTURED: Mutex<Option<(String, String)>> = Mutex::new(None);

        let previous = std::panic::take_hook();
        std::panic::set_hook(Box::new(|info| {
            let extracted = panic_payload_and_location(info);
            *CAPTURED.lock().unwrap() = Some(extracted);
        }));

        let result = std::panic::catch_unwind(|| {
            panic!("str payload here");
        });

        std::panic::set_hook(previous);

        assert!(result.is_err(), "the closure must have panicked");
        let (payload, location) = CAPTURED
            .lock()
            .unwrap()
            .take()
            .expect("hook must have captured the panic");
        assert_eq!(
            payload, "str payload here",
            "string payload must round-trip"
        );
        assert!(
            location.contains("boot_failure.rs"),
            "location must point at this source file, got: {location}"
        );
    }
}

#[cfg(test)]
mod boot_path_tests {
    /// GitHub's anchor for a Markdown heading.
    fn github_anchor(heading: &str) -> String {
        heading
            .to_lowercase()
            .chars()
            .filter_map(|c| match c {
                ' ' => Some('-'),
                c if c.is_alphanumeric() || c == '-' || c == '_' => Some(c),
                _ => None,
            })
            .collect()
    }

    /// The boot-failure dialog links the troubleshooting section that
    /// says where the backups are and how to use one, so renaming that heading
    /// breaks this test, not the link in a dialog nobody sees until boot fails.
    #[test]
    fn the_boot_failure_dialog_links_its_troubleshooting_section_6554() {
        let body = super::boot_failure_dialog_body(&"boom", None);
        let prefix = "https://github.com/jfolcini/agaric/blob/main/docs/TROUBLESHOOTING.md#";
        let anchor = body
            .split_once(prefix)
            .and_then(|(_, rest)| rest.split_whitespace().next())
            .unwrap_or_else(|| panic!("the dialog links docs/TROUBLESHOOTING.md: {body}"));
        let anchors: Vec<String> = include_str!("../../docs/TROUBLESHOOTING.md")
            .lines()
            .filter_map(|line| line.strip_prefix("## "))
            .map(github_anchor)
            .collect();
        assert!(
            anchors.iter().any(|a| a == anchor),
            "#{anchor} names no section of docs/TROUBLESHOOTING.md: {anchors:?}"
        );
    }

    /// The dialog used to promise a backup "before each update", which a
    /// refused vault, a full disk or a first run never got.
    #[cfg(desktop)]
    #[test]
    fn the_boot_failure_dialog_names_the_copies_that_are_there_and_promises_none() {
        let copies = [
            "notes.db.daily-2026-12-21".to_owned(),
            "notes.db.pre-migration-1766400000-to-141".to_owned(),
        ];
        let listed = super::boot_failure_dialog_body(&"boom", Some(&copies));
        assert!(
            listed.contains(
                "The data folder holds these copies of the vault (a \"pre-migration\" one was \
                 taken before an update, a \"daily\" one on that day):\n\
                 notes.db.daily-2026-12-21\n\
                 notes.db.pre-migration-1766400000-to-141\n\n"
            ),
            "{listed}"
        );

        let none = super::boot_failure_dialog_body(&"boom", Some(&[]));
        assert!(
            none.contains("The data folder holds no backup of the vault.\n\n"),
            "{none}"
        );

        let unread = super::boot_failure_dialog_body(&"boom", None);
        for body in [&listed, &none, &unread] {
            assert!(
                !body.contains("should be recoverable") && !body.contains("a backup of it is kept"),
                "no promise of a backup: {body}"
            );
        }
        assert!(
            !unread.contains("The data folder holds"),
            "a folder that was not read is not described: {unread}"
        );
    }

    /// A phone has no dialog: the reason is kept where `get_boot_failure`
    /// finds it.
    #[test]
    fn a_failed_boot_is_kept_for_the_web_view_to_ask_for() {
        let app = tauri::test::mock_app();
        super::keep_boot_failure_for_the_web_view(&app, &"IO error: the disk is gone");
        assert_eq!(
            crate::commands::get_boot_failure(app.handle().clone())
                .unwrap()
                .as_deref(),
            Some(
                "IO error: the disk is gone\n\nRetry will show this again. To start Agaric \
                 again, remove it from the recent apps and open it."
            )
        );
    }

    /// *Copy details* carries what a bug report needs, and the link a
    /// macOS or Windows dialog does not let the user select.
    #[cfg(desktop)]
    #[test]
    fn copy_details_carry_the_version_platform_error_and_link_6554() {
        let error = "migration 99 was previously applied but is missing";
        let details = super::boot_failure_details(&error);
        for part in [
            env!("CARGO_PKG_VERSION"),
            std::env::consts::OS,
            std::env::consts::ARCH,
            error,
            super::BOOT_RECOVERY_DOCS_URL,
        ] {
            assert!(
                details.contains(part),
                "the details carry {part:?}: {details}"
            );
        }
    }
}
