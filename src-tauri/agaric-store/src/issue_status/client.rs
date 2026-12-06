//! The HTTP client every integration request goes through.

use std::sync::OnceLock;
use std::time::Duration;

use reqwest::header::{AUTHORIZATION, CONTENT_TYPE, HeaderValue};
use serde_json::Value;

use super::{FetchError, GraphqlRequest};

/// HTTPS only, and no redirect is followed: a token must not travel to where
/// a redirect points. Not `link_metadata`'s SSRF resolver: these hosts come
/// from the user's settings, not from note content, and a self-hosted GitLab
/// often sits on a LAN or VPN.
fn shared_client() -> Result<reqwest::Client, reqwest::Error> {
    static CELL: OnceLock<reqwest::Client> = OnceLock::new();
    if let Some(existing) = CELL.get() {
        return Ok(existing.clone());
    }
    let builder = reqwest::Client::builder()
        // The tests' server speaks plain HTTP on loopback.
        .https_only(!cfg!(test))
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(10))
        .user_agent("Agaric/1.0");
    #[cfg(target_os = "android")]
    let builder = crate::link_metadata::with_bundled_roots(builder);
    let built = builder.build()?;
    Ok(CELL.get_or_init(|| built).clone())
}

/// POST `request` and return the JSON body of a 2xx answer.
///
/// # Errors
/// See [`FetchError`].
pub async fn post_graphql(request: GraphqlRequest) -> Result<Value, FetchError> {
    // reqwest's error names the URL and never a header, so no token.
    let unreachable = |error: reqwest::Error| {
        tracing::debug!(%error, "issue status: no answer");
        FetchError::Unreachable
    };
    let mut post = shared_client()
        .map_err(unreachable)?
        .post(&request.url)
        .header(CONTENT_TYPE, "application/json")
        .body(request.body.to_string());
    if let Some(token) = &request.token {
        let mut bearer = HeaderValue::from_str(&format!("Bearer {token}"))
            .map_err(|_| FetchError::Unauthorized)?;
        bearer.set_sensitive(true);
        post = post.header(AUTHORIZATION, bearer);
    }
    let response = post.send().await.map_err(unreachable)?;
    let status = response.status();
    if status == reqwest::StatusCode::UNAUTHORIZED {
        return Err(FetchError::Unauthorized);
    }
    if !status.is_success() {
        return Err(FetchError::Http(status.as_u16()));
    }
    let body = response.bytes().await.map_err(unreachable)?;
    serde_json::from_slice(&body).map_err(|_| FetchError::NotGraphql)
}
