//! The hosts the user configured for issue status, and their tokens.

use std::future::Future;
use std::io::Write as _;
use std::path::Path;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::github::positive_number;
use super::{FetchError, GraphqlRequest, Integration, IntegrationProvider, github, gitlab};
use agaric_core::error::AppError;

/// In the app data dir, beside the sync key and like it never synced: a token
/// in the op log would outlive its revocation.
pub const FILE_NAME: &str = "integrations.json";

/// One read-modify-write of the file at a time.
static WRITES: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// A configured host as stored. No `Debug`: it carries the token.
#[derive(Clone, Serialize, Deserialize)]
pub struct StoredIntegration {
    pub host: String,
    pub provider: IntegrationProvider,
    pub token: Option<String>,
    pub account: Option<String>,
}

impl StoredIntegration {
    fn shown(&self) -> Integration {
        Integration {
            host: self.host.clone(),
            provider: self.provider,
            has_token: self.token.is_some(),
            account: self.account.clone(),
        }
    }
}

/// # Errors
/// The file exists and cannot be read or parsed. It is not read as empty: the
/// next save would drop its tokens.
pub fn load(dir: &Path) -> Result<Vec<StoredIntegration>, AppError> {
    match std::fs::read(dir.join(FILE_NAME)) {
        Ok(bytes) => Ok(serde_json::from_slice(&bytes)?),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(e) => Err(e.into()),
    }
}

/// All or nothing, and readable by its owner only: the file holds tokens.
fn save(dir: &Path, integrations: &[StoredIntegration]) -> Result<(), AppError> {
    let temp = dir.join(format!(".{FILE_NAME}.tmp"));
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt as _;
        options.mode(0o600);
    }
    let mut file = options.open(&temp)?;
    file.write_all(&serde_json::to_vec_pretty(integrations)?)?;
    file.sync_all()?;
    std::fs::rename(&temp, dir.join(FILE_NAME))?;
    Ok(())
}

/// GitHub first, then the GitLab hosts by name.
///
/// # Errors
/// As [`load`].
pub fn list(dir: &Path) -> Result<Vec<Integration>, AppError> {
    let mut stored = load(dir)?;
    stored.sort_by(in_listed_order);
    Ok(stored.iter().map(StoredIntegration::shown).collect())
}

fn in_listed_order(a: &StoredIntegration, b: &StoredIntegration) -> std::cmp::Ordering {
    let key = |i: &StoredIntegration| (i.provider != IntegrationProvider::Github, i.host.clone());
    key(a).cmp(&key(b))
}

/// Lowercase `host[:port]`, as a link's host compares against it.
fn is_host(host: &str) -> bool {
    let (name, port) = match host.split_once(':') {
        Some((name, port)) => (name, Some(port)),
        None => (host, None),
    };
    let is_label = |label: &str| {
        !label.is_empty()
            && !label.starts_with('-')
            && !label.ends_with('-')
            && label
                .chars()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
    };
    name.split('.').all(is_label) && port.is_none_or(|port| positive_number::<u16>(port).is_some())
}

/// The token to save, trimmed.
fn checked<'a>(
    host: &str,
    provider: IntegrationProvider,
    token: Option<&'a str>,
) -> Result<Option<&'a str>, AppError> {
    if !is_host(host) {
        return Err(AppError::validation(format!(
            "\"{host}\" is not a host name; enter it as gitlab.example.org"
        )));
    }
    let github = provider == IntegrationProvider::Github;
    let token = token.map(str::trim);
    let to_fix = match token {
        _ if github && host != github::HOST => "GitHub works with github.com only",
        None if github => "GitHub needs a token to show issue status",
        Some("") => "the token is empty",
        Some(token) if token.chars().any(|c| c.is_whitespace() || c.is_control()) => {
            "the token must not contain spaces or line breaks"
        }
        _ => return Ok(token),
    };
    Err(AppError::validation(to_fix.to_owned()))
}

/// Ask the provider who the token belongs to; without a token, that it
/// answers GraphQL at all. Every refusal is a `Validation` the Settings tab
/// shows as written.
async fn probe<F, Fut>(
    host: &str,
    provider: IntegrationProvider,
    token: Option<&str>,
    fetch: F,
) -> Result<Option<String>, AppError>
where
    F: Fn(GraphqlRequest) -> Fut,
    Fut: Future<Output = Result<Value, FetchError>>,
{
    let (url, query, account, name) = match provider {
        IntegrationProvider::Github => (
            github::ENDPOINT.to_owned(),
            "{ viewer { login } }",
            "/data/viewer/login",
            "GitHub",
        ),
        IntegrationProvider::Gitlab => (
            gitlab::endpoint(host),
            "{ currentUser { username } }",
            "/data/currentUser/username",
            "GitLab",
        ),
    };
    let rejected = || {
        let who = if provider == IntegrationProvider::Github {
            name
        } else {
            host
        };
        AppError::validation(format!("{who} rejected this token"))
    };
    let no_server = || {
        AppError::validation(format!(
            "{host} did not answer like a {name} server; check the address"
        ))
    };
    let request = GraphqlRequest {
        url,
        token: token.map(str::to_owned),
        body: json!({ "query": query }),
    };
    let answer = fetch(request).await.map_err(|error| match error {
        FetchError::Unauthorized => rejected(),
        FetchError::Unreachable => AppError::validation(format!(
            "{host} could not be reached; check the address and your connection"
        )),
        FetchError::Http(status) => AppError::validation(format!(
            "{host} answered HTTP {status}; check the address or try again later"
        )),
        FetchError::NotGraphql => no_server(),
    })?;
    if !answer["data"].is_object() {
        return Err(no_server());
    }
    let account = answer.pointer(account).and_then(Value::as_str);
    // GitLab answers a token it does not know as nobody.
    if token.is_some() && account.is_none() {
        return Err(rejected());
    }
    Ok(account.map(str::to_owned))
}

/// Check `host` and `token` with the provider, then save them, replacing what
/// was saved for `host`.
///
/// # Errors
/// `Validation` for input to fix, a token the host rejects or a host that
/// does not answer; nothing is saved.
pub async fn set<F, Fut>(
    dir: &Path,
    host: &str,
    provider: IntegrationProvider,
    token: Option<&str>,
    fetch: F,
) -> Result<Integration, AppError>
where
    F: Fn(GraphqlRequest) -> Fut,
    Fut: Future<Output = Result<Value, FetchError>>,
{
    let token = checked(host, provider, token)?;
    let account = probe(host, provider, token, fetch).await?;
    let saved = StoredIntegration {
        host: host.to_owned(),
        provider,
        token: token.map(str::to_owned),
        account,
    };
    let _writing = WRITES.lock().await;
    let mut stored = load(dir)?;
    stored.retain(|integration| integration.host != host);
    stored.push(saved.clone());
    stored.sort_by(in_listed_order);
    save(dir, &stored)?;
    Ok(saved.shown())
}

/// Forget `host` and its token. Cached statuses stay: they are not shown for
/// a host that is not configured.
///
/// # Errors
/// The file cannot be read or written.
pub async fn remove(dir: &Path, host: &str) -> Result<(), AppError> {
    let _writing = WRITES.lock().await;
    let mut stored = load(dir)?;
    let before = stored.len();
    stored.retain(|integration| integration.host != host);
    if stored.len() != before {
        save(dir, &stored)?;
    }
    Ok(())
}
