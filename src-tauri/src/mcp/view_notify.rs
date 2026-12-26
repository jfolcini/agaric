//! The change-notification seam for MCP read-write tools.
//!
//! An MCP RW tool commits a write in SQL + the Loro engine, and
//! `mcp:activity` alone tells no open page to reload. This module supplies the trait-object seam the RW handlers use to emit the two
//! events that DO drive open views, without pulling Tauri's runtime generics
//! into [`super::tools_rw`]:
//!
//! - [`EVENT_BLOCKS_CHANGED`] (`blocks:changed`) — a page-keyed content-change
//!   signal whose `changed_page_ids` payload is byte-identical to
//!   [`SyncEvent::Complete`](agaric_sync::sync_events::SyncEvent::Complete)'s field, so the frontend reuses the same
//!   `forEachPageStore` targeted-reload path with no new vocabulary.
//! - [`EVENT_PROPERTY_CHANGED`] (`block:properties-changed`) — the SAME event
//!   local `set_property` already emits (`property_changed_events`,
//!   `commands/properties.rs`), with the SAME `{ block_id, changed_keys }`
//!   payload, so the property-change dispatcher needs no changes.
//!
//! The abstraction mirrors [`super::activity::ActivityEmitter`]: production
//! wraps a [`tauri::AppHandle`] in [`TauriViewChangeEmitter`]; the headless /
//! stub path uses [`NoopViewChangeEmitter`]; tests use
//! `RecordingViewChangeEmitter` (`#[cfg(test)]`, so not linkable). Emission is infallible from the caller's
//! perspective — a transient bus failure is logged via `tracing::warn!` but
//! never propagated, so a missing frontend never blocks tool dispatch.

use std::sync::Arc;

use agaric_sync::sync_events::{
    BlocksChangedEvent, EVENT_BLOCKS_CHANGED, EVENT_PROPERTY_CHANGED, PropertyChangedEvent,
};

use crate::repair::name_collisions::{EVENT_PAGES_RENAMED, PageRenamed};

/// Trait-object seam between the MCP RW tool handlers and the Tauri event bus.
///
/// Implementations MUST be infallible from the caller's perspective (log,
/// never propagate). Both methods take owned `Vec`/`String`s because the
/// caller has just resolved them and has no further use for the values.
pub trait ViewChangeEmitter: Send + Sync {
    /// Emit [`EVENT_BLOCKS_CHANGED`] with the resolved owning-page id set, for
    /// a write that appended local ops, so the pages' undo re-anchors.
    fn emit_blocks_changed(&self, changed_page_ids: Vec<String>);

    /// Emit [`EVENT_BLOCKS_CHANGED`] for a sync session's own changes, a
    /// peer's replicated ops: this device appended none, so the pages keep
    /// their undo and redo. Defaults to the form that re-anchors.
    fn emit_blocks_changed_by_peer(&self, changed_page_ids: Vec<String>) {
        self.emit_blocks_changed(changed_page_ids);
    }

    /// Emit [`EVENT_PROPERTY_CHANGED`] with the same `{ block_id, changed_keys }`
    /// payload local property writes emit.
    fn emit_property_changed(&self, block_id: String, changed_keys: Vec<String>);

    /// Emit [`EVENT_PAGES_RENAMED`] for the pages this device's collision pass
    /// renamed after a sync. Only the post-sync sink calls it, never an
    /// MCP tool, so it defaults to a no-op.
    fn emit_pages_renamed(&self, _renamed: Vec<PageRenamed>) {}
}

/// Blanket impl so `Arc<T>` / `Arc<dyn ViewChangeEmitter>` both satisfy the
/// trait — keeps `ReadWriteTools`'s call sites ergonomic.
impl<T: ViewChangeEmitter + ?Sized> ViewChangeEmitter for Arc<T> {
    fn emit_blocks_changed(&self, changed_page_ids: Vec<String>) {
        (**self).emit_blocks_changed(changed_page_ids);
    }
    fn emit_blocks_changed_by_peer(&self, changed_page_ids: Vec<String>) {
        (**self).emit_blocks_changed_by_peer(changed_page_ids);
    }
    fn emit_property_changed(&self, block_id: String, changed_keys: Vec<String>) {
        (**self).emit_property_changed(block_id, changed_keys);
    }
    fn emit_pages_renamed(&self, renamed: Vec<PageRenamed>) {
        (**self).emit_pages_renamed(renamed);
    }
}

