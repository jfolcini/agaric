use super::*;

/// Logseq block ids, the only `((…))` body an import strips.
const UUID_A: &str = "7f3a1b2c-4d5e-4f60-8a9b-0c1d2e3f4a5b";
const UUID_B: &str = "650F0A1B-2C3D-4E5F-8091-A2B3C4D5E6F7";
const UUID_C: &str = "0a1b2c3d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";

#[test]
fn parse_simple_list() {
    let output = parse_logseq_markdown("- Block 1\n- Block 2");
    assert_eq!(output.blocks.len(), 2);
    assert_eq!(output.blocks[0].content, "Block 1");
    assert_eq!(output.blocks[0].depth, 0);
    assert_eq!(output.blocks[1].content, "Block 2");
    assert!(
        output.blocks.iter().all(|b| !b.is_code),
        "plain blocks must not be flagged as code"
    );
}

/// A fenced ```` ``` ```` code region flags every block born
/// inside it (and the delimiter-bearing blocks) as `is_code`, while blocks
/// outside the fence stay non-code. This is the hook the inline-tag pre-pass
/// uses to keep a `#tag` inside a code fence literal.
#[test]
fn parse_marks_fenced_blocks_as_code_1924() {
    // A bulleted fence: `- ```rust` opens, body + closing fence are
    // continuation lines that fold into the same block.
    let md = "- before\n- ```rust\n  let x = \"#notatag\";\n  ```\n- after";
    let output = parse_logseq_markdown(md);
    // before / fenced-bullet / after.
    assert_eq!(output.blocks.len(), 3, "blocks: {:?}", output.blocks);
    assert!(!output.blocks[0].is_code, "`before` is not code");
    assert!(
        output.blocks[1].is_code,
        "the ```` ``` ````-opened bullet (and its folded body) is code"
    );
    assert!(!output.blocks[2].is_code, "`after` is not code");
}

/// A non-bulleted fence: the `#tag` text inside the fence is folded
/// into the preceding block as a continuation line, and that block is
/// flagged code, so the tag pre-pass will skip it.
#[test]
fn parse_bare_fence_marks_owning_block_code_1924() {
    let md = "- intro\n```\n#shouldstayliteral\n```";
    let output = parse_logseq_markdown(md);
    assert!(
        output.blocks.iter().any(|b| b.is_code),
        "a block covering the fenced region must be flagged code: {:?}",
        output.blocks
    );
}

/// A BARE (non-bulleted) fence opened at the
/// very start of the document, before any block has been pushed, must
/// not panic. The owner-depth computation falls back to
/// `blocks.last().map(...).unwrap_or(depth)` specifically to cover this
/// `blocks.is_empty()` case; a doc-starting unterminated bare fence must
/// still parse into a single code block with no sibling recovery
/// possible (no block exists yet to compare depth against).
#[test]
fn parse_doc_starting_bare_unterminated_fence_does_not_panic_2866() {
    let md = "```\nunclosed";
    let output = parse_logseq_markdown(md);

    assert_eq!(output.blocks.len(), 1, "got {:?}", output.blocks);
    assert_eq!(output.blocks[0].content, "```\nunclosed");
    assert!(output.blocks[0].is_code);
}

/// An odd number of ```` ``` ```` delimiters inside a block (an
/// unbalanced/unterminated fence) must NOT leave the fence open past the
/// end of that block: the next sibling bullet must still spawn its own
/// block instead of being folded into the never-closed fence. Mirrors the
/// issue's repro shape (`["```\nunclosed", "normal"]`).
#[test]
fn parse_unbalanced_fence_does_not_swallow_sibling_block_2866() {
    let md = "- ```\n  unclosed\n- normal";
    let output = parse_logseq_markdown(md);

    assert_eq!(
        output.blocks.len(),
        2,
        "an unterminated fence must not bleed into the next sibling; got {:?}",
        output.blocks
    );
    assert_eq!(output.blocks[0].content, "```\nunclosed");
    assert!(
        output.blocks[0].is_code,
        "the unterminated-fence block itself is still code"
    );
    assert_eq!(output.blocks[1].content, "normal");
    assert!(
        !output.blocks[1].is_code,
        "the sibling after the unterminated fence must NOT be marked code: {:?}",
        output.blocks[1]
    );
}

/// The unbalanced-fence handling above must NOT break the balanced case:
/// a BALANCED fence containing `- `-prefixed lines still
/// folds into a single code block, and a normal sibling bullet AFTER a
/// properly-closed fence still spawns its own block as usual.
#[test]
fn parse_balanced_fence_with_list_lines_still_folds_and_sibling_still_spawns_2866() {
    let md = "- ```\n  - not a real bullet\n  ```\n- after";
    let output = parse_logseq_markdown(md);

    assert_eq!(
        output.blocks.len(),
        2,
        "a balanced fence stays one block, followed by its own sibling; got {:?}",
        output.blocks
    );
    assert_eq!(output.blocks[0].content, "```\n- not a real bullet\n```");
    assert!(output.blocks[0].is_code);
    assert_eq!(output.blocks[1].content, "after");
    assert!(!output.blocks[1].is_code);
}

/// A bullet-shaped line left of a list
/// item's fence column has left the item, as CommonMark reads it: it is a
/// sibling, and the bare fence after it opens a new one. Inside the item
/// (`b6_fence_col0_keeps_its_bullet_lines`, `b3_tilde_fence_is_code`) such
/// a line is code.
#[test]
fn a_bullet_line_left_of_a_list_items_fence_ends_the_item() {
    let output = parse_logseq_markdown("- ```\n- interior\n```");
    let shapes: Vec<(&str, bool)> = output
        .blocks
        .iter()
        .map(|b| (b.content.as_str(), b.is_code))
        .collect();
    assert_eq!(
        shapes,
        [("```", true), ("interior", false), ("```", true)],
        "{:?}",
        output.blocks
    );
}

/// Non-regression: two SEPARATE fenced code
/// blocks as siblings (a very common real-document shape) must NOT be
/// merged together just because the first sibling's `- ` bullet is
/// immediately followed, several lines later, by ANOTHER bulleted fence
/// delimiter that opens a brand-new sibling's own code block. A bulleted
/// delimiter (`- ``` `) is ambiguous (unlike a bare ```` ``` ````) and
/// must NOT be treated as an unambiguous close of the FIRST fence, or
/// the intervening sibling bullet would bleed into the first, never-closed
/// fence.
#[test]
fn parse_two_sibling_code_blocks_stay_separate_2866() {
    let md = "- ```\n  unclosed\n- normal bullet\n- ```\n  another codeblock\n  ```";
    let output = parse_logseq_markdown(md);

    assert_eq!(
        output.blocks.len(),
        3,
        "an unterminated fence, a plain sibling, and a SEPARATE balanced \
         fence must remain three distinct blocks; got {:?}",
        output.blocks
    );
    assert_eq!(output.blocks[0].content, "```\nunclosed");
    assert!(output.blocks[0].is_code);
    assert_eq!(output.blocks[1].content, "normal bullet");
    assert!(!output.blocks[1].is_code);
    assert_eq!(output.blocks[2].content, "```\nanother codeblock\n```");
    assert!(output.blocks[2].is_code);
}

/// An unterminated fence opened at depth 2:
/// a sibling bullet at the SAME depth (2) or SHALLOWER (1, an
/// ancestor-level bullet) both correctly signal "we've left the owning
/// block's scope" and recover (spawn their own block, not code). A
/// bullet-shaped line DEEPER than the opener (3) is ambiguous — it could
/// be a genuine child bullet or literal fence content — and the parser
/// resolves that ambiguity by folding it into the still-open fence as
/// code content, consistent with the balanced-fence "prefer swallowing ambiguous
/// content over guessing wrong" bias.
#[test]
fn parse_unterminated_fence_depth_boundary_variants_2866() {
    let equal = parse_logseq_markdown("    - ```\n      unclosed\n    - sibling");
    assert_eq!(equal.blocks.len(), 2, "equal depth: {:?}", equal.blocks);
    assert!(!equal.blocks[1].is_code);
    assert_eq!(equal.blocks[1].content, "sibling");

    let shallower = parse_logseq_markdown("    - ```\n      unclosed\n  - shallower");
    assert_eq!(
        shallower.blocks.len(),
        2,
        "shallower depth: {:?}",
        shallower.blocks
    );
    assert!(!shallower.blocks[1].is_code);
    assert_eq!(shallower.blocks[1].content, "shallower");

    let deeper = parse_logseq_markdown("    - ```\n      unclosed\n      - deeper");
    assert_eq!(
        deeper.blocks.len(),
        1,
        "deeper bullet under an unterminated fence is ambiguous and must \
         fold as code content, not spawn its own block: {:?}",
        deeper.blocks
    );
    assert!(deeper.blocks[0].is_code);
    assert_eq!(deeper.blocks[0].content, "```\nunclosed\n- deeper");
}

/// A fenced code block whose body contains list-like (`- item`) and
/// property-like (`key:: value`) lines must parse as ONE block: those lines
/// are literal code content, folded into the fenced block (not split into
/// new blocks / properties). The corrected fold is surfaced via a warning.
#[test]
fn parse_fenced_code_with_list_and_property_lines_stays_one_block_2725() {
    // The exact shape the exporter emits for a block whose content is a
    // fenced code sample: the opening fence is the bullet, the interior
    // list/property lines + closing fence are continuation lines.
    let md = "- ```\n  - not a real bullet\n  key:: not a real property\n  ```";
    let output = parse_logseq_markdown(md);

    assert_eq!(
        output.blocks.len(),
        1,
        "the whole fenced code block must be ONE block; got {:?}",
        output.blocks
    );
    let block = &output.blocks[0];
    assert!(block.is_code, "the fenced block must be flagged code");
    assert_eq!(
        block.content, "```\n- not a real bullet\nkey:: not a real property\n```",
        "interior list/property lines must survive verbatim inside the block content"
    );
    assert!(
        block.properties.is_empty(),
        "the `key:: value` line inside the fence must NOT become a property; got {:?}",
        block.properties
    );
    assert!(
        output.warnings.is_empty(),
        "the fence is authoritative, so there is nothing to report; got {:?}",
        output.warnings
    );
}

