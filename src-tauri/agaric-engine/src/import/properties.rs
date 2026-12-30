//! Property keys and lines: the reserved keys, the key fold, and reading and writing `key:: value`
//! lines and their lists.

use super::*;
use agaric_store::op::is_valid_property_key;

/// Internal/system-managed property keys that the markdown exporter
/// deliberately strips from the YAML frontmatter
/// (`export_page_markdown_inner`). The import path filters the same
/// keys so a round-tripped file can never re-import a space-membership,
/// template, or lifecycle marker as a user-visible page property.
///
/// Mostly mirrors the `NOT IN (...)` list in the exporter's frontmatter query,
/// with ONE deliberate divergence: the exporter also excludes
/// `aliases`/`tags` from its `block_properties` scan, but they are NOT filtered
/// here — they must reach the importer's frontmatter apply loop so it can
/// INTERCEPT them and write real `page_aliases` rows / `block_tags`
/// associations. Filtering them here (like the reserved keys) would silently
/// drop the semantic round-trip, so they are handled by interception, not
/// exclusion.
///
/// DRIFT WARNING — this key set is duplicated in FOUR places and
/// nothing checks them against each other. Change one, change all four:
///   1. here — `FRONTMATTER_RESERVED_KEYS` (Rust);
///   2. `INLINE_PROPERTY_RESERVED_KEYS` in `src/lib/inline-property-parse.ts`
///      (TypeScript, the inline `key:: value` parser);
///   3. the page-property `key NOT IN (…)` in `export_page_markdown_inner`
///      (`src-tauri/src/commands/pages/markdown.rs`);
///   4. the descendant-property `key NOT IN (…)` in that same function.
///
/// Sites 3 and 4 are literal SQL, so grepping for either constant name will
/// NOT find them.
///
/// A key matches its fold ([`fold_property_key`]), so `Space::` is
/// reserved too. The recurrence rule (`repeat`, `repeat-until`,
/// `repeat-count`) is not reserved: it is a property line on every surface, so
/// Duplicate, copy → paste and Export → Import keep a repeating task
/// repeating. `repeat-seq` and `repeat-origin` describe one
/// occurrence and stay hidden. A file reads the two an export writes so a
/// restore keeps them ([`FILE_KEYS`]); every other reader keeps
/// them the app's.
const FRONTMATTER_RESERVED_KEYS: &[&str] = &[
    "space",
    "is_space",
    "created_at",
    "completed_at",
    "repeat-seq",
    "repeat-origin",
    "template",
    "attachments",
];

/// The reserved keys a file import reads: a page's `template`
/// flag, in front matter only, and the `attachments` a page's front matter
/// and a block's line name, which the import attaches rather than storing.
const FILE_KEYS: &[&str] = &["template", "attachments"];

/// Whether a file reads the reserved `key` ([`FILE_KEYS`]); `front_matter`,
/// in its front matter, else on a block's line.
pub(super) fn file_reads(key: &str, front_matter: bool) -> bool {
    let folded = fold_property_key(key);
    FILE_KEYS.contains(&folded.as_str()) && (front_matter || folded != "template")
}

/// A property key as every surface matches it against the reserved keys and
/// the property definitions: ASCII case folded and `-` read as
/// `_`, so `Due-Date::` is `due_date`. No aliases: `due` is not `due_date`.
pub fn fold_property_key(key: &str) -> String {
    key.trim()
        .chars()
        .map(|c| {
            if c == '-' {
                '_'
            } else {
                c.to_ascii_lowercase()
            }
        })
        .collect()
}

/// Whether `key`, folded, is one of [`FRONTMATTER_RESERVED_KEYS`].
pub(super) fn is_reserved_line_key(key: &str) -> bool {
    let folded = fold_property_key(key);
    FRONTMATTER_RESERVED_KEYS
        .iter()
        .any(|reserved| fold_property_key(reserved) == folded)
}

/// The key and value of a `key:: value` line: `::` followed by a space or a
/// tab (Logseq users write either) after a property's key, so a
/// `::` mid-sentence (`std::vector`) is content, or `::` followed by nothing
/// but spaces and tabs, the value left empty. Any other
/// whitespace after `::`, a no-break space, is no separator, else `key::` and
/// one would read as empty here and as text once a ` ^ID` follows it. A key
/// beyond a to z is one of `names`, in the spelling they have; under any other
/// the line is text.
pub fn split_property_line<'a>(
    line: &'a str,
    names: &'a PropertyNames,
) -> Option<(&'a str, &'a str)> {
    let (key, value) = split_key_line(line)?;
    Some((names.key(key)?, value))
}

