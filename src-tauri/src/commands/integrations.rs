//! Settings › Integrations, and the issue statuses its hosts answer.

use std::future::Future;
use std::path::Path;

use serde_json::Value;
use sqlx::SqlitePool;
use tauri::State;

use super::sanitize_internal_error;
use crate::db::{ReadPool, WritePool};
use agaric_core::error::AppError;
use agaric_store::issue_status::{
    self, FetchError, GraphqlRequest, Integration, IntegrationProvider, IssueStatus, integrations,
};

/// One page of blocks never holds more links than a provider answers in a
/// few requests; a caller with more sends several calls.
pub const MAX_ISSUE_STATUS_URLS: usize = 100;

#[tracing::instrument(skip_all, err(level = "info"))]
pub fn list_integrations_inner(app_data_dir: &Path) -> Result<Vec<Integration>, AppError> {
    integrations::list(app_data_dir)
}

/// `fetch` is the network: [`issue_status::post_graphql`] outside tests.
///
/// A link the last token could not see is cached as having no status; the
/// save forgets those answers, so the new token is asked about them.
#[tracing::instrument(skip_all, err(level = "info"))]
pub async fn set_integration_inner<F, Fut>(
    write_pool: &SqlitePool,
    app_data_dir: &Path,
    host: &str,
    provider: IntegrationProvider,
    token: Option<&str>,
    fetch: F,
) -> Result<Integration, AppError>
where
    F: Fn(GraphqlRequest) -> Fut,
    Fut: Future<Output = Result<Value, FetchError>>,
{
    let saved = integrations::set(app_data_dir, host, provider, token, fetch).await?;
    issue_status::forget_misses(write_pool).await?;
    Ok(saved)
}

#[tracing::instrument(skip_all, err(level = "info"))]
pub async fn remove_integration_inner(app_data_dir: &Path, host: &str) -> Result<(), AppError> {
    integrations::remove(app_data_dir, host).await
}

/// `fetch` is the network: [`issue_status::post_graphql`] outside tests.
#[tracing::instrument(skip_all, err(level = "info"))]
pub async fn fetch_issue_statuses_inner<F, Fut>(
    read_pool: &SqlitePool,
    write_pool: &SqlitePool,
    app_data_dir: &Path,
    urls: &[String],
    fetch: F,
) -> Result<Vec<IssueStatus>, AppError>
where
    F: Fn(GraphqlRequest) -> Fut,
    Fut: Future<Output = Result<Value, FetchError>>,
{
    if urls.len() > MAX_ISSUE_STATUS_URLS {
        return Err(AppError::validation(format!(
            "at most {MAX_ISSUE_STATUS_URLS} URLs per call, got {}",
            urls.len()
        )));
    }
    let configured = integrations::load(app_data_dir)?;
    issue_status::statuses(
        read_pool,
        write_pool,
        &configured,
        urls,
        crate::db::now_ms(),
        fetch,
    )
    .await
}

/// Tauri command: the GitHub and GitLab hosts configured in Settings ›
/// Integrations, without their tokens.
#[tauri::command]
#[specta::specta]
pub async fn list_integrations<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
) -> Result<Vec<Integration>, AppError> {
    let app_data_dir = crate::app_paths::resolve_app_data_dir(&app).map_err(AppError::Io)?;
    list_integrations_inner(&app_data_dir).map_err(sanitize_internal_error)
}

/// Tauri command: add or replace a host's integration after probing the
/// provider with the token.
#[tauri::command]
#[specta::specta]
pub async fn set_integration<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    write_pool: State<'_, WritePool>,
    host: String,
    provider: IntegrationProvider,
    token: Option<String>,
) -> Result<Integration, AppError> {
    let app_data_dir = crate::app_paths::resolve_app_data_dir(&app).map_err(AppError::Io)?;
    set_integration_inner(
        &write_pool.0,
        &app_data_dir,
        &host,
        provider,
        token.as_deref(),
        issue_status::post_graphql,
    )
    .await
    .map_err(sanitize_internal_error)
}

/// Tauri command: forget a host's integration and its token.
#[tauri::command]
#[specta::specta]
pub async fn remove_integration<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    host: String,
) -> Result<(), AppError> {
    let app_data_dir = crate::app_paths::resolve_app_data_dir(&app).map_err(AppError::Io)?;
    remove_integration_inner(&app_data_dir, &host)
        .await
        .map_err(sanitize_internal_error)
}

/// Tauri command: the state of each issue, pull-request or merge-request
/// URL on a configured host, batched per host.
#[tauri::command]
#[specta::specta]
pub async fn fetch_issue_statuses<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    read_pool: State<'_, ReadPool>,
    write_pool: State<'_, WritePool>,
    urls: Vec<String>,
) -> Result<Vec<IssueStatus>, AppError> {
    let app_data_dir = crate::app_paths::resolve_app_data_dir(&app).map_err(AppError::Io)?;
    fetch_issue_statuses_inner(
        &read_pool.0,
        &write_pool.0,
        &app_data_dir,
        &urls,
        issue_status::post_graphql,
    )
    .await
    .map_err(sanitize_internal_error)
}