/// An INDENTED continuation line that is ALSO ambiguous (an indented
/// bullet `  - sub`, a bare indented dash `  -`, or an indented property
/// `  key:: v`) must have its exporter escape `\` STRIPPED, not leaked into
/// content. The exporter anchors the `\` before the line's own indentation
/// (wire form `  \  - sub`), so the un-escape matches the TRIMMED shape.
/// (Interior indentation is separately normalised away by the importer's
/// long-standing `strip_block_refs_counted` trim, exactly as it is for a
/// non-ambiguous indented continuation line — the regression this pins is
/// the SPURIOUS `\`, not the indent.)
#[test]
fn parse_unescapes_indented_ambiguous_continuation_2716() {
    // Wire form the exporter emits for a block whose content is
    // "intro\n  - sub" (cont-indent `  `, escape `\`, then the raw line).
    // The `\` must NOT survive; a leaked escape folds the line to
    // "\ - sub" (double space collapsed).
    let bullet = parse_logseq_markdown("- intro\n  \\  - sub");
    assert_eq!(bullet.blocks.len(), 1);
    assert_eq!(bullet.blocks[0].content, "intro\n- sub");
    assert!(!bullet.blocks[0].content.contains('\\'));

    // Indented bare dash.
    let dash = parse_logseq_markdown("- intro\n  \\  -");
    assert_eq!(dash.blocks.len(), 1);
    assert_eq!(dash.blocks[0].content, "intro\n-");

    // Indented property-shaped line stays literal content (NOT a property),
    // with no leaked `\`.
    let prop = parse_logseq_markdown("- intro\n  \\  key:: v");
    assert_eq!(prop.blocks.len(), 1);
    assert_eq!(prop.blocks[0].content, "intro\nkey:: v");
    assert!(prop.blocks[0].properties.is_empty());

    // A NON-ambiguous line that legitimately begins with `\` keeps its
    // backslash (no spurious un-escape).
    let latex = parse_logseq_markdown("- intro\n  \\alpha");
    assert_eq!(latex.blocks[0].content, "intro\n\\alpha");
}

#[test]
fn parse_nested_list() {
    let output = parse_logseq_markdown("- Parent\n  - Child\n    - Grandchild");
    assert_eq!(output.blocks.len(), 3);
    assert_eq!(output.blocks[0].depth, 0);
    assert_eq!(output.blocks[1].depth, 1);
    assert_eq!(output.blocks[2].depth, 2);
}

#[test]
fn parse_properties() {
    let output = parse_logseq_markdown("- Task\n  priority:: high");
    assert_eq!(output.blocks.len(), 1);
    assert_eq!(output.blocks[0].properties.len(), 1);
    assert_eq!(
        output.blocks[0].properties[0],
        ("priority".into(), "high".into())
    );
}

#[test]
fn parse_skips_reserved_body_property_space_1568() {
    // A body bullet carrying a reserved/column-backed key
    // (`space::`) must be SKIPPED — never emitted as a block property —
    // mirroring the frontmatter filter. Emitting it would make
    // `set_property_in_tx` return a Validation error (`space` requires a
    // value_ref) that `?`-aborts the entire import chunk. The surrounding
    // good content and a non-reserved body property (`mykey::`) must still
    // import correctly.
    let md = "\
- A real note
  space:: MySpace
  mykey:: bar
- Another block";
    let output = parse_logseq_markdown(md);

    // Both content blocks survive.
    assert_eq!(output.blocks.len(), 2, "good content must be preserved");
    assert_eq!(output.blocks[0].content, "A real note");
    assert_eq!(output.blocks[1].content, "Another block");

    // The reserved `space` key is filtered out; only `mykey` remains.
    assert_eq!(
        output.blocks[0].properties,
        vec![("mykey".to_string(), "bar".to_string())],
        "reserved `space` must be skipped, non-reserved `mykey` kept"
    );
    assert!(
        !output.blocks[0]
            .properties
            .iter()
            .any(|(k, _)| k == "space"),
        "reserved `space` property must NOT be written"
    );

    // The skip is surfaced as a warning (mirrors orphan/clamp counters).
    assert!(
        output
            .warnings
            .iter()
            .any(|w| w.contains("reserved") && w.contains("skipped")),
        "skipped reserved property should be surfaced via warnings: {:?}",
        output.warnings
    );
}

#[test]
fn parse_skips_multiple_reserved_body_properties_1568() {
    // A second reserved/exporter-managed key (`template`, a lifecycle
    // marker in `FRONTMATTER_RESERVED_KEYS`) is likewise skipped, while the
    // importable reserved date/state keys (`priority`) are preserved —
    // matching frontmatter semantics exactly.
    let md = "\
- Task
  space:: Work
  template:: t1
  priority:: high";
    let output = parse_logseq_markdown(md);

    assert_eq!(output.blocks.len(), 1);
    // `priority` is column-routable on import (typed args) and stays;
    // `space` and `template` are filtered.
    assert_eq!(
        output.blocks[0].properties,
        vec![("priority".to_string(), "high".to_string())],
        "only the importable reserved key survives; space/template filtered"
    );
}

#[test]
fn parse_block_refs_stripped() {
    let output = parse_logseq_markdown(&format!("- See (({UUID_A})) here"));
    assert_eq!(output.blocks[0].content, "See here");
}

/// Only a Logseq `((uuid))` is a block ref: an inline code span and prose
/// parentheses are text, and no space but the ref's own is collapsed.
#[test]
fn an_import_strips_only_a_logseq_uuid_ref_outside_code() {
    let output = parse_logseq_markdown(&format!(
        "- code `f((x))`  and ((inaudible)) then (({UUID_A})) end\n"
    ));
    assert_eq!(
        output.blocks[0].content,
        "code `f((x))`  and ((inaudible)) then end"
    );
    assert_eq!(
        output.warnings,
        [
            "1 ((block-ref)) reference(s) were stripped from imported content and could not \
          be preserved"
        ]
    );
}

/// An import keeps a fenced code line as written, less its bullet's
/// indentation: no `((…))` strip and no space collapse, so an export of
/// indented code imports byte for byte.
#[test]
fn an_import_keeps_fenced_code_lines_as_written() {
    let output = parse_logseq_markdown(
        "- script\n  ```python\n  if x:\n      y  =  1\n      print((a, b))\n  ```\n",
    );
    assert_eq!(output.blocks.len(), 1, "{:?}", output.blocks);
    assert_eq!(
        output.blocks[0].content,
        "script\n```python\nif x:\n    y  =  1\n    print((a, b))\n```"
    );
    assert!(output.warnings.is_empty(), "{:?}", output.warnings);
}

/// A column-0 fence under a heading, a README's shape, is the heading's
/// own block and keeps its indentation: that block's text
/// starts at the line's own column.
#[test]
fn an_import_keeps_code_under_bare_text_as_written() {
    let output = parse_logseq_markdown("# Notes\n```yaml\na:\n  b: 1\n```\n");
    assert_eq!(output.blocks.len(), 2, "{:?}", output.blocks);
    assert_eq!(output.blocks[0].content, "# Notes");
    assert_eq!(output.blocks[1].content, "```yaml\na:\n  b: 1\n```");
    assert_eq!(output.blocks[1].depth, 1);
    assert!(output.blocks[1].is_code);
}

/// Block-ref stripping is a lossy transform and must surface an
/// aggregate warning carrying the count of references dropped, mirroring
/// the depth-clamp / orphan-property counters. The count covers list
/// items, continuation lines, and bare content lines.
#[test]
fn parse_block_refs_stripped_counts_and_warns_1933() {
    let md = format!(
        "\
- See (({UUID_A})) and (({UUID_B})) here
  continuation with (({UUID_A}))
bare line (({UUID_B})) too"
    );
    let output = parse_logseq_markdown(&md);
    // Four refs total: two on the bullet, one on the continuation, one on
    // the bare content line.
    let warning = output
        .warnings
        .iter()
        .find(|w| w.contains("((block-ref))"))
        .unwrap_or_else(|| {
            panic!(
                "a block-ref-stripped warning must be emitted; got {:?}",
                output.warnings
            )
        });
    assert!(
        warning.contains("4 ((block-ref)) reference(s) were stripped"),
        "warning must carry the count of stripped refs; got {warning:?}"
    );
}

/// Content with no block references must NOT emit a block-ref
/// warning (the counter only fires on an actual lossy strip).
#[test]
fn parse_no_block_refs_no_warning_1933() {
    let output = parse_logseq_markdown("- A plain block\n- Another plain block");
    assert!(
        !output.warnings.iter().any(|w| w.contains("((block-ref))")),
        "no block-ref warning when nothing was stripped; got {:?}",
        output.warnings
    );
}

#[test]
fn parse_empty_content() {
    let output = parse_logseq_markdown("");
    assert!(output.blocks.is_empty());
}

/// `strip_block_anchor_marker` strips a TRAILING `^block-id`
/// marker (Obsidian's block-anchor grammar) off already-assembled block
/// content, requires the marker to be preceded by whitespace (or stand
/// alone), and leaves ordinary content — including a mid-sentence caret
/// with no preceding space — untouched.
#[test]
fn strip_block_anchor_marker_strips_trailing_marker_2510() {
    // No marker at all.
    assert_eq!(
        strip_block_anchor_marker("plain text"),
        ("plain text".to_string(), None)
    );
    // A trailing marker separated by one space.
    assert_eq!(
        strip_block_anchor_marker("Some block text ^block123"),
        ("Some block text".to_string(), Some("block123".to_string()))
    );
    // Hyphenated id (Obsidian allows `-` in a user-chosen block id).
    assert_eq!(
        strip_block_anchor_marker("Body ^my-block-id"),
        ("Body".to_string(), Some("my-block-id".to_string()))
    );
    // Multiple leading spaces before the marker collapse away too.
    assert_eq!(
        strip_block_anchor_marker("Body   ^b1"),
        ("Body".to_string(), Some("b1".to_string()))
    );
    // The marker is the WHOLE content (no preceding text).
    assert_eq!(
        strip_block_anchor_marker("^onlyanchor"),
        (String::new(), Some("onlyanchor".to_string()))
    );
    // A caret with NO preceding whitespace (`x^2`) is not a marker — the
    // `(?:^|\s)` alternative requires either start-of-string or a space.
    assert_eq!(
        strip_block_anchor_marker("compute x^2"),
        ("compute x^2".to_string(), None)
    );
    // A caret followed by more text is not a TRAILING marker.
    assert_eq!(
        strip_block_anchor_marker("see ^abc and more"),
        ("see ^abc and more".to_string(), None)
    );
    // Only the LAST `^token` at the absolute end counts; an earlier
    // mid-line caret survives untouched.
    assert_eq!(
        strip_block_anchor_marker("a ^b c ^final"),
        ("a ^b c".to_string(), Some("final".to_string()))
    );
}

