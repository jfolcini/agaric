use std::collections::VecDeque;
use std::sync::Mutex;

use serde_json::{Value, json};
use sqlx::SqlitePool;

use super::github::GithubRef;
use super::gitlab::{GitlabRef, Kind};
use super::integrations::{self, StoredIntegration};
use super::{
    FRESH_FOR_MS, FetchError, Found, GraphqlRequest, Integration, IntegrationProvider, IssueState,
    IssueStatus, cache, github, gitlab, statuses,
};
use crate::link_metadata::{self, LinkMetadata};
use crate::test_support::test_pool;
use agaric_core::error::AppError;

const NOW: i64 = 1_800_000_000_000;
const TOKEN: &str = "ghp_secret_token_value";

/// Answers requests from a script and keeps what was asked. A request with no
/// answer left panics, so a test that scripts none proves no host was asked.
#[derive(Default)]
struct Wire {
    asked: Mutex<Vec<GraphqlRequest>>,
    answers: Mutex<VecDeque<Result<Value, FetchError>>>,
}

impl Wire {
    fn answering(answers: impl IntoIterator<Item = Result<Value, FetchError>>) -> Self {
        Self {
            asked: Mutex::default(),
            answers: Mutex::new(answers.into_iter().collect()),
        }
    }

    fn fetch(&self) -> impl Fn(GraphqlRequest) -> std::future::Ready<Result<Value, FetchError>> {
        |request| {
            let answer = self
                .answers
                .lock()
                .unwrap()
                .pop_front()
                .unwrap_or_else(|| panic!("unexpected request to {}", request.url));
            self.asked.lock().unwrap().push(request);
            std::future::ready(answer)
        }
    }

    fn asked(&self) -> usize {
        self.asked.lock().unwrap().len()
    }

    fn query(&self, request: usize) -> String {
        self.asked.lock().unwrap()[request].body["query"]
            .as_str()
            .expect("a query string")
            .to_owned()
    }
}

fn github_with(token: Option<&str>) -> StoredIntegration {
    StoredIntegration {
        host: "github.com".into(),
        provider: IntegrationProvider::Github,
        token: token.map(str::to_owned),
        account: None,
    }
}

fn gitlab_at(host: &str) -> StoredIntegration {
    StoredIntegration {
        host: host.into(),
        provider: IntegrationProvider::Gitlab,
        token: None,
        account: None,
    }
}

fn urls(urls: &[&str]) -> Vec<String> {
    urls.iter().map(|&url| url.to_owned()).collect()
}

fn status(url: &str, state: IssueState, title: &str) -> IssueStatus {
    IssueStatus {
        url: url.into(),
        state,
        title: Some(title.into()),
    }
}

/// A GitHub answer holding `nodes` under the aliases `l0`, `l1`, ….
fn github_answer(nodes: &[Value]) -> Value {
    let data: serde_json::Map<String, Value> = nodes
        .iter()
        .enumerate()
        .map(|(i, node)| (format!("l{i}"), json!({ "issueOrPullRequest": node })))
        .collect();
    json!({ "data": data })
}

fn open_issue(title: &str) -> Value {
    json!({ "__typename": "Issue", "state": "OPEN", "stateReason": null, "title": title })
}

fn merged_pr(title: &str) -> Value {
    json!({ "__typename": "PullRequest", "pullRequestState": "MERGED", "isDraft": false, "title": title })
}

async fn issue_row(pool: &SqlitePool, url: &str) -> Option<(Option<String>, Option<String>, i64)> {
    sqlx::query_as(
        "SELECT issue_state, issue_title, issue_state_fetched_at_ms FROM link_metadata \
         WHERE url = ?",
    )
    .bind(url)
    .fetch_optional(pool)
    .await
    .unwrap()
}

const ISSUE: &str = "https://github.com/rust-lang/rust/issues/123";
const PULL: &str = "https://github.com/rust-lang/rust/pull/45";

// ── URL recognition ────────────────────────────────────────────────────────

fn github_ref(url: &str) -> Option<GithubRef> {
    github::parse(&url::Url::parse(url).unwrap())
}

fn gitlab_ref(url: &str) -> Option<GitlabRef> {
    gitlab::parse(&url::Url::parse(url).unwrap())
}

#[test]
fn a_github_issue_or_pull_url_names_its_owner_repo_and_number() {
    let rust = |number| {
        Some(GithubRef {
            owner: "rust-lang".into(),
            repo: "rust".into(),
            number,
        })
    };
    assert_eq!(github_ref(ISSUE), rust(123), "an issue");
    assert_eq!(github_ref(PULL), rust(45), "a pull request");
    assert_eq!(
        github_ref("https://github.com/rust-lang/rust/pull/45/files?diff=split#r1"),
        rust(45),
        "a trailing path, query and fragment are ignored"
    );
    assert_eq!(
        github_ref("https://github.com/a.b_c/d-e.f/issues/1"),
        Some(GithubRef {
            owner: "a.b_c".into(),
            repo: "d-e.f".into(),
            number: 1
        }),
        "dots, dashes and underscores are name characters"
    );
}

#[test]
fn a_github_url_that_is_no_issue_or_pull_is_not_recognised() {
    for url in [
        "https://github.com/rust-lang/rust",
        "https://github.com/rust-lang/rust/issues",
        "https://github.com/rust-lang/rust/issues/0",
        "https://github.com/rust-lang/rust/issues/-3",
        "https://github.com/rust-lang/rust/issues/12abc",
        "https://github.com/rust-lang/rust/issues/99999999999",
        "https://github.com/rust-lang/rust/discussions/7",
        "https://github.com/rust%20lang/rust/issues/7",
        "https://github.com//rust/issues/7",
    ] {
        assert_eq!(github_ref(url), None, "{url}");
    }
}

