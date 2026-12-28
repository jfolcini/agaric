//! Has the page save when a Windows session is about to end. Logging out,
//! shutting down and restarting ask every top-level window with
//! `WM_QUERYENDSESSION` and then tell it with `WM_ENDSESSION`, at which `tao`
//! ends the process. The answer to the question is held back here while the
//! page saves: it needs this thread to go on handling messages, so they are
//! handled meanwhile. The app itself goes on, because the user or another app
//! can still keep the session: Windows then sends `WM_ENDSESSION` with FALSE,
//! or nothing more.
//!
//! Windows allows five seconds for the answer, and one when the shutdown is
//! forced (`ENDSESSION_CRITICAL`); after that it ends the app, or shows it as
//! what holds the session up. The Restart Manager, which an installer closes
//! the app with (`ENDSESSION_CLOSEAPP`), is to be answered at once, and is.
//!
//! A Windows runner sees it work: the tests below, and the `desktop-boot` lane
//! of `scheduled-deep-checks.yml`, which sends the app what Windows sends.

#![allow(unsafe_code)]

use std::cell::Cell;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::UI::Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass};
use windows::Win32::UI::WindowsAndMessaging::{
    DispatchMessageW, ENDSESSION_CLOSEAPP, ENDSESSION_CRITICAL, MSG, MWMO_INPUTAVAILABLE,
    MsgWaitForMultipleObjectsEx, PM_REMOVE, PeekMessageW, PostMessageW, QS_ALLINPUT,
    TranslateMessage, WM_NCDESTROY, WM_NULL, WM_QUERYENDSESSION,
};

/// How long the answer waits for the page: less than Windows allows.
const LIMIT: Duration = Duration::from_secs(4);
const FORCED_LIMIT: Duration = Duration::from_millis(800);

/// Asks the page to save and says whether it will. The page then calls what it
/// was given, on any thread.
type Save = Box<dyn Fn(Box<dyn FnOnce() + Send>) -> bool>;

const SUBCLASS: usize = 1;

thread_local! {
    /// An answer is being held back: a question that arrives meanwhile is
    /// answered at once.
    static WAITS: Cell<bool> = const { Cell::new(false) };
}

/// Run `save` when Windows asks `window` whether the session may end, and hold
/// the answer back until the page has saved. Called on the window's thread.
pub fn ask_first(window: HWND, save: impl Fn(Box<dyn FnOnce() + Send>) -> bool + 'static) {
    let save: *mut Save = Box::into_raw(Box::new(Box::new(save)));
    // SAFETY: `on_message` has the signature of a subclass procedure, and gets
    // `save` as its last argument until it frees it.
    let listening = unsafe { SetWindowSubclass(window, Some(on_message), SUBCLASS, save as usize) };
    if !listening.as_bool() {
        // SAFETY: nobody else has the pointer.
        drop(unsafe { Box::from_raw(save) });
        tracing::warn!("cannot hear Windows ask: the session ends without the last saves");
    }
}

unsafe extern "system" fn on_message(
    window: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
    _subclass: usize,
    save: usize,
) -> LRESULT {
    let save = save as *mut Save;
    match message {
        WM_QUERYENDSESSION if !has(lparam, ENDSESSION_CLOSEAPP) => {
            if !WAITS.replace(true) {
                let limit = if has(lparam, ENDSESSION_CRITICAL) {
                    FORCED_LIMIT
                } else {
                    LIMIT
                };
                // SAFETY: `ask_first` made the pointer, and only `WM_NCDESTROY`
                // frees it. That can arrive during the wait, which no longer uses it.
                let saved = ask(unsafe { &*save });
                wait_for(saved.as_deref(), limit);
                WAITS.set(false);
                // A window destroyed during the wait ends `tao`'s loop, which
                // looks only after a message of its own.
                // SAFETY: a message with no pointers in it, to this thread.
                let _ = unsafe { PostMessageW(None, WM_NULL, WPARAM(0), LPARAM(0)) };
            }
            // What the window says by default, and cannot say once destroyed.
            return LRESULT(1);
        }
        WM_NCDESTROY => {
            // SAFETY: the window's last message, so nothing uses the pointer after.
            unsafe {
                let _ = RemoveWindowSubclass(window, Some(on_message), SUBCLASS);
                drop(Box::from_raw(save));
            }
        }
        _ => {}
    }
    // SAFETY: passes on what this procedure was called with.
    unsafe { DefSubclassProc(window, message, wparam, lparam) }
}

