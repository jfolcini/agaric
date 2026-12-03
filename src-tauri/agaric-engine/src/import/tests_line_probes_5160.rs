use super::{
    FenceRun, LIST_STYLE_ORDERED, bullet_marker, closes_fence, continuation_line_is_ambiguous,
    document_fence_opener, fence_opener, fence_run, needs_anchor_line_escape,
    parse_document_outline, parse_logseq_markdown, split_list_marker, strip_title_heading,
    unescape_code_line,
};

/// The renderer escapes exactly the continuation lines the grammar would
/// read as a block start or a property, looking past backslashes so the
/// escape is injective (#2716).
#[test]
fn continuation_line_escapes_cover_every_block_start() {
    for line in [
        "- looks like a bullet",
        "-",
        "  - indented bullet",
        "* b",
        "+ b",
        "*",
        "1. b",
        "1) b",
        "12.",
        "-\tb",
        "# H",
        "## H",
        "######",
        "key:: value",
        "todo_state:: TODO",
        "\\- already escaped",
        "\\\\ - two backslashes",
        "\\* b",
        "\\## H",
        "\\key:: value",
    ] {
        assert!(continuation_line_is_ambiguous(line), "{line:?}");
    }
    for line in [
        "just prose",
        "see http://x :: y",
        "\\alpha",
        "dash-in-middle - here",
        "-foo",
        "*foo*",
        "1.5 x",
        "1234567890. x",
        "#tag",
        "####### seven",
        "---",
        "```",
        "~~~",
    ] {
        assert!(!continuation_line_is_ambiguous(line), "{line:?}");
    }
    // Read back: each escaped line is the block's text.
    let out = parse_logseq_markdown("- a\n  \\* b\n  \\## H\n  \\1) c\n  \\-\tdash\n");
    assert_eq!(out.blocks.len(), 1, "{:?}", out.blocks);
    assert_eq!(out.blocks[0].content, "a\n* b\n## H\n1) c\n-\tdash");
    let out = parse_logseq_markdown("- a\n  \\+ b\n  \\### H\n");
    assert_eq!(out.blocks[0].content, "a\n+ b\n### H");
}

/// A code line that would end its fence in a buffer is escaped: the
/// anchor line, and a bullet carrying a block's anchor (D5).
#[test]
fn a_code_line_shaped_like_an_anchored_bullet_is_escaped_and_read_back() {
    const A: &str = "01J0000000000000000000000A";
    const B: &str = "01J0000000000000000000000B";
    for line in [
        format!("^{A}"),
        format!("- x ^{A}"),
        format!("* x ^{A}"),
        format!("  1. x ^{A}"),
        format!("\\- x ^{A}"),
    ] {
        assert!(needs_anchor_line_escape(&line), "{line:?}");
        assert_eq!(unescape_code_line(&format!("\\{line}")), line, "{line:?}");
    }
    for line in ["- x ^word", "x ^01J0000000000000000000000A", "- x", "```"] {
        assert!(!needs_anchor_line_escape(line), "{line:?}");
        assert_eq!(unescape_code_line(line), line, "{line:?}");
    }
    // Escaped inside a fence, it is code and leaves the fence open.
    let out = parse_document_outline(&format!("- ```\n  \\- x ^{B}\n  ```\n  ^{A}\n"));
    assert_eq!(out.blocks.len(), 1, "{:?}", out.blocks);
    assert_eq!(out.blocks[0].content, format!("```\n- x ^{B}\n```"));
    assert_eq!(out.blocks[0].block_anchor.as_deref(), Some(A));
    assert!(out.warnings.is_empty(), "{:?}", out.warnings);
}

/// A fence is three or more backticks or tildes; a backtick fence's info
/// string holds no backtick; it closes on a run of its character at least
/// as long and nothing else.
#[test]
fn fence_runs_open_and_close_as_commonmark_reads_them() {
    assert_eq!(fence_run("```sh"), Some(FenceRun { ch: b'`', len: 3 }));
    assert_eq!(fence_run("~~~~yaml"), Some(FenceRun { ch: b'~', len: 4 }));
    for text in ["``", "~~", "`code`", "```a`b", "x```", ""] {
        assert_eq!(fence_run(text), None, "{text:?}");
    }
    let three = fence_run("```").expect("a fence");
    assert!(closes_fence("```", three));
    assert!(closes_fence("  ````  ", three));
    assert!(!closes_fence("``", three));
    assert!(!closes_fence("~~~", three));
    assert!(!closes_fence("```sh", three));
    assert!(!closes_fence("- ```", three));
    // At the line level a bullet's markers are looked past.
    assert!(fence_opener("  - ```rust").is_some());
    assert!(fence_opener("* - ~~~").is_some());
    assert!(fence_opener("1. ```").is_some());
    assert!(fence_opener("- \\- ```").is_none());
    // A task whose content is a code block opens its fence in every mode
    // (D6); a keyword is looked past on import alone (D7).
    assert!(fence_opener("- [ ] ```").is_some());
    assert!(document_fence_opener("- [ ] ```").is_some());
    // Multi-byte text after a run or a marker is cut on its char boundary.
    assert_eq!(fence_run("```日本"), Some(FenceRun { ch: b'`', len: 3 }));
    assert!(!closes_fence("```é", three));
    assert!(fence_opener("12. ```é").is_some());
    assert_eq!(bullet_marker("12. 日本"), Some(("12.", " 日本", true)));
    assert_eq!(bullet_marker("-é"), None);
    assert_eq!(split_list_marker("3. é"), Some((LIST_STYLE_ORDERED, "é")));
    assert_eq!(split_list_marker("3é"), None);
    assert!(fence_opener("- TODO ```").is_some());
    assert!(document_fence_opener("- TODO ```").is_none());
}

/// An import drops a leading `# Title` equal to the page title it derived
/// from the file name (S6), and keeps any other first line.
#[test]
fn a_leading_title_heading_equal_to_the_derived_title_is_dropped() {
    let md = "# Trip\n\n---\nstatus: planning\n---\n\n- a\n";
    let out = parse_logseq_markdown(&strip_title_heading(md, "Trip"));
    let contents: Vec<&str> = out.blocks.iter().map(|b| b.content.as_str()).collect();
    assert_eq!(contents, ["a"]);
    assert_eq!(out.blocks[0].depth, 0);
    assert_eq!(
        out.frontmatter,
        [("status".to_string(), "planning".to_string())]
    );
    assert_eq!(strip_title_heading("# Trip\r\n- a\r\n", "Trip"), "- a\r\n");
    assert_eq!(strip_title_heading("# Trip", "Trip"), "");
    for (md, title) in [
        ("# Trip\n- a\n", "Other"),
        ("## Trip\n- a\n", "Trip"),
        ("- # Trip\n", "Trip"),
        ("\n# Trip\n", "Trip"),
    ] {
        assert_eq!(strip_title_heading(md, title), md, "{md:?} {title:?}");
    }
}
