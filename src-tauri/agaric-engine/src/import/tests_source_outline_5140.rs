use super::{
    continuation_line_is_ambiguous, fold_property_key, needs_task_marker_escape,
    parse_document_outline, parse_logseq_markdown, parse_pasted_text, restore_text_anchor,
    split_block_task_marker, split_task_marker, task_marker_for, write_source_property_value,
};

fn todo_state_of(block: &super::ParsedBlock) -> Option<&str> {
    block
        .properties
        .iter()
        .rev()
        .find(|(k, _)| k == "todo_state")
        .map(|(_, v)| v.as_str())
}

#[test]
fn block_refs_and_spacing_are_kept() {
    let out = parse_document_outline("- a  ((01ARZ3NDEKTSV4RRFFQ69G5FAV))  b  ^X1\n");
    assert_eq!(
        out.blocks[0].content,
        "a  ((01ARZ3NDEKTSV4RRFFQ69G5FAV))  b "
    );
    assert_eq!(out.blocks[0].block_anchor.as_deref(), Some("X1"));
}

#[test]
fn interior_blank_lines_are_kept_and_trailing_ones_dropped() {
    let out = parse_document_outline("- a\n\n    \n  b\n  b2\n\n- c\n  key:: v\n\n");
    let contents: Vec<&str> = out.blocks.iter().map(|b| b.content.as_str()).collect();
    assert_eq!(contents, ["a\n\n  \nb\nb2", "c"]);
}

/// A continuation line loses exactly its bullet's indentation, so a code
/// line keeps its own.
#[test]
fn a_continuation_line_loses_only_its_bullet_indentation() {
    let out = parse_document_outline("- ```\n      indented\n  ```\n  - x\n       y\n");
    assert_eq!(out.blocks[0].content, "```\n    indented\n```");
    assert_eq!(out.blocks[1].content, "x\n   y");
}

#[test]
fn an_empty_first_line_keeps_its_newline() {
    let out = parse_document_outline("- \n  b\n");
    assert_eq!(out.blocks[0].content, "\nb");
}

/// #5160 X3 — each block names the buffer line it starts on, counted from
/// the buffer's first line: blank lines count, a continuation or property
/// line starts nothing, and a bare paragraph or heading is a block too. An
/// import has no buffer to name.
#[test]
fn a_block_names_the_line_it_starts_on() {
    let md = "\n# Heading\n- a\n  more\n  key:: v\n\n  - b\n\npara\n\n- c\r\n";
    let lines: Vec<Option<usize>> = parse_document_outline(md)
        .blocks
        .iter()
        .map(|block| block.line)
        .collect();
    assert_eq!(lines, [Some(2), Some(3), Some(7), Some(9), Some(11)]);
    let pasted: Vec<Option<usize>> = parse_pasted_text("- a\n- b\n")
        .iter()
        .map(|block| block.line)
        .collect();
    assert_eq!(pasted, [Some(1), Some(2)]);
    assert!(
        parse_logseq_markdown(md)
            .blocks
            .iter()
            .all(|block| block.line.is_none())
    );
}

