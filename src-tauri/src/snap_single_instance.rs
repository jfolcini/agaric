//! One Agaric per user in the Snap Store package.
//!
//! Everywhere else `tauri-plugin-single-instance` hands a second launch's
//! arguments to the running window. On Linux it does that by owning a
//! session-bus name, which a strict snap may only own through a `dbus` slot
//! the store will not pass on automated review; without the name the plugin
//! launches normally, a second process on the same database. So in a snap
//! [`claim_or_hand_off`] replaces the plugin:
//!
//! - An exclusive `flock` on a lock file decides which process is the one
//!   instance. It is taken before Tauri starts, so a second launch opens no
//!   window, no database and no sync or MCP socket.
//! - The instance listens on a Unix socket. A second launch writes it one JSON
//!   [`Handoff`] (its argv) and exits 0.
//!
//! The lock is the authority and the socket only the channel: whoever takes
//! the lock deletes whatever is at the socket path, which a dead instance
//! leaves behind, and binds it afresh. That is safe only while the lock and the
//! socket have the same scope, so the lock is in `$SNAP_USER_COMMON`, which
//! every revision of the snap shares as it shares `$XDG_RUNTIME_DIR`, not in
//! the per-revision `$SNAP_USER_DATA`.
//!
//! The tests drive the lock and the hand-off in one process. CI never runs an
//! installed snap, so AppArmor's view of these paths and the store's review
//! are not exercised; docs/BUILD.md § Snap Store lists what to try by hand.

use std::fs::{File, OpenOptions, TryLockError};
use std::io;
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::time::Duration;

/// How often, and how far apart, a second launch tries to reach an instance
/// that holds the lock but has not bound its socket yet.
const CONNECT_ATTEMPTS: u32 = 20;
const CONNECT_RETRY: Duration = Duration::from_millis(100);

/// What a second launch hands to the running instance.
#[derive(Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub(crate) struct Handoff {
    pub(crate) args: Vec<String>,
}

impl Handoff {
    /// This process's argv, collected as the plugin collects it.
    fn of_this_process() -> Self {
        Self {
            args: std::env::args_os()
                .map(|arg| arg.to_string_lossy().into_owned())
                .collect(),
        }
    }
}

#[derive(Debug)]
pub(crate) enum Launch {
    /// This process took the lock, and is the instance while it holds `lock`.
    /// A `listener` that failed to bind leaves the instance unreachable, not
    /// unguarded.
    Instance {
        lock: File,
        listener: io::Result<UnixListener>,
    },
    /// Another process holds the lock and has this launch's [`Handoff`].
    HandedOff,
}

/// The instance's lock, held in the app's resources table: every restart path
/// empties that table (`cleanup_before_exit`) before it spawns the next
/// process, which would otherwise find the lock taken and hand its launch to a
/// process that is exiting. The plugin keeps its D-Bus name there too.
struct InstanceLock {
    _held: File,
}

impl tauri::Resource for InstanceLock {}

/// Hold `lock` until `app` exits or restarts.
pub(crate) fn hold_until_exit<R: tauri::Runtime>(app: &tauri::AppHandle<R>, lock: File) {
    use tauri::Manager;
    app.resources_table().add(InstanceLock { _held: lock });
}

/// In Agaric's snap, make this process the one instance, or hand its launch to
/// the instance and exit. `None` anywhere else, where the plugin does the job.
///
/// Once the app exists, the caller gives the lock to [`hold_until_exit`] and,
/// after logging is up, the listener to [`serve`].
pub(crate) fn claim_or_hand_off() -> Option<(File, io::Result<UnixListener>)> {
    // `SNAP_NAME`, not `SNAP`: the `.deb` started from another snap's terminal
    // inherits that snap's variables, and must keep the plugin every other
    // launch of it uses.
    if !crate::is_agaric_snap(std::env::var_os("SNAP_NAME").as_deref()) {
        return None;
    }
    let launch = snap_paths().and_then(|(lock_path, socket_path)| {
        acquire(&lock_path, &socket_path, &Handoff::of_this_process())
    });
    match launch {
        Ok(Launch::Instance { lock, listener }) => Some((lock, listener)),
        Ok(Launch::HandedOff) => std::process::exit(0),
        Err(e) => {
            // Logging starts in Tauri's setup hook, which this process never
            // reaches, so stderr and the dialog carry the error.
            eprintln!("agaric: {e}");
            crate::show_fatal_error_dialog(
                crate::boot_failure::BOOT_FAILURE_TITLE,
                &format!("Agaric could not start. Nothing was opened or changed.\n\n{e}"),
            );
            std::process::exit(1);
        }
    }
}