/// The trimmed key and the value of a line [`split_property_line`] would read
/// as a property were its key one.
fn split_key_line(line: &str) -> Option<(&str, &str)> {
    let (key, rest) = line.split_once("::")?;
    let value = if rest.trim_start_matches([' ', '\t']).is_empty() {
        ""
    } else {
        rest.strip_prefix([' ', '\t'])?
    };
    Some((key.trim(), value))
}

/// A `key:: value` line's value as every reader reads it: one in double
/// quotes is a JSON string, as a YAML double-quoted scalar is, so a
/// line break or surrounding whitespace fits on the line; anything else is its
/// trimmed text.
pub(super) fn read_source_property_value(raw: &str) -> String {
    let value = raw.trim();
    if value.starts_with('"')
        && let Ok(unquoted) = serde_json::from_str::<String>(value)
    {
        return unquoted;
    }
    value.to_string()
}

/// `value` as every writer's `key:: value` line writes it, to read back as
/// itself: as it is, or as a JSON string when it holds a line break,
/// surrounding whitespace, or text that reads as a quoted value.
pub fn write_source_property_value(value: &str) -> String {
    if value.contains(['\n', '\r']) || read_source_property_value(value) != value {
        serde_json::to_string(value).expect("a string serialises")
    } else {
        value.to_string()
    }
}

/// The items of `value`, a list's text: split at each comma outside
/// `[[…]]` and outside a double-quoted item, each trimmed, a quoted item read
/// as a JSON string, blanks dropped. `splitListItems` in
/// `src/lib/property-list.ts` reads the same text.
pub fn property_list_items(value: &str) -> Vec<String> {
    let mut items = Vec::new();
    let mut flush = |item: &str| {
        let read = read_source_property_value(item);
        if !read.trim().is_empty() {
            items.push(read);
        }
    };
    let mut item = String::new();
    let (mut depth, mut quoted, mut escaped) = (0usize, false, false);
    for c in value.chars() {
        if quoted {
            if escaped {
                escaped = false;
            } else if c == '\\' {
                escaped = true;
            } else if c == '"' {
                quoted = false;
            }
        } else {
            match c {
                ',' if depth == 0 => {
                    flush(&item);
                    item.clear();
                    continue;
                }
                '[' => depth += 1,
                ']' => depth = depth.saturating_sub(1),
                '"' if item.trim().is_empty() => quoted = true,
                _ => {}
            }
        }
        item.push(c);
    }
    flush(&item);
    items
}

/// The text of `items`, joined by `, `, to read back as them
/// ([`property_list_items`]): an item that holds a comma, a double quote or a
/// line break, begins or ends with whitespace, or leaves a `[` open, which
/// would take the next item's comma, is written as a JSON string.
pub fn write_property_list(items: &[String]) -> String {
    let leaves_bracket_open = |item: &str| {
        let depth = item.chars().fold(0usize, |depth, c| match c {
            '[' => depth + 1,
            ']' => depth.saturating_sub(1),
            _ => depth,
        });
        depth > 0
    };
    let written = items.iter().map(|item| {
        if item.contains([',', '"', '\n', '\r']) || item.trim() != item || leaves_bracket_open(item)
        {
            serde_json::to_string(item).expect("a string serialises")
        } else {
            item.clone()
        }
    });
    written.collect::<Vec<_>>().join(", ")
}

/// Whether `line` is a `key:: value` line under any key a property can have,
/// an empty value included: the lines whose escape the reader removes.
pub(super) fn line_is_property_shaped(line: &str) -> bool {
    split_key_line(line).is_some_and(|(key, _)| is_valid_property_key(key))
}

/// Whether a writer escapes `body`, a line of text less its leading
/// backslashes, for reading as a property: one of `names` reads as one, and
/// text that was `escaped` already would lose a backslash. The rest stays as
/// typed, so `Größe:: 5` gains no backslash in a space with no such property.
/// `names` is `None` for the reader's own question, whether an escape is one,
/// which no space decides: a file is read back in any.
pub(super) fn reads_as_property(body: &str, escaped: bool, names: Option<&PropertyNames>) -> bool {
    match names {
        Some(names) if !escaped => split_property_line(body, names).is_some(),
        _ => line_is_property_shaped(body),
    }
}