/// #5160 X5 — a value a `key:: value` line cannot carry as it is (a line
/// break, surrounding whitespace, or text that reads as a quoted value) is
/// written as a JSON string; any other value, backslashes and all, as it
/// is. Either way it reads back as itself, from the buffer and from a
/// paste. An import reads the quotes too, as the export writes them
/// (#6277 A2).
#[test]
fn a_property_value_reads_back_as_it_was_written() {
    for (value, written) in [
        ("plain", "plain"),
        (r"C:\new\temp", r"C:\new\temp"),
        (r"literal \n and \\", r"literal \n and \\"),
        ("say \"hi\"", "say \"hi\""),
        ("\"open", "\"open"),
        ("two\nlines", r#""two\nlines""#),
        ("cr\rand\r\n", r#""cr\rand\r\n""#),
        (" padded\t", r#"" padded\t""#),
        ("\"quoted\"", r#""\"quoted\"""#),
        (r#""\n""#, r#""\"\\n\"""#),
    ] {
        assert_eq!(write_source_property_value(value), written, "{value:?}");
        let md = format!("- a\n  key:: {written}\n");
        // `- a` is a bulleted block (#5691 D2, #6190).
        let bullet = ("listStyle".to_string(), "bullet".to_string());
        let expected = [bullet, ("key".to_string(), value.to_string())];
        for (parser, blocks) in [
            ("buffer", parse_document_outline(&md).blocks),
            ("paste", parse_pasted_text(&md)),
        ] {
            assert_eq!(blocks[0].properties, expected, "{parser}: {md:?}");
        }
    }
    let imported = parse_logseq_markdown("- a\n  key:: \"quoted\"\n");
    assert_eq!(
        imported.blocks[0].properties,
        [("key".into(), "quoted".into())]
    );
}

/// #5160 X3 — ULIDs are uppercase (invariant 8), so a lowercase `^id` is
/// the block it spells; a word that is no block id goes back into the text.
#[test]
fn a_lowercase_anchor_is_read_uppercase() {
    let mut blocks = parse_document_outline("- a ^01j0000000000000000000000a\n- b ^note\n").blocks;
    blocks.iter_mut().for_each(restore_text_anchor);
    let read: Vec<(&str, Option<&str>)> = blocks
        .iter()
        .map(|block| (block.content.as_str(), block.block_anchor.as_deref()))
        .collect();
    assert_eq!(
        read,
        [("a", Some("01J0000000000000000000000A")), ("b ^note", None)]
    );
}

#[test]
fn a_checkbox_is_read_as_todo_state() {
    for (md, state, content) in [
        ("- [ ] a", "TODO", "a"),
        ("- [x] a", "DONE", "a"),
        ("- [X] a", "DONE", "a"),
        ("- [/] a", "DOING", "a"),
        ("- [-] a", "CANCELLED", "a"),
        ("- [ ]", "TODO", ""),
    ] {
        let block = &parse_document_outline(md).blocks[0];
        assert_eq!(todo_state_of(block), Some(state), "{md:?}");
        assert_eq!(block.content, content, "{md:?}");
    }
}

/// The checkbox follows the list marker, and makes the block a task, which
/// has no list style (#5691 D3); a marker after it is text.
#[test]
fn a_checkbox_follows_the_list_marker() {
    let block = &parse_document_outline("1. [x] a").blocks[0];
    assert_eq!(
        block.properties,
        [("todo_state".to_string(), "DONE".to_string())]
    );
    assert_eq!(block.content, "a");

    let block = &parse_document_outline("- [x] 1. a").blocks[0];
    assert_eq!(todo_state_of(block), Some("DONE"));
    assert_eq!(block.content, "1. a");
}

#[test]
fn an_explicit_todo_state_line_wins_over_the_checkbox() {
    let block = &parse_document_outline("- [ ] a\n  todo_state:: WAITING\n").blocks[0];
    assert_eq!(todo_state_of(block), Some("WAITING"));
}

/// A checkbox is read only at the start of a bullet's first line.
#[test]
fn a_checkbox_in_code_or_a_continuation_line_is_text() {
    let out = parse_document_outline("- ```\n  - [ ] a\n  ```\n- b\n  [x] c\n");
    assert_eq!(out.blocks.len(), 2, "{:?}", out.blocks);
    assert_eq!(out.blocks[0].content, "```\n- [ ] a\n```");
    assert_eq!(out.blocks[1].content, "b\n[x] c");
    assert!(out.blocks.iter().all(|b| todo_state_of(b).is_none()));
}

/// A task whose content is a code block opens its fence on the bullet
/// line, so the `- x` inside stays code.
#[test]
fn a_task_whose_content_is_code_opens_its_fence() {
    let out = parse_document_outline("- [ ] ```sh\n  - x\n  ```\n  ^A1\n");
    assert_eq!(out.blocks.len(), 1, "{:?}", out.blocks);
    let block = &out.blocks[0];
    assert_eq!(block.content, "```sh\n- x\n```");
    assert_eq!(block.block_anchor.as_deref(), Some("A1"));
    assert_eq!(todo_state_of(block), Some("TODO"));
    assert!(block.is_code);
}

const ID_A: &str = "01J0000000000000000000000A";
const ID_B: &str = "01J0000000000000000000000B";

/// A block that leaves its fence open has its anchor on a line of its own,
/// which ends the fence: the child after it is a block.
#[test]
fn an_anchor_line_ends_an_open_fence() {
    let out = parse_document_outline(&format!("- ````\n  ^{ID_A}\n  - B ^{ID_B}\n"));
    assert_eq!(out.blocks.len(), 2, "{:?}", out.blocks);
    assert_eq!(out.blocks[0].content, "````");
    assert_eq!(out.blocks[0].block_anchor.as_deref(), Some(ID_A));
    assert_eq!(out.blocks[1].depth, 1);
    assert_eq!(out.blocks[1].content, "B");
    assert_eq!(out.blocks[1].block_anchor.as_deref(), Some(ID_B));
}

#[test]
fn a_property_line_after_an_open_fence_is_a_property() {
    let out = parse_document_outline(&format!("+ ```sh\n  echo\n  ^{ID_A}\n  lang:: sh\n"));
    assert_eq!(out.blocks.len(), 1, "{:?}", out.blocks);
    let block = &out.blocks[0];
    assert_eq!(block.content, "```sh\necho");
    assert_eq!(block.block_anchor.as_deref(), Some(ID_A));
    assert_eq!(block.properties, [("lang".to_string(), "sh".to_string())]);
}

/// An escaped anchor-shaped code line is code: it loses its escape and
/// leaves the fence open, so the `- x` after it is code too.
#[test]
fn an_escaped_anchor_line_is_code() {
    let out = parse_document_outline(&format!("- ```\n  \\^{ID_B}\n  - x\n  ^{ID_A}\n"));
    assert_eq!(out.blocks.len(), 1, "{:?}", out.blocks);
    assert_eq!(out.blocks[0].content, format!("```\n^{ID_B}\n- x"));
    assert_eq!(out.blocks[0].block_anchor.as_deref(), Some(ID_A));
}

/// A property line the save would not store — a reserved key in any
/// spelling (D13), or one with no block at or above its indentation — is
/// what the user typed: content. An import still drops both, with a
/// warning. One above the first bullet is the page's (#5160 S8).
#[test]
fn a_reserved_or_orphan_property_line_is_text() {
    let out = parse_document_outline("alias:: foo\n+ a\n  Repeat-Seq:: 2\n  key:: v\n");
    let shapes: Vec<(&str, &[(String, String)])> = out
        .blocks
        .iter()
        .map(|b| (b.content.as_str(), b.properties.as_slice()))
        .collect();
    assert_eq!(
        shapes,
        [(
            "a\nRepeat-Seq:: 2",
            &[("key".to_string(), "v".to_string())][..]
        )]
    );
    assert_eq!(
        out.frontmatter,
        [("aliases".to_string(), "foo".to_string())]
    );
    assert!(out.warnings.is_empty(), "{:?}", out.warnings);

    let orphan = parse_document_outline("  + a\nkey:: v\n");
    assert_eq!(orphan.blocks[0].content, "a\nkey:: v");
    assert!(orphan.blocks[0].properties.is_empty());
    assert!(orphan.warnings.is_empty(), "{:?}", orphan.warnings);

    let import = parse_logseq_markdown("  - a\nalias:: foo\n  repeat_origin:: X\n");
    assert_eq!(import.blocks[0].content, "a");
    assert_eq!(import.warnings.len(), 2, "{:?}", import.warnings);
}

/// The recurrence rule is a property line on every surface (#5160 P4):
/// `repeat`, `repeat-until` and `repeat-count` are read by an import, a
/// buffer and a paste alike.
#[test]
fn the_recurrence_lines_are_properties() {
    let md = "- a\n  repeat:: +1w\n  repeat-until:: 2026-12-31\n  repeat-count:: 3\n";
    let rule = [
        ("repeat".to_string(), "+1w".to_string()),
        ("repeat-until".to_string(), "2026-12-31".to_string()),
        ("repeat-count".to_string(), "3".to_string()),
    ];
    // The buffer and a paste read `- a` as a bulleted block (#6190).
    let bullet = ("listStyle".to_string(), "bullet".to_string());
    let pasted: Vec<_> = std::iter::once(bullet).chain(rule.clone()).collect();
    for (parser, blocks, expected) in [
        ("import", parse_logseq_markdown(md).blocks, rule.to_vec()),
        ("buffer", parse_document_outline(md).blocks, pasted.clone()),
        ("paste", parse_pasted_text(md), pasted),
    ] {
        assert_eq!(blocks.len(), 1, "{parser}");
        assert_eq!(blocks[0].content, "a", "{parser}");
        assert_eq!(blocks[0].properties, expected, "{parser}");
    }
}

/// `::` and a tab is a property line too, as Logseq users write it.
#[test]
fn a_tab_after_the_separator_is_a_property_line() {
    for (parser, blocks) in [
        ("import", parse_logseq_markdown("- a\n  key::\tv\n").blocks),
        ("buffer", parse_document_outline("+ a\n  key::\tv\n").blocks),
    ] {
        assert_eq!(blocks[0].content, "a", "{parser}");
        assert_eq!(
            blocks[0].properties,
            [("key".to_string(), "v".to_string())],
            "{parser}"
        );
    }
}

/// #5160 S8 — a buffer opens with its page's properties: YAML front
/// matter at its very top, then Logseq `key:: value` lines, each read as
/// an import reads it and known by its line, counted from 1; a quoted
/// `key::` value reads as a block's does (X5). The blocks start after
/// them, each naming its line in the buffer (X3). A paste reads neither.
#[test]
fn a_buffer_opens_with_its_page_properties() {
    let md = "---\nstatus: open\naliases: [A, \"B, C\"]\ntags:\n  - x\n---\nowner:: ann\n\
              note:: \"two\\nlines\"\n\n- a\n";
    let out = parse_document_outline(md);
    let pair = |key: &str, value: &str| (key.to_string(), value.to_string());
    assert_eq!(
        out.frontmatter,
        [
            pair("status", "open"),
            pair("aliases", "A, B, C"),
            pair("tags", "x"),
            pair("owner", "ann"),
            pair("note", "two\nlines"),
        ]
    );
    assert_eq!(out.frontmatter_list_items["aliases"], ["A", "B, C"]);
    let lines: std::collections::BTreeMap<&str, usize> = out
        .frontmatter_lines
        .iter()
        .map(|(key, line)| (key.as_str(), *line))
        .collect();
    assert_eq!(
        lines,
        [
            ("aliases", 3),
            ("note", 8),
            ("owner", 7),
            ("status", 2),
            ("tags", 4)
        ]
        .into()
    );
    assert_eq!(out.frontmatter_refusal, None);
    let blocks: Vec<(&str, Option<usize>)> = out
        .blocks
        .iter()
        .map(|b| (b.content.as_str(), b.line))
        .collect();
    assert_eq!(blocks, [("a", Some(10))], "its line counts the page's");
    assert!(parse_pasted_text(md).len() > 1, "a paste reads it as text");
}

/// A front matter line no page property is read from refuses the save,
/// named by its line: a page has no block to keep it in as text, and the
/// save must not drop it. So does a `---` no `---` closes.
#[test]
fn front_matter_a_page_cannot_read_is_refused_by_its_line() {
    for (md, line, why) in [
        (
            "---\nstatus: open\nnot a pair\n---\n- a\n",
            3,
            "`not a pair` is not a `key: value` line",
        ),
        (
            "---\nmeta: {a: 1}\n---\n",
            2,
            "`meta: {a: 1}` is a mapping, which a property cannot hold",
        ),
        (
            "---\n- stray\n---\n",
            2,
            "`- stray` is a list item under no key",
        ),
        (
            "---\nSpace: X\n---\n",
            2,
            "`Space` is kept by the app, not the front matter",
        ),
        (
            "---\nstatus: a\n# note\nstatus: b\n---\n",
            4,
            "`status` is written twice",
        ),
        (
            "---\nstatus: a\n---\nstatus:: b\n- x\n",
            4,
            "`status` is written twice",
        ),
        (
            "tags:: a\ncreated-at:: x\n- a\n",
            2,
            "`created-at` is kept by the app, not the front matter",
        ),
        (
            "---\nstatus: open\n- a\n",
            1,
            "the front matter this `---` opens has no closing `---`",
        ),
    ] {
        let out = parse_document_outline(md);
        let refusal = out
            .frontmatter_refusal
            .as_ref()
            .map(|(n, why)| (*n, why.as_str()));
        assert_eq!(refusal, Some((line, why)), "{md:?}");
    }
}

/// A line with no value, `key::` or `key:: `, clears the property in the
/// page's own buffer (#5160 P7) and is text everywhere else, as the block
/// editor reads it. A reserved key's is text in the buffer too.
#[test]
fn a_line_with_no_value_clears_in_the_buffer_only() {
    let md = "+ a\n  priority::\n  note:: \n  space::\n";
    let buffer = parse_document_outline(md);
    assert_eq!(buffer.blocks[0].content, "a\nspace::");
    assert_eq!(
        buffer.blocks[0].properties,
        [
            ("priority".to_string(), String::new()),
            ("note".to_string(), String::new()),
        ]
    );
    // A paste reads `- a` as a bulleted block (#6190), and no line as a clear.
    let bullet = vec![("listStyle".to_string(), "bullet".to_string())];
    for (parser, blocks, content, properties) in [
        (
            "import",
            parse_logseq_markdown("- a\n  priority::\n  note:: \n").blocks,
            "a\npriority::\nnote::",
            Vec::new(),
        ),
        (
            "paste",
            parse_pasted_text("- a\n  priority::\n  note:: \n"),
            "a\npriority::\nnote:: ",
            bullet,
        ),
    ] {
        assert_eq!(blocks[0].content, content, "{parser}");
        assert_eq!(blocks[0].properties, properties, "{parser}");
    }
}

/// A content line shaped like a `key::` line with no value is escaped when
/// written, so the buffer reads it back as text, not as a clear.
#[test]
fn a_valueless_property_shape_is_escaped() {
    assert!(continuation_line_is_ambiguous("note::"));
    assert!(continuation_line_is_ambiguous("note:: "));
    assert!(!continuation_line_is_ambiguous("std::vector"));
    let block = &parse_document_outline("+ a\n  \\note::\n").blocks[0];
    assert_eq!(block.content, "a\nnote::");
    assert!(block.properties.is_empty());
}

/// `key::` and then only a no-break space has no separator, so it is
/// text, as `key::\u{a0}x` is: an empty value is spaces and tabs only, or
/// its anchored line (`key::\u{a0} ^ID`) is text and reads back as a clear.
#[test]
fn a_no_break_space_after_the_colons_is_text() {
    let block = &parse_document_outline("+ a\n  note::\u{a0}\n").blocks[0];
    assert_eq!(block.content, "a\nnote::\u{a0}");
    assert!(block.properties.is_empty());
}

/// D13: case and `-`/`_` fold; nothing else does.
#[test]
fn a_property_key_folds_case_and_dashes() {
    for (typed, folded) in [
        ("Priority", "priority"),
        ("due-date", "due_date"),
        ("Scheduled_Date", "scheduled_date"),
        ("REPEAT-UNTIL", "repeat_until"),
        ("due", "due"),
    ] {
        assert_eq!(fold_property_key(typed), folded, "{typed}");
    }
}

/// Checkboxes everywhere (#5160 D6): an import reads the same alphabet as
/// the buffer, `[X]` included, and an escaped one is text.
#[test]
fn an_import_reads_the_checkbox() {
    for (md, state, content) in [
        ("- [ ] a", "TODO", "a"),
        ("- [x] a", "DONE", "a"),
        ("- [X] a", "DONE", "a"),
        ("- [/] a", "DOING", "a"),
        ("- [-] a", "CANCELLED", "a"),
        ("* [ ]", "TODO", ""),
        ("1. [x] a", "DONE", "a"),
    ] {
        let block = &parse_logseq_markdown(md).blocks[0];
        assert_eq!(todo_state_of(block), Some(state), "{md:?}");
        assert_eq!(block.content, content, "{md:?}");
    }
    let block = &parse_logseq_markdown("- \\[ ] a").blocks[0];
    assert_eq!(block.content, "[ ] a");
    assert!(block.properties.is_empty());
}

#[test]
fn task_marker_escape_then_unescape_is_the_identity() {
    for text in [
        "[ ] a",
        "[x]",
        "[X] a",
        "[-] a",
        "\\[ ] a",
        "\\\\[/] a",
        "[?] a",
        "[ ]x",
        "plain",
        "",
        "\\",
        "\\alpha",
    ] {
        let wire = if needs_task_marker_escape(text) {
            format!("\\{text}")
        } else {
            text.to_string()
        };
        assert_eq!(
            split_block_task_marker(&wire),
            (None, text),
            "wire {wire:?}"
        );
    }
}

#[test]
fn checkbox_grammar_boundaries() {
    for text in ["[ ]x", "[?] a", "[] a", "[ ", "[xx] a", " [ ] a"] {
        assert_eq!(split_task_marker(text), None, "{text:?}");
        assert!(!needs_task_marker_escape(text), "{text:?}");
    }
    assert_eq!(split_task_marker("[ ] "), Some(("TODO", "")));
    assert_eq!(split_task_marker("[/]"), Some(("DOING", "")));
    let written: Vec<Option<char>> = ["TODO", "DONE", "DOING", "CANCELLED", "WAITING"]
        .into_iter()
        .map(task_marker_for)
        .collect();
    assert_eq!(written, [Some(' '), Some('x'), Some('/'), Some('-'), None]);
}
