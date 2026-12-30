use super::*;

#[test]
fn crlf_frontmatter_is_stripped() {
    // Exact fixture from the review note.
    let output = parse_logseq_markdown("---\r\ntitle: hello\r\n---\r\nbody");
    assert_eq!(
        output.blocks.len(),
        1,
        "frontmatter should be stripped, got blocks: {:?}",
        output.blocks
    );
    assert_eq!(output.blocks[0].content, "body");
    for block in &output.blocks {
        assert!(
            !block.content.contains("title:"),
            "frontmatter key leaked into block content: {:?}",
            block.content
        );
    }
}

#[test]
fn cr_only_frontmatter_is_stripped() {
    // Classic-Mac line endings (lone `\r`). Without the normalization
    // step `find("\n---")` would never match and the entire frontmatter
    // would survive as block content.
    let output = parse_logseq_markdown("---\rtitle: hello\r---\rbody");
    assert_eq!(
        output.blocks.len(),
        1,
        "frontmatter should be stripped, got blocks: {:?}",
        output.blocks
    );
    assert_eq!(output.blocks[0].content, "body");
    for block in &output.blocks {
        assert!(
            !block.content.contains("title:"),
            "frontmatter key leaked into block content: {:?}",
            block.content
        );
    }
}

#[test]
fn crlf_frontmatter_with_list_blocks() {
    // CRLF variant of the existing `parse_yaml_frontmatter_stripped`
    // case in the main `tests` module.
    let output = parse_logseq_markdown(
        "---\r\ntitle: Test Page\r\ntags: [a, b]\r\n---\r\n- Block 1\r\n- Block 2",
    );
    assert_eq!(output.blocks.len(), 2);
    assert_eq!(output.blocks[0].content, "Block 1");
    assert_eq!(output.blocks[1].content, "Block 2");
}

#[test]
fn mixed_line_endings_match_lf_only() {
    // A file with all three styles: CRLF, LF, and lone CR. After
    // normalization the parser should produce the same blocks (content,
    // depth, properties) and the same warnings as the equivalent LF-only
    // fixture.
    let mixed = "- Block A\r\n  - Child A\n- Block B\r  - Child B";
    let lf_only = "- Block A\n  - Child A\n- Block B\n  - Child B";

    let mixed_out = parse_logseq_markdown(mixed);
    let lf_out = parse_logseq_markdown(lf_only);

    assert_eq!(
        mixed_out.blocks.len(),
        lf_out.blocks.len(),
        "mixed line endings should yield the same block count as LF-only; \
         mixed: {:?}, lf: {:?}",
        mixed_out.blocks,
        lf_out.blocks
    );
    assert_eq!(mixed_out.blocks.len(), 4);
    for (m, l) in mixed_out.blocks.iter().zip(lf_out.blocks.iter()) {
        assert_eq!(m.content, l.content);
        assert_eq!(m.depth, l.depth);
        assert_eq!(m.properties, l.properties);
    }
    assert_eq!(mixed_out.warnings, lf_out.warnings);
}

/// A leading BOM is no text: the front matter after it is read, by an
/// import and by a Document buffer, and a paste does not keep it.
#[test]
fn a_leading_bom_is_dropped_by_every_reader() {
    let contents = |blocks: &[ParsedBlock]| -> Vec<String> {
        blocks.iter().map(|b| b.content.clone()).collect()
    };
    let text = "---\nstatus: hello\n---\n- body";
    for (reader, read) in [
        ("import", parse_logseq_markdown as fn(&str) -> ParseOutput),
        ("document", parse_document_outline),
    ] {
        let with_bom = read(&format!("\u{feff}{text}"));
        assert_eq!(
            with_bom.frontmatter,
            [("status".to_string(), "hello".to_string())],
            "{reader}: the front matter is read past the BOM"
        );
        assert_eq!(contents(&with_bom.blocks), ["body"], "{reader}: one block");
    }
    let pasted = parse_pasted_text("\u{feff}body");
    assert_eq!(contents(&pasted), ["body"], "a paste drops the BOM");
}

#[test]
fn a_paste_with_bom_and_crlf_front_matter_drops_it_and_keeps_later_lines() {
    let out = read_pasted_text(
        "\u{feff}---\r\nstatus: hello\r\n---\r\n- body",
        super::PropertyNames::NONE,
    );
    let contents: Vec<_> = out.blocks.iter().map(|b| b.content.as_str()).collect();
    assert_eq!(contents, ["body"]);
    assert_eq!(out.warnings.len(), 1);
}

#[test]
fn lf_frontmatter_still_stripped_after_normalization() {
    // Regression guard: the existing `parse_yaml_frontmatter_stripped`
    // fixture must keep passing after line-ending normalization is added.
    let output =
        parse_logseq_markdown("---\ntitle: Test Page\ntags: [a, b]\n---\n- Block 1\n- Block 2");
    assert_eq!(output.blocks.len(), 2);
    assert_eq!(output.blocks[0].content, "Block 1");
    assert_eq!(output.blocks[1].content, "Block 2");
}

#[test]
fn mixed_line_endings_frontmatter_is_stripped() {
    // Single fixture mixing all three styles (CRLF, LF, lone
    // CR) within the same file — including across the frontmatter
    // boundary.  Exercises the same normalization the CRLF-only and
    // CR-only frontmatter tests above check, but with the styles
    // interleaved (the worst case in the wild: a hand-edited file
    // saved by multiple tools across platforms).
    let output = parse_logseq_markdown(
        "---\r\ntitle: hello\ntags: [a, b]\r---\r\n- Block 1\n- Block 2\r- Block 3",
    );
    assert_eq!(
        output.blocks.len(),
        3,
        "frontmatter should be stripped and three list blocks should remain, got: {:?}",
        output.blocks,
    );
    assert_eq!(output.blocks[0].content, "Block 1");
    assert_eq!(output.blocks[1].content, "Block 2");
    assert_eq!(output.blocks[2].content, "Block 3");
    for block in &output.blocks {
        assert!(
            !block.content.contains("title:"),
            "frontmatter key leaked into block content: {:?}",
            block.content,
        );
        assert!(
            !block.content.contains('\r'),
            "raw CR should not survive normalization in block content: {:?}",
            block.content,
        );
    }
}