/// `parse_logseq_markdown` strips a bullet's trailing block-anchor
/// marker into `ParsedBlock::block_anchor`, leaves a block with no marker
/// at `None`, applies to a multi-line continuation block only at
/// its FINAL assembled line, and leaves a `^tag` inside a fenced sample
/// literal.
#[test]
fn parse_logseq_markdown_extracts_block_anchor_2510() {
    let md = "\
- A block with an anchor ^my-anchor
- A block with no anchor
- A multi-line block
  continuation line ^cont-anchor
- ```
  code fence ending ^notananchor
  ```";
    let output = parse_logseq_markdown(md);

    assert_eq!(output.blocks[0].content, "A block with an anchor");
    assert_eq!(output.blocks[0].block_anchor, Some("my-anchor".to_string()));

    assert_eq!(output.blocks[1].content, "A block with no anchor");
    assert_eq!(output.blocks[1].block_anchor, None);

    assert_eq!(
        output.blocks[2].content,
        "A multi-line block\ncontinuation line"
    );
    assert_eq!(
        output.blocks[2].block_anchor,
        Some("cont-anchor".to_string())
    );

    // The fenced block is `is_code` and must NOT have its trailing
    // `^notananchor`-looking text stripped.
    let code_block = &output.blocks[3];
    assert!(code_block.is_code, "the fenced block must be flagged code");
    assert!(
        code_block.content.contains("^notananchor"),
        "a code block's trailing caret must survive untouched; got {:?}",
        code_block.content
    );
    assert_eq!(code_block.block_anchor, None);
}

/// A code block's anchor is read only from a line outside the fence, which
/// is where the exporter puts it. On the closing fence itself, or inside a
/// fence that never closes, a trailing `^id` is code.
#[test]
fn a_code_block_anchor_is_read_only_outside_the_fence() {
    let out = parse_logseq_markdown("- ```sh\n  echo hi\n  ```\n  ^abc");
    assert_eq!(out.blocks[0].content, "```sh\necho hi\n```");
    assert_eq!(out.blocks[0].block_anchor.as_deref(), Some("abc"));

    for md in ["- ```sh\n  echo hi\n  ``` ^abc", "- ```sh\n  echo hi ^abc"] {
        let out = parse_logseq_markdown(md);
        assert_eq!(out.blocks[0].block_anchor, None, "{md:?}");
        assert!(out.blocks[0].content.ends_with(" ^abc"), "{md:?}");
    }
}

/// `strip_block_refs_counted` trims the line, strips each `((uuid))` with
/// the one space its removal doubles, and touches no other spacing.
#[test]
fn strip_block_refs_collapses_only_the_seam_a_strip_opens() {
    let none = std::collections::HashSet::new();
    assert_eq!(
        strip_block_refs_counted("  plain text  ", &none),
        ("plain text".to_string(), 0),
        "trim only"
    );
    assert_eq!(
        strip_block_refs_counted(&format!("a (({UUID_A})) b"), &none),
        ("a b".to_string(), 1),
        "the seam keeps one space"
    );
    assert_eq!(
        strip_block_refs_counted("a    b   c", &none),
        ("a    b   c".to_string(), 0),
        "the user's spacing is kept"
    );
    assert_eq!(
        strip_block_refs_counted(&format!("x  (({UUID_A}))  y (({UUID_B})) z"), &none),
        ("x   y z".to_string(), 2),
        "each seam loses one space, whatever the run around it"
    );
    assert_eq!(
        strip_block_refs_counted(&format!("(({UUID_A}))"), &none),
        (String::new(), 1),
        "a bare ref line strips to empty"
    );
    assert_eq!(
        strip_block_refs_counted(&format!("`(({UUID_A}))` ((not a uuid)) x"), &none),
        (format!("`(({UUID_A}))` ((not a uuid)) x"), 0),
        "a ref in an inline code span and a non-uuid body are text"
    );
    assert_eq!(
        strip_block_refs_counted(&format!("日本 (({UUID_A})) é (({UUID_B}))😀"), &none),
        ("日本 é 😀".to_string(), 2),
        "multi-byte text around a ref is cut on its char boundaries"
    );
}

/// Multi-byte text before, between and in the fields of a Tasks line is
/// cut on char boundaries, and an escaped signifier stays in its field.
#[test]
fn task_fields_cut_multi_byte_text_on_char_boundaries() {
    let read = split_task_fields("日本 é ⏫ 📅 2024-01-02 ✅ 2024-01-03 🛫 ü \\📅 ö", false);
    assert_eq!(read.text, "日本 é ✅ 2024-01-03 🛫 ü 📅 ö");
    let priority = agaric_store::op::PRIORITY_LEVELS[0].to_string();
    assert_eq!(
        read.fields,
        [
            ("priority".to_string(), priority),
            ("due_date".to_string(), "2024-01-02".to_string())
        ]
    );
    assert_eq!(read.unread, 2);
}

/// Front matter, page properties and a block scalar holding multi-byte
/// text are cut on char boundaries.
#[test]
fn front_matter_with_multi_byte_text_is_cut_on_char_boundaries() {
    let out = read_pasted_text("---\ntitle: 日本\n---\n- é", PropertyNames::NONE);
    let contents: Vec<_> = out.blocks.iter().map(|b| b.content.as_str()).collect();
    assert_eq!(contents, ["é"]);
    assert_eq!(
        front_matter_fence("---\nk: 日本\n---é\nrest"),
        Some(("\nk: 日本", 20))
    );
    assert_eq!(front_matter_fence("---\nk: é\n---😀"), Some(("\nk: é", 17)));
}

#[test]
fn parse_depth_clamped_at_max_import_depth() {
    // The clamp target is MAX_BLOCK_DEPTH - 1 (19), not 20, so the
    // clamped block plus the page-root offset stays at-or-below the
    // create-path MAX_BLOCK_DEPTH bound.
    let deep: String = (0..=25)
        .map(|d| format!("{}- Deep block\n", "  ".repeat(d)))
        .collect();
    let output = parse_logseq_markdown(&deep);
    assert_eq!(output.blocks[25].depth, MAX_IMPORT_DEPTH);
    assert_eq!(MAX_IMPORT_DEPTH, 19, "clamp must leave room for page root");
}

/// A bare `-` (empty bullet, no trailing space) is its OWN empty
/// block, not folded into the preceding block as a continuation line.
#[test]
fn parse_bare_dash_is_empty_block_not_continuation_1917() {
    let output = parse_logseq_markdown("- First\n-\n- Third");
    assert_eq!(
        output.blocks.len(),
        3,
        "bare `-` must spawn its own empty block; got {:?}",
        output.blocks
    );
    assert_eq!(output.blocks[0].content, "First");
    assert_eq!(output.blocks[1].content, "", "bare `-` block is empty");
    assert_eq!(output.blocks[2].content, "Third");
}

/// A leading `# Heading` of genuine content followed by a
/// `---…---` thematic-break pair that is NOT page frontmatter (no
/// `key: value` scalars) must be preserved as content, not excised.
#[test]
fn import_thematic_break_after_heading_is_not_treated_as_frontmatter_1917() {
    let md = "# Real Heading\n\n---\njust a divider line\n---\n\n- Body block";
    let output = parse_logseq_markdown(md);
    // No frontmatter should have been parsed out of the divider section.
    assert!(
        output.frontmatter.is_empty(),
        "a thematic-break section must not be parsed as frontmatter; got {:?}",
        output.frontmatter
    );
    // The heading and divider text must survive as content blocks.
    let all: String = output
        .blocks
        .iter()
        .map(|b| b.content.as_str())
        .collect::<Vec<_>>()
        .join("|");
    assert!(
        all.contains("Real Heading") && all.contains("just a divider line"),
        "heading + divider content must be preserved; got blocks {:?}",
        output.blocks
    );
}

#[test]
fn text_between_two_rules_at_the_top_of_a_file_is_imported() {
    for text in ["just a divider line", "- a list item"] {
        let output = parse_logseq_markdown(&format!("---\n{text}\n---\n\n- Body block"));

        let contents: Vec<&str> = output.blocks.iter().map(|b| b.content.as_str()).collect();
        assert!(
            contents
                .iter()
                .any(|c| c.contains(text.trim_start_matches("- "))),
            "`{text}` names no key, so it is the page's text; got {contents:?}",
        );
        assert_eq!(output.frontmatter, vec![]);
        assert_eq!(output.warnings, Vec::<String>::new());
    }
}

#[test]
fn text_between_two_rules_at_the_top_of_a_paste_is_pasted() {
    let pasted = read_pasted_text(
        "---\njust a divider line\n---\n\n- Body block",
        PropertyNames::NONE,
    );

    let contents: Vec<&str> = pasted.blocks.iter().map(|b| b.content.as_str()).collect();
    assert_eq!(
        contents,
        ["---", "just a divider line", "---", "Body block"]
    );
    assert_eq!(pasted.warnings, Vec::<String>::new());
}

/// A fence that names a key is front matter, and a stray line in it is kept as
/// text with a warning.
#[test]
fn a_stray_line_beside_a_key_at_the_top_of_a_file_is_still_front_matter() {
    let output = parse_logseq_markdown("---\nstatus: draft\nstray\n---\n\n- Body block");

    assert_eq!(
        output.frontmatter,
        vec![("status".to_string(), "draft".to_string())]
    );
    let contents: Vec<&str> = output.blocks.iter().map(|b| b.content.as_str()).collect();
    assert_eq!(contents, vec!["Body block"]);
    assert_eq!(output.frontmatter_text, ["stray"]);
    assert_eq!(output.warnings.len(), 1, "{:?}", output.warnings);
}

/// A name with spaces is a key at the top of a file when every line reads, and
/// the start of a sentence when one does not. A paste drops front matter, so
/// there it is text either way.
#[test]
fn a_fence_of_spaced_names_is_front_matter_only_where_nothing_is_lost() {
    let read = parse_logseq_markdown("---\nReading time: 12\n---\nBody");
    assert_eq!(
        read.frontmatter,
        [("Reading-time".to_owned(), "12".to_owned())]
    );
    assert_eq!(read.blocks.len(), 1);

    let prose = "---\nNote to self: call\nand then rest\n---\nBody";
    let kept = |blocks: &[ParsedBlock]| {
        let mut texts = blocks.iter().map(|block| &block.content);
        texts.any(|text| text.contains("Note to self: call"))
    };
    let read = parse_logseq_markdown(prose);
    assert_eq!(read.frontmatter, []);
    assert!(kept(&read.blocks), "{:?}", read.blocks);

    let pasted = read_pasted_text("---\nNote to self: call\n---\nBody", PropertyNames::NONE);
    assert!(kept(&pasted.blocks), "{:?}", pasted.blocks);
    assert_eq!(pasted.warnings, Vec::<String>::new());
}

#[test]
fn an_empty_fence_at_the_top_of_a_file_is_still_front_matter() {
    let output = parse_logseq_markdown("---\n---\n\n- Body block");

    let contents: Vec<&str> = output.blocks.iter().map(|b| b.content.as_str()).collect();
    assert_eq!(contents, vec!["Body block"]);
}