#[test]
fn a_gitlab_url_names_its_project_kind_and_iid() {
    let found = |project: &str, kind, iid: &str| {
        Some(GitlabRef {
            project: project.into(),
            kind,
            iid: iid.into(),
        })
    };
    assert_eq!(
        gitlab_ref("https://gitlab.com/gitlab-org/gitlab/-/issues/5"),
        found("gitlab-org/gitlab", Kind::Issue, "5"),
        "an issue"
    );
    assert_eq!(
        gitlab_ref("https://gitlab.example.org:8443/group/sub/proj/-/merge_requests/7/diffs?x=1"),
        found("group/sub/proj", Kind::MergeRequest, "7"),
        "a merge request in a subgroup, with a trailing part"
    );
    assert_eq!(
        gitlab_ref("https://gitlab.com/g/p/-/work_items/009"),
        found("g/p", Kind::Issue, "9"),
        "a work item is an issue, and its iid is a number"
    );
}

#[test]
fn a_gitlab_url_that_is_no_issue_or_merge_request_is_not_recognised() {
    for url in [
        "https://gitlab.com/g/p/issues/5",
        "https://gitlab.com/p/-/issues/5",
        "https://gitlab.com/g/p/-/issues/0",
        "https://gitlab.com/g/p/-/issues/x1",
        "https://gitlab.com/g/p/-/issues",
        "https://gitlab.com/g/p/-/pipelines/3",
        "https://gitlab.com/g//-/issues/3",
    ] {
        assert_eq!(gitlab_ref(url), None, "{url}");
    }
}

// ── GitHub query and answer ────────────────────────────────────────────────

#[test]
fn the_github_query_carries_names_as_variables_never_in_its_text() {
    let refs = [
        GithubRef {
            owner: "evil\"){id}".into(),
            repo: "repo".into(),
            number: 7,
        },
        GithubRef {
            owner: "o".into(),
            repo: "r".into(),
            number: 8,
        },
    ];
    let body = github::query(&refs, true);
    let text = body["query"].as_str().expect("a query string");
    assert!(
        !text.contains("evil"),
        "the owner must not be interpolated: {text}"
    );
    assert!(
        text.contains("l0: repository(owner: $o0, name: $r0) { issueOrPullRequest(number: $n0)")
            && text.contains("l1: repository(owner: $o1, name: $r1)"),
        "one aliased lookup per link: {text}"
    );
    assert_eq!(
        body["variables"],
        json!({ "o0": "evil\"){id}", "r0": "repo", "n0": 7, "o1": "o", "r1": "r", "n1": 8 }),
        "every name and number is a variable"
    );
    assert!(
        text.contains("... on PullRequest { pullRequestState: state isDraft title }"),
        "an issue's and a pull request's `state` differ in type, so one is aliased: {text}"
    );
    assert!(text.contains("projectItems"), "asks for the project status");
    let plain = github::query(&refs, false);
    assert!(
        !plain["query"].as_str().unwrap().contains("projectItems"),
        "the rerun leaves the project status out"
    );
}

#[test]
fn a_github_node_maps_to_its_state() {
    let issue = |state: &str, reason: Value, statuses: &[&str]| {
        let items: Vec<Value> = statuses
            .iter()
            .map(|name| json!({ "fieldValueByName": { "name": name } }))
            .chain([json!({ "fieldValueByName": null })])
            .collect();
        json!({
            "__typename": "Issue", "state": state, "stateReason": reason, "title": "T",
            "projectItems": { "nodes": items },
        })
    };
    let pull = |state: &str, draft: bool| json!({ "__typename": "PullRequest", "pullRequestState": state, "isDraft": draft, "title": "T" });
    let cases = [
        (issue("OPEN", Value::Null, &[]), IssueState::IssueOpen),
        (issue("OPEN", Value::Null, &["Todo"]), IssueState::IssueOpen),
        (
            issue("OPEN", json!("REOPENED"), &["Todo", " in PROGRESS "]),
            IssueState::IssueInProgress,
        ),
        (
            issue("CLOSED", json!("COMPLETED"), &["In progress"]),
            IssueState::IssueCompleted,
        ),
        (
            issue("CLOSED", json!("NOT_PLANNED"), &[]),
            IssueState::IssueNotPlanned,
        ),
        (
            issue("CLOSED", json!("DUPLICATE"), &[]),
            IssueState::IssueDuplicate,
        ),
        (issue("CLOSED", Value::Null, &[]), IssueState::IssueClosed),
        (
            issue("CLOSED", json!("SOMETHING_NEW"), &[]),
            IssueState::IssueClosed,
        ),
        (pull("OPEN", true), IssueState::PrDraft),
        (pull("OPEN", false), IssueState::PrOpen),
        (pull("MERGED", false), IssueState::PrMerged),
        (pull("CLOSED", true), IssueState::PrClosed),
    ];
    let nodes: Vec<Value> = cases.iter().map(|(node, _)| node.clone()).collect();
    let expected: Vec<Option<Found>> = cases
        .iter()
        .map(|(_, state)| {
            Some(Found {
                state: *state,
                title: Some("T".into()),
            })
        })
        .collect();
    assert_eq!(
        github::outcomes(&github_answer(&nodes), nodes.len()),
        Some(expected)
    );
}

#[test]
fn a_github_issue_without_the_project_selection_still_maps() {
    assert_eq!(
        github::outcomes(&github_answer(&[open_issue("Plain")]), 1),
        Some(vec![Some(Found {
            state: IssueState::IssueOpen,
            title: Some("Plain".into())
        })])
    );
}

#[test]
fn a_github_answer_without_data_or_rate_limited_is_no_answer() {
    assert_eq!(
        github::outcomes(&json!({ "data": null, "errors": [{ "message": "x" }] }), 1),
        None,
        "data: null"
    );
    let mut limited = github_answer(&[Value::Null]);
    limited["errors"] = json!([{ "type": "RATE_LIMITED", "message": "API rate limit exceeded" }]);
    assert_eq!(
        github::outcomes(&limited, 1),
        None,
        "a rate-limited answer's null node is not a missing issue"
    );
}

