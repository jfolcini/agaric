//! Issue and pull-request status of external links.
//!
//! A link to a GitHub issue or pull request, or to a GitLab issue or merge
//! request, is looked up through the provider's GraphQL API, in one request
//! per host for as many links as the provider answers at once. Only hosts
//! listed in [`integrations`] are ever contacted. The answers are cached in
//! `link_metadata`'s issue columns, device-local like the rest of that table.
//!
//! Module layout:
//! - `github`, `gitlab`: pure. Each recognises its URLs, builds its query
//!   and reads its answer.
//! - `cache`: the issue columns of `link_metadata`.
//! - `client`: the HTTP client every request goes through.
//! - `integrations`: the hosts the user configured, and their tokens.
//!
//! The network call is a parameter of [`statuses`] and [`integrations::set`]
//! ([`post_graphql`] in production), so what is cached, refetched and written
//! is tested without a network.

use std::collections::HashSet;
use std::future::Future;

use futures_util::future::{join, join_all};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use specta::Type;
use sqlx::SqlitePool;

use agaric_core::error::AppError;

mod cache;
mod client;
mod github;
mod gitlab;
pub mod integrations;

#[cfg(test)]
mod tests;

pub use cache::forget_misses;
pub use client::post_graphql;
pub use integrations::StoredIntegration;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type, sqlx::Type)]
#[serde(rename_all = "snake_case")]
#[sqlx(rename_all = "snake_case")]
pub enum IssueState {
    IssueOpen,
    IssueInProgress,
    IssueCompleted,
    IssueNotPlanned,
    IssueDuplicate,
    IssueClosed,
    PrDraft,
    PrOpen,
    PrMerged,
    PrClosed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
pub struct IssueStatus {
    /// Exactly the URL the caller sent.
    pub url: String,
    pub state: IssueState,
    pub title: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum IntegrationProvider {
    Github,
    Gitlab,
}

/// A configured host as the frontend sees it: never its token.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
pub struct Integration {
    pub host: String,
    pub provider: IntegrationProvider,
    pub has_token: bool,
    /// The login the token belongs to, read when it was saved.
    pub account: Option<String>,
}

/// One GraphQL POST. No `Debug`: it carries the token.
pub struct GraphqlRequest {
    pub url: String,
    pub token: Option<String>,
    /// `{ "query": …, "variables": … }`
    pub body: Value,
}

/// Why a GraphQL POST produced no answer to read.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FetchError {
    /// HTTP 401: the host does not accept the token.
    Unauthorized,
    /// Any other status but 2xx. GitHub answers an exhausted rate limit with
    /// 403, so this says nothing about the token or the link.
    Http(u16),
    Unreachable,
    /// A 2xx whose body is not JSON.
    NotGraphql,
}

/// What a provider said about one link.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Found {
    state: IssueState,
    title: Option<String>,
}

/// A cached status is served without a request for this long, a "nothing
/// there" answer included.
const FRESH_FOR_MS: i64 = 30 * 60 * 1000;

type Group<'a, R> = (&'a StoredIntegration, Vec<(&'a str, R)>);

enum Link {
    Github(github::GithubRef),
    Gitlab(gitlab::GitlabRef),
}

/// `url` as a link to ask one of `integrations` about. `None` for a host that
/// is not configured, and for github.com without a token: GitHub has no
/// anonymous GraphQL.
fn recognise<'a>(
    url: &str,
    integrations: &'a [StoredIntegration],
) -> Option<(&'a StoredIntegration, Link)> {
    let parsed = url::Url::parse(url).ok()?;
    matches!(parsed.scheme(), "http" | "https").then_some(())?;
    let host = match (parsed.host_str()?, parsed.port()) {
        (name, Some(port)) => format!("{name}:{port}"),
        (name, None) => name.to_owned(),
    };
    let integration = integrations.iter().find(|i| i.host == host)?;
    let link = match integration.provider {
        IntegrationProvider::Github => {
            integration.token.as_ref()?;
            Link::Github(github::parse(&parsed)?)
        }
        IntegrationProvider::Gitlab => Link::Gitlab(gitlab::parse(&parsed)?),
    };
    Some((integration, link))
}

fn add<'a, R>(groups: &mut Vec<Group<'a, R>>, to: &'a StoredIntegration, url: &'a str, link: R) {
    match groups.iter_mut().find(|(i, _)| std::ptr::eq(*i, to)) {
        Some((_, links)) => links.push((url, link)),
        None => groups.push((to, vec![(url, link)])),
    }
}