/// Drop-in emitter that discards every event. Used by the headless
/// `agaric-mcp` stub binary and any test / diagnostic path that constructs a
/// `ReadWriteTools` without a Tauri runtime.
#[derive(Debug, Default, Clone, Copy)]
pub struct NoopViewChangeEmitter;

impl ViewChangeEmitter for NoopViewChangeEmitter {
    fn emit_blocks_changed(&self, _changed_page_ids: Vec<String>) {}
    fn emit_property_changed(&self, _block_id: String, _changed_keys: Vec<String>) {}
}

/// Production emitter — forwards each event to the Tauri event bus. Emission
/// failures are logged at `warn` level but never propagate.
pub struct TauriViewChangeEmitter<R: tauri::Runtime> {
    handle: tauri::AppHandle<R>,
}

impl<R: tauri::Runtime> TauriViewChangeEmitter<R> {
    /// Wrap a cloned `AppHandle` to emit `blocks:changed` /
    /// `block:properties-changed` events.
    pub fn new(handle: tauri::AppHandle<R>) -> Self {
        Self { handle }
    }
}

impl<R: tauri::Runtime> std::fmt::Debug for TauriViewChangeEmitter<R> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("TauriViewChangeEmitter").finish()
    }
}

impl<R: tauri::Runtime> ViewChangeEmitter for TauriViewChangeEmitter<R> {
    fn emit_blocks_changed(&self, changed_page_ids: Vec<String>) {
        crate::main_thread::emit(
            &self.handle,
            EVENT_BLOCKS_CHANGED,
            BlocksChangedEvent {
                changed_page_ids,
                local_ops_appended: true,
                domains: None,
                local_command: false,
                defaults_given: Vec::new(),
            },
        );
    }

    fn emit_blocks_changed_by_peer(&self, changed_page_ids: Vec<String>) {
        crate::main_thread::emit(
            &self.handle,
            EVENT_BLOCKS_CHANGED,
            BlocksChangedEvent {
                changed_page_ids,
                local_ops_appended: false,
                domains: None,
                local_command: false,
                defaults_given: Vec::new(),
            },
        );
    }

    fn emit_property_changed(&self, block_id: String, changed_keys: Vec<String>) {
        crate::main_thread::emit(
            &self.handle,
            EVENT_PROPERTY_CHANGED,
            PropertyChangedEvent {
                block_id,
                changed_keys,
            },
        );
    }

    fn emit_pages_renamed(&self, renamed: Vec<PageRenamed>) {
        crate::main_thread::emit(&self.handle, EVENT_PAGES_RENAMED, renamed);
    }
}

/// Test-only recording emitter. Captures every emitted event so the RW tool
/// tests can assert payload parity with the local-write path.
#[cfg(test)]
#[derive(Debug, Default)]
pub struct RecordingViewChangeEmitter {
    /// Every `blocks:changed` emission, in order.
    pub blocks_changed: std::sync::Mutex<Vec<BlocksChangedEvent>>,
    /// Every `block:properties-changed` emission, in order — `(block_id, changed_keys)`.
    pub property_changed: std::sync::Mutex<Vec<(String, Vec<String>)>>,
    /// Every `pages:renamed` emission, in order.
    pub pages_renamed: std::sync::Mutex<Vec<Vec<PageRenamed>>>,
}

#[cfg(test)]
impl RecordingViewChangeEmitter {
    pub fn new() -> Self {
        Self::default()
    }

    /// The page ids of every `blocks:changed` emitted so far.
    pub fn blocks_changed(&self) -> Vec<Vec<String>> {
        self.blocks_changed_events()
            .into_iter()
            .map(|event| event.changed_page_ids)
            .collect()
    }

    /// Each `blocks:changed`'s `local_ops_appended`, in order.
    pub fn local_ops_appended(&self) -> Vec<bool> {
        self.blocks_changed_events()
            .iter()
            .map(|event| event.local_ops_appended)
            .collect()
    }

    fn blocks_changed_events(&self) -> Vec<BlocksChangedEvent> {
        self.blocks_changed
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }

    /// Snapshot of every `block:properties-changed` payload emitted so far.
    pub fn property_changed(&self) -> Vec<(String, Vec<String>)> {
        self.property_changed
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }

    /// Snapshot of every `pages:renamed` payload emitted so far.
    pub fn pages_renamed(&self) -> Vec<Vec<PageRenamed>> {
        self.pages_renamed
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }
}

