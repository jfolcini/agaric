//! `tao` leaves a thread waiting for X11's raw key events, and `libX11`'s
//! destructor clears a lock that thread takes. A key that arrives as the app
//! ends, such as the release of the Alt+F4 that closed it, then crashes it.

#![allow(unsafe_code)]

/// Let `exit` end the process before the libraries' destructors run. For
/// `RunEvent::Exit`: `exit` calls the handler registered last first.
pub fn skip_library_teardown() {
    extern "C" fn end_now() {
        // SAFETY: `_exit` takes no pointer and does not return.
        unsafe { libc::_exit(0) }
    }
    // SAFETY: `end_now` is a plain function without captures, and does not unwind.
    if unsafe { libc::atexit(end_now) } != 0 {
        tracing::warn!("the libraries' destructors run on exit");
    }
}

#[cfg(test)]
mod tests {
    const CHILD: &str = "AGARIC_TEST_EXITING_CHILD";

    extern "C" fn destructor_that_crashes() {
        std::process::abort();
    }

    #[test]
    fn exit_does_not_reach_a_destructor_that_crashes() {
        if std::env::var_os(CHILD).is_some() {
            // SAFETY: as in `skip_library_teardown`.
            assert_eq!(unsafe { libc::atexit(destructor_that_crashes) }, 0);
            super::skip_library_teardown();
            std::process::exit(0);
        }
        let child = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "skip_library_teardown::tests::exit_does_not_reach_a_destructor_that_crashes",
            ])
            .env(CHILD, "1")
            .status()
            .unwrap();
        assert!(child.success(), "{child}");
    }
}