#[test]
fn github_refuses_projects_by_scope_or_by_path() {
    assert!(
        github::projects_refused(&json!({
            "data": null,
            "errors": [{ "type": "INSUFFICIENT_SCOPES", "message": "needs read:project" }],
        })),
        "INSUFFICIENT_SCOPES"
    );
    assert!(
        github::projects_refused(&json!({
            "data": { "l0": { "issueOrPullRequest": null } },
            "errors": [{
                "type": "FORBIDDEN",
                "path": ["l0", "issueOrPullRequest", "projectItems"],
                "message": "Resource not accessible by personal access token",
            }],
        })),
        "an error on the projectItems path"
    );
    assert!(
        !github::projects_refused(&json!({
            "data": { "l0": null },
            "errors": [{ "type": "NOT_FOUND", "path": ["l0"], "message": "no repo" }],
        })),
        "a missing repository is not a refusal"
    );
    assert!(
        !github::projects_refused(&github_answer(&[open_issue("A")])),
        "a clean answer"
    );
}

// ── GitLab query and answer ────────────────────────────────────────────────

fn gitlab_refs() -> [GitlabRef; 3] {
    let found = |project: &str, kind, iid: &str| GitlabRef {
        project: project.into(),
        kind,
        iid: iid.into(),
    };
    [
        found("g/p", Kind::Issue, "1"),
        found("g/q", Kind::MergeRequest, "2"),
        found("g/p", Kind::MergeRequest, "3"),
    ]
}

#[test]
fn the_gitlab_query_groups_links_by_project_and_uses_variables() {
    let body = gitlab::query(&gitlab_refs());
    let text = body["query"].as_str().expect("a query string");
    assert_eq!(
        text.matches("project(fullPath:").count(),
        2,
        "one lookup per distinct project: {text}"
    );
    assert!(
        text.contains("p0: project(fullPath: $p0) { l0: issue(iid: $i0) { state title } l2: mergeRequest(iid: $i2) { state draft title } }")
            && text.contains("p1: project(fullPath: $p1) { l1: mergeRequest(iid: $i1) { state draft title } }"),
        "links are aliased by their position: {text}"
    );
    assert!(!text.contains("g/p"), "paths are variables: {text}");
    assert_eq!(
        body["variables"],
        json!({ "p0": "g/p", "p1": "g/q", "i0": "1", "i1": "2", "i2": "3" })
    );
}

#[test]
fn a_gitlab_answer_maps_each_link_and_a_missing_project_to_nothing() {
    let answer = json!({ "data": {
        "p0": {
            "l0": { "state": "opened", "title": "A" },
            "l2": { "state": "merged", "draft": false, "title": "C" },
        },
        "p1": null,
    } });
    assert_eq!(
        gitlab::outcomes(&answer, &gitlab_refs()),
        Some(vec![
            Some(Found {
                state: IssueState::IssueOpen,
                title: Some("A".into())
            }),
            None,
            Some(Found {
                state: IssueState::PrMerged,
                title: Some("C".into())
            }),
        ])
    );
    assert_eq!(
        gitlab::outcomes(
            &json!({ "errors": [{ "message": "complexity" }] }),
            &gitlab_refs()
        ),
        None,
        "an answer without data is no answer"
    );
}

#[test]
fn a_gitlab_node_maps_to_its_state() {
    let issue = |iid: &str| GitlabRef {
        project: "g/p".into(),
        kind: Kind::Issue,
        iid: iid.into(),
    };
    let merge_request = |iid: &str| GitlabRef {
        kind: Kind::MergeRequest,
        ..issue(iid)
    };
    let cases = [
        (
            issue("1"),
            json!({ "state": "opened", "title": "T" }),
            Some(IssueState::IssueOpen),
        ),
        (
            issue("2"),
            json!({ "state": "locked", "title": "T" }),
            Some(IssueState::IssueOpen),
        ),
        (
            issue("3"),
            json!({ "state": "closed", "title": "T" }),
            Some(IssueState::IssueClosed),
        ),
        (issue("4"), Value::Null, None),
        (
            merge_request("5"),
            json!({ "state": "merged", "draft": false, "title": "T" }),
            Some(IssueState::PrMerged),
        ),
        (
            merge_request("6"),
            json!({ "state": "closed", "draft": true, "title": "T" }),
            Some(IssueState::PrClosed),
        ),
        (
            merge_request("7"),
            json!({ "state": "opened", "draft": true, "title": "T" }),
            Some(IssueState::PrDraft),
        ),
        (
            merge_request("8"),
            json!({ "state": "locked", "draft": false, "title": "T" }),
            Some(IssueState::PrOpen),
        ),
    ];
    let refs: Vec<GitlabRef> = cases.iter().map(|(r, _, _)| r.clone()).collect();
    let project: serde_json::Map<String, Value> = cases
        .iter()
        .enumerate()
        .map(|(i, (_, node, _))| (format!("l{i}"), node.clone()))
        .collect();
    let states: Vec<Option<IssueState>> =
        gitlab::outcomes(&json!({ "data": { "p0": project } }), &refs)
            .expect("an answer")
            .into_iter()
            .map(|found| found.map(|f| f.state))
            .collect();
    let expected: Vec<Option<IssueState>> = cases.iter().map(|(_, _, state)| *state).collect();
    assert_eq!(states, expected);
}

// ── statuses: which hosts are asked, and when ──────────────────────────────

