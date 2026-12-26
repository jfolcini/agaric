//! Holds macOS back when it ends the app: the Dock's *Quit*, logging out and
//! shutting down send `terminate:`, which asks the app's delegate with
//! `applicationShouldTerminate:`. `tao`'s delegate has no answer to that, and
//! `AppKit` then ends the app at once.
//!
//! The answer is added to the class of `tao`'s delegate, which stays in place
//! with everything else it answers. A macOS runner sees it work: the
//! `desktop-boot` lane of `scheduled-deep-checks.yml`.

#![allow(unsafe_code)]

use std::ffi::CStr;
use std::sync::OnceLock;

use dispatch2::DispatchQueue;
use objc2::ffi::class_addMethod;
use objc2::rc::Retained;
use objc2::runtime::{AnyObject, Imp, Sel};
use objc2::{MainThreadMarker, class, msg_send, sel};
use objc2_app_kit::{NSApplication, NSApplicationTerminateReply};

static MAY_TERMINATE: OnceLock<Box<dyn Fn() -> bool + Send + Sync>> = OnceLock::new();

/// Let `may_terminate` answer macOS, on the main thread. After a `false` macOS
/// waits until [`let_go`], and `may_terminate` is asked again when the user quits
/// again.
pub fn ask_first(may_terminate: impl Fn() -> bool + Send + Sync + 'static) {
    let delegate =
        MainThreadMarker::new().and_then(|mtm| NSApplication::sharedApplication(mtm).delegate());
    let Some(delegate) = delegate else {
        return tracing::warn!("no app delegate: macOS ends the app without saving");
    };
    let _ = MAY_TERMINATE.set(Box::new(may_terminate));
    let delegate: &AnyObject = (*delegate).as_ref();
    // SAFETY: each function has the signature its encoding declares, which is the
    // one AppKit calls the method with, and `Imp` is the untyped form of both.
    let added = unsafe {
        add_method(
            delegate,
            sel!(agaricQuitAgain:withReplyEvent:),
            std::mem::transmute::<QuitAgain, Imp>(quit_again),
            c"v@:@@",
        ) && add_method(
            delegate,
            sel!(applicationShouldTerminate:),
            std::mem::transmute::<ShouldTerminate, Imp>(should_terminate),
            c"Q@:@",
        )
    };
    if !added {
        tracing::warn!("tao answers applicationShouldTerminate: itself now; ours is not used");
    }
}

/// Add a method to the class of `object`; `false` if the class has it already.
///
/// # Safety
/// `method` takes and returns what `encoding` declares.
unsafe fn add_method(object: &AnyObject, name: Sel, method: Imp, encoding: &CStr) -> bool {
    let class = std::ptr::from_ref(object.class()).cast_mut();
    // SAFETY: a registered class lives as long as the process and may get methods.
    unsafe { class_addMethod(class, name, method, encoding.as_ptr()) }.as_bool()
}

type ShouldTerminate =
    extern "C-unwind" fn(&AnyObject, Sel, *const AnyObject) -> NSApplicationTerminateReply;
type QuitAgain = extern "C-unwind" fn(&AnyObject, Sel, *const AnyObject, *const AnyObject);

fn may_terminate() -> bool {
    MAY_TERMINATE.get().is_none_or(|may| may())
}

extern "C-unwind" fn should_terminate(
    delegate: &AnyObject,
    _: Sel,
    _sender: *const AnyObject,
) -> NSApplicationTerminateReply {
    if may_terminate() {
        return NSApplicationTerminateReply::TerminateNow;
    }
    // AppKit drops a second quit while it waits for the answer to the first, so
    // from here on the event that carries it comes to `quit_again`.
    // SAFETY: the delegate outlives the event loop, and its method takes the event
    // and the reply. Both codes are the `UInt32` this method takes.
    unsafe {
        let events: Retained<AnyObject> =
            msg_send![class!(NSAppleEventManager), sharedAppleEventManager];
        let () = msg_send![
            &*events,
            setEventHandler: delegate,
            andSelector: sel!(agaricQuitAgain:withReplyEvent:),
            forEventClass: u32::from_be_bytes(*b"aevt"),
            andEventID: u32::from_be_bytes(*b"quit"),
        ];
    }
    NSApplicationTerminateReply::TerminateLater
}

extern "C-unwind" fn quit_again(
    _delegate: &AnyObject,
    _: Sel,
    _event: *const AnyObject,
    _reply: *const AnyObject,
) {
    // Nobody waits for this answer: asking lets go of the first quit.
    let _ = may_terminate();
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
