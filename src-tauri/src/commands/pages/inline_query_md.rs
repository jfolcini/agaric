//! Human-readable, roundtrip-safe markdown export/import for structured
//! inline query blocks.
//!
//! An inline query block stores its filter as `{{query v2:<base64url(JSON
//! FilterExpr)>}}` (see `src/lib/inline-query-spec.ts`). The base64url payload
//! is opaque in any external tool AND any tag/page ULIDs embedded inside the
//! encoded `FilterExpr` DANGLE after a re-import into a different vault (the
//! ids name the OLD vault's tag/page blocks). Pre-#2968 export emitted the
//! `v2:` token verbatim, so both problems shipped.
//!
//! This module makes export/import symmetric with the existing `#[ULID]` /
//! `[[ULID]]` / `((ULID))` reference handling:
//!
//! * **Export** (`rewrite_inline_queries_for_export`) decodes the stored
//!   `v2:` payload into the REAL [`FilterExpr`] type (the query engine's own
//!   type — no schema re-implementation), walks every ULID-bearing ref field,
//!   and resolves each ULID to its human-readable NAME using the SAME batched
//!   `tag_names` / `page_titles` maps the surrounding exporter already builds.
//!   It re-encodes the name-carrying spec under a `v2n:` (v2-with-names) marker
//!   and appends a plaintext, human-readable description, so the exported form
//!   is `{{query v2n:<base64url(names)> <description>}}`. The base64url machine
//!   payload survives the markdown pipeline byte-for-byte (its alphabet
//!   `A–Z a–z 0–9 - _` contains none of the serializer's escapable chars, and
//!   none of the `#[` / `[[` / `((` tokens the other rewrites key on), while the
//!   description carries the resolved names in plaintext for humans + external
//!   tools.
//!
//! * **Import** (`rewrite_inline_queries_for_import`) detects the `v2n:`
//!   form, decodes it, and remaps every embedded NAME back to the NEW vault's
//!   ULID via the same `resolved_page_links` / `resolved_tag_tokens` maps the
//!   inbound `[[Page]]` / `#tag` resolution passes already build (create-if-
//!   missing included — the query's referenced names are harvested into those
//!   passes via `query_tag_names` / `query_page_names`). It re-encodes the
//!   ULID-carrying spec back to the canonical `{{query v2:<base64url(ULIDs)>}}`
//!   form BEFORE the other rewrites run, so the LIVE editor representation is
//!   UNCHANGED — the readable form exists only inside the exported `.md` file.
//!
//! A ref that cannot be resolved degrades gracefully: on export an
//! unresolvable ULID is left in the machine payload (never surfaced as a raw
//! opaque token in the readable description — it simply keeps its id there); on
//! import an unresolvable name is left as a name, which the query engine treats
//! as a non-matching id (an empty result for that leaf) rather than a crash. A
//! corrupt/undecodable payload is left verbatim.

use std::collections::{BTreeSet, HashMap, HashSet};
use std::sync::LazyLock;

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use regex::Regex;

use agaric_store::filters::{
    FilterExpr, FilterPrimitive, PropertyPredicate, PropertyValue, Relation,
};
use agaric_store::query::SortKey;

/// The structured payload of a `v2:` inline query block. Mirrors the TS
/// `InlineQuerySpec` in `src/lib/inline-query-spec.ts`
/// (`{ filter, table?, columns?, sort?, filters? }`)
/// so a Rust-encoded payload is byte-compatible with the frontend decoder and
/// vice-versa. `filter` deserializes into the query engine's OWN
/// [`FilterExpr`] type, so no schema is re-implemented here.
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct InlineQuerySpec {
    pub filter: FilterExpr,
    /// Render matches as a table (vs. the default list). Omitted ⇒ `false`,
    /// matching the TS encoder which only emits `table` when `true`.
    #[serde(default)]
    pub table: bool,
    /// The table's columns in the order the user picked; absent ⇒ derived
    /// from the rows. Carried so an export/import round-trip keeps it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub columns: Option<Vec<String>>,
    /// The table's sort; absent ⇒ the engine's own order.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sort: Option<Vec<SortKey>>,
    /// What the table's headings filter by.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub filters: Option<Vec<ColumnFilter>>,
}

/// One filter of a table's heading, compiled by the frontend
/// (`src/lib/column-filter.ts`); read here for the pages it names.
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct ColumnFilter {
    pub column: String,
    pub op: String,
    pub values: Vec<String>,
}

/// Which resolution map a ref field routes through. The field POSITION in the
/// `FilterExpr` tree encodes the kind (a `Tag`'s id is always a tag; a
/// `ChildOf`'s parent / a `Ref` property value is a page/block), so export and
/// import never need an in-payload marker to tell tag refs from page refs.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum RefKind {
    Tag,
    Page,
}

/// Canonical stored form: `{{query v2:<base64url>}}` (what the live editor
/// writes and what export reads). Capture 1 is the whole `v2:<base64url>`
/// payload. The base64url alphabet has no `{`/`}`, so the token is unambiguous.
static EXPORT_QUERY_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\{\{query\s+(v2:[A-Za-z0-9_\-]+)\s*\}\}").expect("invalid inline-query export re")
});

/// Readable exported form: `{{query v2n:<base64url> <description>}}`. Capture 1
/// is the base64url machine payload (name-carrying spec); the `[^{}]*` swallows
/// the space + human description up to the closing `}}` (the description is
/// sanitized to contain no braces, so this never over-matches into a following
/// token).
static IMPORT_QUERY_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\{\{query\s+v2n:([A-Za-z0-9_\-]+)[^{}]*\}\}")
        .expect("invalid inline-query import re")
});

/// True for a canonical 26-char Crockford-base32 ULID (`[0-9A-Z]{26}`), matching
/// the `TAG_REF_RE` / `PAGE_LINK_RE` ULID class. Used to tell a raw
/// (unresolved) id from a human NAME sitting in a ref field.
fn is_ulid(s: &str) -> bool {
    s.len() == 26
        && s.bytes()
            .all(|b| b.is_ascii_digit() || b.is_ascii_uppercase())
}

// ── FilterExpr ref walk ───────────────────────────────────────────────────