#[tokio::test]
async fn a_status_is_fetched_once_per_host_and_returned_in_the_order_asked() {
    let (pool, _dir) = test_pool().await;
    let gitlab_issue = "https://gitlab.example.org:8443/g/p/-/issues/5";
    let wire = Wire::answering([
        Ok(github_answer(&[
            merged_pr("A pull"),
            open_issue("An issue"),
        ])),
        Ok(json!({ "data": { "p0": { "l0": { "state": "closed", "title": "Theirs" } } } })),
    ]);
    let configured = [
        github_with(Some(TOKEN)),
        gitlab_at("gitlab.example.org:8443"),
    ];
    let asked_for = urls(&[PULL, gitlab_issue, ISSUE, "https://example.com/x", PULL]);

    let found = statuses(&pool, &pool, &configured, &asked_for, NOW, wire.fetch())
        .await
        .unwrap();

    assert_eq!(
        found,
        [
            status(PULL, IssueState::PrMerged, "A pull"),
            status(gitlab_issue, IssueState::IssueClosed, "Theirs"),
            status(ISSUE, IssueState::IssueOpen, "An issue"),
        ]
    );
    let asked = wire.asked.lock().unwrap();
    assert_eq!(asked.len(), 2, "one request per host");
    assert_eq!(asked[0].url, "https://api.github.com/graphql");
    assert_eq!(asked[0].token.as_deref(), Some(TOKEN));
    assert_eq!(
        asked[0].body["variables"],
        json!({
            "o0": "rust-lang", "r0": "rust", "n0": 45,
            "o1": "rust-lang", "r1": "rust", "n1": 123,
        }),
        "a URL sent twice is asked about once"
    );
    assert_eq!(asked[1].url, "https://gitlab.example.org:8443/api/graphql");
    assert_eq!(asked[1].token, None, "the GitLab host has no token");
}

#[tokio::test]
async fn a_host_that_is_not_configured_is_never_contacted() {
    let (pool, _dir) = test_pool().await;
    let wire = Wire::default();
    let asked_for = urls(&[
        ISSUE,
        "https://gitlab.com/g/p/-/issues/5",
        "https://gitlab.example.org/g/p/-/issues/5",
        "not a url",
    ]);

    let none_configured = statuses(&pool, &pool, &[], &asked_for, NOW, wire.fetch()).await;
    assert_eq!(none_configured.unwrap(), [], "nothing is configured");

    let configured = [github_with(None), gitlab_at("gitlab.example.org:8443")];
    let found = statuses(&pool, &pool, &configured, &asked_for, NOW, wire.fetch()).await;
    assert_eq!(
        found.unwrap(),
        [],
        "github.com has no token, and the GitLab host is configured on another port"
    );
    assert_eq!(wire.asked(), 0);
    assert_eq!(
        issue_row(&pool, ISSUE).await,
        None,
        "nothing is cached for a link nobody was asked about"
    );
}

#[tokio::test]
async fn a_fresh_status_is_served_from_the_cache_and_a_stale_one_refetched() {
    let (pool, _dir) = test_pool().await;
    let configured = [github_with(Some(TOKEN))];
    let asked_for = urls(&[ISSUE]);
    let wire = Wire::answering([
        Ok(github_answer(&[open_issue("First")])),
        Ok(github_answer(&[merged_pr("Second")])),
    ]);

    statuses(&pool, &pool, &configured, &asked_for, NOW, wire.fetch())
        .await
        .unwrap();
    let still_fresh = NOW + FRESH_FOR_MS - 1;
    let cached = statuses(
        &pool,
        &pool,
        &configured,
        &asked_for,
        still_fresh,
        wire.fetch(),
    )
    .await
    .unwrap();
    assert_eq!(cached, [status(ISSUE, IssueState::IssueOpen, "First")]);
    assert_eq!(wire.asked(), 1, "a fresh status needs no request");

    let stale = NOW + FRESH_FOR_MS;
    let refetched = statuses(&pool, &pool, &configured, &asked_for, stale, wire.fetch())
        .await
        .unwrap();
    assert_eq!(refetched, [status(ISSUE, IssueState::PrMerged, "Second")]);
    assert_eq!(wire.asked(), 2, "a stale status is asked for again");
    assert_eq!(
        issue_row(&pool, ISSUE).await,
        Some((Some("pr_merged".into()), Some("Second".into()), stale))
    );
}

#[tokio::test]
async fn a_failed_request_answers_with_the_stale_status_and_writes_nothing() {
    let failures = [
        Err(FetchError::Unreachable),
        // GitHub's answer to an exhausted rate limit.
        Err(FetchError::Http(403)),
        Err(FetchError::Unauthorized),
        Err(FetchError::NotGraphql),
        Ok(json!({ "data": null, "errors": [{ "message": "Something went wrong" }] })),
        Ok(json!({
            "data": { "l0": { "issueOrPullRequest": null } },
            "errors": [{ "type": "RATE_LIMITED", "message": "API rate limit exceeded" }],
        })),
    ];
    for failure in failures {
        let (pool, _dir) = test_pool().await;
        let configured = [github_with(Some(TOKEN))];
        let asked_for = urls(&[ISSUE, PULL]);
        let label = format!("{failure:?}");
        let wire = Wire::answering([Ok(github_answer(&[open_issue("Known")])), failure]);
        statuses(
            &pool,
            &pool,
            &configured,
            &urls(&[ISSUE]),
            NOW,
            wire.fetch(),
        )
        .await
        .unwrap();

        let later = NOW + FRESH_FOR_MS + 1;
        let found = statuses(&pool, &pool, &configured, &asked_for, later, wire.fetch())
            .await
            .unwrap();

        assert_eq!(wire.asked(), 2, "{label}: the stale status was asked for");
        assert_eq!(
            found,
            [status(ISSUE, IssueState::IssueOpen, "Known")],
            "{label}: the last known status, and nothing for the link never seen"
        );
        assert_eq!(
            issue_row(&pool, ISSUE).await,
            Some((Some("issue_open".into()), Some("Known".into()), NOW)),
            "{label}: the cached row keeps its age, so the next call asks again"
        );
        assert_eq!(
            issue_row(&pool, PULL).await,
            None,
            "{label}: a failure is not cached as a missing link"
        );
    }
}