/// The inverse: a real `# Title` + frontmatter fence (the older
/// Agaric export shape, with at least one `key: value`) IS still excised and
/// parsed.
#[test]
fn import_real_frontmatter_after_heading_still_parsed_1917() {
    let md = "# My Page\n\n---\naliases: [Foo, Bar]\n---\n\n- Body";
    let output = parse_logseq_markdown(md);
    assert_eq!(
        output.frontmatter,
        vec![("aliases".to_string(), "Foo, Bar".to_string())],
        "a real frontmatter fence must still parse; got {:?}",
        output.frontmatter
    );
}

#[test]
fn parse_tab_indentation_normalized() {
    let output = parse_logseq_markdown("- Parent\n\t- Child\n\t\t- Grandchild");
    assert_eq!(output.blocks.len(), 3);
    assert_eq!(output.blocks[0].depth, 0);
    assert_eq!(output.blocks[1].depth, 1);
    assert_eq!(output.blocks[2].depth, 2);
}

#[test]
fn parse_yaml_frontmatter_stripped() {
    let output =
        parse_logseq_markdown("---\ntitle: Test Page\ntags: [a, b]\n---\n- Block 1\n- Block 2");
    assert_eq!(output.blocks.len(), 2);
    assert_eq!(output.blocks[0].content, "Block 1");
    assert_eq!(output.blocks[1].content, "Block 2");
}

#[test]
fn parse_yaml_frontmatter_unclosed_treated_as_content() {
    let output = parse_logseq_markdown("---\n- This is content");
    // No closing ---, so the --- line is skipped (empty after trim)
    // and "- This is content" is parsed normally
    assert!(!output.blocks.is_empty());
}

/// I-Core-10: a non-list line containing `:: ` mid-sentence (e.g. a URL or
/// narrative prose) must NOT be misclassified as a property line.  Pre-fix
/// behaviour fed `https://example.com/foo :: bar` into `split_once(":: ")`
/// and produced an arbitrary key/value pair attached to the previous
/// block.  Post-fix the LHS must match `validate_set_property`'s alphabet
/// (`^[A-Za-z0-9_-]{1,64}$`); otherwise the line falls through to the
/// content-block branch.
#[test]
fn parse_url_bearing_line_is_content_not_property_i_core_10() {
    let output =
        parse_logseq_markdown("- Block 1\n  See https://example.com/foo :: bar for context");
    // The indented free-form follow-up is a CONTINUATION of Block 1,
    // so it joins Block 1's content (single block) — but the key
    // invariant of I-Core-10 still holds: it must NOT become a property.
    assert_eq!(
        output.blocks.len(),
        1,
        "URL-bearing continuation line must join Block 1, not spawn a \
         block or become a property; got {:?}",
        output.blocks
    );
    assert!(
        output.blocks[0].properties.is_empty(),
        "Block 1 must have no properties; got {:?}",
        output.blocks[0].properties
    );
    assert!(
        output.blocks[0].content.contains("Block 1"),
        "original bullet text must survive; got {:?}",
        output.blocks[0].content
    );
    assert!(
        output.blocks[0].content.contains("https://example.com/foo"),
        "URL-bearing line must round-trip as content; got {:?}",
        output.blocks[0].content
    );
}

/// I-Core-10: prose-style `Some text :: notes` lines (no list prefix, no
/// valid key alphabet) must also fall through to the content-block branch.
#[test]
fn parse_prose_with_double_colon_is_content_i_core_10() {
    let output = parse_logseq_markdown("- Parent\n  Some text :: notes :: more");
    // Indented prose joins Parent as a continuation line; the
    // I-Core-10 invariant (it must not be parsed as a property) holds.
    assert_eq!(
        output.blocks.len(),
        1,
        "free-form continuation line must join Parent, not spawn a block; got {:?}",
        output.blocks
    );
    assert!(
        output.blocks[0].properties.is_empty(),
        "Parent must have no properties; got {:?}",
        output.blocks[0].properties
    );
    assert_eq!(
        output.blocks[0].content, "Parent\nSome text :: notes :: more",
        "continuation text must be newline-joined onto Parent; got {:?}",
        output.blocks[0].content
    );
}

/// I-Core-10: keys longer than 64 chars are rejected by
/// `validate_set_property` and must therefore also be rejected by the
/// import discriminator (otherwise the import succeeds but the resulting
/// `set_property` op fails downstream).
#[test]
fn parse_oversized_key_is_content_i_core_10() {
    let long_key = "a".repeat(65);
    let line = format!("- Parent\n  {long_key}:: value");
    let output = parse_logseq_markdown(&line);
    // The oversized-key line is not a valid property, so it falls
    // through to the continuation branch and joins Parent (single block).
    assert_eq!(
        output.blocks.len(),
        1,
        "oversized key must become content (joined as continuation)"
    );
    assert!(
        output.blocks[0].properties.is_empty(),
        "Parent must have no property when key is >64 chars"
    );
    assert!(
        output.blocks[0].content.contains(&long_key),
        "oversized-key text must round-trip as continuation content"
    );
}

/// I-Core-10: regression coverage that the canonical `key:: value` shape
/// (the one `parse_properties` already exercises) still works after the
/// stricter discriminator.  All three keys here match the post-fix
/// alphabet.
#[test]
fn parse_property_canonical_shape_still_works_i_core_10() {
    let output = parse_logseq_markdown(
        "- Task\n  priority:: high\n  due:: 2025-01-01\n  my_key-1:: anything",
    );
    assert_eq!(output.blocks.len(), 1);
    assert_eq!(output.blocks[0].properties.len(), 3);
    assert_eq!(
        output.blocks[0].properties[0],
        ("priority".into(), "high".into())
    );
    assert_eq!(
        output.blocks[0].properties[1],
        ("due".into(), "2025-01-01".into())
    );
    assert_eq!(
        output.blocks[0].properties[2],
        ("my_key-1".into(), "anything".into())
    );
}

/// An indented non-bullet line following a bullet is a continuation
/// of that bullet's body and must JOIN the same block (newline-joined),
/// not be split into a separate block.
#[test]
fn parse_continuation_line_joins_bullet_682() {
    let output = parse_logseq_markdown("- First line of bullet\n  second line of same bullet");
    assert_eq!(
        output.blocks.len(),
        1,
        "continuation line must join the bullet, not spawn a new block; got {:?}",
        output.blocks
    );
    assert_eq!(
        output.blocks[0].content,
        "First line of bullet\nsecond line of same bullet"
    );
    assert_eq!(output.blocks[0].depth, 0);
}

/// Multiple continuation lines all join the one owning bullet, and a
/// following bullet starts a fresh block.
#[test]
fn parse_multiple_continuation_lines_join_then_next_bullet_682() {
    let output =
        parse_logseq_markdown("- Bullet A\n  cont one\n  cont two\n- Bullet B\n  cont three");
    assert_eq!(output.blocks.len(), 2, "got {:?}", output.blocks);
    assert_eq!(output.blocks[0].content, "Bullet A\ncont one\ncont two");
    assert_eq!(output.blocks[1].content, "Bullet B\ncont three");
}

/// A `key:: value` line nested under a grandchild must attach to the
/// block that indentation says owns it (the nearest preceding block at or
/// above the property's depth), NOT to the most-recently-pushed block.
#[test]
fn parse_nested_property_attaches_to_indentation_owner_682() {
    // Parent(0) > Child(1) > Grandchild(2), then a property indented at
    // depth 1 (`    ` = 4 spaces under Grandchild's body would own
    // Grandchild; here we indent at depth 1 so the Child owns it). Then a
    // later sibling Child2 must NOT receive it.
    let output =
        parse_logseq_markdown("- Parent\n  - Child\n    - Grandchild\n    owner:: gc\n  - Child2");
    // 4 bullets, no extra blocks (the property line is not a block).
    assert_eq!(output.blocks.len(), 4, "got {:?}", output.blocks);
    assert_eq!(output.blocks[0].content, "Parent");
    assert_eq!(output.blocks[1].content, "Child");
    assert_eq!(output.blocks[2].content, "Grandchild");
    assert_eq!(output.blocks[3].content, "Child2");
    // The property at depth 2 (`    ` = 4 spaces) owns the nearest block
    // with depth <= 2, which is Grandchild (depth 2) — NOT Child2.
    assert_eq!(
        output.blocks[2].properties,
        vec![("owner".to_string(), "gc".to_string())],
        "property must attach to the indentation owner (Grandchild); got {:?}",
        output.blocks,
    );
    assert!(
        output.blocks[3].properties.is_empty(),
        "later sibling Child2 must NOT receive the nested property; got {:?}",
        output.blocks[3].properties,
    );
}

/// A property indented at a parent's level attaches to the parent,
/// not to a deeper-but-more-recent descendant. This is the precise
/// "attach by recency vs indentation" case: attaching by recency would
/// land the property on the most-recently-pushed (deeper) block.
#[test]
fn parse_property_attaches_to_shallow_owner_not_recent_deep_682() {
    // Parent(0) > Child(1), then a property at depth 0 must own Parent,
    // even though Child was pushed most recently.
    let output = parse_logseq_markdown("- Parent\n  - Child\nstatus:: done");
    assert_eq!(output.blocks.len(), 2, "got {:?}", output.blocks);
    assert_eq!(
        output.blocks[0].properties,
        vec![("status".to_string(), "done".to_string())],
        "depth-0 property must attach to Parent; got {:?}",
        output.blocks,
    );
    assert!(
        output.blocks[1].properties.is_empty(),
        "Child must NOT receive the depth-0 property; got {:?}",
        output.blocks[1].properties,
    );
}

/// The property lines before the first block are Logseq's page
/// properties, read as front matter. A property line after a block with
/// no block at or left of its indentation is still dropped with a warning.
#[test]
fn property_lines_before_any_block_are_page_properties() {
    let output = parse_logseq_markdown("orphan:: value\n\nkey:: v\n- First bullet");
    assert_eq!(
        output.frontmatter,
        [
            ("orphan".to_string(), "value".to_string()),
            ("key".to_string(), "v".to_string())
        ]
    );
    assert_eq!(output.blocks.len(), 1, "got {:?}", output.blocks);
    assert_eq!(output.blocks[0].content, "First bullet");
    assert!(output.blocks[0].properties.is_empty());
    assert!(output.warnings.is_empty(), "{:?}", output.warnings);

    let orphan = parse_logseq_markdown("  - a\nkey:: v\n");
    assert_eq!(orphan.blocks[0].content, "a");
    assert!(orphan.blocks[0].properties.is_empty());
    assert!(orphan.frontmatter.is_empty());
    assert_eq!(
        orphan.warnings,
        [
            "1 property line(s) had no owning block at or above their indentation and were \
             dropped"
        ]
    );
}

