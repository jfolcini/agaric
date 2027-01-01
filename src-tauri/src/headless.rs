//! The app with no window system: the production invoke handler
//! ([`crate::build_invoke_handler`] over [`agaric_commands!`]) and the
//! production managed state ([`crate::register_managed_state`]) on
//! `tauri::test::MockRuntime`, with a mock webview to deliver IPC through.
//!
//! A call through [`HeadlessApp::invoke`] crosses what a frontend `invoke()`
//! crosses: tauri's argument decoding, `State` extraction, the
//! `#[tauri::command]` wrapper with the events it emits, and the error's
//! serialization. Only the transport differs.
//!
//! [`HeadlessApp::new`] holds the state [`crate::register_managed_state`]
//! registers and no more; [`HeadlessApp::boot`] adds the recovery status, the
//! change feed (`crate::change_feed`), whose `blocks:changed` the bridge
//! forwards, and the Markdown mirror (`crate::mirror`), which writes to a
//! folder only once a spec chooses one. Both also hold the state
//! [`crate::boot`] manages for MCP and the mDNS and bind status, so their
//! commands answer, but no MCP server or sync daemon starts.
//!
//! Compiled under `test-util` only, so nothing here ships.

pub mod bridge;

use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde_json::Value;
use tauri::Manager as _;
use tauri::test::MockRuntime;

/// A headless app's own app-data directory.
/// [`crate::app_paths::resolve_app_data_dir`] answers it before the env and OS
/// lookup, because the env override is process-global and one test process
/// holds many apps.
#[derive(Clone)]
pub struct HeadlessDataDir(pub PathBuf);

pub struct HeadlessApp {
    pub app: tauri::App<MockRuntime>,
    webview: tauri::WebviewWindow<MockRuntime>,
    /// A booted app's change feed and mirror, stopped with the app: each
    /// holds the vault's pools or materializer for as long as it runs.
    tasks: Vec<tauri::async_runtime::JoinHandle<()>>,
}

impl Drop for HeadlessApp {
    fn drop(&mut self) {
        for task in &self.tasks {
            task.abort();
        }
    }
}

impl HeadlessApp {
    /// An app over an already-open vault. The caller owns the vault: its
    /// directory, and draining its materializer.
    #[must_use]
    pub fn new(
        pools: crate::db::DbPools,
        device_id: String,
        materializer: crate::materializer::Materializer,
        app_data_dir: &Path,
    ) -> Self {
        Self::over(
            pools,
            device_id,
            materializer,
            &agaric_sync::foreground::LifecycleHooks::new(),
            app_data_dir,
        )
    }

    /// The vault in `app_data_dir`, opened as [`crate::boot`] opens one: pools
    /// and migrations, the device id, the materializer, recovery and the
    /// space bootstrap. An empty directory becomes a new vault.
    ///
    /// Call it from outside an async runtime: the boot phases block on one.
    ///
    /// # Errors
    ///
    /// Whatever a boot phase returns, as the app's own boot would.
    pub fn boot(app_data_dir: &Path) -> Result<Self, Box<dyn std::error::Error>> {
        std::fs::create_dir_all(app_data_dir)?;
        let db_path = app_data_dir.join(crate::db::VAULT_DB_FILE);
        let (pools, device_id, _endpoint_secret, restore_given_up) =
            crate::init_persistence(&db_path, app_data_dir)?;
        let (lifecycle, materializer) = crate::build_materializer(&pools, app_data_dir);
        // Recovery runs once per process, and one process boots many vaults.
        agaric_sync::recovery::reset_recovery_guard();
        let report = crate::recover_and_bootstrap(&pools, &device_id, &materializer)?;
        let read = pools.read.clone();
        let mut headless = Self::over(
            pools,
            device_id,
            materializer.clone(),
            &lifecycle,
            app_data_dir,
        );
        let mirror = crate::mirror::spawn(
            read.clone(),
            headless
                .app
                .state::<agaric_sync::device::DeviceId>()
                .as_str()
                .to_owned(),
            headless
                .app
                .state::<crate::mirror::MirrorState>()
                .inner()
                .clone(),
            crate::mirror::ingest::Ingest::for_app(
                headless.app.handle().clone(),
                headless.app.state::<crate::db::WritePool>().0.clone(),
                materializer.clone(),
            ),
        );
        crate::commands::pages::emit_left_out_values(headless.app.handle(), &materializer);
        let feed = crate::change_feed::spawn(headless.app.handle(), read, materializer);
        headless.tasks = vec![feed, mirror];
        // The app asks for it as it boots.
        crate::surface_recovery_status(&headless.app, &report, restore_given_up);
        Ok(headless)
    }