/// The lock and socket paths, from the variables snapd sets in every snap.
fn snap_paths() -> io::Result<(PathBuf, PathBuf)> {
    let snap_dir = |name: &str| {
        std::env::var_os(name)
            .map(PathBuf::from)
            .ok_or_else(|| io::Error::other(format!("SNAP_NAME is agaric but {name} is unset")))
    };
    // The socket goes in `/run/user/<uid>/snap.agaric`, not beside the lock: a
    // path under a home directory can outgrow `sun_path`'s 108 bytes.
    Ok((
        snap_dir("SNAP_USER_COMMON")?.join("agaric.lock"),
        snap_dir("XDG_RUNTIME_DIR")?.join("agaric.sock"),
    ))
}

/// Take the lock at `lock_path` and bind `socket_path`, or, if another process
/// holds the lock, send it `handoff` over `socket_path`.
pub(crate) fn acquire(
    lock_path: &Path,
    socket_path: &Path,
    handoff: &Handoff,
) -> io::Result<Launch> {
    let locking_failed = |e: io::Error| {
        io::Error::new(
            e.kind(),
            format!("could not lock {}: {e}", lock_path.display()),
        )
    };
    if let Some(dir) = lock_path.parent() {
        std::fs::create_dir_all(dir).map_err(locking_failed)?;
    }
    let lock = OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(false)
        .open(lock_path)
        .map_err(locking_failed)?;
    match lock.try_lock() {
        Ok(()) => Ok(Launch::Instance {
            listener: bind(socket_path),
            lock,
        }),
        Err(TryLockError::WouldBlock) => {
            hand_off(socket_path, handoff).map_err(|e| {
                io::Error::new(
                    e.kind(),
                    format!(
                        "Agaric is already running, and this launch could not reach it at {}: {e}",
                        socket_path.display()
                    ),
                )
            })?;
            Ok(Launch::HandedOff)
        }
        Err(TryLockError::Error(e)) => Err(locking_failed(e)),
    }
}

/// Bind `socket_path` for the process that holds the lock.
fn bind(socket_path: &Path) -> io::Result<UnixListener> {
    // Whatever is here was left by an instance that no longer holds the lock.
    match std::fs::remove_file(socket_path) {
        Ok(()) => {}
        Err(e) if e.kind() == io::ErrorKind::NotFound => {}
        Err(e) => return Err(e),
    }
    if let Some(dir) = socket_path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    UnixListener::bind(socket_path)
}

/// Send `handoff` to the instance listening on `socket_path`, which may still
/// be between taking the lock and binding.
fn hand_off(socket_path: &Path, handoff: &Handoff) -> io::Result<()> {
    let mut attempt = 1;
    let stream = loop {
        match UnixStream::connect(socket_path) {
            Ok(stream) => break stream,
            Err(e) if attempt >= CONNECT_ATTEMPTS => return Err(e),
            Err(_) => {
                attempt += 1;
                std::thread::sleep(CONNECT_RETRY);
            }
        }
    };
    serde_json::to_writer(&stream, handoff).map_err(io::Error::from)
}