#[tokio::test]
async fn a_link_the_provider_does_not_know_is_cached_as_nothing() {
    let (pool, _dir) = test_pool().await;
    let configured = [github_with(Some(TOKEN))];
    let asked_for = urls(&[ISSUE, PULL]);
    let mut answer = github_answer(&[Value::Null, merged_pr("Here")]);
    answer["errors"] = json!([{
        "type": "NOT_FOUND",
        "path": ["l0", "issueOrPullRequest"],
        "message": "Could not resolve to an issue or pull request with the number of 123.",
    }]);
    let wire = Wire::answering([Ok(answer)]);

    let found = statuses(&pool, &pool, &configured, &asked_for, NOW, wire.fetch())
        .await
        .unwrap();
    assert_eq!(found, [status(PULL, IssueState::PrMerged, "Here")]);
    assert_eq!(
        issue_row(&pool, ISSUE).await,
        Some((None, None, NOW)),
        "looked up, nothing there"
    );

    let again = statuses(
        &pool,
        &pool,
        &configured,
        &asked_for,
        NOW + 60_000,
        wire.fetch(),
    )
    .await
    .unwrap();
    assert_eq!(again, [status(PULL, IssueState::PrMerged, "Here")]);
    assert_eq!(wire.asked(), 1, "a dead link is not asked about again");
}

/// A token saved since may see what the last one could not.
#[tokio::test]
async fn a_forgotten_miss_is_asked_about_again_and_a_found_status_is_not() {
    let (pool, _dir) = test_pool().await;
    let configured = [github_with(Some(TOKEN))];
    let asked_for = urls(&[ISSUE, PULL]);
    let mut unseen = github_answer(&[Value::Null, merged_pr("Here")]);
    unseen["errors"] = json!([{
        "type": "NOT_FOUND",
        "path": ["l0", "issueOrPullRequest"],
        "message": "Could not resolve to an issue or pull request with the number of 123.",
    }]);
    let wire = Wire::answering([Ok(unseen), Ok(github_answer(&[open_issue("Seen now")]))]);
    statuses(&pool, &pool, &configured, &asked_for, NOW, wire.fetch())
        .await
        .unwrap();

    cache::forget_misses(&pool).await.unwrap();

    let later = NOW + 60_000;
    let again = statuses(&pool, &pool, &configured, &asked_for, later, wire.fetch())
        .await
        .unwrap();
    assert_eq!(
        again,
        [
            status(ISSUE, IssueState::IssueOpen, "Seen now"),
            status(PULL, IssueState::PrMerged, "Here"),
        ]
    );
    assert_eq!(
        issue_row(&pool, PULL).await,
        Some((Some("pr_merged".into()), Some("Here".into()), NOW)),
        "the status that was found keeps its age: it was not asked about again"
    );
}

#[tokio::test]
async fn a_token_without_projects_access_reruns_the_request_once_without_them() {
    let (pool, _dir) = test_pool().await;
    let refused = json!({
        "data": null,
        "errors": [{ "type": "INSUFFICIENT_SCOPES", "message": "needs read:project" }],
    });
    let wire = Wire::answering([
        Ok(refused.clone()),
        Ok(github_answer(&[open_issue("Plain")])),
    ]);
    let configured = [github_with(Some(TOKEN))];

    let found = statuses(
        &pool,
        &pool,
        &configured,
        &urls(&[ISSUE]),
        NOW,
        wire.fetch(),
    )
    .await
    .unwrap();

    assert_eq!(found, [status(ISSUE, IssueState::IssueOpen, "Plain")]);
    assert_eq!(wire.asked(), 2, "the refused request and its rerun");
    assert!(wire.query(0).contains("projectItems"));
    assert!(!wire.query(1).contains("projectItems"));

    let twice = Wire::answering([Ok(refused.clone()), Ok(refused)]);
    let found = statuses(
        &pool,
        &pool,
        &configured,
        &urls(&[PULL]),
        NOW,
        twice.fetch(),
    )
    .await
    .unwrap();
    assert_eq!(found, [], "a refused rerun is a failure");
    assert_eq!(twice.asked(), 2, "and is not rerun again");
    assert_eq!(issue_row(&pool, PULL).await, None);
}

#[tokio::test]
async fn gitlab_links_are_asked_about_thirty_per_request() {
    let (pool, _dir) = test_pool().await;
    let asked_for: Vec<String> = (1..=31)
        .map(|iid| format!("https://gitlab.com/g/p/-/issues/{iid}"))
        .collect();
    let page = |aliases: std::ops::Range<usize>| {
        let project: serde_json::Map<String, Value> = aliases
            .map(|i| (format!("l{i}"), json!({ "state": "opened", "title": "T" })))
            .collect();
        Ok(json!({ "data": { "p0": project } }))
    };
    let wire = Wire::answering([page(0..30), page(0..1)]);

    let found = statuses(
        &pool,
        &pool,
        &[gitlab_at("gitlab.com")],
        &asked_for,
        NOW,
        wire.fetch(),
    )
    .await
    .unwrap();

    assert_eq!(found.len(), 31, "every link has a status");
    let asked = wire.asked.lock().unwrap();
    assert_eq!(asked.len(), 2);
    assert_eq!(asked[0].body["variables"]["i29"], "30");
    assert_eq!(asked[0].body["variables"].get("i30"), None);
    assert_eq!(asked[1].body["variables"]["i0"], "31");
}

// ── the two writers of link_metadata ───────────────────────────────────────

fn page_metadata(url: &str, fetched_at: i64) -> LinkMetadata {
    LinkMetadata {
        url: url.into(),
        title: Some("Page title".into()),
        favicon_url: Some("https://github.com/favicon.ico".into()),
        description: Some("About".into()),
        fetched_at,
        auth_required: true,
        not_found: true,
    }
}

fn open_found() -> Option<Found> {
    Some(Found {
        state: IssueState::IssueOpen,
        title: Some("Issue title".into()),
    })
}

