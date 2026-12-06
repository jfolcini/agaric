//! GitLab: URL recognition, the GraphQL query and its answer.

use std::fmt::Write as _;

use serde_json::{Map, Value, json};

use super::github::positive_number;
use super::{Found, IssueState};

/// GitLab refuses a query above a complexity of 200 without a token. A merge
/// request in a project of its own costs the most, and 30 of those fit.
pub(super) const LINKS_PER_REQUEST: usize = 30;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Kind {
    Issue,
    MergeRequest,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct GitlabRef {
    /// `group/subgroup/project`
    pub project: String,
    pub kind: Kind,
    pub iid: String,
}

pub(super) fn endpoint(host: &str) -> String {
    format!("https://{host}/api/graphql")
}

/// `/{namespace…}/{project}/-/(issues|work_items|merge_requests)/{n}`,
/// whatever follows.
pub(super) fn parse(url: &url::Url) -> Option<GitlabRef> {
    let segments: Vec<&str> = url.path_segments()?.collect();
    let dash = segments.iter().position(|&segment| segment == "-")?;
    let (project, rest) = segments.split_at_checked(dash)?;
    (project.len() >= 2 && project.iter().all(|segment| !segment.is_empty())).then_some(())?;
    let kind = match *rest.get(1)? {
        "issues" | "work_items" => Kind::Issue,
        "merge_requests" => Kind::MergeRequest,
        _ => return None,
    };
    Some(GitlabRef {
        project: project.join("/"),
        kind,
        iid: positive_number::<u64>(rest.get(2)?)?.to_string(),
    })
}

/// The distinct projects of `refs` in order of first appearance, each with
/// the positions of its links.
fn by_project(refs: &[GitlabRef]) -> Vec<(&str, Vec<usize>)> {
    let mut projects: Vec<(&str, Vec<usize>)> = Vec::new();
    for (i, link) in refs.iter().enumerate() {
        match projects.iter_mut().find(|(path, _)| *path == link.project) {
            Some((_, links)) => links.push(i),
            None => projects.push((&link.project, vec![i])),
        }
    }
    projects
}

/// One lookup per project (`p0`, `p1`, …) holding one per link, aliased by
/// the link's position (`l0`, `l1`, …); every path and iid a variable.
pub(super) fn query(refs: &[GitlabRef]) -> Value {
    let mut declarations = String::new();
    let mut lookups = String::new();
    let mut variables = Map::new();
    for (p, (path, links)) in by_project(refs).into_iter().enumerate() {
        // Writing to a `String` cannot fail.
        let _ = write!(declarations, "$p{p}: ID!, ");
        let _ = write!(lookups, "p{p}: project(fullPath: $p{p}) {{ ");
        variables.insert(format!("p{p}"), json!(path));
        for i in links {
            let _ = write!(declarations, "$i{i}: String!, ");
            let _ = match refs[i].kind {
                Kind::Issue => write!(lookups, "l{i}: issue(iid: $i{i}) {{ state title }} "),
                Kind::MergeRequest => write!(
                    lookups,
                    "l{i}: mergeRequest(iid: $i{i}) {{ state draft title }} "
                ),
            };
            variables.insert(format!("i{i}"), json!(refs[i].iid));
        }
        lookups.push_str("} ");
    }
    let text = format!(
        "query({}) {{ {lookups}}}",
        declarations.trim_end_matches(", ")
    );
    json!({ "query": text, "variables": variables })
}

/// What the answer says about each of `refs`, in order: `None` for a link or
/// a project GitLab does not know or will not show. `None` overall when the
/// answer holds no data.
pub(super) fn outcomes(response: &Value, refs: &[GitlabRef]) -> Option<Vec<Option<Found>>> {
    let data = response["data"].as_object()?;
    let mut found = vec![None; refs.len()];
    for (p, (_, links)) in by_project(refs).into_iter().enumerate() {
        for i in links {
            let node = &data[&format!("p{p}")][format!("l{i}")];
            found[i] = state(refs[i].kind, node).map(|state| Found {
                state,
                title: node["title"].as_str().map(str::to_owned),
            });
        }
    }
    Some(found)
}

fn state(kind: Kind, node: &Value) -> Option<IssueState> {
    Some(match (kind, node["state"].as_str()?) {
        (Kind::Issue, "opened" | "locked") => IssueState::IssueOpen,
        (Kind::Issue, "closed") => IssueState::IssueClosed,
        (Kind::MergeRequest, "merged") => IssueState::PrMerged,
        (Kind::MergeRequest, "closed") => IssueState::PrClosed,
        (Kind::MergeRequest, "opened" | "locked") if node["draft"] == true => IssueState::PrDraft,
        (Kind::MergeRequest, "opened" | "locked") => IssueState::PrOpen,
        _ => return None,
    })
}
