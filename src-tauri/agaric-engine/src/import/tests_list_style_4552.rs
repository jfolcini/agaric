use super::{
    LIST_STYLE_BULLET, LIST_STYLE_KEY, LIST_STYLE_ORDERED, needs_list_marker_escape,
    parse_logseq_markdown, split_block_list_marker,
};

/// The `listStyle` value a parsed block carries, or `None` for a plain one.
fn style_of(block: &super::ParsedBlock) -> Option<&str> {
    block
        .properties
        .iter()
        .find(|(k, _)| k == LIST_STYLE_KEY)
        .map(|(_, v)| v.as_str())
}

/// A bullet / ordered marker is consumed into the property and never left
/// in the content. Non-tautological: pre-fix `content` was `"- Buy milk"`
/// and `properties` was empty.
#[test]
fn marker_becomes_a_property_and_leaves_content_bare() {
    let out = parse_logseq_markdown("- - Buy milk\n- 1. Step one\n- Plain prose\n");
    let blocks = &out.blocks;
    assert_eq!(blocks.len(), 3, "three blocks; got {blocks:?}");

    assert_eq!(blocks[0].content, "Buy milk");
    assert_eq!(style_of(&blocks[0]), Some(LIST_STYLE_BULLET));

    assert_eq!(blocks[1].content, "Step one");
    assert_eq!(style_of(&blocks[1]), Some(LIST_STYLE_ORDERED));

    assert_eq!(blocks[2].content, "Plain prose");
    assert_eq!(style_of(&blocks[2]), None, "a plain block stays plain");
}

/// The literal ordinal is DISCARDED — `3.` / `7.` / `1.` all import as the
/// same `ordered` style, which is what makes a non-canonical file
/// normalise to `1. 2. 3.` on the first export.
#[test]
fn ordinals_are_never_stored() {
    let out = parse_logseq_markdown("- 3. a\n- 7. b\n- 1. c\n- 12. d\n");
    for (block, text) in out.blocks.iter().zip(["a", "b", "c", "d"]) {
        assert_eq!(block.content, text);
        assert_eq!(style_of(block), Some(LIST_STYLE_ORDERED));
    }
    for block in &out.blocks {
        assert!(
            !block
                .content
                .chars()
                .next()
                .is_some_and(|c| c.is_ascii_digit()),
            "no literal ordinal may survive into content: {:?}",
            block.content
        );
    }
}

/// A marker-less block whose text merely BEGINS with a marker arrives
/// backslash-escaped and must come back as plain text — a paragraph, not a
/// list. This is the import half of acceptance criterion 11.
#[test]
fn exporter_escape_is_reversed_into_plain_text() {
    let out = parse_logseq_markdown("- \\- not a list\n- \\1. also not a list\n");
    assert_eq!(out.blocks[0].content, "- not a list");
    assert_eq!(style_of(&out.blocks[0]), None);
    assert_eq!(out.blocks[1].content, "1. also not a list");
    assert_eq!(style_of(&out.blocks[1]), None);
}

/// A leading backslash that does NOT guard a marker is ordinary content
/// (a LaTeX command, say) and keeps its backslash — the same discipline
/// the #2716 continuation-line un-escape follows.
#[test]
fn a_non_guarding_backslash_is_preserved() {
    let out = parse_logseq_markdown("- \\alpha + \\beta\n");
    assert_eq!(out.blocks[0].content, "\\alpha + \\beta");
    assert_eq!(style_of(&out.blocks[0]), None);
}

/// The escape/un-escape pair is INJECTIVE: `escape` then `split` is the
/// identity for every shape, including text that already starts with
/// backslashes. Without the "look past the backslash run" rule in
/// `needs_list_marker_escape`, `- foo` and `\- foo` would both export as
/// `\- foo` and collapse to one value on the way back.
#[test]
fn escape_then_unescape_is_the_identity() {
    for text in [
        "- foo",
        "-",
        "1. foo",
        "12.",
        "\\- foo",
        "\\\\- foo",
        "\\1. foo",
        "\\alpha",
        "plain prose",
        "",
        "-nospace",
        "1.nospace",
        "2026. was a year",
    ] {
        let wire = if needs_list_marker_escape(text) {
            format!("\\{text}")
        } else {
            text.to_string()
        };
        let (style, back) = split_block_list_marker(&wire);
        assert_eq!(
            (style, back),
            (None, text),
            "escape/un-escape must round-trip {text:?} (wire {wire:?})"
        );
    }
}

/// A marker is recognised only in the exact shapes the exporter emits;
/// `-nospace` / `1.nospace` are ordinary text, so they are neither
/// escaped nor consumed.
#[test]
fn marker_grammar_boundaries() {
    assert_eq!(
        split_block_list_marker("-nospace"),
        (None, "-nospace"),
        "a dash with no following space is not a marker"
    );
    assert_eq!(split_block_list_marker("1.nospace"), (None, "1.nospace"));
    assert_eq!(
        split_block_list_marker("-"),
        (Some(LIST_STYLE_BULLET), ""),
        "a bare dash is an EMPTY bullet block"
    );
    assert_eq!(
        split_block_list_marker("7."),
        (Some(LIST_STYLE_ORDERED), "")
    );
    assert!(!needs_list_marker_escape("-nospace"));
    assert!(!needs_list_marker_escape("plain"));
    assert!(needs_list_marker_escape("- x"));
    assert!(needs_list_marker_escape("9. x"));
}

/// An explicit body `listStyle:: …` line still imports, and WINS over the
/// marker — the property line is appended after the marker-derived seed,
/// so the apply loop's last write is the explicit one. This is the
/// behaviour the deliberate exclusion-list asymmetry exists to preserve
/// (`listStyle` is export-suppressed but never import-reserved).
#[test]
fn an_explicit_property_line_still_imports_and_wins() {
    let out = parse_logseq_markdown("- - Buy milk\n  listStyle:: ordered\n");
    let props = &out.blocks[0].properties;
    assert_eq!(
        props.last(),
        Some(&(LIST_STYLE_KEY.to_string(), LIST_STYLE_ORDERED.to_string())),
        "the explicit line must be applied last; got {props:?}"
    );
}

/// Marker consumption must not fire inside a fenced code block: a `- x`
/// line in a code sample is literal code (#2725) and never reaches the
/// bullet branch at all.
#[test]
fn a_bullet_inside_a_code_fence_is_not_a_marker() {
    let out = parse_logseq_markdown("- ```sh\n  - not a list item\n  ```\n");
    assert_eq!(
        out.blocks.len(),
        1,
        "one fenced block; got {:?}",
        out.blocks
    );
    assert_eq!(style_of(&out.blocks[0]), None);
    assert!(
        out.blocks[0].content.contains("- not a list item"),
        "fenced content stays verbatim; got {:?}",
        out.blocks[0].content
    );
}

/// A list-styled block whose content is a code block opens the fence just
/// as a plain one does, so the `- x` inside it stays code instead of
/// becoming a child block.
#[test]
fn a_list_styled_fence_opens_a_code_block() {
    for (md, style) in [
        ("- - ```sh\n  - x\n  ```\n", LIST_STYLE_BULLET),
        ("- 1. ```sh\n  - x\n  ```\n", LIST_STYLE_ORDERED),
    ] {
        let out = parse_logseq_markdown(md);
        assert_eq!(out.blocks.len(), 1, "{md:?}: got {:?}", out.blocks);
        let block = &out.blocks[0];
        assert_eq!(block.content, "```sh\n- x\n```", "{md:?}");
        assert_eq!(style_of(block), Some(style), "{md:?}");
        assert!(block.is_code, "{md:?}");
    }
}