    /// Close the vault. A connection it began to open can still close after
    /// this, so copy the database with `db::snapshot_vault`, not as files. Call
    /// it from outside an async runtime.
    pub fn shutdown(self) {
        // What the app runs when the OS suspends it.
        tauri::async_runtime::block_on(agaric_engine::loro::snapshot::compact_when_due(
            &self.app.state::<crate::db::WritePool>().0,
            self.app
                .state::<crate::materializer::Materializer>()
                .inner(),
        ));
        self.discard();
    }

    /// Close a vault that is about to be deleted. Unlike [`Self::shutdown`] it
    /// skips `compact_when_due`, which compacts or waits for the background
    /// queue to drain: the backlog a heavy test leaves would land in the next
    /// test's timeout.
    pub fn discard(self) {
        let materializer = self
            .app
            .state::<crate::materializer::Materializer>()
            .inner()
            .clone();
        let write = self.app.state::<crate::db::WritePool>().0.clone();
        let read = self.app.state::<crate::db::ReadPool>().0.clone();
        materializer.shutdown();
        drop(self);
        tauri::async_runtime::block_on(async {
            write.close().await;
            read.close().await;
        });
    }

    fn over(
        pools: crate::db::DbPools,
        device_id: String,
        materializer: crate::materializer::Materializer,
        lifecycle: &agaric_sync::foreground::LifecycleHooks,
        app_data_dir: &Path,
    ) -> Self {
        let builder = tauri_specta::Builder::<MockRuntime>::new().commands(agaric_commands!());
        let app = tauri::test::mock_builder()
            // Manages the state the file saves read.
            .plugin(crate::commands::file_save::plugin())
            .invoke_handler(crate::build_invoke_handler(&builder))
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .expect("build headless app");
        app.manage(HeadlessDataDir(app_data_dir.to_path_buf()));
        // Before the state: `register_managed_state` hangs the lifecycle
        // listener on the main window, and warns when there is none.
        let webview = tauri::WebviewWindowBuilder::new(&app, "main", tauri::WebviewUrl::default())
            .build()
            .expect("build headless webview");
        // Dropped: the flag is the sync daemon's, and no daemon runs here.
        let _sync_cancel_flag = crate::register_managed_state(
            &app,
            pools,
            device_id,
            materializer,
            Arc::new(agaric_sync::sync_scheduler::SyncScheduler::new()),
            lifecycle,
        );
        // Its daemons don't run here, so the pieces they would share are dropped.
        let _settings = crate::manage_settings_state(&app, app_data_dir);
        Self {
            app,
            webview,
            tasks: Vec::new(),
        }
    }

    /// Send one IPC request and hand its outcome to `respond`, on whichever
    /// thread the command finished on. `Ok` is the command's JSON response,
    /// `Err` the serialized error: `{ kind, message, code? }` for an
    /// `AppError`, a bare string when the request never reached its command.
    /// Raw bytes (`read_attachment`) arrive as a JSON array of numbers.
    pub fn invoke_with(
        &self,
        cmd: &str,
        args: Value,
        respond: impl FnOnce(Result<Value, Value>) + Send + 'static,
    ) {
        let request = tauri::webview::InvokeRequest {
            cmd: cmd.to_owned(),
            callback: tauri::ipc::CallbackFn(0),
            error: tauri::ipc::CallbackFn(1),
            url: "tauri://localhost".parse().expect("the app's own origin"),
            body: tauri::ipc::InvokeBody::Json(args),
            headers: tauri::http::HeaderMap::default(),
            invoke_key: tauri::test::INVOKE_KEY.to_owned(),
        };
        let webview: &tauri::Webview<MockRuntime> = self.webview.as_ref();
        webview.clone().on_message(
            request,
            Box::new(move |_webview, cmd, response, _callback, _error| {
                respond(match response {
                    tauri::ipc::InvokeResponse::Ok(body) => {
                        body.deserialize::<Value>().map_err(|e| {
                            Value::String(format!("command '{cmd}' answered a non-JSON body: {e}"))
                        })
                    }
                    tauri::ipc::InvokeResponse::Err(e) => Err(e.0),
                });
            }),
        );
    }

    /// [`Self::invoke_with`], awaited.
    pub async fn invoke(&self, cmd: &str, args: Value) -> Result<Value, Value> {
        let (tx, rx) = tokio::sync::oneshot::channel();
        self.invoke_with(cmd, args, move |outcome| {
            // The receiver is gone only when the caller stopped waiting.
            let _ = tx.send(outcome);
        });
        rx.await.expect("the invoke responder ran")
    }
}