#[tokio::test]
async fn the_status_writer_keeps_the_page_metadata_of_the_row() {
    let (pool, _dir) = test_pool().await;
    link_metadata::upsert(&pool, &page_metadata(ISSUE, NOW))
        .await
        .unwrap();

    cache::write(&pool, &[(ISSUE, open_found())], NOW + 5)
        .await
        .unwrap();

    let page = link_metadata::get_cached(&pool, ISSUE)
        .await
        .unwrap()
        .expect("the page metadata survives");
    assert_eq!(
        (
            page.title.as_deref(),
            page.favicon_url.as_deref(),
            page.description.as_deref(),
            page.fetched_at,
            page.auth_required,
            page.not_found
        ),
        (
            Some("Page title"),
            Some("https://github.com/favicon.ico"),
            Some("About"),
            NOW,
            true,
            true
        )
    );
    let cached = cache::read(&pool, &[ISSUE, PULL]).await.unwrap();
    assert_eq!(cached.len(), 1, "only the link that was written");
    assert_eq!(
        cached[ISSUE],
        cache::Cached {
            state: Some(IssueState::IssueOpen),
            title: Some("Issue title".into()),
            fetched_at_ms: NOW + 5,
        }
    );
}

#[tokio::test]
async fn the_page_metadata_writer_keeps_the_issue_status_of_the_row() {
    let (pool, _dir) = test_pool().await;
    cache::write(&pool, &[(ISSUE, open_found())], NOW)
        .await
        .unwrap();

    link_metadata::upsert(&pool, &page_metadata(ISSUE, NOW + 5))
        .await
        .unwrap();

    assert_eq!(
        issue_row(&pool, ISSUE).await,
        Some((Some("issue_open".into()), Some("Issue title".into()), NOW))
    );
}

#[tokio::test]
async fn a_row_holding_only_an_issue_status_is_not_page_metadata() {
    let (pool, _dir) = test_pool().await;
    cache::write(&pool, &[(ISSUE, open_found())], NOW)
        .await
        .unwrap();
    assert!(
        link_metadata::get_cached(&pool, ISSUE)
            .await
            .unwrap()
            .is_none(),
        "the page was never fetched, so its title must still be fetched"
    );
}

#[tokio::test]
async fn cleanup_keeps_a_row_whose_issue_status_is_younger_than_the_cutoff() {
    let (pool, _dir) = test_pool().await;
    let now = crate::db::now_ms();
    let long_ago = now - 60 * 86_400_000;
    let old_page = LinkMetadata {
        auth_required: false,
        ..page_metadata(ISSUE, long_ago)
    };
    link_metadata::upsert(&pool, &old_page).await.unwrap();
    cache::write(&pool, &[(ISSUE, open_found())], now)
        .await
        .unwrap();
    // Old on both sides, and a status-only row that is old.
    link_metadata::upsert(
        &pool,
        &LinkMetadata {
            url: PULL.into(),
            ..old_page.clone()
        },
    )
    .await
    .unwrap();
    cache::write(
        &pool,
        &[
            (PULL, open_found()),
            ("https://github.com/o/r/issues/9", None),
        ],
        long_ago,
    )
    .await
    .unwrap();

    let deleted = link_metadata::cleanup_stale(&pool, 30).await.unwrap();

    assert_eq!(deleted, 2, "the two rows with nothing young in them");
    assert_eq!(
        issue_row(&pool, ISSUE).await,
        Some((Some("issue_open".into()), Some("Issue title".into()), now)),
        "a fresh issue status keeps its row"
    );
    assert_eq!(issue_row(&pool, PULL).await, None);
}

// ── integrations: the token file ───────────────────────────────────────────

fn viewer(login: &str) -> Result<Value, FetchError> {
    Ok(json!({ "data": { "viewer": { "login": login } } }))
}

fn saved_file(dir: &std::path::Path) -> Option<String> {
    std::fs::read_to_string(dir.join(integrations::FILE_NAME)).ok()
}

fn validation_message(result: Result<Integration, AppError>) -> String {
    match result {
        Err(AppError::Validation {
            code: None,
            message,
        }) => message,
        other => panic!("expected an uncoded validation error, got {other:?}"),
    }
}

#[tokio::test]
async fn set_probes_with_the_token_then_saves_it_where_list_cannot_show_it() {
    let dir = tempfile::tempdir().unwrap();
    let wire = Wire::answering([viewer("octocat")]);

    let saved = integrations::set(
        dir.path(),
        "github.com",
        IntegrationProvider::Github,
        Some(&format!("  {TOKEN}\n")),
        wire.fetch(),
    )
    .await
    .unwrap();

    let expected = Integration {
        host: "github.com".into(),
        provider: IntegrationProvider::Github,
        has_token: true,
        account: Some("octocat".into()),
    };
    assert_eq!(saved, expected);
    {
        let asked = wire.asked.lock().unwrap();
        assert_eq!(asked.len(), 1, "one probe");
        assert_eq!(asked[0].url, "https://api.github.com/graphql");
        assert_eq!(asked[0].token.as_deref(), Some(TOKEN), "the trimmed token");
        assert_eq!(asked[0].body, json!({ "query": "{ viewer { login } }" }));
    }
    let listed = integrations::list(dir.path()).unwrap();
    assert_eq!(listed, [expected]);
    assert!(
        !serde_json::to_string(&listed).unwrap().contains(TOKEN),
        "what goes to the frontend carries no token"
    );
    let stored = integrations::load(dir.path()).unwrap();
    assert_eq!(stored.len(), 1);
    assert_eq!(
        stored[0].token.as_deref(),
        Some(TOKEN),
        "the token is on disk for the next lookup"
    );
    let names: Vec<_> = std::fs::read_dir(dir.path())
        .unwrap()
        .map(|entry| entry.unwrap().file_name())
        .collect();
    assert_eq!(
        names,
        [integrations::FILE_NAME],
        "no temporary file is left"
    );
}