/// Apply `f` to every ULID-bearing ref field in the tree, tagged by
/// [`RefKind`]. Recurses `And`/`Or` children, the `Not` child, and the nested
/// matchers of `HasParentMatching` and `Related`. The tree depth is bounded by the engine's own
/// `FilterExpr::MAX_DEPTH` for any payload that ran through the compiler; a
/// hand-crafted deeper payload would only over-recurse this read/rewrite (no
/// SQL), and is not a correctness concern here.
fn walk_refs<F: FnMut(RefKind, &mut String)>(expr: &mut FilterExpr, f: &mut F) {
    match expr {
        FilterExpr::Leaf { primitive } => walk_primitive(primitive, f),
        FilterExpr::And { children } | FilterExpr::Or { children } => {
            for child in children {
                walk_refs(child, f);
            }
        }
        FilterExpr::Not { child } => walk_refs(child, f),
    }
}

/// [`walk_refs`] over a whole spec: its filter, and the pages its table's
/// headings filter by, each written `[[id]]`.
fn walk_spec_refs<F: FnMut(RefKind, &mut String)>(spec: &mut InlineQuerySpec, f: &mut F) {
    walk_refs(&mut spec.filter, f);
    for value in spec
        .filters
        .iter_mut()
        .flatten()
        .flat_map(|c| &mut c.values)
    {
        if let Some(page) = value.strip_prefix("[[").and_then(|v| v.strip_suffix("]]")) {
            let mut page = page.to_owned();
            f(RefKind::Page, &mut page);
            *value = format!("[[{page}]]");
        }
    }
}

/// What a page field holds for the page its query is on (`THIS_PAGE` in
/// `property-value.ts`): a word, not a page of that name.
const THIS_PAGE: &str = "this-page";

fn walk_primitive<F: FnMut(RefKind, &mut String)>(p: &mut FilterPrimitive, f: &mut F) {
    let mut page = |id: &mut String| {
        if id != THIS_PAGE {
            f(RefKind::Page, id);
        }
    };
    match p {
        // Tag identity fields carry a TAG ULID.
        FilterPrimitive::Tag { tag }
        | FilterPrimitive::TagOrRef { tag }
        | FilterPrimitive::TagUnder { tag } => f(RefKind::Tag, tag),
        // Structural / relational fields carry a BLOCK ULID (a page, in the
        // common case) — routed through the page-title map.
        FilterPrimitive::ChildOf { parent } => page(parent),
        FilterPrimitive::LinksTo { target } => page(target),
        FilterPrimitive::LinkedFrom { source } => page(source),
        // A `HasProperty` predicate whose value is a `Ref` carries a block ref.
        FilterPrimitive::HasProperty { predicate, .. } => {
            if let Some(PropertyValue::Ref { value }) = predicate_value_mut(predicate) {
                page(value);
            }
        }
        // Every other primitive carries no cross-vault ULID ref of its own (globs,
        // dates, priorities, states, block types, snippet/regex toggles, `Space`).
        _ => {
            if let Some(matcher) = p.matcher_mut() {
                walk_refs(matcher, f);
            }
        }
    }
}

/// The mutable `PropertyValue` operand of a comparison predicate, or `None` for
/// the value-less `Exists` / `NotExists` and a range, which holds no reference.
fn predicate_value_mut(p: &mut PropertyPredicate) -> Option<&mut PropertyValue> {
    match p {
        PropertyPredicate::Eq { value }
        | PropertyPredicate::Ne { value }
        | PropertyPredicate::Lt { value }
        | PropertyPredicate::Gt { value }
        | PropertyPredicate::Lte { value }
        | PropertyPredicate::Gte { value }
        | PropertyPredicate::Contains { value }
        | PropertyPredicate::StartsWith { value } => Some(value),
        PropertyPredicate::Exists
        | PropertyPredicate::NotExists
        | PropertyPredicate::Between { .. } => None,
    }
}

// ── codec ─────────────────────────────────────────────────────────────────

/// Decode a stored `v2:<base64url>` payload into a spec (ULIDs in ref fields).
pub fn decode_v2(payload: &str) -> Option<InlineQuerySpec> {
    let b64 = payload.strip_prefix("v2:")?;
    decode_b64(b64)
}

/// Decode a `v2n:` base64url token into a spec (NAMES in ref fields).
fn decode_v2n(b64: &str) -> Option<InlineQuerySpec> {
    decode_b64(b64)
}

fn decode_b64(b64: &str) -> Option<InlineQuerySpec> {
    let bytes = URL_SAFE_NO_PAD.decode(b64).ok()?;
    serde_json::from_slice(&bytes).ok()
}

fn encode_spec_b64(spec: &InlineQuerySpec) -> Option<String> {
    let json = serde_json::to_vec(spec).ok()?;
    Some(URL_SAFE_NO_PAD.encode(json))
}

/// Encode a spec into the canonical stored `v2:<base64url>` payload.
pub fn encode_v2(spec: &InlineQuerySpec) -> Option<String> {
    Some(format!("v2:{}", encode_spec_b64(spec)?))
}

// ── human-readable description ────────────────────────────────────────────

/// Render a one-line, best-effort human description of a (name-carrying)
/// filter tree. Not re-parsed on import (the `v2n:` base64 is the machine
/// payload) — it exists purely so the exported markdown carries the resolved
/// tag/page NAMES in plaintext for humans and external tools.
///
/// `page_titles` resolves a `Space` primitive's `space_id` to its name (#3027
/// Part B): a space is stored as a `page`-type block (see
/// `insert_space_block`), so it is the SAME map the exporter already builds
/// for `[[Page]]` / `child-of:` resolution — `describe`/`describe_primitive`
/// never mutate the filter tree (unlike `walk_refs`), so `space_id` reaches
/// here as the raw, un-substituted id and must be looked up explicitly rather
/// than read off `readable_ref`.
fn describe(expr: &FilterExpr, page_titles: &HashMap<String, String>) -> String {
    match expr {
        FilterExpr::Leaf { primitive } => describe_primitive(primitive, page_titles),
        FilterExpr::And { children } => join_children(children, " AND ", page_titles),
        FilterExpr::Or { children } => join_children(children, " OR ", page_titles),
        FilterExpr::Not { child } => format!("NOT {}", describe(child, page_titles)),
    }
}

