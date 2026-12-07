//! `list_integrations`, `set_integration`, `remove_integration` and
//! `fetch_issue_statuses`, with the network replaced by a closure. What is
//! parsed, cached and refetched is tested where it lives, in
//! `agaric_store::issue_status`.

use std::sync::atomic::{AtomicUsize, Ordering};

use serde_json::{Value, json};

use super::prelude::*;
use agaric_lib::commands::integrations::MAX_ISSUE_STATUS_URLS;
use agaric_store::issue_status::{
    FetchError, GraphqlRequest, IntegrationProvider, IssueState, IssueStatus,
};

const ISSUE: &str = "https://github.com/rust-lang/rust/issues/123";

/// Answers the probe and the status lookup of [`ISSUE`], counting requests.
fn github(
    requests: &AtomicUsize,
) -> impl Fn(GraphqlRequest) -> std::future::Ready<Result<Value, FetchError>> {
    |request| {
        requests.fetch_add(1, Ordering::SeqCst);
        let probe = request.body["query"] == "{ viewer { login } }";
        std::future::ready(Ok(if probe {
            json!({ "data": { "viewer": { "login": "octocat" } } })
        } else {
            json!({ "data": { "l0": { "issueOrPullRequest": {
                "__typename": "Issue", "state": "OPEN", "stateReason": null, "title": "An issue",
            } } } })
        }))
    }
}

#[tokio::test]
async fn fetch_issue_statuses_rejects_more_than_a_hundred_urls() {
    let (pool, dir) = test_pool().await;
    let unreachable = |_: GraphqlRequest| -> std::future::Ready<Result<Value, FetchError>> {
        panic!("no host is configured")
    };
    let urls = |count: usize| -> Vec<String> {
        (0..count)
            .map(|n| format!("https://github.com/o/r/issues/{}", n + 1))
            .collect()
    };

    let at_the_cap = fetch_issue_statuses_inner(
        &pool,
        &pool,
        dir.path(),
        &urls(MAX_ISSUE_STATUS_URLS),
        unreachable,
    )
    .await;
    assert_eq!(
        at_the_cap.expect("a hundred URLs are accepted"),
        [],
        "nothing is configured, so nothing is known"
    );

    let over = fetch_issue_statuses_inner(
        &pool,
        &pool,
        dir.path(),
        &urls(MAX_ISSUE_STATUS_URLS + 1),
        unreachable,
    )
    .await;
    match over {
        Err(AppError::Validation {
            code: None,
            message,
        }) => {
            assert_eq!(message, "at most 100 URLs per call, got 101");
        }
        other => panic!("101 URLs must be refused, not clamped: {other:?}"),
    }
}

#[tokio::test]
async fn a_saved_integration_answers_statuses_until_it_is_removed() {
    let (pool, dir) = test_pool().await;
    let requests = AtomicUsize::new(0);
    let urls = vec![ISSUE.to_owned()];

    let saved = set_integration_inner(
        dir.path(),
        "github.com",
        IntegrationProvider::Github,
        Some("ghp_secret_token_value"),
        github(&requests),
    )
    .await
    .expect("the probe accepts the token");
    assert_eq!(saved.account.as_deref(), Some("octocat"));
    let listed = list_integrations_inner(dir.path()).expect("list");
    assert_eq!(listed, [saved]);
    assert!(
        !serde_json::to_string(&listed)
            .unwrap()
            .contains("ghp_secret_token_value"),
        "the token never goes back to the frontend"
    );

    let found = fetch_issue_statuses_inner(&pool, &pool, dir.path(), &urls, github(&requests))
        .await
        .expect("statuses");
    assert_eq!(
        found,
        [IssueStatus {
            url: ISSUE.into(),
            state: IssueState::IssueOpen,
            title: Some("An issue".into()),
        }]
    );
    assert_eq!(
        requests.load(Ordering::SeqCst),
        2,
        "the probe and one lookup"
    );

    remove_integration_inner(dir.path(), "github.com")
        .await
        .expect("remove");
    assert_eq!(list_integrations_inner(dir.path()).expect("list"), []);
    let after = fetch_issue_statuses_inner(&pool, &pool, dir.path(), &urls, github(&requests))
        .await
        .expect("statuses");
    assert_eq!(
        after,
        [],
        "a cached status is not shown for a host that is no longer configured"
    );
    assert_eq!(
        requests.load(Ordering::SeqCst),
        2,
        "and the host is not asked"
    );
}