#[cfg(unix)]
#[tokio::test]
async fn the_token_file_is_readable_by_its_owner_only() {
    use std::os::unix::fs::PermissionsExt as _;
    let dir = tempfile::tempdir().unwrap();
    for login in ["first", "second"] {
        integrations::set(
            dir.path(),
            "github.com",
            IntegrationProvider::Github,
            Some(TOKEN),
            Wire::answering([viewer(login)]).fetch(),
        )
        .await
        .unwrap();
        let mode = std::fs::metadata(dir.path().join(integrations::FILE_NAME))
            .unwrap()
            .permissions()
            .mode();
        assert_eq!(mode & 0o777, 0o600, "after saving as {login}");
    }
}

#[tokio::test]
async fn a_rejected_token_is_a_validation_error_naming_who_rejected_it_and_saves_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let wire = Wire::answering([Err(FetchError::Unauthorized)]);
    let result = integrations::set(
        dir.path(),
        "github.com",
        IntegrationProvider::Github,
        Some(TOKEN),
        wire.fetch(),
    )
    .await;
    assert_eq!(validation_message(result), "GitHub rejected this token");
    assert_eq!(saved_file(dir.path()), None, "nothing is saved");

    let gitlab = Wire::answering([Ok(json!({ "data": { "currentUser": null } }))]);
    let result = integrations::set(
        dir.path(),
        "gitlab.example.org",
        IntegrationProvider::Gitlab,
        Some("glpat-x"),
        gitlab.fetch(),
    )
    .await;
    assert_eq!(
        validation_message(result),
        "gitlab.example.org rejected this token",
        "GitLab answers a token it does not know as nobody"
    );
    assert_eq!(saved_file(dir.path()), None, "nothing is saved");
}

#[tokio::test]
async fn a_host_that_does_not_answer_is_a_validation_error_that_says_so_and_saves_nothing() {
    let cases = [
        (
            Err(FetchError::Unreachable),
            "gitlab.example.org could not be reached; check the address and your connection",
        ),
        (
            Err(FetchError::Http(403)),
            "gitlab.example.org answered HTTP 403; check the address or try again later",
        ),
        (
            Err(FetchError::NotGraphql),
            "gitlab.example.org did not answer like a GitLab server; check the address",
        ),
        (
            Ok(json!({ "errors": [{ "message": "nope" }] })),
            "gitlab.example.org did not answer like a GitLab server; check the address",
        ),
    ];
    for (answer, expected) in cases {
        let dir = tempfile::tempdir().unwrap();
        let result = integrations::set(
            dir.path(),
            "gitlab.example.org",
            IntegrationProvider::Gitlab,
            None,
            Wire::answering([answer]).fetch(),
        )
        .await;
        assert_eq!(validation_message(result), expected);
        assert_eq!(saved_file(dir.path()), None, "nothing is saved");
    }
}

#[tokio::test]
async fn input_to_fix_is_refused_before_any_request() {
    use IntegrationProvider::{Github, Gitlab};
    let cases: [(&str, IntegrationProvider, Option<&str>, &str); 12] = [
        (
            "GitLab.example.org",
            Gitlab,
            None,
            "\"GitLab.example.org\" is not a host name; enter it as gitlab.example.org",
        ),
        (
            " gitlab.example.org",
            Gitlab,
            None,
            "\" gitlab.example.org\" is not a host name; enter it as gitlab.example.org",
        ),
        ("gitlab.example.org", Gitlab, Some(""), "the token is empty"),
        (
            "",
            Gitlab,
            None,
            "\"\" is not a host name; enter it as gitlab.example.org",
        ),
        (
            "https://gitlab.example.org",
            Gitlab,
            None,
            "\"https://gitlab.example.org\" is not a host name; enter it as gitlab.example.org",
        ),
        (
            "gitlab.example.org/group",
            Gitlab,
            None,
            "\"gitlab.example.org/group\" is not a host name; enter it as gitlab.example.org",
        ),
        (
            "gitlab.example.org:port",
            Gitlab,
            None,
            "\"gitlab.example.org:port\" is not a host name; enter it as gitlab.example.org",
        ),
        (
            "gitlab..org",
            Gitlab,
            None,
            "\"gitlab..org\" is not a host name; enter it as gitlab.example.org",
        ),
        (
            "github.example.org",
            Github,
            Some(TOKEN),
            "GitHub works with github.com only",
        ),
        (
            "github.com",
            Github,
            None,
            "GitHub needs a token to show issue status",
        ),
        ("github.com", Github, Some("  "), "the token is empty"),
        (
            "gitlab.example.org",
            Gitlab,
            Some("two words"),
            "the token must not contain spaces or line breaks",
        ),
    ];
    for (host, provider, token, expected) in cases {
        let dir = tempfile::tempdir().unwrap();
        let wire = Wire::default();
        let result = integrations::set(dir.path(), host, provider, token, wire.fetch()).await;
        assert_eq!(validation_message(result), expected, "{host:?} {token:?}");
        assert_eq!(wire.asked(), 0);
        assert_eq!(saved_file(dir.path()), None, "nothing is saved");
    }
}

#[tokio::test]
async fn gitlab_is_saved_without_a_token_once_its_endpoint_answers_graphql() {
    let dir = tempfile::tempdir().unwrap();
    let wire = Wire::answering([Ok(json!({ "data": { "currentUser": null } }))]);
    let saved = integrations::set(
        dir.path(),
        "gitlab.example.org:8443",
        IntegrationProvider::Gitlab,
        None,
        wire.fetch(),
    )
    .await
    .unwrap();
    assert_eq!(
        saved,
        Integration {
            host: "gitlab.example.org:8443".into(),
            provider: IntegrationProvider::Gitlab,
            has_token: false,
            account: None,
        }
    );
    let asked = wire.asked.lock().unwrap();
    assert_eq!(asked[0].url, "https://gitlab.example.org:8443/api/graphql");
    assert_eq!(asked[0].token, None);
    assert_eq!(
        asked[0].body,
        json!({ "query": "{ currentUser { username } }" })
    );
}