/// A planning line whose repeater ends in a character wider than
/// one byte is unreadable, so it stays text, rather than panicking in the
/// repeat-rule split. The fuzz lane found it.
#[test]
fn a_planning_line_with_a_multibyte_repeater_stays_text() {
    let output = parse_logseq_markdown("- a\n  SCHEDULED: <2026-09-08 .+1\u{b6}>\n");
    assert_eq!(output.blocks.len(), 1);
    assert_eq!(
        output.blocks[0].content,
        "a\nSCHEDULED: <2026-09-08 .+1\u{b6}>"
    );
    assert!(
        output.blocks[0].properties.is_empty(),
        "{:?}",
        output.blocks[0].properties
    );
}

/// A `((uuid))` naming the `id::` of a block that ends in an
/// `^id` of its own names no block, that `^id` being the anchor, so it is
/// stripped and counted as any other.
#[test]
fn a_ref_to_an_id_line_an_own_anchor_overrides_is_stripped() {
    let output =
        parse_logseq_markdown(&format!("- Both ^x\n  id:: {UUID_C}\n- see (({UUID_C}))\n"));
    assert_eq!(output.blocks[1].content, "see");
    assert_eq!(
        output.warnings,
        [
            "1 ((block-ref)) reference(s) were stripped from imported content and could not \
             be preserved"
        ]
    );
}

/// A first bullet reading `- :: value` is a block, not a page
/// property keyed `-`, in an import and in a page's own source.
#[test]
fn a_first_bullet_shaped_like_a_property_is_a_block() {
    for output in [
        parse_logseq_markdown("- :: value\n"),
        parse_document_outline("- :: value\n"),
        parse_document_outline("- ::\t ^01J00000000000000000000000\n"),
    ] {
        assert!(output.frontmatter.is_empty(), "{:?}", output.frontmatter);
        assert_eq!(output.blocks.len(), 1, "got {:?}", output.blocks);
    }
}

/// Logseq's `alias::` is the page's aliases and `tags::` its
/// tags, each a comma-separated list whose items may be written as
/// `[[Page]]` or `#tag`; a comma inside `[[…]]` is the name's own. Other
/// keys, `title::` included, are page properties as written, and a
/// reserved key is text, as front matter keeps it.
#[test]
fn logseq_alias_and_tags_lines_are_lists() {
    let output = parse_logseq_markdown(
        "title:: Project Atlas\nAlias:: Atlas, [[Beta, Inc]]\n\
         tags:: project, #q3, #[[Q3 plans]], [[x]]\nspace:: S\n- body",
    );
    assert_eq!(
        output.frontmatter,
        [
            ("title".to_string(), "Project Atlas".to_string()),
            ("aliases".to_string(), "Atlas, Beta, Inc".to_string()),
            ("tags".to_string(), "project, q3, Q3 plans, x".to_string()),
        ]
    );
    assert_eq!(
        output.frontmatter_list_items["aliases"],
        ["Atlas", "Beta, Inc"]
    );
    assert_eq!(
        output.frontmatter_list_items["tags"],
        ["project", "q3", "Q3 plans", "x"]
    );
    assert_eq!(output.blocks.len(), 1);
    assert_eq!(output.frontmatter_text, ["space: S"]);
    assert_eq!(output.warnings.len(), 1, "{:?}", output.warnings);
}

/// A Logseq `id:: <uuid>` line is its block's anchor, so a
/// `((uuid))` naming it is kept, before or after the line, to be resolved
/// once the block exists; a ref to no block of the file is stripped as
/// before. `collapsed:: true` is the block's collapsed state and
/// `heading:: true` makes it a heading one level below Logseq's outline
/// level, as Logseq renders it, unless it is one already. Each line is
/// consumed, but an `id::` on a block with an `^id` of its own, whose
/// anchor that is.
#[test]
fn logseq_bookkeeping_lines_are_read_on_import() {
    let md = format!(
        "- Read (({})) and (({UUID_B}))\n- Quote\n  id:: {UUID_A}\n  collapsed:: true\n\
         \x20 - Plan\n    heading:: true\n    collapsed:: false\n- Top\n  heading:: 1\n\
         - Kept\n  heading:: big\n  id:: not-a-uuid\n- ## Done\n  heading:: true\n\
         - Both ^x\n  id:: {UUID_C}\n",
        UUID_A.to_uppercase()
    );
    let output = parse_logseq_markdown(&md);
    type Shape<'a> = (&'a str, Option<&'a str>, &'a [(String, String)]);
    let shapes: Vec<Shape<'_>> = output
        .blocks
        .iter()
        .map(|b| {
            (
                b.content.as_str(),
                b.block_anchor.as_deref(),
                b.properties.as_slice(),
            )
        })
        .collect();
    let kept = [
        ("heading".to_string(), "big".to_string()),
        ("id".to_string(), "not-a-uuid".to_string()),
    ];
    let both = [("id".to_string(), UUID_C.to_string())];
    assert_eq!(
        shapes,
        [
            (
                format!("Read (({})) and", UUID_A.to_uppercase()).as_str(),
                None,
                &[][..]
            ),
            ("Quote", Some(UUID_A), &[][..]),
            ("### Plan", None, &[][..]),
            ("# Top", None, &[][..]),
            ("Kept", None, &kept[..]),
            ("## Done", None, &[][..]),
            ("Both", Some("x"), &both[..]),
        ]
    );
    assert_eq!(output.collapsed, [1]);
    assert_eq!(
        output.warnings,
        [
            "1 ((block-ref)) reference(s) were stripped from imported content and could not \
             be preserved"
        ]
    );
}

/// Once the blocks exist, each `((uuid))` naming one becomes
/// its `((ULID))`, matched ignoring case; a ref in an inline code span,
/// or to no block, is kept as written.
#[test]
fn resolve_logseq_refs_swaps_known_ids_outside_code() {
    let ulid = "01J0000000000000000000000A";
    let target = |uuid: &str| (uuid == UUID_A).then(|| ulid.to_string());
    let content = format!(
        "see (({})) and `(({UUID_A}))`\nthen (({UUID_A})) or (({UUID_B}))",
        UUID_A.to_uppercase()
    );
    assert_eq!(
        resolve_logseq_refs(&content, target).as_deref(),
        Some(
            format!("see (({ulid})) and `(({UUID_A}))`\nthen (({ulid})) or (({UUID_B}))").as_str()
        )
    );
    assert_eq!(resolve_logseq_refs(&format!("(({UUID_B}))"), target), None);
}

/// A Logseq `:LOGBOOK:` drawer, the clock history under a
/// task, is dropped through its `:END:` line, or up to the next block
/// when it is never closed, and counted in one warning.
#[test]
fn a_logseq_logbook_drawer_is_dropped_with_a_warning() {
    let output = parse_logseq_markdown(
        "- DONE Task\n  :LOGBOOK:\n  CLOCK: [2026-09-20 Sun 10:00:00]--[2026-09-20 Sun \
         10:30:00] =>  00:30:00\n  :END:\n  after\n- Next\n  :LOGBOOK:\n  CLOCK: [x]\n- Last\n  \
         kept",
    );
    let contents: Vec<&str> = output.blocks.iter().map(|b| b.content.as_str()).collect();
    assert_eq!(contents, ["Task\nafter", "Next", "Last\nkept"]);
    assert_eq!(
        output.warnings,
        ["2 Logseq :LOGBOOK: drawer(s) were dropped"]
    );
}

// ------------------------------------------------------------------
// Direct unit tests for `parse_frontmatter` / `strip_frontmatter`
// (the line-based YAML scalar parser + the two-position fence excisor).
// These exercise the helpers directly rather than through the whole
// `parse_logseq_markdown` pipeline, pinning the edge cases the round-trip
// tests don't reach.
// ------------------------------------------------------------------

/// The fence may appear immediately after a leading `# Heading` line
/// (Agaric's older export shape). The heading must survive in the body and
/// the fenced scalars must be parsed out.
#[test]
fn strip_frontmatter_after_heading_excises_fence_keeps_heading_1432() {
    let mut fm: Vec<(String, String)> = Vec::new();
    let mut list_items: std::collections::HashMap<String, Vec<String>> =
        std::collections::HashMap::new();
    let mut warns: Vec<String> = Vec::new();
    let body = strip_frontmatter(
        "# My Title\n\n---\ncategory: notes\n---\n\n- body\n",
        PropertyNames::NONE,
        &mut fm,
        &mut list_items,
        &mut Vec::new(),
        &mut warns,
    );
    assert_eq!(fm, vec![("category".to_string(), "notes".to_string())]);
    assert!(
        body.starts_with("# My Title"),
        "heading line must be preserved in the body; got {body:?}"
    );
    assert!(
        body.contains("- body"),
        "post-fence body must survive; got {body:?}"
    );
    assert!(
        !body.contains("category:"),
        "the fenced frontmatter must be excised from the body; got {body:?}"
    );
}

/// A value containing a colon (URL, `HH:MM` time, …) must split on the
/// FIRST `:` only — the rest of the value (further colons included) is
/// kept verbatim.
#[test]
fn parse_frontmatter_value_with_colon_splits_on_first_only_1432() {
    let mut warns: Vec<String> = Vec::new();
    let mut list_items: std::collections::HashMap<String, Vec<String>> =
        std::collections::HashMap::new();
    let (pairs, _) = parse_frontmatter(
        "homepage: https://example.com/path\nstart: 09:00",
        PropertyNames::NONE,
        &mut list_items,
        &mut warns,
    );
    assert_eq!(
        pairs,
        vec![
            (
                "homepage".to_string(),
                "https://example.com/path".to_string()
            ),
            ("start".to_string(), "09:00".to_string()),
        ],
        "value colons must be preserved (split on first `:` only); got {pairs:?}"
    );
    assert!(
        warns.is_empty(),
        "valid scalars must not warn; got {warns:?}"
    );
}

/// A single layer of matching surrounding quotes is stripped from the
/// value (both `"…"` and `'…'`).
#[test]
fn parse_frontmatter_quoted_value_is_unquoted_1432() {
    let mut warns: Vec<String> = Vec::new();
    let mut list_items: std::collections::HashMap<String, Vec<String>> =
        std::collections::HashMap::new();
    let (pairs, _) = parse_frontmatter(
        "title: \"Quoted Value\"\nnickname: 'single quoted'",
        PropertyNames::NONE,
        &mut list_items,
        &mut warns,
    );
    assert_eq!(
        pairs,
        vec![
            ("title".to_string(), "Quoted Value".to_string()),
            ("nickname".to_string(), "single quoted".to_string()),
        ],
        "a single layer of matching quotes must be stripped; got {pairs:?}"
    );
}

