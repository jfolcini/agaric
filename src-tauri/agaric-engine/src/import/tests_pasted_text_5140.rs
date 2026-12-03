use super::{MAX_IMPORT_DEPTH, parse_document_outline, parse_pasted_text};

/// `(depth, content, properties)` of a block.
type Shape = (usize, String, Vec<(String, String)>);

fn shape(text: &str) -> Vec<Shape> {
    parse_pasted_text(text)
        .into_iter()
        .map(|b| (b.depth, b.content, b.properties))
        .collect()
}

fn style(value: &str) -> (String, String) {
    ("listStyle".to_string(), value.to_string())
}

#[test]
fn text_opening_with_a_bullet_is_an_outline() {
    assert_eq!(
        shape("\n\n- [x] a\n  more\n  - b\n    key:: v\n"),
        [
            (
                0,
                "a\nmore".to_string(),
                vec![("todo_state".to_string(), "DONE".to_string())]
            ),
            (
                1,
                "b".to_string(),
                vec![style("bullet"), ("key".to_string(), "v".to_string())]
            ),
        ]
    );
}

/// #6190, #5691 D2 and D4: a paste reads the Document dialect, which Agaric
/// copies, so `- x` and `* x` are bulleted blocks, `1. x` a numbered one,
/// and `+ x` a plain one, under a list block too; a task has no style.
#[test]
fn a_pasted_list_item_keeps_its_list_kind() {
    assert_eq!(
        shape("- a\n* b\n1. c\n   + d\n2) e\n- [ ] f\n+ g\n"),
        [
            (0, "a".to_string(), vec![style("bullet")]),
            (0, "b".to_string(), vec![style("bullet")]),
            (0, "c".to_string(), vec![style("ordered")]),
            (1, "d".to_string(), vec![]),
            (0, "e".to_string(), vec![style("ordered")]),
            (
                0,
                "f".to_string(),
                vec![("todo_state".to_string(), "TODO".to_string())]
            ),
            (0, "g".to_string(), vec![]),
        ]
    );
}

/// Text that opens with no bullet reads as a Document buffer does (#5160
/// S3, #6190): paragraphs, headings that own nothing, bullets of any
/// marker with their style, checkbox and property lines.
#[test]
fn other_text_reads_by_the_same_grammar() {
    assert_eq!(
        shape("Intro\nmore\n\n## Plan\n\n* [x] done\n  key:: v\n1) step\r\n"),
        [
            (0, "Intro\nmore".to_string(), vec![]),
            (0, "## Plan".to_string(), vec![]),
            (
                0,
                "done".to_string(),
                vec![
                    ("todo_state".to_string(), "DONE".to_string()),
                    ("key".to_string(), "v".to_string()),
                ]
            ),
            (0, "step".to_string(), vec![style("ordered")]),
        ]
    );
}

/// A continuation line loses its bullet's indentation in columns, so a
/// tab past it is content.
#[test]
fn a_tab_indented_outline_nests() {
    assert_eq!(
        shape("- a\n\t- b\n\t\t- c\n\t\t  more\n\t\t\t\tdeeper\n"),
        [
            (0, "a".to_string(), vec![style("bullet")]),
            (1, "b".to_string(), vec![style("bullet")]),
            (2, "c\nmore\n\tdeeper".to_string(), vec![style("bullet")]),
        ]
    );
}

/// A tab inside a code line is the code's own: only the bullet's
/// indentation, written in spaces, is removed.
#[test]
fn a_tab_after_the_bullet_indentation_is_content() {
    let out = parse_document_outline("- ```\n  \tindented\n  ```\n");
    assert_eq!(out.blocks[0].content, "```\n\tindented\n```");
}

/// A chain of bullets one level past the import depth limit.
fn chain_past_the_depth_limit() -> String {
    (0..=MAX_IMPORT_DEPTH + 1)
        .map(|depth| format!("{}- b{depth}\n", "  ".repeat(depth)))
        .collect()
}

/// A page's buffer is saved, not imported: a block too deep is refused by
/// the write, so the parse keeps its depth.
#[test]
fn a_buffer_keeps_a_depth_past_the_import_limit() {
    let out = parse_document_outline(&chain_past_the_depth_limit());
    assert_eq!(
        out.blocks.last().map(|b| b.depth),
        Some(MAX_IMPORT_DEPTH + 1),
        "the deepest block keeps its depth"
    );
    assert!(
        out.warnings.is_empty(),
        "nothing was flattened: {:?}",
        out.warnings
    );
}

/// Pasted text is flattened past the limit, as an import is.
#[test]
fn a_pasted_outline_is_flattened_past_the_import_limit() {
    let blocks = parse_pasted_text(&chain_past_the_depth_limit());
    assert_eq!(
        blocks.last().map(|b| b.depth),
        Some(MAX_IMPORT_DEPTH),
        "the deepest block is flattened to the limit"
    );
}

#[test]
fn empty_or_blank_text_is_no_block() {
    assert!(parse_pasted_text("").is_empty());
    assert!(parse_pasted_text(" \n\t\n").is_empty());
}

/// A trailing ` ^word` that is not a block id is text; one that is a block
/// id is dropped, so a paste never pairs with a block.
#[test]
fn a_trailing_caret_word_is_kept_and_a_block_id_dropped() {
    let blocks = parse_pasted_text("- press ^C\n- copied ^01ARZ3NDEKTSV4RRFFQ69G5FAV\n");
    let contents: Vec<&str> = blocks.iter().map(|b| b.content.as_str()).collect();
    assert_eq!(contents, ["press ^C", "copied"]);
}
