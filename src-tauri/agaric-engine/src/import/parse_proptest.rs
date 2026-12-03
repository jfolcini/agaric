// ===========================================================================
// Property-based tests (proptest) — #2590
// ===========================================================================
//
// The Markdown/Obsidian importer parses fully arbitrary user files (a picked
// vault folder, an Obsidian export, ENEX/JEX notes composed into Markdown), so
// `parse_logseq_markdown` is a raw-input boundary. The example-based tests above
// pin specific shapes; these proptests assert the *structural contract* holds
// for arbitrary input: the parser never panics and always clamps `depth` to
// `MAX_IMPORT_DEPTH`, and no parser loses text silently (#5160).
// (The libFuzzer `import_parse` target in `src-tauri/fuzz` drives the same entry
// points over the raw byte space; proptest generates VALID-ish Markdown shapes,
// libFuzzer the truncated/garbage boundary — the two are complementary.)

use std::collections::HashMap;
use std::sync::LazyLock;

use proptest::prelude::*;
use regex::Regex;

use super::line_soup::arb_document;
use super::{
    MAX_IMPORT_DEPTH, ParsedBlock, line_is_property_shaped, normalize_foreign_inline,
    parse_document_outline, parse_logseq_markdown, parse_pasted_text,
};

/// Pieces of text as Agaric's writer leaves it (#6033 Q3): a `^` before a
/// digit, an escaped `^^`, a doubled `\` before a paren or a letter, the
/// text `[x]` as `\[x\]`, currency, a closed code span, a fence that is not
/// math, in a quote too, or a link's raw label holding any form. Each is
/// whole escape pairs, so no two pieces join into a form.
const OWN_PIECES: &[&str] = &[
    "a",
    " ",
    "\n",
    "x^2",
    r"\^\^",
    r"\\(",
    r"\\)",
    r"\\alpha",
    r"\[",
    r"\]",
    "(",
    ")",
    "$5",
    r"\$x",
    "==",
    r"`^^x^^ \(y\) \[\alpha\]`",
    "\n```\n^^x^^ \\[\\alpha\\]\n```\n",
    "\n> [!TIP] ```\n> ^^x^^ \\(y\\) \\[\\alpha\\]\n> ```\n",
    r"[[01HZ00000000000000000BLOCK|a ^^b^^ \(c\)]]",
];

/// [`OWN_PIECES`] and every foreign form, whole and in parts.
const FOREIGN_PIECES: &[&str] = &[
    "^^",
    "^^x^^",
    "^",
    r"\(",
    r"\)",
    r"\(x^2\)",
    r"\( 2x \)",
    r"\[\frac{a}{b}\]",
    r"\alpha",
    "\\",
    "`",
    "$",
    "\n$$\n",
    "\n```math\n",
    "\n~~~math\n",
    "\n```\n",
    "\n~~~\n",
    "\n> ```\n",
    "\n> $$\n",
];

fn arb_own_text() -> impl Strategy<Value = String> {
    proptest::collection::vec(proptest::sample::select(OWN_PIECES), 0..16)
        .prop_map(|parts| parts.concat())
}

fn arb_foreign_text() -> impl Strategy<Value = String> {
    proptest::collection::vec(
        prop_oneof![
            proptest::sample::select(OWN_PIECES),
            proptest::sample::select(FOREIGN_PIECES)
        ],
        0..16,
    )
    .prop_map(|parts| parts.concat())
}

/// The start of a line the grammar may read as syntax: a bullet of any
/// marker, an escape, a second list marker, an escape and a checkbox.
static LINE_SYNTAX: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"^\s*(?:[-*+](?:\s|$)|[0-9]{1,9}[.)](?:\s|$))?\\?(?:-(?:\s|$)|[0-9]+\.(?:\s|$))?\\?(?:\[[ xX/-]\])?",
    )
    .expect("invalid line-syntax regex")
});

/// A line ending in a `^word` a parser may take as its block's anchor.
static TRAILING_WORD: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?:^|\s)\^[A-Za-z0-9-]+\s*$").expect("invalid trailing-word regex")
});

/// Add the non-whitespace characters of `text` to `counts`.
fn count(counts: &mut HashMap<char, usize>, text: &str) {
    for c in text.chars().filter(|c| !c.is_whitespace()) {
        *counts.entry(c).or_default() += 1;
    }
}

/// What each line of `input` may give up to the grammar: [`LINE_SYNTAX`],
/// the `::` of a `key:: value` line or of a `key::` line clearing a
/// property in a buffer (P7), and the `^` of an anchor. When an import
/// warns that it dropped property lines, every property-shaped line may
/// go. Tabs stay tabs: every parser reads `-\t-` as the `- -` marker pair.
fn consumable(input: &str, warnings: &[String]) -> HashMap<char, usize> {
    let dropped = warnings.iter().any(|w| w.contains("property line(s)"));
    let mut allowed = HashMap::new();
    let lines = input.replace("\r\n", "\n").replace('\r', "\n");
    for line in lines.lines() {
        if dropped && line_is_property_shaped(line.trim_start()) {
            count(&mut allowed, line);
            continue;
        }
        count(
            &mut allowed,
            LINE_SYNTAX.find(line).map_or("", |m| m.as_str()),
        );
        if line_is_property_shaped(line.trim_start()) {
            count(&mut allowed, "::");
        }
        if TRAILING_WORD.is_match(line) {
            count(&mut allowed, "^");
        }
    }
    allowed
}