/// An unclosed `---` fence is treated as plain content: no frontmatter is
/// parsed and the input body is returned unchanged.
#[test]
fn strip_frontmatter_unclosed_fence_is_content_1432() {
    let mut fm: Vec<(String, String)> = Vec::new();
    let mut list_items: std::collections::HashMap<String, Vec<String>> =
        std::collections::HashMap::new();
    let mut warns: Vec<String> = Vec::new();
    let input = "---\ncategory: notes\n- a bullet with no closing fence";
    let body = strip_frontmatter(
        input,
        PropertyNames::NONE,
        &mut fm,
        &mut list_items,
        &mut Vec::new(),
        &mut warns,
    );
    assert!(
        fm.is_empty(),
        "an unclosed fence must yield no frontmatter; got {fm:?}"
    );
    assert_eq!(
        body, input,
        "an unclosed fence must return the input unchanged; got {body:?}"
    );
}

/// An inline array value (`tags: [a, b]`) is parse-and-ignored (
/// scope) with a warning — it must NOT be imported as a literal text
/// scalar, and must not crash.
/// Inline flow sequences (`[a, b]`) are now PRESERVED as a single
/// comma-joined scalar (the exporter writes `aliases`/`tags` as flow
/// sequences, so dropping them lost every exported alias/tag on re-import).
/// A flow MAPPING (`{..}`) has no scalar projection and stays
/// skipped-with-warning.
#[test]
fn parse_frontmatter_flow_sequence_is_preserved_as_joined_scalar_1917() {
    let mut warns: Vec<String> = Vec::new();
    let mut list_items: std::collections::HashMap<String, Vec<String>> =
        std::collections::HashMap::new();
    let (pairs, _) = parse_frontmatter(
        "tags: [a, b]\ncategory: notes",
        PropertyNames::NONE,
        &mut list_items,
        &mut warns,
    );
    assert_eq!(
        pairs,
        vec![
            ("tags".to_string(), "a, b".to_string()),
            ("category".to_string(), "notes".to_string()),
        ],
        "a flow sequence must be preserved as a comma-joined scalar; got {pairs:?}"
    );
    assert_eq!(
        list_items.get("tags"),
        Some(&vec!["a".to_string(), "b".to_string()]),
        "the real item boundaries must also be recorded; got {list_items:?}"
    );
    assert!(
        warns.is_empty(),
        "preserving a flow sequence must not warn; got {warns:?}"
    );
}

/// A flow sequence whose items are quoted (and contain a comma
/// inside the quotes) is split only on top-level commas and unquoted.
/// The REAL (unjoined) item boundaries are recorded in
/// `list_items`, so a quoted item's inner comma (`"Beta, Inc"`) is
/// distinguishable from two separate items even though the legacy
/// `pairs` scalar joins them identically.
#[test]
fn parse_frontmatter_flow_sequence_quoted_items_split_top_level_only_1917() {
    let mut warns: Vec<String> = Vec::new();
    let mut list_items: std::collections::HashMap<String, Vec<String>> =
        std::collections::HashMap::new();
    let (pairs, _) = parse_frontmatter(
        r#"aliases: [Alpha, "Beta, Inc", Gamma]"#,
        PropertyNames::NONE,
        &mut list_items,
        &mut warns,
    );
    assert_eq!(
        pairs,
        vec![("aliases".to_string(), "Alpha, Beta, Inc, Gamma".to_string())],
        "quoted items must not split on their inner comma; got {pairs:?}"
    );
    assert_eq!(
        list_items.get("aliases"),
        Some(&vec![
            "Alpha".to_string(),
            "Beta, Inc".to_string(),
            "Gamma".to_string(),
        ]),
        "list_items must preserve the 3 REAL items, quoted comma intact; got {list_items:?}"
    );
}

/// A quote opens a quoted item only at the item's start, so an apostrophe or a
/// double quote inside one is text and its comma still splits; a doubled `'`
/// stays inside a single-quoted item.
#[test]
fn parse_frontmatter_flow_sequence_quote_opens_only_at_an_items_start() {
    let cases: [(&str, &[&str]); 6] = [
        ("aliases: [O'Brien, Smith]", &["O'Brien", "Smith"]),
        (
            "aliases: [Smith, O'Brien, Jones]",
            &["Smith", "O'Brien", "Jones"],
        ),
        ("aliases: [6\" nail, Smith]", &["6\" nail", "Smith"]),
        ("aliases: [ 'Beta, Inc', Smith]", &["Beta, Inc", "Smith"]),
        ("aliases: ['It''s, well', Smith]", &["It''s, well", "Smith"]),
        ("aliases: [\"It's, well\", Smith]", &["It's, well", "Smith"]),
    ];
    for (yaml, items) in cases {
        let mut list_items = std::collections::HashMap::new();
        parse_frontmatter(yaml, PropertyNames::NONE, &mut list_items, &mut Vec::new());
        assert_eq!(list_items["aliases"], items, "{yaml}");
    }
}

/// Block-style sequences (`key:` then `- item` lines) round-trip
/// identically to the inline flow form.
#[test]
fn parse_frontmatter_block_sequence_is_preserved_as_joined_scalar_1917() {
    let mut warns: Vec<String> = Vec::new();
    let mut list_items: std::collections::HashMap<String, Vec<String>> =
        std::collections::HashMap::new();
    let (pairs, _) = parse_frontmatter(
        "aliases:\n  - First\n  - Second\ncategory: notes",
        PropertyNames::NONE,
        &mut list_items,
        &mut warns,
    );
    assert_eq!(
        pairs,
        vec![
            ("aliases".to_string(), "First, Second".to_string()),
            ("category".to_string(), "notes".to_string()),
        ],
        "a block-style sequence must be preserved as a comma-joined scalar; got {pairs:?}"
    );
    assert_eq!(
        list_items.get("aliases"),
        Some(&vec!["First".to_string(), "Second".to_string()]),
        "block-style sequence items must also be recorded; got {list_items:?}"
    );
    assert!(
        warns.is_empty(),
        "preserving a block sequence must not warn; got {warns:?}"
    );
}

/// A flow MAPPING (`{a: b}`) has no sensible scalar projection, so it is kept
/// as text with a warning.
#[test]
fn parse_frontmatter_flow_mapping_is_kept_as_text_with_warning_1917() {
    let mut warns: Vec<String> = Vec::new();
    let mut list_items: std::collections::HashMap<String, Vec<String>> =
        std::collections::HashMap::new();
    let (pairs, text) = parse_frontmatter(
        "meta: {a: 1}\ncategory: notes",
        PropertyNames::NONE,
        &mut list_items,
        &mut warns,
    );
    assert_eq!(
        pairs,
        vec![("category".to_string(), "notes".to_string())],
        "a flow mapping is no property; only the scalar is; got {pairs:?}"
    );
    assert_eq!(text, ["meta: {a: 1}"]);
    assert_eq!(
        warns,
        [
            "front matter `meta: {a: 1}` was kept as text: it is a mapping, which a property \
             cannot hold"
        ]
    );
}

/// A `key: |` literal block scalar with indented continuation
/// lines parses with no line kept as text, and the joined
/// (newline-separated) value is captured.
#[test]
fn parse_frontmatter_literal_block_scalar_captured_no_invalid_1590() {
    let mut warns: Vec<String> = Vec::new();
    let mut list_items: std::collections::HashMap<String, Vec<String>> =
        std::collections::HashMap::new();
    let (pairs, _) = parse_frontmatter(
        "summary: |\n  first line\n  second line\ncategory: notes",
        PropertyNames::NONE,
        &mut list_items,
        &mut warns,
    );
    assert_eq!(
        pairs,
        vec![
            ("summary".to_string(), "first line\nsecond line".to_string()),
            ("category".to_string(), "notes".to_string()),
        ],
        "a literal block scalar must be captured (newline-joined) and the \
         trailing scalar must still parse; got {pairs:?}"
    );
    assert!(
        warns.is_empty(),
        "block-scalar continuations must not warn as invalid; got {warns:?}"
    );
}

/// A `key: >` folded block scalar joins continuation lines with
/// spaces and does not warn.
#[test]
fn parse_frontmatter_folded_block_scalar_captured_no_invalid_1590() {
    let mut warns: Vec<String> = Vec::new();
    let mut list_items: std::collections::HashMap<String, Vec<String>> =
        std::collections::HashMap::new();
    let (pairs, _) = parse_frontmatter(
        "desc: >\n  one\n  two\n  three",
        PropertyNames::NONE,
        &mut list_items,
        &mut warns,
    );
    assert_eq!(
        pairs,
        vec![("desc".to_string(), "one two three".to_string())],
        "a folded block scalar must be space-joined; got {pairs:?}"
    );
    assert!(
        warns.is_empty(),
        "folded block-scalar continuations must not warn; got {warns:?}"
    );
}

/// Chomping indicators (`|-`, `>+`) on the block header are
/// accepted: the continuation lines are still consumed without warning.
#[test]
fn parse_frontmatter_block_scalar_chomping_indicators_1590() {
    let mut warns: Vec<String> = Vec::new();
    let mut list_items: std::collections::HashMap<String, Vec<String>> =
        std::collections::HashMap::new();
    let (pairs, _) = parse_frontmatter(
        "lit: |-\n  alpha\n  beta\nfold: >+\n  gamma\n  delta",
        PropertyNames::NONE,
        &mut list_items,
        &mut warns,
    );
    assert_eq!(
        pairs,
        vec![
            ("lit".to_string(), "alpha\nbeta".to_string()),
            ("fold".to_string(), "gamma delta".to_string()),
        ],
        "chomping indicators must be parsed and the blocks captured; got {pairs:?}"
    );
    assert!(
        warns.is_empty(),
        "chomping-indicator block scalars must not warn; got {warns:?}"
    );
}

/// A genuinely invalid line (non-indented, no colon, not a
/// continuation of any block) is kept as text with a warning naming it.
#[test]
fn parse_frontmatter_invalid_non_indented_line_still_warns_1590() {
    let mut warns: Vec<String> = Vec::new();
    let mut list_items: std::collections::HashMap<String, Vec<String>> =
        std::collections::HashMap::new();
    let (pairs, text) = parse_frontmatter(
        "category: notes\nthis is not yaml",
        PropertyNames::NONE,
        &mut list_items,
        &mut warns,
    );
    assert_eq!(
        pairs,
        vec![("category".to_string(), "notes".to_string())],
        "the scalar must parse; the stray line is none; got {pairs:?}"
    );
    assert_eq!(text, ["this is not yaml"]);
    assert_eq!(
        warns,
        ["front matter `this is not yaml` was kept as text: it is not a `key: value` line"]
    );
}