#[cfg(test)]
impl ViewChangeEmitter for RecordingViewChangeEmitter {
    fn emit_blocks_changed(&self, changed_page_ids: Vec<String>) {
        self.blocks_changed
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .push(BlocksChangedEvent {
                changed_page_ids,
                local_ops_appended: true,
                domains: None,
                local_command: false,
                defaults_given: Vec::new(),
            });
    }
    fn emit_blocks_changed_by_peer(&self, changed_page_ids: Vec<String>) {
        self.blocks_changed
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .push(BlocksChangedEvent {
                changed_page_ids,
                local_ops_appended: false,
                domains: None,
                local_command: false,
                defaults_given: Vec::new(),
            });
    }
    fn emit_property_changed(&self, block_id: String, changed_keys: Vec<String>) {
        self.property_changed
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .push((block_id, changed_keys));
    }
    fn emit_pages_renamed(&self, renamed: Vec<PageRenamed>) {
        self.pages_renamed
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .push(renamed);
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use agaric_sync::sync_events::EVENT_BLOCKS_CHANGED;
    use tauri::Listener;

    use super::{PageRenamed, TauriViewChangeEmitter, ViewChangeEmitter};

    /// An MCP write emits from a tokio worker. Off the main thread, Tauri's
    /// `emit` holds its webview lock while waiting for the main thread to run
    /// the event's JS, and deadlocks against any IPC request the main thread
    /// is resolving.
    #[test]
    fn blocks_changed_from_a_worker_thread_is_emitted_on_the_main_thread() {
        let (app, main_thread) = crate::main_thread::test_support::running_mock_app();
        let (tx, rx) = std::sync::mpsc::channel();
        app.listen(EVENT_BLOCKS_CHANGED, move |_| {
            let _ = tx.send(std::thread::current().id());
        });
        let emitter = TauriViewChangeEmitter::new(app.clone());

        std::thread::spawn(move || emitter.emit_blocks_changed(vec!["PAGE".into()]))
            .join()
            .expect("emitting thread panicked");

        let emitted_on = rx
            .recv_timeout(Duration::from_secs(10))
            .expect("blocks:changed was never emitted");
        assert_eq!(emitted_on, main_thread);
    }

    /// `useSyncEvents.ts` reads `local_ops_appended` by this name, and
    /// an absent one as `true`, so a rename would drop every page's undo and
    /// redo on each sync.
    #[test]
    fn blocks_changed_says_on_the_wire_whether_local_ops_were_appended() {
        let (app, _main_thread) = crate::main_thread::test_support::running_mock_app();
        let (tx, rx) = std::sync::mpsc::channel();
        app.listen(EVENT_BLOCKS_CHANGED, move |event| {
            let _ = tx.send(event.payload().to_owned());
        });
        let emitter = TauriViewChangeEmitter::new(app.clone());

        emitter.emit_blocks_changed(vec!["MCP".into()]);
        emitter.emit_blocks_changed_by_peer(vec!["PEER".into()]);

        let payloads: Vec<String> = (0..2)
            .map(|_| {
                rx.recv_timeout(Duration::from_secs(10))
                    .expect("blocks:changed was never emitted")
            })
            .collect();
        assert_eq!(
            payloads,
            [
                r#"{"changed_page_ids":["MCP"],"local_ops_appended":true,"domains":null,"local_command":false}"#,
                r#"{"changed_page_ids":["PEER"],"local_ops_appended":false,"domains":null,"local_command":false}"#,
            ]
        );
    }

    /// The renames notice's wire shape, which `usePageRenameNotices` reads by
    /// the literal event name and the `{ page_id, from, to }` entries.
    #[test]
    fn pages_renamed_is_emitted_under_the_name_and_shape_the_hook_reads() {
        let (app, _main_thread) = crate::main_thread::test_support::running_mock_app();
        let (tx, rx) = std::sync::mpsc::channel();
        app.listen("pages:renamed", move |event| {
            let _ = tx.send(event.payload().to_owned());
        });
        let emitter = TauriViewChangeEmitter::new(app.clone());

        emitter.emit_pages_renamed(vec![PageRenamed {
            page_id: "PAGE".into(),
            from: "Foo".into(),
            to: "Foo (2)".into(),
        }]);

        let payload = rx
            .recv_timeout(Duration::from_secs(10))
            .expect("pages:renamed was never emitted");
        assert_eq!(
            payload,
            r#"[{"page_id":"PAGE","from":"Foo","to":"Foo (2)"}]"#
        );
    }
}