/// `lparam` is a bit mask of the 32 bits the flags are defined in.
fn has(lparam: LPARAM, flag: u32) -> bool {
    lparam.0 & isize::try_from(flag).unwrap_or(0) != 0
}

/// What turns true once the page has saved; `None` when it was not asked.
fn ask(save: &Save) -> Option<Arc<AtomicBool>> {
    let saved = Arc::new(AtomicBool::new(false));
    let said = Arc::clone(&saved);
    save(Box::new(move || said.store(true, Ordering::Relaxed))).then_some(saved)
}

/// Handle this thread's messages until `saved` is true, for `limit` at most.
fn wait_for(saved: Option<&AtomicBool>, limit: Duration) {
    let Some(saved) = saved else {
        return;
    };
    let asked = Instant::now();
    while !saved.load(Ordering::Relaxed) && asked.elapsed() < limit {
        // SAFETY: what this thread's own loop does with its messages.
        unsafe {
            // Returns for a message, and soon enough to see `saved` change.
            MsgWaitForMultipleObjectsEx(None, 20, QS_ALLINPUT, MWMO_INPUTAVAILABLE);
            let mut message = MSG::default();
            // One at a time, so that a queue that never empties cannot outlast `limit`.
            if PeekMessageW(&raw mut message, None, 0, 0, PM_REMOVE).as_bool() {
                let _ = TranslateMessage(&raw const message);
                DispatchMessageW(&raw const message);
            }
        }
    }
    tracing::info!(
        saved = saved.load(Ordering::Relaxed),
        waited = ?asked.elapsed(),
        "Windows is answered that the session may end"
    );
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::AtomicUsize;
    use std::sync::mpsc;
    use std::thread;

    use windows::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DestroyWindow, ENDSESSION_LOGOFF, SMTO_NORMAL, SendMessageTimeoutW,
        WINDOW_EX_STYLE, WINDOW_STYLE, WM_CLOSE,
    };
    use windows::core::w;

    use super::*;

    /// A window handle that another thread may send messages to.
    #[derive(Clone, Copy)]
    struct Window(isize);

    impl Window {
        fn handle(self) -> HWND {
            HWND(self.0 as *mut _)
        }

        /// Whether the window's thread handled `message`, and what it answered.
        fn send(self, message: u32, flags: u32) -> (bool, usize) {
            let mut answer = 0;
            // SAFETY: a message with no pointers in it, and a place for the answer.
            let handled = unsafe {
                SendMessageTimeoutW(
                    self.handle(),
                    message,
                    WPARAM(0),
                    LPARAM(isize::try_from(flags).unwrap()),
                    SMTO_NORMAL,
                    20_000,
                    Some(&raw mut answer),
                )
            };
            (handled.0 != 0, answer)
        }
    }

    /// Windows asks a window that `save` listens at whether the session may end,
    /// from another thread as it does: the answer, and how long it took.
    fn windows_asks(
        flags: u32,
        save: impl Fn(Window, Box<dyn FnOnce() + Send>) -> bool + 'static,
    ) -> (usize, Duration) {
        // SAFETY: a window of a class Windows has, with no parent and no text.
        let window = unsafe {
            CreateWindowExW(
                WINDOW_EX_STYLE(0),
                w!("STATIC"),
                None,
                WINDOW_STYLE(0),
                0,
                0,
                0,
                0,
                None,
                None,
                None,
                None,
            )
        }
        .unwrap();
        let window = Window(window.0 as isize);
        ask_first(window.handle(), move |saved| save(window, saved));

        let asking = thread::spawn(move || {
            let asked = Instant::now();
            let (handled, answer) = window.send(WM_QUERYENDSESSION, flags);
            assert!(handled, "the window's thread did not answer");
            (answer, asked.elapsed())
        });
        // This thread's own loop: the question arrives in it.
        let never = AtomicBool::new(false);
        while !asking.is_finished() {
            wait_for(Some(&never), Duration::from_millis(20));
        }
        // SAFETY: this thread made the window, which a test may have destroyed.
        let _ = unsafe { DestroyWindow(window.handle()) };
        asking.join().unwrap()
    }

    #[test]
    fn the_answer_waits_for_the_page_and_messages_are_handled_meanwhile() {
        let (answer, took) = windows_asks(ENDSESSION_LOGOFF, |window, saved| {
            thread::spawn(move || {
                // As the page's answer does, this needs the window's thread.
                let (handled, _) = window.send(WM_NULL, 0);
                if handled {
                    saved();
                }
            });
            true
        });

        assert_eq!(answer, 1);
        assert!(took < LIMIT, "{took:?}");
    }

    #[test]
    fn a_page_that_never_answers_holds_a_forced_shutdown_for_less_than_its_second() {
        let (answer, took) = windows_asks(ENDSESSION_CRITICAL, |_, _| true);

        assert_eq!(answer, 1);
        assert!((FORCED_LIMIT..LIMIT).contains(&took), "{took:?}");
    }

    #[test]
    fn nobody_listening_is_answered_at_once() {
        let (answer, took) = windows_asks(ENDSESSION_LOGOFF, |_, _| false);

        assert_eq!(answer, 1);
        assert!(took < FORCED_LIMIT, "{took:?}");
    }

    #[test]
    fn the_restart_manager_is_answered_at_once_and_the_page_is_not_asked() {
        let asked = Arc::new(AtomicBool::new(false));
        let page = Arc::clone(&asked);
        let (answer, took) = windows_asks(ENDSESSION_CLOSEAPP, move |_, _| {
            page.store(true, Ordering::Relaxed);
            true
        });

        assert!(!asked.load(Ordering::Relaxed));
        assert_eq!(answer, 1);
        assert!(took < FORCED_LIMIT, "{took:?}");
    }

    #[test]
    fn a_window_destroyed_during_the_wait_still_says_that_the_session_may_end() {
        let (answer, took) = windows_asks(ENDSESSION_CRITICAL, |window, _| {
            // SAFETY: a message with no pointers in it. The window destroys itself at it.
            unsafe { PostMessageW(Some(window.handle()), WM_CLOSE, WPARAM(0), LPARAM(0)) }.unwrap();
            true
        });

        assert_eq!(answer, 1);
        assert!((FORCED_LIMIT..LIMIT).contains(&took), "{took:?}");
    }

    #[test]
    fn a_question_during_the_wait_is_answered_at_once_and_the_page_is_asked_once() {
        let asked = Arc::new(AtomicUsize::new(0));
        let page = Arc::clone(&asked);
        let (again, second) = mpsc::channel();
        let (answer, took) = windows_asks(ENDSESSION_CRITICAL, move |window, _| {
            if page.fetch_add(1, Ordering::Relaxed) == 0 {
                let again = again.clone();
                thread::spawn(move || {
                    let asked = Instant::now();
                    let (_, answer) = window.send(WM_QUERYENDSESSION, ENDSESSION_CRITICAL);
                    again.send((answer, asked.elapsed())).unwrap();
                });
            }
            true
        });
        let (second_answer, second_took) = second.recv().unwrap();

        assert_eq!(asked.load(Ordering::Relaxed), 1);
        assert_eq!((answer, second_answer), (1, 1));
        assert!(second_took < FORCED_LIMIT, "{second_took:?}");
        assert!((FORCED_LIMIT..LIMIT).contains(&took), "{took:?}");
    }
}