/// A `#` line inside an entry kept as text is the entry's own; one outside is a
/// comment, which says nothing.
#[test]
fn a_hash_line_of_an_entry_kept_as_text_is_kept_with_it() {
    let mut list_items = std::collections::HashMap::new();
    let mut warns = Vec::new();
    let (pairs, text) = parse_frontmatter(
        "# comment\nGröße: |\n  first\n  # heading\n\n  last\ncategory: notes",
        PropertyNames::NONE,
        &mut list_items,
        &mut warns,
    );
    assert_eq!(text, ["Größe: |", "  first", "  # heading", "  last"]);
    assert_eq!(pairs, [("category".to_owned(), "notes".to_owned())]);
}

/// Normal `key: value` scalars are unaffected by the block-scalar
/// handling (no false block detection, no warnings).
#[test]
fn parse_frontmatter_plain_scalars_unaffected_by_block_handling_1590() {
    let mut warns: Vec<String> = Vec::new();
    let mut list_items: std::collections::HashMap<String, Vec<String>> =
        std::collections::HashMap::new();
    let (pairs, _) = parse_frontmatter(
        "title: Hello\nstatus: draft",
        PropertyNames::NONE,
        &mut list_items,
        &mut warns,
    );
    assert_eq!(
        pairs,
        vec![
            ("title".to_string(), "Hello".to_string()),
            ("status".to_string(), "draft".to_string()),
        ],
        "plain scalars must be unaffected; got {pairs:?}"
    );
    assert!(
        warns.is_empty(),
        "plain scalars must not warn; got {warns:?}"
    );
}

#[test]
fn parse_depth_clamping_emits_warning() {
    // A chain of bullets, its last three past the depth limit.
    let content: String = (0..MAX_IMPORT_DEPTH + 4)
        .map(|d| format!("{}- Block {d}\n", "  ".repeat(d)))
        .collect();
    let output = parse_logseq_markdown(&content);

    // The deep blocks are clamped to MAX_IMPORT_DEPTH
    for block in &output.blocks[MAX_IMPORT_DEPTH..] {
        assert_eq!(
            block.depth, MAX_IMPORT_DEPTH,
            "block depth should be clamped to MAX_IMPORT_DEPTH"
        );
    }

    // Warnings should contain a depth-clamping message
    assert_eq!(output.warnings.len(), 1, "should have exactly one warning");
    assert!(
        output.warnings[0].contains(&format!(
            "3 block(s) exceeded maximum depth of {MAX_IMPORT_DEPTH} and were flattened"
        )),
        "warning message should describe clamped blocks, got: {}",
        output.warnings[0]
    );
}

// ------------------------------------------------------------------
// Coverage for import-path behaviors. These PIN current behavior; a
// regression that alters them fails CI.
// ------------------------------------------------------------------

/// A mapping has both braces: a value with one of them is plain text.
#[test]
fn a_front_matter_value_with_one_brace_is_a_property() {
    let mut warns = Vec::new();
    let (pairs, text) = parse_frontmatter(
        "open: {draft\nclose: 3} apples}",
        PropertyNames::NONE,
        &mut std::collections::HashMap::new(),
        &mut warns,
    );
    assert_eq!(
        pairs,
        [
            ("open".into(), "{draft".into()),
            ("close".into(), "3} apples}".into()),
        ]
    );
    assert_eq!((text, warns), (Vec::new(), Vec::new()));
}

/// The SCALAR
/// de-dup path: a repeated plain-scalar key keeps the FIRST value and
/// emits an "appears more than once" warning (the scalar path in `front_matter.rs`).
#[test]
fn parse_frontmatter_duplicate_scalar_key_keeps_first_and_warns_1922() {
    let mut warns: Vec<String> = Vec::new();
    let mut list_items: std::collections::HashMap<String, Vec<String>> =
        std::collections::HashMap::new();
    let (pairs, _) = parse_frontmatter(
        "title: A\ntitle: B",
        PropertyNames::NONE,
        &mut list_items,
        &mut warns,
    );
    assert_eq!(
        pairs,
        vec![("title".to_string(), "A".to_string())],
        "a duplicate scalar key must keep the FIRST value; got {pairs:?}"
    );
    assert_eq!(
        warns.len(),
        1,
        "exactly one duplicate-key warning expected; got {warns:?}"
    );
    assert!(
        warns[0].contains("appears more than once") && warns[0].contains("keeping the first value"),
        "warning must name the keep-first de-dup semantics; got {warns:?}"
    );
}

/// The items of a list key written twice are the first list's, as its value is.
#[test]
fn a_list_key_written_twice_keeps_the_items_of_the_first() {
    let mut list_items = std::collections::HashMap::new();
    let (pairs, text) = parse_frontmatter(
        "aliases: [\"Beta, Inc\", Oak]\naliases: [Elm]",
        PropertyNames::NONE,
        &mut list_items,
        &mut Vec::new(),
    );
    assert_eq!(pairs, [("aliases".into(), "Beta, Inc, Oak".into())]);
    assert_eq!(list_items["aliases"], ["Beta, Inc", "Oak"]);
    assert_eq!(text, ["aliases: Elm"]);
}

/// The
/// BLOCK-SCALAR de-dup path (`commit_block!`): a duplicate block-scalar
/// key (`note: |` twice) keeps the first captured value and warns.
#[test]
fn parse_frontmatter_duplicate_block_scalar_key_keeps_first_and_warns_1922() {
    let mut warns: Vec<String> = Vec::new();
    let mut list_items: std::collections::HashMap<String, Vec<String>> =
        std::collections::HashMap::new();
    let (pairs, _) = parse_frontmatter(
        "note: |\n  x\nnote: |\n  y",
        PropertyNames::NONE,
        &mut list_items,
        &mut warns,
    );
    assert_eq!(
        pairs,
        vec![("note".to_string(), "x".to_string())],
        "a duplicate block-scalar key must keep the FIRST captured value; got {pairs:?}"
    );
    assert_eq!(
        warns.len(),
        1,
        "exactly one duplicate-key warning expected; got {warns:?}"
    );
    assert!(
        warns[0].contains("appears more than once") && warns[0].contains("keeping the first value"),
        "block-scalar duplicate must warn with keep-first semantics; got {warns:?}"
    );
}

/// `parse_block_scalar_indicator`
/// edge cases asserted at the HELPER level (the existing _1590 tests only
/// hit it indirectly): folded vs literal flag, the indent-digit form
/// (`|2`), order-independence (`>2-`), trailing-comment tolerance
/// (`| # literal`), and rejection of non-block-scalar values. The
/// chomping indicator is still ACCEPTED (`|-`/`>+`/`>2-` parse) but no
/// longer stored, so we assert acceptance via `Some(..)`, not a bool.
#[test]
fn parse_block_scalar_indicator_edge_cases_1922() {
    // Literal `|` -> folded == false.
    let lit = parse_block_scalar_indicator("|").expect("`|` is a block scalar");
    assert!(!lit.folded, "`|` is literal (not folded)");
    // Folded `>` -> folded == true.
    let fold = parse_block_scalar_indicator(">").expect("`>` is a block scalar");
    assert!(fold.folded, "`>` is folded");
    // Strip chomping `|-` -> still accepted, literal.
    let strip = parse_block_scalar_indicator("|-").expect("`|-` is a block scalar");
    assert!(!strip.folded);
    // Keep chomping `>+` -> still accepted, folded.
    let keep = parse_block_scalar_indicator(">+").expect("`>+` is a block scalar");
    assert!(keep.folded);
    // Indent digit `|2` -> accepted, literal.
    let indent = parse_block_scalar_indicator("|2").expect("`|2` is a block scalar");
    assert!(!indent.folded);
    // Order-independent `>2-` -> still accepted, folded.
    let mixed = parse_block_scalar_indicator(">2-").expect("`>2-` is a block scalar");
    assert!(mixed.folded);
    // Trailing comment tolerated: `| # literal block`.
    let commented =
        parse_block_scalar_indicator("| # literal block").expect("trailing comment tolerated");
    assert!(!commented.folded);
    // Rejections: not a block-scalar header -> None.
    assert!(
        parse_block_scalar_indicator("x").is_none(),
        "`x` is a plain scalar, not a block header"
    );
    assert!(
        parse_block_scalar_indicator("|x").is_none(),
        "`|x` carries garbage after the indicator"
    );
    assert!(
        parse_block_scalar_indicator("||").is_none(),
        "`||` is not a valid block-scalar header"
    );
    assert!(
        parse_block_scalar_indicator("").is_none(),
        "an empty value is not a block-scalar header"
    );
}

// ── insta snapshot tests — import output shapes ──────────────
//
// WHY: `parse_logseq_markdown` returns a wide, nested structure, and the
// ~60 tests above each pin one or two fields of one or two elements of
// it (`output.blocks[1].content`, `output.warnings.len()`). That is
// exactly the shape where a change lands unnoticed: a new `ParsedBlock`
// field, a re-ordered warning, a block boundary that moves by one line —
// all leave every existing assertion green. The snapshots below make the
// WHOLE parse product the assertion, for three representative documents.
//
// EXHAUSTIVENESS: the mirrors below destructure `ParseOutput`,
// `ParsedBlock` and `AttachmentRef` WITHOUT a `..` rest pattern, so
// adding a field to any of them fails to COMPILE here rather than
// silently escaping the snapshot. If a build breaks on one of these,
// add the field to the mirror — do not add `..`.
//
// DETERMINISM: `frontmatter_list_items` is a `HashMap`, whose iteration
// order is not stable, so it is collected into a `BTreeMap` before
// snapshotting. Everything else is a literal drawn from the input
// document — no timestamps, ULIDs or hashes — so nothing needs
// redacting.

/// [`output_shape`] of an import of `md`.
fn parse_output_shape(md: &str) -> serde_json::Value {
    output_shape(parse_logseq_markdown(md))
}