fn join_children(
    children: &[FilterExpr],
    sep: &str,
    page_titles: &HashMap<String, String>,
) -> String {
    let parts: Vec<String> = children.iter().map(|c| describe(c, page_titles)).collect();
    match parts.len() {
        0 => String::new(),
        1 => parts.into_iter().next().unwrap_or_default(),
        _ => format!("({})", parts.join(sep)),
    }
}

/// Neutralize markdown link/tag token boundaries in a resolved ref NAME
/// before it is folded into the plaintext description (#3027 Part C). The
/// description sits in RAW block content, and the importer's
/// `collect_inbound_page_link_bodies` / `collect_inbound_tag_names` scan that
/// raw content for `[[…]]` (`HUMAN_PAGE_LINK_RE`) and `#word` /
/// `#[[…]]` (`HUMAN_TAG_RE` / `HUMAN_MULTIWORD_TAG_RE`) tokens BEFORE the
/// query token is consumed — a page/tag whose title literally contains one of
/// those sequences could otherwise spawn a spurious orphan page/tag on
/// re-import, and a title containing `#` can be mangled by
/// `split_wikilink_anchor`. Every one of those regexes requires an exact
/// ADJACENT pair (`[[`, `]]`) or a `#` directly followed by a word char with
/// no separator, so inserting a single space at each such boundary is enough
/// to break the match while keeping the name legible (unlike stripping the
/// characters outright). Simple/common names (no `[`, `]`, `#`) are returned
/// unchanged.
fn neutralize_ref_name(name: &str) -> String {
    if !name.contains(['[', ']', '#']) {
        return name.to_string();
    }
    let mut out = String::with_capacity(name.len() + 4);
    let mut chars = name.chars().peekable();
    while let Some(c) = chars.next() {
        out.push(c);
        match c {
            '[' if chars.peek() == Some(&'[') => out.push(' '),
            ']' if chars.peek() == Some(&']') => out.push(' '),
            '#' if chars
                .peek()
                .is_some_and(|n| n.is_alphanumeric() || *n == '_') =>
            {
                out.push(' ');
            }
            _ => {}
        }
    }
    out
}

/// Render a ref value for the human description: its resolved NAME
/// (neutralized so it cannot re-parse as a link/tag token, #3027 Part C), or a
/// clearly-marked `(unresolved)` when the value is still a raw ULID (its target
/// could not be resolved to a name — a deleted/dangling ref). Never surfaces a
/// bare opaque id in the readable output.
fn readable_ref(value: &str) -> String {
    if is_ulid(value) {
        "(unresolved)".to_string()
    } else {
        neutralize_ref_name(value)
    }
}

fn describe_primitive(p: &FilterPrimitive, page_titles: &HashMap<String, String>) -> String {
    match p {
        FilterPrimitive::Tag { tag } | FilterPrimitive::TagOrRef { tag } => {
            format!("tag:{}", readable_ref(tag))
        }
        FilterPrimitive::TagUnder { tag } => format!("under:{}", readable_ref(tag)),
        FilterPrimitive::ChildOf { parent } => format!("child-of:{}", readable_ref(parent)),
        FilterPrimitive::LinksTo { target } => format!("links-to:{}", readable_ref(target)),
        FilterPrimitive::LinkedFrom { source } => format!("linked-from:{}", readable_ref(source)),
        FilterPrimitive::PathGlob { pattern, exclude } => {
            format!("{}path:{pattern}", if *exclude { "not-" } else { "" })
        }
        // #3027 Part B — a `Space` primitive's `space_id` is never rewritten
        // by `walk_refs` (it must survive export/import as the literal id in
        // the machine payload, see `walk_primitive`), so it reaches this
        // description arm as the raw, un-substituted id. Resolve it directly
        // against `page_titles` (a space is a `page`-type block) rather than
        // via `readable_ref`, and never surface the bare `space_id` — mirror
        // the same "(unresolved)" fallback used everywhere else.
        FilterPrimitive::Space { space_id } => format!(
            "space:{}",
            page_titles.get(space_id).map_or_else(
                || "(unresolved)".to_string(),
                |name| neutralize_ref_name(name)
            )
        ),
        FilterPrimitive::State { values, .. } => format!("state:{}", values.join(",")),
        FilterPrimitive::Priority { values, .. } => format!("priority:{}", values.join(",")),
        FilterPrimitive::BlockType { values, .. } => format!("block-type:{}", values.join(",")),
        FilterPrimitive::HasProperty { key, predicate } => describe_property(key, predicate),
        FilterPrimitive::HasParentMatching { matcher } => {
            format!("has-parent-matching:[{}]", describe(matcher, page_titles))
        }
        FilterPrimitive::Related { by, matcher } => {
            let word = match by {
                Relation::Page => "on-page".to_string(),
                Relation::LinksTo => "links-to".to_string(),
                Relation::LinkedFrom => "linked-from".to_string(),
                Relation::Below => "below".to_string(),
                Relation::Property { key } => format!("prop:{key}"),
            };
            format!("{word}:[{}]", describe(matcher, page_titles))
        }
        // Dates / search toggles / structural markers: the allowed-key token is
        // a fine label (carries no cross-vault ref).
        other => other.allowed_key().to_string(),
    }
}

fn describe_property(key: &str, predicate: &PropertyPredicate) -> String {
    match predicate {
        PropertyPredicate::Exists => format!("has-property:{key}"),
        PropertyPredicate::NotExists => format!("not-has-property:{key}"),
        PropertyPredicate::Between { from, to } => format!(
            "{key}={}..{}",
            property_value_str(from),
            property_value_str(to)
        ),
        _ => match predicate_value(predicate) {
            Some(v) => format!("{key}={}", property_value_str(v)),
            None => format!("has-property:{key}"),
        },
    }
}

fn predicate_value(p: &PropertyPredicate) -> Option<&PropertyValue> {
    match p {
        PropertyPredicate::Eq { value }
        | PropertyPredicate::Ne { value }
        | PropertyPredicate::Lt { value }
        | PropertyPredicate::Gt { value }
        | PropertyPredicate::Lte { value }
        | PropertyPredicate::Gte { value }
        | PropertyPredicate::Contains { value }
        | PropertyPredicate::StartsWith { value } => Some(value),
        PropertyPredicate::Exists
        | PropertyPredicate::NotExists
        | PropertyPredicate::Between { .. } => None,
    }
}

