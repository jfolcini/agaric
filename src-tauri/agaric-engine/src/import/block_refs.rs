//! Logseq `((uuid))` block references and the block anchor markers a line ends with.

use super::*;

/// A Logseq block id: a uuid.
const LOGSEQ_UUID: &str = r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

/// A Logseq `id::` value: a uuid and nothing else.
pub(super) static LOGSEQ_ID_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(&format!("(?i)^{LOGSEQ_UUID}$")).expect("invalid block-id regex"));

/// A Logseq block reference: `((` a uuid `))`. One to a block of the imported
/// file resolves to it (#5160 D14); any other is stripped, and any other
/// `((…))` is the user's text.
pub(super) static LOGSEQ_BLOCK_REF_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(&format!(r"(?i)\(\({LOGSEQ_UUID}\)\)")).expect("invalid block-ref regex")
});

/// The lowercased uuid of a [`LOGSEQ_BLOCK_REF_RE`] match.
pub(super) fn logseq_ref_uuid(found: &regex::Match<'_>) -> String {
    found.as_str().trim_matches(['(', ')']).to_ascii_lowercase()
}

/// Strip each `((uuid))` block reference outside an inline code span but one
/// to `kept`, with the one space its removal leaves doubled, and trim the
/// line; other spacing is the user's. Returns the text and how many references
/// were removed (#1933), which the import surfaces as an aggregate warning:
/// the reference target is dropped, so the strip must not be silent.
pub(super) fn strip_block_refs_counted(
    text: &str,
    kept: &std::collections::HashSet<String>,
) -> (String, usize) {
    if !text.contains("((") {
        return (text.trim().to_string(), 0);
    }
    let code_spans = inline_code_spans(text);
    let mut stripped = String::with_capacity(text.len());
    // The text after the last reference removed, from byte `cursor`.
    let (mut cursor, mut tail) = (0, text);
    let mut removed = 0;
    for found in LOGSEQ_BLOCK_REF_RE.find_iter(text) {
        if code_spans
            .iter()
            .any(|&(start, end)| found.start() >= start && found.start() < end)
            || kept.contains(&logseq_ref_uuid(&found))
        {
            continue;
        }
        let (Some(before), Some(after)) =
            (text.get(cursor..found.start()), text.get(found.end()..))
        else {
            continue;
        };
        stripped.push_str(before);
        removed += 1;
        tail = after
            .strip_prefix(' ')
            .filter(|_| stripped.ends_with(' '))
            .unwrap_or(after);
        cursor = text.len() - tail.len();
    }
    stripped.push_str(tail);
    (stripped.trim().to_string(), removed)
}

/// `content` with each Logseq `((uuid))` that `target` names a block for
/// replaced by that block's `((ULID))` reference (#5160 D14), or `None` when
/// none is. A reference in an inline code span is text, each line's spans
/// found as the import found them.
pub fn resolve_logseq_refs(
    content: &str,
    target: impl Fn(&str) -> Option<String>,
) -> Option<String> {
    let mut resolved = false;
    let lines: Vec<String> = content
        .split('\n')
        .map(|line| {
            let code_spans = inline_code_spans(line);
            LOGSEQ_BLOCK_REF_RE
                .replace_all(line, |caps: &regex::Captures<'_>| {
                    let found = caps.get(0).expect("group 0 always present");
                    let in_code = code_spans
                        .iter()
                        .any(|&(start, end)| found.start() >= start && found.start() < end);
                    match target(&logseq_ref_uuid(&found)).filter(|_| !in_code) {
                        Some(id) => {
                            resolved = true;
                            format!("(({id}))")
                        }
                        None => found.as_str().to_string(),
                    }
                })
                .into_owned()
        })
        .collect();
    resolved.then(|| lines.join("\n"))
}

/// Whether `text` holds a Logseq `((uuid))` reference.
pub fn holds_logseq_ref(text: &str) -> bool {
    LOGSEQ_BLOCK_REF_RE.is_match(text)
}

/// `content` with each Logseq `((uuid))` outside inline code that `target`
/// names a block for written as that block's `((ULID))` ref, and every other
/// one stripped as [`parse_logseq_markdown`] strips it, with how many were:
/// the end of a folder import, once every note's blocks exist.
pub fn link_logseq_refs(content: &str, target: impl Fn(&str) -> Option<String>) -> (String, usize) {
    let resolved = resolve_logseq_refs(content, target);
    let none = std::collections::HashSet::new();
    let mut stripped = 0;
    let lines: Vec<String> = resolved
        .as_deref()
        .unwrap_or(content)
        .split('\n')
        .map(|line| {
            if !holds_logseq_ref(line) {
                return line.to_string();
            }
            let (line, removed) = strip_block_refs_counted(line, &none);
            stripped += removed;
            line
        })
        .collect();
    (lines.join("\n"), stripped)
}

/// #2510 — matches a trailing Obsidian block-anchor marker: a `^` followed by
/// one-or-more `[A-Za-z0-9-]` characters (the issue's own grammar,
/// `^[A-Za-z0-9-]+`), separated from the preceding text by at least one space
/// (or standing alone, for a block whose content IS just the marker), anchored
/// to the ABSOLUTE END of the string so it only ever matches a genuine
/// trailing marker — never a mid-sentence caret (`x^2`, no preceding space) or
/// one followed by more text. This is deliberately NOT gated behind a
/// dialect flag (Logseq vs. Obsidian) — see [`strip_block_anchor_marker`]'s
/// doc comment for the accepted, documented false-positive tradeoff.
pub(super) static OBSIDIAN_BLOCK_ANCHOR_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?:^|\s)\^([A-Za-z0-9-]+)\s*$").expect("invalid block-anchor regex")
});

/// #2510 — split a trailing Obsidian block-anchor marker (`^block-id`) off an
/// already fully-assembled block content string. Returns `(content, None)`
/// unchanged when no marker is present at the absolute end of `content`, or
/// `(content_with_marker_and_its_leading_whitespace_removed, Some(id))`
/// (`id` WITHOUT the `^`) when one is found.
///
/// Pure / independently testable, mirroring `split_wikilink_anchor` in
/// `commands::pages::markdown`. Deliberately minimal, exactly like that
/// sibling helper: no dialect flag gates the strip (design decision deferred
/// per the #2510 issue notes — a dedicated "Import Obsidian vault" affordance
/// is a separate, larger follow-up), so a bare `some text ^tag`-style line in
/// Logseq / plain-Markdown content (rare, but legal outside Obsidian) is
/// ALSO stripped here — the same accepted tradeoff #1282 documents for a page
/// title that legitimately contains `#` (e.g. `[[C# Notes]]`).
pub(super) fn strip_block_anchor_marker(content: &str) -> (String, Option<String>) {
    match strip_written_anchor_marker(content) {
        (stripped, Some(id)) => (stripped.trim_end().to_string(), Some(id)),
        unmarked => unmarked,
    }
}

/// [`strip_block_anchor_marker`] for a source buffer, which removes only the
/// matched separator and marker: the renderer wrote exactly one separator, so
/// whitespace the block itself ends with is content.
pub(super) fn strip_written_anchor_marker(content: &str) -> (String, Option<String>) {
    let marked = OBSIDIAN_BLOCK_ANCHOR_RE.captures(content).and_then(|caps| {
        let whole = caps.get(0).expect("group 0 always present");
        Some((content.get(..whole.start())?, caps[1].to_string()))
    });
    match marked {
        Some((before, id)) => (before.to_string(), Some(id)),
        None => (content.to_string(), None),
    }
}