/// Run `on_handoff` for each second launch, on a thread of its own, for the
/// rest of the process.
pub(crate) fn serve(
    listener: io::Result<UnixListener>,
    mut on_handoff: impl FnMut(Handoff) + Send + 'static,
) {
    let listener = match listener {
        Ok(listener) => listener,
        Err(e) => {
            tracing::error!(error = %e, "single instance: no socket, so a second launch cannot reach this window");
            return;
        }
    };
    let spawned = std::thread::Builder::new()
        .name("single-instance".into())
        .spawn(move || {
            for stream in listener.incoming() {
                let handoff = stream
                    .and_then(|stream| serde_json::from_reader(stream).map_err(io::Error::from));
                match handoff {
                    Ok(handoff) => on_handoff(handoff),
                    Err(e) => tracing::warn!(error = %e, "single instance: dropped a second launch's hand-off"),
                }
            }
        });
    if let Err(e) = spawned {
        tracing::error!(error = %e, "single instance: could not start the hand-off thread");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;

    fn handoff(arg: &str) -> Handoff {
        Handoff {
            args: vec!["/snap/agaric/x1/usr/bin/agaric".into(), arg.into()],
        }
    }

    fn serve_into_channel(listener: io::Result<UnixListener>) -> mpsc::Receiver<Handoff> {
        let (tx, rx) = mpsc::channel();
        serve(listener, move |handoff| {
            tx.send(handoff).expect("the test is still receiving");
        });
        rx
    }

    /// In a process of its own, whose environment no other test reads.
    #[test]
    fn only_a_launch_of_the_snap_claims_the_instance() {
        const CHILD: &str = "AGARIC_TEST_SNAP_CHILD";
        if std::env::var_os(CHILD).is_some() {
            std::process::exit(if claim_or_hand_off().is_some() { 7 } else { 8 });
        }
        let dir = tempfile::tempdir().unwrap();
        for (snap, status) in [("agaric", 7), ("another", 8)] {
            let child = std::process::Command::new(std::env::current_exe().unwrap())
                .args([
                    "--exact",
                    "snap_single_instance::tests::only_a_launch_of_the_snap_claims_the_instance",
                ])
                .env(CHILD, "1")
                .env("SNAP_NAME", snap)
                .env("SNAP_USER_COMMON", dir.path())
                .env("XDG_RUNTIME_DIR", dir.path())
                .status()
                .unwrap();
            assert_eq!(child.code(), Some(status), "{snap}: {child}");
        }
    }

    #[test]
    fn a_second_launch_hands_its_argv_to_the_instance() {
        let dir = tempfile::tempdir().unwrap();
        let lock_path = dir.path().join("common/agaric.lock");
        let socket_path = dir.path().join("run/agaric.sock");

        let Launch::Instance {
            lock: _held,
            listener,
        } = acquire(&lock_path, &socket_path, &handoff("first")).unwrap()
        else {
            panic!("the first launch must become the instance");
        };
        let received = serve_into_channel(listener);

        // A second open file description on the same path, as a second process
        // would have: `flock` refuses it while the first holds the lock.
        let sent = handoff("agaric://block/01JDQ0000000000000000000000");
        let second = acquire(&lock_path, &socket_path, &sent).unwrap();
        assert!(
            matches!(second, Launch::HandedOff),
            "the second launch must hand off, got {second:?}"
        );
        assert_eq!(received.recv_timeout(Duration::from_secs(5)).unwrap(), sent);
    }

    #[test]
    fn what_a_dead_instance_leaves_behind_does_not_block_the_next() {
        let dir = tempfile::tempdir().unwrap();
        let lock_path = dir.path().join("agaric.lock");
        let socket_path = dir.path().join("agaric.sock");
        File::create(&lock_path).unwrap();
        drop(UnixListener::bind(&socket_path).unwrap());
        assert!(
            socket_path.exists(),
            "the dead instance's socket file stays behind"
        );

        let Launch::Instance {
            lock: _held,
            listener,
        } = acquire(&lock_path, &socket_path, &handoff("first")).unwrap()
        else {
            panic!("a lock no process holds must be taken");
        };
        let listener = listener.expect("the new instance binds over the stale socket");
        let received = serve_into_channel(Ok(listener));

        let sent = handoff("agaric://page/01JDQ0000000000000000000000");
        hand_off(&socket_path, &sent).unwrap();
        assert_eq!(received.recv_timeout(Duration::from_secs(5)).unwrap(), sent);
    }

    #[test]
    fn a_second_launch_that_cannot_reach_the_instance_fails_instead_of_starting() {
        let dir = tempfile::tempdir().unwrap();
        let lock_path = dir.path().join("agaric.lock");
        let socket_path = dir.path().join("agaric.sock");
        let Launch::Instance {
            lock: _held,
            listener,
        } = acquire(&lock_path, &socket_path, &handoff("first")).unwrap()
        else {
            panic!("the first launch must become the instance");
        };
        // The socket file stays, with nothing listening on it.
        drop(listener);

        let second = acquire(&lock_path, &socket_path, &handoff("second"));
        assert_eq!(second.unwrap_err().kind(), io::ErrorKind::ConnectionRefused);
    }

    #[test]
    fn a_restart_releases_the_lock_before_the_next_process_starts() {
        let dir = tempfile::tempdir().unwrap();
        let lock_path = dir.path().join("agaric.lock");
        let socket_path = dir.path().join("agaric.sock");
        let Launch::Instance {
            lock,
            listener: _listening,
        } = acquire(&lock_path, &socket_path, &handoff("first")).unwrap()
        else {
            panic!("the first launch must become the instance");
        };
        let app = tauri::test::mock_app();
        hold_until_exit(app.handle(), lock);

        // Every restart path runs this before it spawns the next process.
        app.handle().cleanup_before_exit();

        let next = acquire(&lock_path, &socket_path, &handoff("next")).unwrap();
        assert!(
            matches!(next, Launch::Instance { .. }),
            "the restarted process must take the lock, got {next:?}"
        );
    }
}