fn property_value_str(v: &PropertyValue) -> String {
    match v {
        PropertyValue::Text { value } | PropertyValue::Date { value } => value.clone(),
        PropertyValue::DatetimeDay(day) => day.day.clone(),
        // A `Ref` value is a block ULID — mark it when unresolved so no raw
        // opaque id reaches the readable description.
        PropertyValue::Ref { value } => readable_ref(value),
        PropertyValue::Num { value } => format!("{value}"),
    }
}

/// Strip braces / newlines from a description so it can sit inside a
/// `{{query … <desc>}}` token without breaking the delimiter or the
/// single-line block grammar. Collapses whitespace runs.
fn sanitize_desc(desc: &str) -> String {
    let cleaned: String = desc
        .chars()
        .map(|c| match c {
            '{' | '}' | '\n' | '\r' | '\t' => ' ',
            other => other,
        })
        .collect();
    cleaned.split_whitespace().collect::<Vec<_>>().join(" ")
}

// ── export ────────────────────────────────────────────────────────────────

/// Collect the tag/page ULIDs embedded in every `v2:` inline query in
/// `content` into `out`, so the exporter's batched title-resolution query
/// (which otherwise only sees `#[ULID]` / `[[ULID]]` plaintext tokens) also
/// loads the names for query-embedded refs.
///
/// Also folds in every `Space` primitive's `space_id` (#3027 Part B): a space
/// is stored as a `page`-type block (see `insert_space_block`), so adding its
/// id to the SAME set the caller resolves via the existing tag/page batched
/// query lets `describe_primitive` resolve a space NAME from `page_titles`
/// for the human description — without touching `walk_refs`/`walk_primitive`,
/// since a `Space`'s raw id must never be rewritten in the machine payload.
pub(crate) fn collect_export_ref_ulids(content: &str, out: &mut HashSet<String>) {
    if !content.contains("{{query") {
        return;
    }
    for caps in EXPORT_QUERY_RE.captures_iter(content) {
        if let Some(mut spec) = decode_v2(&caps[1]) {
            walk_spec_refs(&mut spec, &mut |_kind, s| {
                if is_ulid(s) {
                    out.insert(s.clone());
                }
            });
            collect_space_ulids(&spec.filter, out);
        }
    }
}

/// Collect every `Space` primitive's `space_id` in `expr` into `out` when it
/// looks like a ULID. Read-only counterpart to `walk_refs` (which
/// deliberately skips `Space` — see `walk_primitive`) used ONLY to feed the
/// description's name resolution; never mutates `expr`.
fn collect_space_ulids(expr: &FilterExpr, out: &mut HashSet<String>) {
    match expr {
        FilterExpr::Leaf {
            primitive: FilterPrimitive::Space { space_id },
        } => {
            if is_ulid(space_id) {
                out.insert(space_id.clone());
            }
        }
        FilterExpr::Leaf {
            primitive: FilterPrimitive::HasParentMatching { matcher },
        } => collect_space_ulids(matcher, out),
        FilterExpr::Leaf { .. } => {}
        FilterExpr::And { children } | FilterExpr::Or { children } => {
            for child in children {
                collect_space_ulids(child, out);
            }
        }
        FilterExpr::Not { child } => collect_space_ulids(child, out),
    }
}

/// Rewrite every stored `{{query v2:<base64(ULIDs)>}}` token in `content` into
/// the human-readable, roundtrip-safe `{{query v2n:<base64(names)> <desc>}}`
/// form, resolving embedded tag/page ULIDs via `tag_names` / `page_titles`. A
/// ULID absent from both maps (deleted / non-page block target) keeps its id in
/// the machine payload; a corrupt payload is left verbatim.
pub(crate) fn rewrite_inline_queries_for_export(
    content: &str,
    tag_names: &HashMap<String, String>,
    page_titles: &HashMap<String, String>,
) -> String {
    if !content.contains("{{query") {
        return content.to_string();
    }
    EXPORT_QUERY_RE
        .replace_all(content, |caps: &regex::Captures| {
            let whole = caps[0].to_string();
            let Some(mut spec) = decode_v2(&caps[1]) else {
                return whole;
            };
            walk_spec_refs(&mut spec, &mut |kind, s| {
                if !is_ulid(s) {
                    return;
                }
                let name = match kind {
                    RefKind::Tag => tag_names.get(s.as_str()),
                    RefKind::Page => page_titles.get(s.as_str()),
                };
                if let Some(n) = name {
                    *s = n.clone();
                }
            });
            let desc = sanitize_desc(&describe(&spec.filter, page_titles));
            match encode_spec_b64(&spec) {
                Some(b64) if desc.is_empty() => format!("{{{{query v2n:{b64}}}}}"),
                Some(b64) => format!("{{{{query v2n:{b64} {desc}}}}}"),
                None => whole,
            }
        })
        .into_owned()
}

// ── import ────────────────────────────────────────────────────────────────

/// The DISTINCT tag NAMES referenced by `v2n:` inline queries across `blocks`,
/// for the inbound-tag resolve-or-create pre-pass to create + map.
pub(crate) fn query_tag_names(blocks: &[agaric_engine::import::ParsedBlock]) -> Vec<String> {
    collect_query_names(blocks, RefKind::Tag)
}

/// The DISTINCT page NAMES referenced by `v2n:` inline queries across `blocks`,
/// for the inbound page-link resolve-or-create pre-pass to create + map.
pub(crate) fn query_page_names(blocks: &[agaric_engine::import::ParsedBlock]) -> Vec<String> {
    collect_query_names(blocks, RefKind::Page)
}

fn collect_query_names(
    blocks: &[agaric_engine::import::ParsedBlock],
    want: RefKind,
) -> Vec<String> {
    let mut set: BTreeSet<String> = BTreeSet::new();
    for block in blocks {
        if !block.content.contains("{{query") {
            continue;
        }
        for caps in IMPORT_QUERY_RE.captures_iter(&block.content) {
            if let Some(mut spec) = decode_v2n(&caps[1]) {
                walk_spec_refs(&mut spec, &mut |kind, s| {
                    if kind == want && !is_ulid(s) && !s.is_empty() {
                        set.insert(s.clone());
                    }
                });
            }
        }
    }
    set.into_iter().collect()
}

