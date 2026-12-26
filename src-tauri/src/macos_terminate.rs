//! Holds macOS back when it ends the app: the Dock's *Quit*, logging out and
//! shutting down send `terminate:`, which asks the app's delegate with
//! `applicationShouldTerminate:`. `tao`'s delegate has no answer to that, and
//! `AppKit` then ends the app at once.
//!
//! The answer is added to the class of `tao`'s delegate, which stays in place
//! with everything else it answers. A macOS runner sees it work: the
//! `desktop-boot` lane of `scheduled-deep-checks.yml`.

#![allow(unsafe_code)]

use std::sync::OnceLock;

use dispatch2::DispatchQueue;
use objc2::ffi::class_addMethod;
use objc2::runtime::{AnyObject, Imp, Sel};
use objc2::{MainThreadMarker, sel};
use objc2_app_kit::{NSApplication, NSApplicationTerminateReply};

static MAY_TERMINATE: OnceLock<Box<dyn Fn() -> bool + Send + Sync>> = OnceLock::new();

/// Let `may_terminate` answer macOS, on the main thread. After a `false` macOS
/// waits until [`let_go`].
pub fn ask_first(may_terminate: impl Fn() -> bool + Send + Sync + 'static) {
    let delegate =
        MainThreadMarker::new().and_then(|mtm| NSApplication::sharedApplication(mtm).delegate());
    let Some(delegate) = delegate else {
        return tracing::warn!("no app delegate: macOS ends the app without saving");
    };
    let _ = MAY_TERMINATE.set(Box::new(may_terminate));
    let delegate: &AnyObject = (*delegate).as_ref();
    // SAFETY: the class is registered and lives as long as the process. The
    // method is a function of the signature that `Q@:@` declares and that AppKit
    // calls: it returns an `NSUInteger` and takes the receiver, the selector and
    // the sender. `Imp` is the untyped form of any method.
    let added = unsafe {
        class_addMethod(
            std::ptr::from_ref(delegate.class()).cast_mut(),
            sel!(applicationShouldTerminate:),
            std::mem::transmute::<
                extern "C-unwind" fn(
                    *const AnyObject,
                    Sel,
                    *const AnyObject,
                ) -> NSApplicationTerminateReply,
                Imp,
            >(application_should_terminate),
            c"Q@:@".as_ptr(),
        )
    };
    if !added.as_bool() {
        tracing::warn!("tao answers applicationShouldTerminate: itself now; ours is not used");
    }
}

extern "C-unwind" fn application_should_terminate(
    _delegate: *const AnyObject,
    _selector: Sel,
    _sender: *const AnyObject,
) -> NSApplicationTerminateReply {
    if MAY_TERMINATE.get().is_none_or(|may| may()) {
        NSApplicationTerminateReply::TerminateNow
    } else {
        NSApplicationTerminateReply::TerminateLater
    }
}

/// Let macOS end the app after all. On the main queue rather than Tauri's event
/// loop: that one may be ending, and `terminate:` calls back into it.
pub fn let_go() {
    DispatchQueue::main().exec_async(|| {
        if let Some(mtm) = MainThreadMarker::new() {
            NSApplication::sharedApplication(mtm).replyToApplicationShouldTerminate(true);
        }
    });
}