#[tokio::test]
async fn hosts_are_listed_github_first_replaced_by_host_and_removed() {
    let dir = tempfile::tempdir().unwrap();
    let user = |name: &str| Ok(json!({ "data": { "currentUser": { "username": name } } }));
    for (host, provider, answer) in [
        ("gitlab.com", IntegrationProvider::Gitlab, user("old")),
        ("a.example.org", IntegrationProvider::Gitlab, user("ann")),
        ("github.com", IntegrationProvider::Github, viewer("octocat")),
        ("gitlab.com", IntegrationProvider::Gitlab, user("new")),
    ] {
        integrations::set(
            dir.path(),
            host,
            provider,
            Some("t0ken"),
            Wire::answering([answer]).fetch(),
        )
        .await
        .unwrap();
    }
    let listed = |dir: &std::path::Path| -> Vec<(String, Option<String>)> {
        integrations::list(dir)
            .unwrap()
            .into_iter()
            .map(|i| (i.host, i.account))
            .collect()
    };
    assert_eq!(
        listed(dir.path()),
        [
            ("github.com".to_owned(), Some("octocat".to_owned())),
            ("a.example.org".to_owned(), Some("ann".to_owned())),
            ("gitlab.com".to_owned(), Some("new".to_owned())),
        ]
    );

    integrations::remove(dir.path(), "gitlab.com")
        .await
        .unwrap();
    integrations::remove(dir.path(), "never.example.org")
        .await
        .unwrap();
    assert_eq!(
        listed(dir.path()),
        [
            ("github.com".to_owned(), Some("octocat".to_owned())),
            ("a.example.org".to_owned(), Some("ann".to_owned())),
        ]
    );
}

#[test]
fn no_file_is_no_integration_and_a_broken_file_is_an_error() {
    let dir = tempfile::tempdir().unwrap();
    assert!(integrations::load(dir.path()).unwrap().is_empty());
    std::fs::write(dir.path().join(integrations::FILE_NAME), "{ not json").unwrap();
    assert!(
        matches!(integrations::load(dir.path()), Err(AppError::Json(_))),
        "a file that does not parse is not read as empty: the next save would drop its tokens"
    );
}

// ── the HTTP client ────────────────────────────────────────────────────────

mod client {
    use serde_json::json;
    use wiremock::matchers::{body_json, header, method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    use super::super::{FetchError, GraphqlRequest, post_graphql};

    fn request(server: &MockServer, token: Option<&str>) -> GraphqlRequest {
        GraphqlRequest {
            url: format!("{}/api/graphql", server.uri()),
            token: token.map(str::to_owned),
            body: json!({ "query": "{ viewer { login } }" }),
        }
    }

    #[tokio::test]
    async fn a_post_carries_the_token_and_returns_the_json_answer() {
        let server = MockServer::start().await;
        let answer = json!({ "data": { "viewer": { "login": "octocat" } } });
        Mock::given(method("POST"))
            .and(path("/api/graphql"))
            .and(header("authorization", "Bearer s3cret"))
            .and(header("content-type", "application/json"))
            .and(header("user-agent", "Agaric/1.0"))
            .and(body_json(json!({ "query": "{ viewer { login } }" })))
            .respond_with(ResponseTemplate::new(200).set_body_json(&answer))
            .expect(1)
            .mount(&server)
            .await;
        assert_eq!(
            post_graphql(request(&server, Some("s3cret"))).await,
            Ok(answer)
        );
    }

    #[tokio::test]
    async fn a_request_without_a_token_sends_no_authorization() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({ "data": {} })))
            .mount(&server)
            .await;
        post_graphql(request(&server, None)).await.unwrap();
        let received = server.received_requests().await.unwrap();
        assert_eq!(received.len(), 1);
        assert!(!received[0].headers.contains_key("authorization"));
    }

    #[tokio::test]
    async fn only_a_401_says_the_token_was_rejected() {
        for (status, expected) in [
            (401, FetchError::Unauthorized),
            // GitHub's answer to an exhausted rate limit.
            (403, FetchError::Http(403)),
            (404, FetchError::Http(404)),
            (429, FetchError::Http(429)),
            (502, FetchError::Http(502)),
        ] {
            let server = MockServer::start().await;
            Mock::given(method("POST"))
                .respond_with(
                    ResponseTemplate::new(status).set_body_json(json!({ "message": "no" })),
                )
                .mount(&server)
                .await;
            assert_eq!(
                post_graphql(request(&server, Some("s3cret"))).await,
                Err(expected),
                "HTTP {status}"
            );
        }
    }

    #[tokio::test]
    async fn a_redirect_is_not_followed() {
        let elsewhere = MockServer::start().await;
        Mock::given(method("POST"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({ "data": {} })))
            .mount(&elsewhere)
            .await;
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .respond_with(
                ResponseTemplate::new(307)
                    .insert_header("location", format!("{}/api/graphql", elsewhere.uri())),
            )
            .mount(&server)
            .await;
        assert_eq!(
            post_graphql(request(&server, Some("s3cret"))).await,
            Err(FetchError::Http(307))
        );
        assert_eq!(
            elsewhere.received_requests().await.unwrap().len(),
            0,
            "the token must not travel to where a redirect points"
        );
    }

    #[tokio::test]
    async fn a_page_that_is_not_json_or_a_closed_port_is_no_answer() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .respond_with(ResponseTemplate::new(200).set_body_string("<html>Sign in</html>"))
            .mount(&server)
            .await;
        assert_eq!(
            post_graphql(request(&server, None)).await,
            Err(FetchError::NotGraphql)
        );
        let closed = GraphqlRequest {
            url: "http://127.0.0.1:1/api/graphql".into(),
            token: None,
            body: json!({}),
        };
        assert_eq!(post_graphql(closed).await, Err(FetchError::Unreachable));
    }
}