/// Rewrite every `{{query v2n:<base64(names)> <desc>}}` token in `content` back
/// to the canonical stored `{{query v2:<base64(ULIDs)>}}` form, remapping
/// embedded NAMES to the new vault's ULIDs via `resolved_page_links` /
/// `resolved_tag_tokens`. A name absent from its map is left as a name (the
/// engine treats it as a non-matching id — an empty leaf, never a crash); a
/// corrupt payload is left verbatim. Runs BEFORE the `[[Page]]` / `#tag`
/// rewrites so the resulting base64 token is inert for them.
pub(crate) fn rewrite_inline_queries_for_import(
    content: &str,
    resolved_page_links: &HashMap<String, String>,
    resolved_tag_tokens: &HashMap<String, String>,
) -> String {
    if !content.contains("{{query") {
        return content.to_string();
    }
    IMPORT_QUERY_RE
        .replace_all(content, |caps: &regex::Captures| {
            let whole = caps[0].to_string();
            let Some(mut spec) = decode_v2n(&caps[1]) else {
                return whole;
            };
            walk_spec_refs(&mut spec, &mut |kind, s| {
                if is_ulid(s) {
                    return;
                }
                let mapped = match kind {
                    RefKind::Tag => resolved_tag_tokens.get(s.as_str()),
                    RefKind::Page => resolved_page_links.get(s.as_str()),
                };
                if let Some(id) = mapped {
                    *s = id.clone();
                }
            });
            match encode_v2(&spec) {
                Some(v2) => format!("{{{{query {v2}}}}}"),
                None => whole,
            }
        })
        .into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tag_leaf(id: &str) -> FilterExpr {
        FilterExpr::Leaf {
            primitive: FilterPrimitive::Tag {
                tag: id.to_string(),
            },
        }
    }

    fn stored_v2(filter: FilterExpr) -> String {
        let spec = InlineQuerySpec {
            filter,
            table: false,
            columns: None,
            sort: None,
            filters: None,
        };
        format!("{{{{query {}}}}}", encode_v2(&spec).unwrap())
    }

    const TAG_ULID: &str = "01TAG00000000000000000TAG1";
    const PAGE_ULID: &str = "01PAGE0000000000000000PAG1";

    #[test]
    fn is_ulid_recognizes_crockford_shape() {
        assert!(is_ulid(TAG_ULID));
        assert!(!is_ulid("rust")); // a name
        assert!(!is_ulid("01tag00000000000000000tag1")); // lowercase
        assert!(!is_ulid("01TAG")); // too short
    }

    #[test]
    fn export_replaces_tag_ulid_with_name_and_is_readable() {
        let content = format!("prefix {} suffix", stored_v2(tag_leaf(TAG_ULID)));
        let tag_names = HashMap::from([(TAG_ULID.to_string(), "rust".to_string())]);
        let out = rewrite_inline_queries_for_export(&content, &tag_names, &HashMap::new());

        // NON-TAUTOLOGY: the original opaque `v2:` payload must be gone.
        assert!(!out.contains("v2:"), "opaque v2 payload survived: {out}");
        assert!(out.contains("v2n:"), "expected the names marker: {out}");
        // Human-readable: the resolved NAME appears in plaintext.
        assert!(out.contains("tag:rust"), "expected readable desc: {out}");
        // The raw tag ULID must not appear as a plaintext description token.
        assert!(
            !out.contains(&format!("tag:{TAG_ULID}")),
            "raw ULID leaked into desc: {out}"
        );
        // Surrounding text preserved.
        assert!(out.starts_with("prefix ") && out.ends_with(" suffix"));
    }

    #[test]
    fn export_keeps_unresolved_ulid_in_payload_not_in_desc() {
        // A ULID with no entry in either map (deleted target): the desc keeps
        // the id (best-effort), but nothing crashes and the token still becomes
        // the readable `v2n:` form.
        let content = stored_v2(tag_leaf(TAG_ULID));
        let out = rewrite_inline_queries_for_export(&content, &HashMap::new(), &HashMap::new());
        assert!(out.contains("v2n:"), "still emits names form: {out}");
        // The readable description must NOT surface the bare opaque ULID; it is
        // marked unresolved instead.
        assert!(
            out.contains("tag:(unresolved)"),
            "expected unresolved marker: {out}"
        );
        assert!(
            !out.contains(&format!("tag:{TAG_ULID}")),
            "raw ULID must not reach the description: {out}"
        );
    }

    #[test]
    fn import_remaps_name_back_to_new_ulid_roundtrip() {
        // Export with a name map, then import with a fresh-vault name→id map.
        let content = stored_v2(tag_leaf(TAG_ULID));
        let tag_names = HashMap::from([(TAG_ULID.to_string(), "rust".to_string())]);
        let exported = rewrite_inline_queries_for_export(&content, &tag_names, &HashMap::new());

        const NEW_TAG: &str = "01NEWTAG000000000000NEW01";
        let resolved_tag_tokens = HashMap::from([("rust".to_string(), NEW_TAG.to_string())]);
        let imported =
            rewrite_inline_queries_for_import(&exported, &HashMap::new(), &resolved_tag_tokens);

        // Back to the canonical stored form, now targeting the NEW vault's tag.
        assert!(
            imported.contains("v2:"),
            "expected canonical v2 form: {imported}"
        );
        assert!(
            !imported.contains("v2n:"),
            "names form must be gone: {imported}"
        );
        let payload = imported
            .strip_prefix("{{query ")
            .and_then(|s| s.strip_suffix("}}"))
            .unwrap();
        let spec = decode_v2(payload).expect("decodes");
        match spec.filter {
            FilterExpr::Leaf {
                primitive: FilterPrimitive::Tag { tag },
            } => assert_eq!(tag, NEW_TAG, "ref must remap to the new vault's tag id"),
            other => panic!("unexpected filter: {other:?}"),
        }
        // The OLD vault's ULID must not survive the roundtrip.
        assert!(!imported.contains(TAG_ULID), "old ULID leaked: {imported}");
    }

    /// The stored `{{query v2:…}}` token for a raw JSON spec, so a test can
    /// carry a field a Rust round-trip might drop.
    fn stored_v2_json(spec: &serde_json::Value) -> String {
        let b64 = URL_SAFE_NO_PAD.encode(serde_json::to_vec(spec).unwrap());
        format!("{{{{query v2:{b64}}}}}")
    }

    fn payload_json(stored: &str) -> serde_json::Value {
        let b64 = stored
            .strip_prefix("{{query v2:")
            .and_then(|s| s.strip_suffix("}}"))
            .unwrap();
        serde_json::from_slice(&URL_SAFE_NO_PAD.decode(b64).unwrap()).unwrap()
    }

    fn export_then_import(stored: &str) -> String {
        let tag_names = HashMap::from([(TAG_ULID.to_string(), "rust".to_string())]);
        let exported = rewrite_inline_queries_for_export(stored, &tag_names, &HashMap::new());
        let resolved_tag_tokens = HashMap::from([("rust".to_string(), TAG_ULID.to_string())]);
        rewrite_inline_queries_for_import(&exported, &HashMap::new(), &resolved_tag_tokens)
    }

    #[test]
    fn export_import_roundtrip_keeps_the_chosen_table_columns() {
        let mut spec = payload_json(&stored_v2(tag_leaf(TAG_ULID)));
        spec["columns"] = serde_json::json!(["due_date", "owner"]);
        let imported = export_then_import(&stored_v2_json(&spec));
        assert_eq!(
            payload_json(&imported)["columns"],
            serde_json::json!(["due_date", "owner"]),
            "columns dropped: {imported}"
        );
    }

    fn property_leaf(key: &str, predicate: PropertyPredicate) -> FilterExpr {
        FilterExpr::Leaf {
            primitive: FilterPrimitive::HasProperty {
                key: key.to_string(),
                predicate,
            },
        }
    }

    /// *This page* names no page: an import of it makes none, and finds the new one.
    #[test]
    fn this_page_is_a_word_through_export_and_import() {
        let this_page = || THIS_PAGE.to_string();
        let value = PropertyValue::Ref { value: this_page() };
        let stored = stored_v2(FilterExpr::And {
            children: vec![
                FilterExpr::Leaf {
                    primitive: FilterPrimitive::LinksTo {
                        target: this_page(),
                    },
                },
                FilterExpr::Leaf {
                    primitive: FilterPrimitive::LinkedFrom {
                        source: this_page(),
                    },
                },
                property_leaf("owner", PropertyPredicate::Eq { value }),
            ],
        });
        let exported = rewrite_inline_queries_for_export(&stored, &HashMap::new(), &HashMap::new());
        let blocks = agaric_engine::import::parse_pasted_text(&exported);
        assert_eq!(query_page_names(&blocks), Vec::<String>::new());
        // A page of that name in the vault is not the one meant.
        let pages = HashMap::from([(this_page(), PAGE_ULID.to_string())]);
        assert_eq!(
            rewrite_inline_queries_for_import(&blocks[0].content, &pages, &HashMap::new()),
            stored
        );
    }

    /// The page a property filter holds goes out by its title and comes back as
    /// the page of that title in the other vault.
    #[test]
    fn export_import_roundtrip_remaps_the_page_a_property_filter_holds() {
        const NEW_PAGE: &str = "01NEWPAGE00000000000NEWPG1";
        let owned_by = |page: &str| {
            let value = PropertyValue::Ref {
                value: page.to_string(),
            };
            stored_v2(property_leaf("owner", PropertyPredicate::Eq { value }))
        };
        let titles = HashMap::from([(PAGE_ULID.to_string(), "Roadmap".to_string())]);
        let exported =
            rewrite_inline_queries_for_export(&owned_by(PAGE_ULID), &HashMap::new(), &titles);
        assert!(exported.ends_with(" owner=Roadmap}}"), "{exported}");

        let pages = HashMap::from([("Roadmap".to_string(), NEW_PAGE.to_string())]);
        assert_eq!(
            rewrite_inline_queries_for_import(&exported, &pages, &HashMap::new()),
            owned_by(NEW_PAGE)
        );
    }

    #[test]
    fn a_property_filter_is_described_by_its_key_and_what_it_compares_with() {
        let date = |value: &str| PropertyValue::Date {
            value: value.to_string(),
        };
        let between = PropertyPredicate::Between {
            from: date("2026-01-01"),
            to: date("2026-01-31"),
        };
        for (predicate, expected) in [
            (PropertyPredicate::Exists, "has-property:start"),
            (PropertyPredicate::NotExists, "not-has-property:start"),
            (between, "start=2026-01-01..2026-01-31"),
        ] {
            assert_eq!(
                describe(&property_leaf("start", predicate), &HashMap::new()),
                expected
            );
        }
    }

    #[test]
    fn export_import_roundtrip_keeps_the_table_sort() {
        let mut spec = payload_json(&stored_v2(tag_leaf(TAG_ULID)));
        spec["sort"] = serde_json::json!([
            {"source": {"type": "Property", "key": "rating"}, "desc": true},
            {"source": {"type": "Column", "name": "dueDate"}, "desc": false},
        ]);
        let imported = export_then_import(&stored_v2_json(&spec));
        assert_eq!(payload_json(&imported)["sort"], spec["sort"]);
    }

    #[test]
    fn a_page_a_heading_filters_by_is_exported_by_name_and_imported_as_the_new_page() {
        let mut spec = payload_json(&stored_v2(tag_leaf(TAG_ULID)));
        let filters = |page: &str| {
            serde_json::json!([
                {"column": "author", "op": "page", "values": [format!("[[{page}]]")]},
                {"column": "rating", "op": "gte", "values": ["4"]},
            ])
        };
        spec["filters"] = filters(PAGE_ULID);
        let stored = stored_v2_json(&spec);

        let mut asked = HashSet::new();
        collect_export_ref_ulids(&stored, &mut asked);
        assert!(asked.contains(PAGE_ULID), "its title is never looked up");

        let titles = HashMap::from([(PAGE_ULID.to_string(), "Ada [L]".to_string())]);
        let exported = rewrite_inline_queries_for_export(&stored, &HashMap::new(), &titles);
        const NEW_PAGE: &str = "01NEWPAGE00000000000000PG1";
        let pages = HashMap::from([("Ada [L]".to_string(), NEW_PAGE.to_string())]);
        let imported = rewrite_inline_queries_for_import(&exported, &pages, &HashMap::new());
        assert_eq!(payload_json(&imported)["filters"], filters(NEW_PAGE));
    }

    #[test]
    fn export_import_roundtrip_leaves_a_spec_without_columns_byte_identical() {
        let filter = serde_json::to_string(&tag_leaf(TAG_ULID)).unwrap();
        let json = format!(r#"{{"filter":{filter},"table":false}}"#);
        let stored = format!("{{{{query v2:{}}}}}", URL_SAFE_NO_PAD.encode(json));
        assert_eq!(export_then_import(&stored), stored);
    }

    #[test]
    fn import_leaves_unresolved_name_as_name() {
        let content = stored_v2(tag_leaf(TAG_ULID));
        let tag_names = HashMap::from([(TAG_ULID.to_string(), "ghost".to_string())]);
        let exported = rewrite_inline_queries_for_export(&content, &tag_names, &HashMap::new());
        // Empty resolve maps ⇒ name kept; still a valid v2 payload, no crash.
        let imported =
            rewrite_inline_queries_for_import(&exported, &HashMap::new(), &HashMap::new());
        let payload = imported
            .strip_prefix("{{query ")
            .and_then(|s| s.strip_suffix("}}"))
            .unwrap();
        let spec = decode_v2(payload).expect("decodes");
        match spec.filter {
            FilterExpr::Leaf {
                primitive: FilterPrimitive::Tag { tag },
            } => assert_eq!(tag, "ghost", "unresolved name kept verbatim"),
            other => panic!("unexpected filter: {other:?}"),
        }
    }

    #[test]
    fn collect_export_ulids_gathers_embedded_refs() {
        let content = stored_v2(FilterExpr::And {
            children: vec![
                tag_leaf(TAG_ULID),
                FilterExpr::Leaf {
                    primitive: FilterPrimitive::ChildOf {
                        parent: PAGE_ULID.to_string(),
                    },
                },
            ],
        });
        let mut set = HashSet::new();
        collect_export_ref_ulids(&content, &mut set);
        assert!(set.contains(TAG_ULID));
        assert!(set.contains(PAGE_ULID));
    }

    #[test]
    fn corrupt_payload_left_verbatim() {
        let content = "{{query v2:!!!not-base64!!!}}";
        // `!` is outside the export regex's base64url class, so the token never
        // matches → returned unchanged (no panic).
        let out = rewrite_inline_queries_for_export(content, &HashMap::new(), &HashMap::new());
        assert_eq!(out, content);
    }

    #[test]
    fn page_kind_ref_roundtrips_via_page_map() {
        let content = stored_v2(FilterExpr::Leaf {
            primitive: FilterPrimitive::ChildOf {
                parent: PAGE_ULID.to_string(),
            },
        });
        let page_titles = HashMap::from([(PAGE_ULID.to_string(), "My Page".to_string())]);
        let exported = rewrite_inline_queries_for_export(&content, &HashMap::new(), &page_titles);
        assert!(
            exported.contains("child-of:My Page"),
            "readable: {exported}"
        );

        const NEW_PAGE: &str = "01NEWPAGE00000000000NEW01";
        let resolved_page_links = HashMap::from([("My Page".to_string(), NEW_PAGE.to_string())]);
        let imported =
            rewrite_inline_queries_for_import(&exported, &resolved_page_links, &HashMap::new());
        let payload = imported
            .strip_prefix("{{query ")
            .and_then(|s| s.strip_suffix("}}"))
            .unwrap();
        let spec = decode_v2(payload).unwrap();
        match spec.filter {
            FilterExpr::Leaf {
                primitive: FilterPrimitive::ChildOf { parent },
            } => assert_eq!(parent, NEW_PAGE),
            other => panic!("unexpected: {other:?}"),
        }
    }

    // ── #3027 Part B — Space primitive must never surface a raw opaque id ──

    const SPACE_ULID: &str = "01SPACE000000000000000SPC1";

    fn space_leaf(id: &str) -> FilterExpr {
        FilterExpr::Leaf {
            primitive: FilterPrimitive::Space {
                space_id: id.to_string(),
            },
        }
    }

    #[test]
    fn export_resolves_space_primitive_to_name() {
        let content = stored_v2(space_leaf(SPACE_ULID));
        let page_titles = HashMap::from([(SPACE_ULID.to_string(), "Work".to_string())]);
        let out = rewrite_inline_queries_for_export(&content, &HashMap::new(), &page_titles);

        // NON-TAUTOLOGY: with the raw `format!("space:{space_id}")` (pre-fix),
        // this would read "space:01SPACE..." instead — the resolved NAME must
        // appear in the plaintext description.
        assert!(
            out.contains("space:Work"),
            "expected resolved space name: {out}"
        );
        // The raw opaque space id must never leak into the readable desc.
        assert!(
            !out.contains(&format!("space:{SPACE_ULID}")),
            "raw space id leaked into desc: {out}"
        );

        // The machine (base64url) payload is UNTOUCHED: `space_id` must decode
        // back to the original raw id, never the resolved name — a `Space`
        // ref is intentionally excluded from `walk_refs`'s name-substitution
        // (see `walk_primitive`), unlike `Tag`/`ChildOf`/etc.
        let payload = IMPORT_QUERY_RE
            .captures(&out)
            .expect("v2n token present")
            .get(1)
            .unwrap()
            .as_str();
        let spec = decode_v2n(payload).expect("decodes");
        match spec.filter {
            FilterExpr::Leaf {
                primitive: FilterPrimitive::Space { space_id },
            } => assert_eq!(
                space_id, SPACE_ULID,
                "machine payload space_id must stay raw"
            ),
            other => panic!("unexpected filter: {other:?}"),
        }
    }

    #[test]
    fn export_marks_unknown_space_unresolved_never_raw_id() {
        let content = stored_v2(space_leaf(SPACE_ULID));
        // Empty `page_titles` ⇒ the space id cannot be resolved.
        let out = rewrite_inline_queries_for_export(&content, &HashMap::new(), &HashMap::new());

        // NON-TAUTOLOGY: pre-fix this would read "space:01SPACE...".
        assert!(
            out.contains("space:(unresolved)"),
            "expected unresolved marker: {out}"
        );
        assert!(
            !out.contains(&format!("space:{SPACE_ULID}")),
            "raw opaque space id must never reach the description: {out}"
        );
    }

    // ── #3027 Part C — adversarial ref names must not re-parse as refs ─────

    const ADVERSARIAL_PAGE_ULID: &str = "01ADVP00000000000000000PG1";
    const ADVERSARIAL_TAG_ULID: &str = "01ADVT00000000000000000TG1";

    #[test]
    fn export_neutralizes_page_link_syntax_in_adversarial_title() {
        // A page titled with a literal `[[...]]` wiki-link sequence.
        let filter = FilterExpr::Leaf {
            primitive: FilterPrimitive::ChildOf {
                parent: ADVERSARIAL_PAGE_ULID.to_string(),
            },
        };
        let content = stored_v2(filter);
        let page_titles = HashMap::from([(
            ADVERSARIAL_PAGE_ULID.to_string(),
            "Evil[[Injected]]Name".to_string(),
        )]);
        let out = rewrite_inline_queries_for_export(&content, &HashMap::new(), &page_titles);

        // NON-TAUTOLOGY: pre-fix, `readable_ref` returns the name verbatim and
        // this exact adversarial substring would survive unneutralized.
        assert!(
            !out.contains("[[Injected]]"),
            "adversarial [[...]] survived unneutralized: {out}"
        );
        // Mirrors the importer's own page-link regex (`HUMAN_PAGE_LINK_RE` in
        // markdown.rs, duplicated here to avoid a cross-module dependency on a
        // private static): the neutralized description must not re-parse as a
        // page link (which would spawn a spurious orphan page on import).
        let human_page_link_re = Regex::new(r"\[\[([^\]\n]+?)\]\]").unwrap();
        assert!(
            !human_page_link_re.is_match(&out),
            "description re-parses as a page link: {out}"
        );
        // Still legible: the underlying text survives, just de-fanged.
        assert!(out.contains("Evil") && out.contains("Injected") && out.contains("Name"));
    }

    #[test]
    fn export_neutralizes_bare_tag_syntax_in_adversarial_title() {
        // A tag/page titled with a literal leading `#word` sequence.
        let content = stored_v2(tag_leaf(ADVERSARIAL_TAG_ULID));
        let tag_names = HashMap::from([(ADVERSARIAL_TAG_ULID.to_string(), "#urgent".to_string())]);
        let out = rewrite_inline_queries_for_export(&content, &tag_names, &HashMap::new());

        // NON-TAUTOLOGY: pre-fix this would read "tag:#urgent" verbatim.
        assert!(
            !out.contains("tag:#urgent"),
            "adversarial #tag survived unneutralized: {out}"
        );
        // The importer's OWN bare-tag regex, not a hand-copy of it.
        // This assertion is only worth anything if it uses the grammar the
        // importer actually applies; a local copy goes stale silently when
        // `HUMAN_TAG_RE` changes. The static is `pub(super)` for exactly this.
        assert!(
            !super::super::markdown::HUMAN_TAG_RE.is_match(&out),
            "description re-parses as an inline tag: {out}"
        );
        // Still legible: the name's text survives, just de-fanged.
        assert!(out.contains("urgent"));
    }

    /// `neutralize_ref_name` and `HUMAN_TAG_RE` must agree on where a
    /// tag NAME can start, and this pins the one place they could silently
    /// stop agreeing.
    ///
    /// Neutralization asks "is the char after `#` a base word char?"
    /// (`is_alphanumeric() || '_'`, a superset of `\p{L}\p{N}_`), so a `#`
    /// followed by a COMBINING MARK is left alone — no space is inserted. That
    /// is correct only for as long as `HUMAN_TAG_RE`'s name still has to START
    /// on a base character. Widening its FIRST-char class to `\p{M}` (the
    /// tempting "make all three classes uniform" edit, which #3367 deliberately
    /// did not make — a `#` plus a mark is itself one grapheme cluster) would
    /// open a real hole here: the title below would sail through
    /// neutralization and re-parse as a tag on re-import, minting a spurious
    /// orphan. That regression fails THIS assertion and nothing else.
    #[test]
    fn export_neutralization_holds_for_a_combining_mark_after_the_hash_3367() {
        // U+0301 COMBINING ACUTE directly after the `#`: it renders on the `#`
        // itself, so `#` + mark is a single grapheme cluster and the `#` is not
        // a tag sigil at all.
        let adversarial = "#\u{0301}urgent";
        let content = stored_v2(tag_leaf(ADVERSARIAL_TAG_ULID));
        let tag_names =
            HashMap::from([(ADVERSARIAL_TAG_ULID.to_string(), adversarial.to_string())]);
        let out = rewrite_inline_queries_for_export(&content, &tag_names, &HashMap::new());

        // NON-TAUTOLOGY: the name really does reach the plaintext description
        // verbatim — neutralization deliberately leaves it untouched, so the
        // assertion below is carrying the whole load.
        assert!(
            out.contains(adversarial),
            "adversarial name is not in the description at all, so the \
             re-parse assertion would be vacuous: {out}"
        );
        assert!(
            !super::super::markdown::HUMAN_TAG_RE.is_match(&out),
            "a `#` + combining mark re-parses as an inline tag, which \
             neutralization does not defend against: {out}"
        );
    }

    #[test]
    fn export_leaves_simple_ref_names_unaffected() {
        // Control case: a plain name with no link/tag-significant characters
        // must render byte-for-byte identical to before the neutralization.
        let content = stored_v2(tag_leaf(TAG_ULID));
        let tag_names = HashMap::from([(TAG_ULID.to_string(), "rust-lang".to_string())]);
        let out = rewrite_inline_queries_for_export(&content, &tag_names, &HashMap::new());
        assert!(
            out.contains("tag:rust-lang"),
            "simple name unaffected: {out}"
        );
    }
}