/// Serializable mirror of [`ParseOutput`]. See the module note above on
/// why this destructures exhaustively and sorts the `HashMap`.
fn output_shape(output: ParseOutput) -> serde_json::Value {
    let ParseOutput {
        blocks,
        frontmatter,
        frontmatter_list_items,
        frontmatter_text,
        frontmatter_lines,
        frontmatter_refusal,
        collapsed,
        warnings,
    } = output;
    let frontmatter_list_items: std::collections::BTreeMap<String, Vec<String>> =
        frontmatter_list_items.into_iter().collect();
    let mut shape = serde_json::json!({
        "blocks": blocks_shape(blocks),
        "frontmatter": frontmatter,
        "frontmatter_list_items": frontmatter_list_items,
        "warnings": warnings,
    });
    // Only a Logseq file folds blocks, so the other snapshots stay as
    // they were.
    if !frontmatter_text.is_empty() {
        shape["frontmatter_text"] = serde_json::json!(frontmatter_text);
    }
    if !collapsed.is_empty() {
        shape["collapsed"] = serde_json::json!(collapsed);
    }
    // Only a source buffer reads them.
    if !frontmatter_lines.is_empty() {
        let lines: std::collections::BTreeMap<String, usize> =
            frontmatter_lines.into_iter().collect();
        shape["frontmatter_lines"] = serde_json::json!(lines);
    }
    if let Some(refusal) = frontmatter_refusal {
        shape["frontmatter_refusal"] = serde_json::json!(refusal);
    }
    shape
}

/// Serializable mirror of each [`ParsedBlock`].
fn blocks_shape(blocks: Vec<ParsedBlock>) -> Vec<serde_json::Value> {
    blocks
        .into_iter()
        .map(|block| {
            let ParsedBlock {
                content,
                depth,
                properties,
                is_code,
                block_anchor,
                line: _,
            } = block;
            serde_json::json!({
                "content": content,
                "depth": depth,
                "properties": properties,
                "is_code": is_code,
                "block_anchor": block_anchor,
            })
        })
        .collect()
}

/// A well-formed multi-block document: YAML frontmatter carrying both a
/// plain scalar and a flow sequence, three levels of nesting, a block
/// property, a trailing Obsidian `^anchor` marker, and a fenced code
/// region. Pins the block segmentation, the depths, where the property
/// attaches, and which blocks are flagged `is_code`.
#[test]
fn snapshot_parse_output_multi_block_document() {
    let md = concat!(
        "---\n",
        "title: Quarterly Review\n",
        "aliases: [Q3, \"Review, Q3\"]\n",
        "---\n",
        "- Top level block\n",
        "  status:: open\n",
        "  - Nested child\n",
        "    - Grandchild ^anchor-1\n",
        "- ```rust\n",
        "  let tag = \"#notatag\";\n",
        "  ```\n",
        "- Trailing block\n",
    );
    insta::assert_yaml_snapshot!(parse_output_shape(md));
}

/// Malformed / partial input — the case a hand-written assertion tends
/// to under-specify. An unclosed frontmatter fence (it must survive as
/// content rather than be excised: the `---` a thematic break, the
/// `title:` line a paragraph), a bare `-` empty bullet, and a bullet
/// indented fifty columns under it, which is its child: depth counts
/// blocks, not columns, so nothing here is clamped. The clamp
/// itself is pinned by `parse_depth_clamping_emits_warning`.
#[test]
fn snapshot_parse_output_malformed_input() {
    let md = format!(
        "---\ntitle: Never closed\n- First\n-\n{}- Way too deep\n",
        "  ".repeat(25)
    );
    insta::assert_yaml_snapshot!(parse_output_shape(&md));
}

/// The findings each corpus snapshot still pins, where its reading
/// differs from the decided grammar; `""` once it matches. A change that
/// fixes one flips these snapshots and drops its id here. The corpus
/// reads with no file name, so an export's own `# Title` stays a heading
/// here (S6 is pinned by the import command's round trips in
/// `page_cmd_tests.rs`), and the front matter under it stays S8 in the
/// buffer's reading.
const CORPUS_FINDINGS: &[(&str, &str)] = &[
    ("corpus_agaric_export", "S8"),
    ("corpus_agaric_source", ""),
    ("corpus_chatgpt_answer", ""),
    ("corpus_claude_answer", ""),
    ("corpus_code_heavy", ""),
    ("corpus_crlf_windows", ""),
    ("corpus_four_space_outline", ""),
    ("corpus_gdocs_export", ""),
    ("corpus_github_readme", ""),
    ("corpus_logseq_docs_markdown", ""),
    ("corpus_logseq_page", ""),
    ("corpus_meeting_notes_plain", ""),
    ("corpus_nbsp_indent", ""),
    ("corpus_notion_export", ""),
    ("corpus_obsidian_daily", ""),
    ("corpus_obsidian_note", ""),
    ("corpus_ordered_steps", ""),
    ("corpus_roam_export", ""),
    ("corpus_star_checklist", ""),
    ("corpus_tab_bullets", ""),
];

/// Each real-shaped document under `tests/markdown-corpus/` as the
/// three parsers read it: the outline reading a Logseq or Org file import
/// gets (`import`), an Edit as Markdown save and a plain-text paste,
/// snapshotted as `corpus_<file stem>` with `-` written `_`. A Markdown
/// file import reads its blocks as the paste does, a trailing `^word` its
/// anchor. The
/// snapshot is the reviewable spec of what Agaric does with that document
/// today, so a grammar change shows as its diff.
#[test]
fn corpus_documents_read_as_snapshotted() {
    let dir = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/markdown-corpus");
    for entry in std::fs::read_dir(dir).expect("the corpus directory") {
        let path = entry.expect("a corpus entry").path();
        let stem = path
            .file_stem()
            .and_then(std::ffi::OsStr::to_str)
            .expect("a UTF-8 file name");
        let name = format!("corpus_{}", stem.replace('-', "_"));
        let text = std::fs::read_to_string(&path).expect("a UTF-8 document");
        assert!(
            CORPUS_FINDINGS
                .iter()
                .any(|(document, _)| *document == name),
            "{name} names the #5160 findings its snapshot pins in CORPUS_FINDINGS"
        );
        insta::assert_yaml_snapshot!(
            name,
            serde_json::json!({
                "import": output_shape(parse_logseq_markdown(&text)),
                "document": output_shape(parse_document_outline(&text)),
                "paste": blocks_shape(parse_pasted_text(&text)),
            })
        );
    }
}

/// The attachment side of an import: [`detect_attachment_refs`] over a
/// document mixing a markdown image, an Obsidian embed, an
/// inline-code-quoted ref (skipped), an empty-alt image, a remote URL
/// and an already-canonical `attachment:` ref. `full_match` is what the
/// rewrite pass replaces byte-for-byte, so its exact spelling — and
/// which refs are omitted entirely — is the contract.
///
/// The pinned ORDER is scan order, not source order: `detect_attachment_refs`
/// runs the Obsidian-embed scan to completion before the markdown-image
/// scan and never sorts, so the `![[embedded.pdf]]` embed leads even
/// though `![diagram](…)` appears first in the document. Its docstring
/// says "returns the refs in source order", which this snapshot shows is
/// only true for single-syntax documents. Pinned as observed behaviour —
/// if the ordering is later made genuinely source-ordered, this snapshot
/// is the place that says so out loud.
#[test]
fn snapshot_detect_attachment_refs_document() {
    let content = concat!(
        "![diagram](assets/diagram.png) and ![[embedded.pdf]] ",
        "plus `![incode](assets/skip.png)` and ",
        "![](assets/no-alt.jpg) and ![remote](https://example.com/x.png) ",
        "and ![done](attachment:already-canonical)"
    );
    let refs: Vec<serde_json::Value> = detect_attachment_refs(content, &inline_code_spans(content))
        .into_iter()
        .map(|r| {
            let AttachmentRef {
                alt,
                original_ref,
                full_match,
            } = r;
            serde_json::json!({
                "alt": alt,
                "original_ref": original_ref,
                "full_match": full_match,
            })
        })
        .collect();
    insta::assert_yaml_snapshot!(refs);
}

/// The [`ImportResult`] IPC envelope. `ImportResult` is `Serialize +
/// Type`: it is the value the import command returns to the frontend,
/// which renders `page_title` in the completion toast and `warnings` in
/// the lossy-import list. A renamed or retyped field here is a breaking
/// frontend change, not a formatting change — re-blessing this snapshot
/// means the TypeScript side (`bindings.ts` and its consumers) has to
/// move in the same PR.
#[test]
fn snapshot_import_result_wire_shape() {
    let result = ImportResult {
        page_title: "Quarterly Review".into(),
        page_id: "01J00000000000000000PAGE01".into(),
        blocks_created: 12,
        properties_set: 3,
        collapsed: vec!["01J00000000000000000BLOCK1".into()],
        warnings: vec![
            "1 block(s) exceeded maximum depth of 19 and were flattened".into(),
            "stripped 2 unresolvable ((block-ref)) token(s)".into(),
        ],
        anchors: vec![ImportAnchor {
            page_id: "01J00000000000000000PAGE01".into(),
            anchor: "step-2".into(),
            block_id: "01J00000000000000000BLOCK2".into(),
        }],
        deferred: vec!["01J00000000000000000BLOCK3".into()],
        merged: Some(vec![agaric_store::op::OpRef {
            device_id: "device-a".into(),
            seq: 7,
        }]),
    };
    insta::assert_yaml_snapshot!(result);
}

/// The [`ImportProgressUpdate`] channel payload — an internally-tagged
/// (`kind`, `snake_case`) enum the frontend switches on to drive the
/// determinate progress bar. The tag STRINGS are the contract: a variant
/// rename makes the bar silently stop updating rather than fail loudly,
/// so the discriminant is pinned per variant.
#[test]
fn snapshot_import_progress_update_wire_shapes() {
    let cases = [
        (
            "started",
            ImportProgressUpdate::Started {
                page_title: "Quarterly Review".into(),
                blocks_total: 12,
            },
        ),
        (
            "progress",
            ImportProgressUpdate::Progress {
                blocks_done: 7,
                blocks_total: 12,
            },
        ),
        (
            "complete",
            ImportProgressUpdate::Complete {
                page_title: "Quarterly Review".into(),
                blocks_created: 12,
                properties_set: 3,
            },
        ),
    ];
    for (name, update) in cases {
        insta::assert_yaml_snapshot!(format!("import_progress_{name}"), update);
    }
}

/// Red: a page property under a key the app keeps for itself was dropped
/// without a word, as YAML and as Logseq's line alike.
#[test]
fn a_reserved_page_property_is_kept_as_text() {
    let output = parse_logseq_markdown(
        "---\ncreated_at: 2024-01-05\nwriter: Ana\n---\nspace:: Work\n- body",
    );
    assert_eq!(
        output.frontmatter,
        [("writer".to_string(), "Ana".to_string())]
    );
    assert_eq!(
        output.frontmatter_text,
        ["created_at: 2024-01-05", "space: Work"]
    );
    assert_eq!(
        output.warnings,
        [
            "front matter `created_at: 2024-01-05` was kept as text: it names a property the app \
             keeps for itself",
            "front matter `space: Work` was kept as text: it names a property the app keeps for \
             itself",
        ]
    );
}