/// No silent loss (#5160): every non-whitespace character of `input` is
/// found, as many times as it occurs, in a block's content, a property key
/// or value, a block's anchor or a page property, unless the grammar consumed it
/// ([`consumable`]) or a warning names the loss. The soup never types a
/// `listStyle` or `todo_state` key, so those properties are what a list
/// marker or a checkbox stands for and are not counted. A marker the
/// grammar reads where the writer meant text, such as S5's `- ` line in a
/// column-0 fence, is consumed by the grammar's own rule, so this cannot
/// see it; the corpus snapshots pin that. The multisets are per document,
/// not per line, so a character lost on one line goes unseen when the same
/// character turns up spare elsewhere.
fn check_nothing_lost(
    parser: &str,
    input: &str,
    blocks: &[ParsedBlock],
    page: &[(String, String)],
    warnings: &[String],
) -> Result<(), TestCaseError> {
    let mut landed = HashMap::new();
    for (key, value) in page {
        count(&mut landed, key);
        count(&mut landed, value);
    }
    for block in blocks {
        count(&mut landed, &block.content);
        for (key, value) in &block.properties {
            if key != "listStyle" && key != "todo_state" {
                count(&mut landed, key);
                count(&mut landed, value);
            }
        }
        count(&mut landed, block.block_anchor.as_deref().unwrap_or(""));
    }
    let mut written = HashMap::new();
    count(&mut written, input);
    let allowed = consumable(input, warnings);
    let lost: HashMap<char, usize> = written
        .into_iter()
        .filter_map(|(c, n)| {
            let found =
                landed.get(&c).copied().unwrap_or(0) + allowed.get(&c).copied().unwrap_or(0);
            let missing = n.saturating_sub(found);
            (missing > 0).then_some((c, missing))
        })
        .collect();
    prop_assert!(
        lost.is_empty(),
        "{} lost {:?} of {:?}\nblocks: {:#?}\nwarnings: {:?}",
        parser,
        lost,
        input,
        blocks,
        warnings
    );
    Ok(())
}

proptest! {
    /// `parse_logseq_markdown` never panics and clamps every block to the
    /// import depth limit.
    #[test]
    fn parse_logseq_markdown_upholds_invariants(input in arb_document()) {
        let output = parse_logseq_markdown(&input);
        for block in &output.blocks {
            prop_assert!(
                block.depth <= MAX_IMPORT_DEPTH,
                "block depth {} exceeds the import clamp {}",
                block.depth,
                MAX_IMPORT_DEPTH,
            );
        }
    }

    /// No parser loses text silently: import, Edit as Markdown and paste
    /// ([`check_nothing_lost`]). A buffer whose front matter is refused
    /// saves nothing, so it loses nothing.
    #[test]
    fn no_parser_loses_text_silently(input in arb_document()) {
        let import = parse_logseq_markdown(&input);
        check_nothing_lost(
            "import",
            &input,
            &import.blocks,
            &import.frontmatter,
            &import.warnings,
        )?;
        let document = parse_document_outline(&input);
        if document.frontmatter_refusal.is_none() {
            let (blocks, page) = (&document.blocks, &document.frontmatter);
            check_nothing_lost("document", &input, blocks, page, &document.warnings)?;
        }
        check_nothing_lost("paste", &input, &parse_pasted_text(&input), &[], &[])?;
    }

    /// Also fuzz the truly-arbitrary-string boundary (not just Markdown-ish
    /// input): any UTF-8 string must parse without panicking.
    #[test]
    fn parse_logseq_markdown_never_panics_on_arbitrary_text(input in ".*") {
        let _ = parse_logseq_markdown(&input);
    }

    /// #6033 S4 — text with no unescaped `^^`, `\(` or `\[` holding a
    /// command, as Agaric writes it, is left as it is.
    #[test]
    fn normalizing_leaves_agarics_own_text_as_it_is(text in arb_own_text()) {
        prop_assert_eq!(normalize_foreign_inline(&text), text.as_str());
    }

    /// #6033 S4 — normalizing twice is normalizing once: what it writes
    /// holds no form it would read again. Seeded with an open `$$` line
    /// before a math fence holding another, which it would pair with.
    #[test]
    fn normalizing_is_idempotent(
        text in prop_oneof![
            1 => Just("\n$$\n\n```math\n\n```math\n\n```\n^^x^^\n```\n".to_string()),
            15 => arb_foreign_text(),
        ]
    ) {
        let once = normalize_foreign_inline(&text).into_owned();
        prop_assert_eq!(normalize_foreign_inline(&once), once.as_str(), "from {:?}", text);
    }

    /// The normaliser never slices off a char boundary, which would abort
    /// a release build: the forms' characters mixed with a two-byte one.
    #[test]
    fn normalizing_never_panics(input in r"[a é^\\()\[\]`$~\n]{0,40}") {
        let _ = normalize_foreign_inline(&input);
    }
}
