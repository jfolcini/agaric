//! `tao` leaves a thread waiting for X11's raw key events, and `libX11`'s
//! destructor clears a lock that thread takes. A key that arrives as the app
//! ends, such as the release of the Alt+F4 that closed it, then crashes it.

#![allow(unsafe_code)]

use std::ffi::{c_int, c_void};

unsafe extern "C" {
    // glibc's `atexit` whose handler gets the exit status; `libc` lacks it.
    fn on_exit(handler: extern "C" fn(c_int, *mut c_void), arg: *mut c_void) -> c_int;
}

/// Let every `exit` end the process before the libraries' destructors run:
/// `exit` calls the handler registered last first, and theirs is registered
/// before `main`.
pub fn skip_library_teardown() {
    extern "C" fn end_now(status: c_int, _: *mut c_void) {
        // SAFETY: `_exit` takes no pointer and does not return.
        unsafe { libc::_exit(status) }
    }
    // SAFETY: `end_now` ignores its pointer and does not unwind.
    if unsafe { on_exit(end_now, std::ptr::null_mut()) } != 0 {
        eprintln!("agaric: the libraries' destructors run on exit");
    }
}

#[cfg(test)]
mod tests {
    const CHILD: &str = "AGARIC_TEST_EXITING_CHILD";
    /// Not 0, which a child that ran no test also ends with.
    const STATUS: i32 = 7;

    extern "C" fn destructor_that_crashes() {
        std::process::abort();
    }

    #[test]
    fn exit_keeps_its_status_and_does_not_reach_a_destructor_that_crashes() {
        if std::env::var_os(CHILD).is_some() {
            // SAFETY: the handler takes no argument and does not unwind.
            assert_eq!(unsafe { libc::atexit(destructor_that_crashes) }, 0);
            super::skip_library_teardown();
            std::process::exit(STATUS);
        }
        let child = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "skip_library_teardown::tests::exit_keeps_its_status_and_does_not_reach_a_destructor_that_crashes",
            ])
            .env(CHILD, "1")
            .status()
            .unwrap();
        assert_eq!(child.code(), Some(STATUS), "{child}");
    }
}