/// The answer's outcomes paired with their URLs, or `None` for a request that
/// failed: its links keep what is cached, and nothing is written for them.
fn answered<'a, R>(
    host: &str,
    links: &[(&'a str, R)],
    answer: Result<Value, FetchError>,
    outcomes: impl FnOnce(&Value) -> Option<Vec<Option<Found>>>,
) -> Option<Vec<(&'a str, Option<Found>)>> {
    let found = match answer {
        Ok(response) => outcomes(&response),
        Err(error) => {
            tracing::debug!(host, ?error, "issue status: request failed");
            return None;
        }
    };
    if found.is_none() {
        tracing::warn!(host, "issue status: the answer holds no data");
    }
    Some(links.iter().map(|(url, _)| *url).zip(found?).collect())
}

async fn ask_github<'a, F, Fut>(
    integration: &StoredIntegration,
    links: &[(&'a str, github::GithubRef)],
    fetch: &F,
) -> Option<Vec<(&'a str, Option<Found>)>>
where
    F: Fn(GraphqlRequest) -> Fut,
    Fut: Future<Output = Result<Value, FetchError>>,
{
    let refs: Vec<_> = links.iter().map(|(_, link)| link.clone()).collect();
    let post = |with_projects| {
        fetch(GraphqlRequest {
            url: github::ENDPOINT.to_owned(),
            token: integration.token.clone(),
            body: github::query(&refs, with_projects),
        })
    };
    let mut answer = post(true).await;
    if answer.as_ref().is_ok_and(github::projects_refused) {
        answer = post(false).await;
    }
    answered(&integration.host, links, answer, |response| {
        github::outcomes(response, refs.len())
    })
}

async fn ask_gitlab<'a, F, Fut>(
    integration: &StoredIntegration,
    links: &[(&'a str, gitlab::GitlabRef)],
    fetch: &F,
) -> Option<Vec<(&'a str, Option<Found>)>>
where
    F: Fn(GraphqlRequest) -> Fut,
    Fut: Future<Output = Result<Value, FetchError>>,
{
    let refs: Vec<_> = links.iter().map(|(_, link)| link.clone()).collect();
    let answer = fetch(GraphqlRequest {
        url: gitlab::endpoint(&integration.host),
        token: integration.token.clone(),
        body: gitlab::query(&refs),
    })
    .await;
    answered(&integration.host, links, answer, |response| {
        gitlab::outcomes(response, &refs)
    })
}

/// The statuses of `urls` on the hosts in `integrations`, in the order given.
/// A URL with no known status is left out.
///
/// A status cached less than `FRESH_FOR_MS` ago is served as it is. The
/// rest are asked for, one request per host for as many links as the provider
/// answers at once, and the answers cached.
///
/// # Errors
/// A cache read or write failed. A failed request is not an error: its links
/// answer with the status last cached.
pub async fn statuses<F, Fut>(
    read_pool: &SqlitePool,
    write_pool: &SqlitePool,
    integrations: &[StoredIntegration],
    urls: &[String],
    now_ms: i64,
    fetch: F,
) -> Result<Vec<IssueStatus>, AppError>
where
    F: Fn(GraphqlRequest) -> Fut,
    Fut: Future<Output = Result<Value, FetchError>>,
{
    let mut seen = HashSet::new();
    let links: Vec<_> = urls
        .iter()
        .filter(|url| seen.insert(url.as_str()))
        .filter_map(|url| Some((url.as_str(), recognise(url, integrations)?)))
        .collect();
    if links.is_empty() {
        return Ok(Vec::new());
    }
    let recognised: Vec<&str> = links.iter().map(|(url, _)| *url).collect();
    let mut cached = cache::read(read_pool, &recognised).await?;

    let (mut github, mut gitlab) = (Vec::new(), Vec::new());
    for (url, (integration, link)) in links {
        if cached
            .get(url)
            .is_some_and(|known| now_ms - known.fetched_at_ms < FRESH_FOR_MS)
        {
            continue;
        }
        match link {
            Link::Github(link) => add(&mut github, integration, url, link),
            Link::Gitlab(link) => add(&mut gitlab, integration, url, link),
        }
    }
    let fetch = &fetch;
    let (from_github, from_gitlab) = join(
        join_all(github.iter().flat_map(|(integration, links)| {
            let requests = links.chunks(github::LINKS_PER_REQUEST);
            requests.map(move |links| ask_github(integration, links, fetch))
        })),
        join_all(gitlab.iter().flat_map(|(integration, links)| {
            let requests = links.chunks(gitlab::LINKS_PER_REQUEST);
            requests.map(move |links| ask_gitlab(integration, links, fetch))
        })),
    )
    .await;
    let answers: Vec<_> = from_github
        .into_iter()
        .chain(from_gitlab)
        .flatten()
        .flatten()
        .collect();
    if !answers.is_empty() {
        cache::write(write_pool, &answers, now_ms).await?;
    }
    for (url, found) in answers {
        let (state, title) = found.map_or((None, None), |f| (Some(f.state), f.title));
        let fetched_at_ms = now_ms;
        cached.insert(
            url.to_owned(),
            cache::Cached {
                state,
                title,
                fetched_at_ms,
            },
        );
    }
    Ok(recognised
        .into_iter()
        .filter_map(|url| {
            let known = cached.remove(url)?;
            Some(IssueStatus {
                url: url.to_owned(),
                state: known.state?,
                title: known.title,
            })
        })
        .collect())
}
