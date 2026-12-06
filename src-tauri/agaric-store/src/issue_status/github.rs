//! GitHub: URL recognition, the GraphQL query and its answer.

use std::fmt::Write as _;

use serde_json::{Map, Value, json};

use super::{Found, IssueState};

pub(super) const HOST: &str = "github.com";
pub(super) const ENDPOINT: &str = "https://api.github.com/graphql";
/// GitHub answers this many aliased lookups in one request.
pub(super) const LINKS_PER_REQUEST: usize = 100;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct GithubRef {
    pub owner: String,
    pub repo: String,
    pub number: i32,
}

fn is_name(segment: &str) -> bool {
    !segment.is_empty()
        && segment
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
}

/// A positive number written in digits only: `i32::from_str` alone would take
/// `+7`.
pub(super) fn positive_number<N: std::str::FromStr + PartialOrd + Default>(
    segment: &str,
) -> Option<N> {
    let digits = !segment.is_empty() && segment.bytes().all(|b| b.is_ascii_digit());
    let number = segment.parse::<N>().ok()?;
    (digits && number > N::default()).then_some(number)
}

/// `/{owner}/{repo}/issues/{n}` or `/{owner}/{repo}/pull/{n}`, whatever
/// follows. GitHub serves a pull request at `/issues/{n}` too, so the answer
/// says which of the two it is, not the URL.
pub(super) fn parse(url: &url::Url) -> Option<GithubRef> {
    let mut segments = url.path_segments()?;
    let (owner, repo) = (segments.next()?, segments.next()?);
    let (kind, number) = (segments.next()?, segments.next()?);
    (is_name(owner) && is_name(repo) && matches!(kind, "issues" | "pull")).then_some(())?;
    Some(GithubRef {
        owner: owner.to_owned(),
        repo: repo.to_owned(),
        number: positive_number(number)?,
    })
}

const PROJECT_STATUS: &str = " projectItems(first: 10) { nodes { fieldValueByName(name: \"Status\") \
     { ... on ProjectV2ItemFieldSingleSelectValue { name } } } }";

/// One aliased lookup per link (`l0`, `l1`, …), every name and number a
/// variable.
pub(super) fn query(refs: &[GithubRef], with_projects: bool) -> Value {
    let mut declarations = String::new();
    let mut lookups = String::new();
    let mut variables = Map::new();
    for (i, link) in refs.iter().enumerate() {
        // Writing to a `String` cannot fail.
        let _ = write!(
            declarations,
            "$o{i}: String!, $r{i}: String!, $n{i}: Int!, "
        );
        let _ = write!(
            lookups,
            "l{i}: repository(owner: $o{i}, name: $r{i}) \
             {{ issueOrPullRequest(number: $n{i}) {{ ...Status }} }} "
        );
        variables.insert(format!("o{i}"), json!(link.owner));
        variables.insert(format!("r{i}"), json!(link.repo));
        variables.insert(format!("n{i}"), json!(link.number));
    }
    let projects = if with_projects { PROJECT_STATUS } else { "" };
    // A pull request's `state` is aliased: an issue's is another enum type, and
    // GraphQL refuses two leaf fields of one name and different types.
    let text = format!(
        "query({}) {{ {lookups}}} fragment Status on IssueOrPullRequest {{ __typename \
         ... on Issue {{ state stateReason title{projects} }} \
         ... on PullRequest {{ pullRequestState: state isDraft title }} }}",
        declarations.trim_end_matches(", "),
    );
    json!({ "query": text, "variables": variables })
}

fn errors(response: &Value) -> &[Value] {
    response["errors"].as_array().map_or(&[], Vec::as_slice)
}

/// The token may not read Projects: GitHub says so with `INSUFFICIENT_SCOPES`
/// and no data, or with an error on the `projectItems` path.
pub(super) fn projects_refused(response: &Value) -> bool {
    errors(response).iter().any(|error| {
        error["type"] == "INSUFFICIENT_SCOPES"
            || error["path"]
                .as_array()
                .is_some_and(|path| path.iter().any(|part| part == "projectItems"))
    })
}

/// What the answer says about each of the `count` links, in order: `None` for
/// a link GitHub does not know or will not show. `None` overall when the
/// answer is not one to cache: no data, or a rate limit, whose null nodes are
/// not missing issues.
pub(super) fn outcomes(response: &Value, count: usize) -> Option<Vec<Option<Found>>> {
    let data = response["data"].as_object()?;
    if errors(response)
        .iter()
        .any(|error| error["type"] == "RATE_LIMITED")
    {
        return None;
    }
    Some(
        (0..count)
            .map(|i| {
                let node = data.get(&format!("l{i}"))?.get("issueOrPullRequest")?;
                Some(Found {
                    state: state(node)?,
                    title: node["title"].as_str().map(str::to_owned),
                })
            })
            .collect(),
    )
}

fn state(node: &Value) -> Option<IssueState> {
    let typename = node["__typename"].as_str()?;
    let state = match typename {
        "PullRequest" => &node["pullRequestState"],
        _ => &node["state"],
    };
    Some(match (typename, state.as_str()?) {
        ("Issue", "OPEN") if in_progress(node) => IssueState::IssueInProgress,
        ("Issue", "OPEN") => IssueState::IssueOpen,
        ("Issue", "CLOSED") => match node["stateReason"].as_str() {
            Some("COMPLETED") => IssueState::IssueCompleted,
            Some("NOT_PLANNED") => IssueState::IssueNotPlanned,
            Some("DUPLICATE") => IssueState::IssueDuplicate,
            _ => IssueState::IssueClosed,
        },
        ("PullRequest", "MERGED") => IssueState::PrMerged,
        ("PullRequest", "CLOSED") => IssueState::PrClosed,
        ("PullRequest", "OPEN") if node["isDraft"] == true => IssueState::PrDraft,
        ("PullRequest", "OPEN") => IssueState::PrOpen,
        _ => return None,
    })
}

/// Any project the issue is on has it in a *Status* column named "In progress".
fn in_progress(issue: &Value) -> bool {
    issue["projectItems"]["nodes"]
        .as_array()
        .is_some_and(|items| {
            items.iter().any(|item| {
                item["fieldValueByName"]["name"]
                    .as_str()
                    .is_some_and(|name| name.trim().eq_ignore_ascii_case("in progress"))
            })
        })
}
