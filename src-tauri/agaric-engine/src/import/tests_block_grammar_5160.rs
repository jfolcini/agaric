use super::{
    ParsedBlock, parse_document_outline, parse_logseq_markdown, parse_markdown_file,
    parse_pasted_text, read_pasted_text,
};

/// `(depth, content)` of each block.
fn shape(blocks: &[ParsedBlock]) -> Vec<(usize, &str)> {
    blocks
        .iter()
        .map(|b| (b.depth, b.content.as_str()))
        .collect()
}

/// The two parsers over `md`, each named: the outline reading a Logseq or
/// Org import gets (`LogseqOrg`), and a paste's.
fn import_and_paste(md: &str) -> [(&'static str, Vec<ParsedBlock>); 2] {
    [
        ("logseq import", parse_logseq_markdown(md).blocks),
        ("paste", parse_pasted_text(md)),
    ]
}

/// The parser that reads the outline grammar over `md`, named: a Logseq
/// or Org import's. A paste and a Markdown file import read the Document
/// dialect (#6190, #6277 decision 1), where a heading owns nothing and the
/// lines after a closing fence or a fence under a list item's text do not
/// continue the item; the tests that differ check it beside them.
fn import_only(md: &str) -> [(&'static str, Vec<ParsedBlock>); 1] {
    [("logseq import", parse_logseq_markdown(md).blocks)]
}

/// The depth of each block a paste and a Markdown file import read in
/// `md`, each named.
fn document_depths(md: &str) -> [(&'static str, Vec<usize>); 2] {
    let depths = |blocks: Vec<ParsedBlock>| blocks.iter().map(|b| b.depth).collect();
    [
        ("paste", depths(parse_pasted_text(md))),
        ("markdown file", depths(parse_markdown_file(md).blocks)),
    ]
}

fn list_style(block: &ParsedBlock) -> Option<&str> {
    block
        .properties
        .iter()
        .find(|(k, _)| k == "listStyle")
        .map(|(_, v)| v.as_str())
}

/// S1: `*`, `+`, `1.` and `1)` start blocks, and `N.` / `N)` store the
/// ordered list style.
#[test]
fn b1_star_plus_and_ordered_markers_start_blocks() {
    // A paste reads the Document dialect, where `*` marks a bullet (#6190).
    for (md, style, pasted) in [
        ("* a\n* b\n", None, Some("bullet")),
        ("+ a\n+ b\n", None, None),
        ("1. a\n2. b\n", Some("ordered"), Some("ordered")),
        ("1) a\n2) b\n", Some("ordered"), Some("ordered")),
    ] {
        for (parser, blocks) in import_and_paste(md) {
            let style = if parser == "paste" { pasted } else { style };
            assert_eq!(shape(&blocks), [(0, "a"), (0, "b")], "{parser}: {md:?}");
            assert_eq!(list_style(&blocks[0]), style, "{parser}: {md:?}");
            assert_eq!(list_style(&blocks[1]), style, "{parser}: {md:?}");
        }
    }
    for (parser, blocks) in import_and_paste("- a\n  * b\n    + c\n") {
        assert_eq!(shape(&blocks), [(0, "a"), (1, "b"), (2, "c")], "{parser}");
    }
}

/// S1: an LLM answer's numbered list with three-space `-` children.
#[test]
fn b4_llm_numbered_list_with_three_space_children() {
    for (parser, blocks) in import_and_paste("1. First\n   - sub a\n   - sub b\n2. Second\n") {
        assert_eq!(
            shape(&blocks),
            [(0, "First"), (1, "sub a"), (1, "sub b"), (0, "Second")],
            "{parser}"
        );
        assert_eq!(list_style(&blocks[3]), Some("ordered"), "{parser}");
    }
}

/// S6: a tab after the marker is a bullet in every mode.
#[test]
fn b4_dash_tab_is_a_bullet_in_all_modes() {
    for (parser, blocks) in import_and_paste("-\ta\n-\tb\n") {
        assert_eq!(shape(&blocks), [(0, "a"), (0, "b")], "{parser}");
    }
}

/// A tab after `::` separates a `key:: value` line as a space does, in
/// every mode (#5160 follow-up, item 18).
#[test]
fn a_tab_after_the_double_colon_is_a_property_separator() {
    let key = ("key".to_string(), "value".to_string());
    for (parser, blocks) in import_and_paste("- a\n  key::\tvalue\n") {
        assert_eq!(shape(&blocks), [(0, "a")], "{parser}");
        // A paste reads `- a` as a bulleted block first (#6190).
        assert_eq!(blocks[0].properties.last(), Some(&key), "{parser}");
    }
}

/// S7: depth is the nesting, not the indentation over two.
#[test]
fn b1_indent4_nests_by_content_column() {
    for (parser, blocks) in import_and_paste("- a\n    - b\n        - c\n") {
        assert_eq!(shape(&blocks), [(0, "a"), (1, "b"), (2, "c")], "{parser}");
    }
    for (parser, blocks) in import_and_paste("- a\n   - b\n      - c\n") {
        assert_eq!(shape(&blocks), [(0, "a"), (1, "b"), (2, "c")], "{parser}");
    }
    // A continuation line loses its own bullet's content column, so no
    // stray space is left.
    let blocks = parse_document_outline("- a\n   - b\n     cont of b\n").blocks;
    assert_eq!(shape(&blocks), [(0, "a"), (1, "b\ncont of b")]);
    // A four-space outline ten deep is ten deep, under the import clamp.
    let deep: String = (0..10)
        .map(|d| format!("{}- b{d}\n", "    ".repeat(d)))
        .collect();
    let out = parse_logseq_markdown(&deep);
    let depths: Vec<usize> = out.blocks.iter().map(|b| b.depth).collect();
    assert_eq!(depths, (0..10).collect::<Vec<_>>());
    assert!(out.warnings.is_empty(), "{:?}", out.warnings);
}

/// S2 + D16: a README is one block per heading and paragraph. Read as an
/// outline each heading owns what follows it; pasted or imported as a
/// Markdown file no heading owns anything (decision 1, #6277).
#[test]
fn b2_readme_shape_reads_as_a_document() {
    let md = "# Title\n\n## A\n\nPara a.\n\n## B\n\nPara b.\n\n- item\n";
    for (parser, depths) in document_depths(md) {
        assert_eq!(depths, [0; 6], "{parser}: a heading owns nothing");
    }
    for (parser, blocks) in import_only(md) {
        assert_eq!(
            shape(&blocks),
            [
                (0, "# Title"),
                (1, "## A"),
                (2, "Para a."),
                (1, "## B"),
                (2, "Para b."),
                (2, "item"),
            ],
            "{parser}"
        );
    }
}

/// S2 + D16: read as an outline, a heading between two lists owns the
/// second one; pasted or imported as a Markdown file it owns nothing
/// (decision 1, #6277).
#[test]
fn b2_heading_between_lists() {
    let md = "- one\n- two\n\n## Section\n\n- three\n- four\n";
    for (parser, depths) in document_depths(md) {
        assert_eq!(depths, [0; 5], "{parser}: a heading owns nothing");
    }
    for (parser, blocks) in import_only(md) {
        assert_eq!(
            shape(&blocks),
            [
                (0, "one"),
                (0, "two"),
                (0, "## Section"),
                (1, "three"),
                (1, "four"),
            ],
            "{parser}"
        );
    }
    let md = "# H1\n## H2\n### H3\n#### H4\n##### H5\n###### H6\n";
    for (parser, blocks) in import_only(md) {
        let depths: Vec<usize> = blocks.iter().map(|b| b.depth).collect();
        assert_eq!(depths, [0, 1, 2, 3, 4, 5], "{parser}");
    }
    for (parser, depths) in document_depths(md) {
        assert_eq!(depths, [0; 6], "{parser}: a heading owns nothing");
    }
}

/// D16: a heading inside a list item is its own block and owns nothing.
#[test]
fn b2_heading_in_bullet_is_its_own_block_and_owns_nothing() {
    for (parser, blocks) in import_and_paste("- one\n  # Heading inside bullet\n  - two\n") {
        assert_eq!(
            shape(&blocks),
            [(0, "one"), (1, "# Heading inside bullet"), (1, "two")],
            "{parser}"
        );
    }
}

/// D2 + D3: a paragraph is a block; a blank line separates blocks and a
/// single line break stays inside the block.
#[test]
fn b2_paragraphs_are_blocks() {
    for (parser, blocks) in
        import_and_paste("Just a paragraph.\n\nAnother paragraph.\n\nA third.\n")
    {
        assert_eq!(
            shape(&blocks),
            [
                (0, "Just a paragraph."),
                (0, "Another paragraph."),
                (0, "A third.")
            ],
            "{parser}"
        );
    }
    for (parser, blocks) in import_and_paste("line one\nline two\n\nnext\n") {
        assert_eq!(
            shape(&blocks),
            [(0, "line one\nline two"), (0, "next")],
            "{parser}"
        );
    }
    // A column-0 line after a blank line ends the list.
    for (parser, blocks) in import_and_paste("- one\n\ncontinuation at col 0 ends list\n\n- two\n")
    {
        assert_eq!(
            shape(&blocks),
            [
                (0, "one"),
                (0, "continuation at col 0 ends list"),
                (0, "two")
            ],
            "{parser}"
        );
    }
    // Lazily, with no blank line, it continues the bullet.
    for (parser, blocks) in import_and_paste("- line one\nlazy continuation\n- next\n") {
        assert_eq!(
            shape(&blocks),
            [(0, "line one\nlazy continuation"), (0, "next")],
            "{parser}"
        );
    }
    for (parser, blocks) in import_and_paste("para\n- a\n  - b\n") {
        assert_eq!(
            shape(&blocks),
            [(0, "para"), (0, "a"), (1, "b")],
            "{parser}"
        );
    }
}

/// CommonMark § 5.2: a list item interrupts a paragraph only when it is
/// non-empty and, if ordered, numbered 1, inside a list item as well as
/// outside one. Otherwise the line is the paragraph's text, so
/// hard-wrapped prose keeps its `42.`. An empty `-` at an item's content
/// column is the one exception: Agaric's own export and clipboard write an
/// empty child that way.
#[test]
fn a_list_item_interrupts_a_paragraph_only_when_non_empty_and_from_one() {
    let cases: [(&str, &[(usize, &str)]); 12] = [
        (
            "The answer is\n42. That is all.",
            &[(0, "The answer is\n42. That is all.")],
        ),
        ("Year\n2024.\nmore", &[(0, "Year\n2024.\nmore")]),
        ("Intro\n1. first", &[(0, "Intro"), (0, "first")]),
        ("Intro\n- a", &[(0, "Intro"), (0, "a")]),
        ("Intro\n-", &[(0, "Intro\n-")]),
        ("- a\n-\n- b", &[(0, "a"), (0, ""), (0, "b")]),
        // A line that would not continue the paragraph starts a list.
        ("Intro\n\n2. b", &[(0, "Intro"), (0, "b")]),
        // Inside a list item the same rule holds: a line at the item's
        // content column continues its paragraph unless the item starts
        // at 1 (#5160 follow-up, item 12).
        (
            "- Numbers to remember:\n  42. That is all.",
            &[(0, "Numbers to remember:\n42. That is all.")],
        ),
        (
            "- one\n  # H\n  para\n  2. x",
            &[(0, "one"), (1, "# H"), (1, "para\n2. x")],
        ),
        (
            "- one\n  # H\n  para\n  1. x",
            &[(0, "one"), (1, "# H"), (1, "para"), (1, "x")],
        ),
        ("- a\n\n  2. b", &[(0, "a"), (1, "b")]),
        // The export and clipboard shape of an empty child block.
        ("- parent\n  -\n  - b", &[(0, "parent"), (1, ""), (1, "b")]),
    ];
    for (md, want) in cases {
        for (parser, blocks) in import_and_paste(md) {
            assert_eq!(shape(&blocks), want, "{parser}: {md:?}");
        }
    }
    for (parser, blocks) in import_and_paste("Intro\n1. first") {
        assert_eq!(list_style(&blocks[1]), Some("ordered"), "{parser}");
    }
    // After a heading, which owns its section but nothing in a paste.
    for (parser, blocks) in import_only("# H\n2. b") {
        assert_eq!(shape(&blocks), [(0, "# H"), (1, "b")], "{parser}");
    }
    assert_eq!(
        shape(&parse_pasted_text("# H\n2. b")),
        [(0, "# H"), (0, "b")]
    );
}

/// #5160 follow-up, items 9 and 10: an import keeps a fence's lines
/// verbatim, blank lines and tabs included, as a paste does, and reads the
/// tab after a marker as its space, so `-\t-` is the `- -` marker pair,
/// which a paste reads as one marker (#6190).
#[test]
fn an_import_keeps_a_fence_verbatim_and_a_tab_after_a_marker_is_its_space() {
    for md in [
        "- ```\n  one\n\n  \ttwo\n  ```\n- next\n",
        "```\none\n\n\ttwo\n```\nnext\n",
    ] {
        for (parser, blocks) in import_and_paste(md) {
            // In a paste a fence is a paragraph's: the line after its
            // closing fence, with no blank line, continues it (#6190).
            let after_fence = parser == "paste" && !md.starts_with('-');
            let want: &[(usize, &str)] = if after_fence {
                &[(0, "```\none\n\n\ttwo\n```\nnext")]
            } else {
                &[(0, "```\none\n\n\ttwo\n```"), (0, "next")]
            };
            assert_eq!(shape(&blocks), want, "{parser}: {md:?}");
            assert!(blocks[0].is_code, "{parser}: {md:?}");
        }
    }
    for (parser, blocks) in import_only("-\t-\n-\tx\n") {
        assert_eq!(shape(&blocks), [(0, ""), (0, "x")], "{parser}");
        assert_eq!(list_style(&blocks[0]), Some("bullet"), "{parser}");
    }
    // A paste reads one marker (#6190): `-\t-` is a bullet whose text is `-`.
    let pasted = parse_pasted_text("-\t-\n-\tx\n");
    assert_eq!(shape(&pasted), [(0, "-"), (0, "x")]);
    assert_eq!(list_style(&pasted[0]), Some("bullet"));
}

/// S2: a thematic break and a block quote are blocks of their own.
#[test]
fn b2_thematic_break_and_quote_are_blocks() {
    for (parser, blocks) in import_and_paste("- one\n- two\n\n---\n\n- three\n") {
        assert_eq!(
            shape(&blocks),
            [(0, "one"), (0, "two"), (0, "---"), (0, "three")],
            "{parser}"
        );
    }
    for (parser, blocks) in import_and_paste("- one\n\n> quoted line\n> more quote\n\n- two\n") {
        assert_eq!(
            shape(&blocks),
            [(0, "one"), (0, "> quoted line\n> more quote"), (0, "two")],
            "{parser}"
        );
    }
}

/// S3: a pasted LLM answer is seven blocks, the fence whole and code.
#[test]
fn b2_llm_answer_pastes_as_seven_blocks() {
    let md = "Answer:\n\n1. First step\n   - sub a\n   - sub b\n2. Second step\n\n```sh\nnpm install\n```\n\nDone.\n";
    let blocks = parse_pasted_text(md);
    assert_eq!(
        shape(&blocks),
        [
            (0, "Answer:"),
            (0, "First step"),
            (1, "sub a"),
            (1, "sub b"),
            (0, "Second step"),
            (0, "```sh\nnpm install\n```"),
            (0, "Done."),
        ]
    );
    let code: Vec<bool> = blocks.iter().map(|b| b.is_code).collect();
    assert_eq!(code, [false, false, false, false, false, true, false]);
}

/// S4: a fence closes only on a run of its character at least as long.
#[test]
fn b6_fence_length_is_tracked() {
    let md = "- ````md\n  ```\n  - inner bullet\n  ```\n  ````\n- next\n";
    for (parser, blocks) in import_and_paste(md) {
        assert_eq!(
            shape(&blocks),
            [(0, "````md\n```\n- inner bullet\n```\n````"), (0, "next")],
            "{parser}"
        );
        assert!(blocks[0].is_code, "{parser}");
        assert!(!blocks[1].is_code, "{parser}");
    }
}

/// S5: `~~~` fences code, so nothing inside is a bullet or a property.
#[test]
fn b3_tilde_fence_is_code() {
    let md = "- ~~~\n  - x\n  key:: v\n  ~~~\n- next\n";
    for (parser, blocks) in import_and_paste(md) {
        assert_eq!(
            shape(&blocks),
            [(0, "~~~\n- x\nkey:: v\n~~~"), (0, "next")],
            "{parser}"
        );
        assert!(blocks[0].is_code, "{parser}");
        // A paste reads `- ~~~` as a bulleted block (#6190), with no `key`.
        let keys: Vec<&str> = blocks[0]
            .properties
            .iter()
            .map(|(k, _)| k.as_str())
            .collect();
        let want: &[&str] = if parser == "paste" {
            &["listStyle"]
        } else {
            &[]
        };
        assert_eq!(keys, want, "{parser}");
    }
}

/// S5: a fence records its column: a `- ` line inside a column-0 fence
/// stays code.
#[test]
fn b6_fence_col0_keeps_its_bullet_lines() {
    let md = "- one\n\n```sh\n- not a bullet\n```\n\n- two\n";
    for (parser, blocks) in import_and_paste(md) {
        assert_eq!(
            shape(&blocks),
            [(0, "one"), (0, "```sh\n- not a bullet\n```"), (0, "two")],
            "{parser}"
        );
        assert!(blocks[1].is_code, "{parser}");
    }
}

/// An indented fence outside any list holds a column-0 line: only a list
/// item's content column ends a fence early.
#[test]
fn an_indented_top_level_fence_holds_a_column_zero_line() {
    let md = " ```\n#hushed\n ```\nafter\n";
    for (parser, blocks) in import_only(md) {
        assert_eq!(
            shape(&blocks),
            [(0, "```\n#hushed\n```"), (0, "after")],
            "{parser}"
        );
        assert!(blocks[0].is_code, "{parser}");
    }
    // In a paste a fence is a paragraph's, which `after` continues (#6190).
    let pasted = parse_pasted_text(md);
    assert_eq!(shape(&pasted), [(0, "```\n#hushed\n```\nafter")]);
    assert!(pasted[0].is_code);
}

/// A fence indented past its bullet's content column is that bullet's.
#[test]
fn b5_fence_deeper_than_its_bullet_is_its_content() {
    // Code keeps its indentation past the bullet's content column.
    let md = "- a\n    ```\n    code\n    ```\n";
    for (parser, blocks) in import_only(md) {
        assert_eq!(shape(&blocks), [(0, "a\n  ```\n  code\n  ```")], "{parser}");
        assert!(blocks[0].is_code, "{parser}");
    }
    // In a paste a fence under a list item's text is a block of its own (#6190).
    let pasted = parse_pasted_text(md);
    assert_eq!(shape(&pasted), [(0, "a"), (1, "```\ncode\n```")]);
    assert!(pasted[1].is_code);
}

/// D5: on import, either dialect, and paste an unterminated fence ends
/// with its list item.
#[test]
fn b3_unterminated_fence_ends_with_its_list_item() {
    let md = "- ```\n  never closed\n- next\n- after\n";
    for (parser, blocks) in [
        ("logseq import", parse_logseq_markdown(md).blocks),
        ("markdown file", parse_markdown_file(md).blocks),
        ("paste", parse_pasted_text(md)),
    ] {
        assert_eq!(
            shape(&blocks),
            [(0, "```\nnever closed"), (0, "next"), (0, "after")],
            "{parser}"
        );
    }
    // A bullet-shaped line left of the fence's column ends the item, as
    // CommonMark reads it, and the bare fence after it opens a new one.
    let blocks = parse_logseq_markdown("- ```\n- interior\n```\n").blocks;
    assert_eq!(shape(&blocks), [(0, "```"), (0, "interior"), (0, "```")]);
}

/// D5: in a buffer an unterminated fence stops at the next bullet carrying
/// a block's anchor, with a warning naming the fence; a bullet without one
/// is code. The fence under a list item's text is a block of its own
/// (#5691 D1 as amended).
#[test]
fn b3_unterminated_fence_in_a_buffer_stops_at_the_next_anchored_bullet() {
    const A: &str = "01J0000000000000000000000A";
    const B: &str = "01J0000000000000000000000B";
    let out = parse_document_outline(&format!("- a\n  ```\n  code\n- b ^{B}\n"));
    assert_eq!(shape(&out.blocks), [(0, "a"), (1, "```\ncode"), (0, "b")]);
    assert!(out.blocks[1].is_code);
    assert_eq!(out.blocks[2].block_anchor.as_deref(), Some(B));
    assert_eq!(out.warnings.len(), 1, "{:?}", out.warnings);
    assert!(
        out.warnings[0].contains("```") && out.warnings[0].contains("line 2"),
        "{:?}",
        out.warnings
    );

    let out = parse_document_outline(&format!("- a\n  ```\n  code\n- b\n- c ^{A}\n"));
    assert_eq!(
        shape(&out.blocks),
        [(0, "a"), (1, "```\ncode\n- b"), (0, "c")]
    );
    assert_eq!(out.blocks[2].block_anchor.as_deref(), Some(A));
}

/// `md` read as a buffer whose ids travel beside it, on `id_lines`.
fn by_line(md: &str, id_lines: &[usize]) -> super::ParseOutput {
    super::parse_document_text(md, &id_lines.iter().copied().collect())
}

/// #5160 A — with the ids beside the text, no `^ID` in it is an anchor: a
/// trailing one is text, and an anchor line in a fence is code.
#[test]
fn a_buffer_read_by_line_ids_reads_no_anchor() {
    const A: &str = "01J0000000000000000000000A";
    let out = by_line(&format!("- a ^{A}\n- b ^note\n"), &[1, 2]);
    assert_eq!(
        shape(&out.blocks),
        [(0, format!("a ^{A}").as_str()), (0, "b ^note")]
    );
    assert!(out.blocks.iter().all(|block| block.block_anchor.is_none()));
    assert_eq!(
        out.blocks
            .iter()
            .map(|block| block.line)
            .collect::<Vec<_>>(),
        [Some(1), Some(2)]
    );

    let out = by_line(&format!("- ```\n  code\n  ^{A}\n  - x\n"), &[1]);
    assert_eq!(
        shape(&out.blocks),
        [(0, format!("```\ncode\n^{A}\n- x").as_str())]
    );
    assert!(out.warnings.is_empty(), "{:?}", out.warnings);
}

/// D5 by id: an unterminated fence stops at the next line carrying a
/// block's id, whatever it looks like, with a warning naming both lines; a
/// bullet carrying none, an anchored one included, is code.
#[test]
fn an_unterminated_fence_stops_at_the_next_line_carrying_an_id() {
    const B: &str = "01J0000000000000000000000B";
    let md = format!("- a\n  ```\n  code\n- b ^{B}\n- c\n  more\n");
    let out = by_line(&md, &[1, 5]);
    assert_eq!(
        shape(&out.blocks),
        [
            (0, "a"),
            (1, format!("```\ncode\n- b ^{B}").as_str()),
            (0, "c\nmore")
        ]
    );
    assert_eq!(
        out.blocks
            .iter()
            .map(|block| block.line)
            .collect::<Vec<_>>(),
        [Some(1), Some(2), Some(5)]
    );
    assert_eq!(
        out.warnings,
        [
            "the ``` code fence opened on line 2 is not closed; it ends before the block on \
          line 5"
        ]
    );

    // The id's line need not be a bullet; it starts no block of its own, so
    // it continues the block before it, as prose.
    let out = by_line("- ```\n  code\n  more\n", &[1, 3]);
    assert_eq!(shape(&out.blocks), [(0, "```\ncode\nmore")]);
    assert_eq!(out.warnings.len(), 1, "{:?}", out.warnings);

    // A closed fence crosses nothing, and needs no warning.
    let out = by_line("- ```\n  - x\n  ```\n- b\n", &[1, 4]);
    assert_eq!(shape(&out.blocks), [(0, "```\n- x\n```"), (0, "b")]);
    assert!(out.warnings.is_empty(), "{:?}", out.warnings);
}

/// D5's other side: a paste reads an unterminated fence as CommonMark does,
/// to the end of its list item or of the text, whatever the lines in it
/// look like, and an import reads it the same way.
#[test]
fn a_paste_or_import_runs_an_unterminated_fence_to_the_end_of_its_item() {
    let md = "```\ncode\n- b\n- c\n";
    assert_eq!(shape(&parse_pasted_text(md)), [(0, "```\ncode\n- b\n- c")]);
    assert_eq!(
        shape(&parse_logseq_markdown(md).blocks),
        [(0, "```\ncode\n- b\n- c")]
    );
    let by_id = by_line(md, &[3, 4]);
    assert_eq!(shape(&by_id.blocks), [(0, "```\ncode"), (0, "b"), (0, "c")]);
    assert_eq!(by_id.warnings.len(), 1, "{:?}", by_id.warnings);

    let md = "- ```\n  code\n- c\n";
    assert_eq!(shape(&parse_pasted_text(md)), [(0, "```\ncode"), (0, "c")]);
    assert_eq!(by_line(md, &[1]).blocks.len(), 1, "no id on line 3: code");
}

/// #6032 N5 — an import keeps a block's interior blank lines, so a Logseq
/// bullet's paragraphs and an Org section's (which `org-import.ts` writes
/// at its bullet's content column) stay paragraphs. Its leading blank
/// lines are not interior.
#[test]
fn an_import_keeps_a_blocks_interior_blank_lines() {
    let md = "- First paragraph.\n\n  Second paragraph.\n- next\n";
    assert_eq!(
        shape(&parse_logseq_markdown(md).blocks),
        [(0, "First paragraph.\n\nSecond paragraph."), (0, "next")]
    );
    let org = "- Headline\n  Prose, line one\n  line two.\n\n  More prose.\n\n- Next headline\n";
    assert_eq!(
        shape(&parse_logseq_markdown(org).blocks),
        [
            (0, "Headline\nProse, line one\nline two.\n\nMore prose."),
            (0, "Next headline")
        ]
    );
    assert_eq!(
        shape(&parse_logseq_markdown("-\n\n  text\n").blocks),
        [(0, "text")]
    );
}

/// N5's other side: a trailing blank line is no block's, before the next
/// block, a property line or the end, and a blank line before a dedent
/// still ends the block.
#[test]
fn an_import_drops_a_blocks_trailing_blank_lines() {
    for md in ["- a\n  b\n\n- c\n", "- a\n  b\n\n\n- c\n"] {
        assert_eq!(
            shape(&parse_logseq_markdown(md).blocks),
            [(0, "a\nb"), (0, "c")],
            "{md:?}"
        );
    }
    let out = parse_logseq_markdown("- a\n  b\n\n  key:: v\n\n");
    assert_eq!(shape(&out.blocks), [(0, "a\nb")]);
    assert_eq!(out.blocks[0].properties, [("key".into(), "v".into())]);
    assert_eq!(
        shape(&parse_logseq_markdown("- a\n\n  b\n\nc\n").blocks),
        [(0, "a\n\nb"), (0, "c")]
    );
    assert_eq!(
        shape(&parse_logseq_markdown("- a\n  - b\n\n  c\n").blocks),
        [(0, "a"), (1, "b"), (1, "c")]
    );
}

/// #6277 E4 — a paste drops a front matter block at byte 0, as a page
/// copy opens with one, with one warning, and its blocks keep their line
/// numbers. A `---` anywhere else, or one no `---` line closes, is text.
#[test]
fn a_paste_drops_the_front_matter_it_opens_with_6277() {
    let read = read_pasted_text("---\naliases: [a]\n---\n\n# T\n\nx\n");
    let contents: Vec<&str> = read.blocks.iter().map(|b| b.content.as_str()).collect();
    assert_eq!(contents, ["# T", "x"]);
    assert_eq!(
        read.blocks[0].line,
        Some(5),
        "the dropped lines still count"
    );
    assert_eq!(read.warnings.len(), 1, "{:?}", read.warnings);

    for text in ["x\n\n---\naliases: [a]\n---\n", "---\naliases: [a]\n"] {
        let read = read_pasted_text(text);
        assert!(
            read.blocks
                .iter()
                .any(|b| b.content.starts_with("aliases:")),
            "{text:?} reads its lines as text: {:?}",
            read.blocks
        );
        assert!(read.warnings.is_empty(), "{:?}", read.warnings);
    }
}
