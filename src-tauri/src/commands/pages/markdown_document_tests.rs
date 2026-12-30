//! The Document dialect of Edit as Markdown's buffer: a plain block
//! is its own paragraph, a list block carries its marker, a task is `- [ ] x`.
//! `render_page_document` renders a page and `import::parse_document_outline` and
//! `import::parse_document_text` must read it back as that tree, or a save with
//! no edits would not be a no-op. A clipboard copy (`render_clipboard_source`)
//! is written in the dialect too, and must read back as a paste
//! (`import::parse_pasted_text`) reads it, as the same tree less the anchors.
//! The render→read proptests are the oracle, over [`super`]'s
//! generator.
//!
//! One normalisation: a block with both a task state and a list style is
//! written as a task, which has no list style, so it reads back without
//! one ([`as_document`]). The text with ids beside it has the exceptions
//! [`document_text_carries`] names. The writer escapes every line that would
//! start a block of its own (#5691 D1 as amended), so the render→read proptests
//! cannot see the reader start one; [`typed_rows`] read text typed with no
//! blank line.

use serde_json::{Value, json};

use super::*;

fn plain(level: usize, content: &str) -> BlockSpec {
    BlockSpec {
        level,
        content: content.to_string(),
        todo_state: None,
        priority: None,
        scheduled_date: None,
        due_date: None,
        list_style: None,
        properties: BTreeMap::new(),
    }
}

fn styled(level: usize, content: &str, style: &'static str) -> BlockSpec {
    BlockSpec {
        list_style: Some(style),
        ..plain(level, content)
    }
}

fn task(level: usize, content: &str, state: &str) -> BlockSpec {
    BlockSpec {
        todo_state: Some(state.to_string()),
        ..plain(level, content)
    }
}

/// What each block reads back as from a Document buffer: a task has no list
/// style.
fn as_document(mut expected: Vec<Expected>) -> Vec<Expected> {
    for (.., properties) in &mut expected {
        if properties.contains_key("todo_state") {
            properties.remove("listStyle");
        }
    }
    expected
}

/// A line a Document buffer reads as a block of its own wherever it stands
/// (#5691 D1 as amended): a heading, a fence or a thematic break, with text after
/// it or not, now and then after a backslash or shaped like a break but not
/// one.
fn arb_own_block_line() -> impl Strategy<Value = String> {
    const SHAPES: [&str; 13] = [
        "# ", "## ", "######", "```", "```sh", "~~~", "---", "***", "___", "----", "--- ", "\\## ",
        "\\---",
    ];
    let rest = prop_oneof![2 => Just(String::new()), 1 => arb_prose()];
    (proptest::sample::select(&SHAPES[..]), rest)
        .prop_map(|(shape, rest)| format!("{shape}{rest}"))
        .prop_filter("no foreign form", |line| !holds_foreign_form(line))
}

/// [`arb_block`] whose content mixes in [`arb_own_block_line`]s: at its start,
/// a heading or a break the block's other lines follow, and after its first
/// line, a line the writer must escape to keep it in the block.
fn arb_document_block() -> impl Strategy<Value = BlockSpec> {
    let segment = prop_oneof![
        4 => arb_line().prop_map(|line| vec![line]),
        1 => Just(vec![String::new()]),
        1 => arb_fence(),
        2 => arb_own_block_line().prop_map(|line| vec![line]),
    ];
    let content = prop::collection::vec(segment, 0..4).prop_map(|lines| lines.concat().join("\n"));
    (arb_block(), content).prop_map(|(block, content)| BlockSpec { content, ..block })
}

/// A forest of [`arb_document_block`]s led by one of the dialect's hard shapes
/// (§ g.4): a plain block under a list block, which only `+` carries, a
/// first block opening with `---` and a second one, whose line would close the
/// front matter the first opened, an empty plain block, which only `\`
/// carries, a plain block under a plain block, a `+` item too (decision 2,
/// #6277), or a task whose text ends in a word shaped like a Tasks field, which
/// only an escape keeps text.
fn arb_document_forest() -> impl Strategy<Value = Vec<BlockSpec>> {
    let lead = (
        arb_block(),
        arb_block(),
        0..5,
        "-{3,4}[a-z ]{0,3}",
        arb_signifier_word(),
    )
        .prop_map(|(parent, child, shape, rule, word)| {
            let child = BlockSpec {
                level: 0,
                list_style: None,
                todo_state: None,
                ..child
            };
            match shape {
                0 => vec![
                    BlockSpec {
                        level: 0,
                        list_style: Some("bullet"),
                        ..parent
                    },
                    BlockSpec { level: 1, ..child },
                ],
                1 => vec![
                    BlockSpec {
                        content: rule.clone(),
                        ..child.clone()
                    },
                    BlockSpec {
                        content: rule,
                        ..child
                    },
                ],
                2 => vec![BlockSpec {
                    content: String::new(),
                    ..child
                }],
                3 => vec![
                    BlockSpec {
                        level: 0,
                        list_style: None,
                        todo_state: None,
                        ..parent
                    },
                    BlockSpec { level: 1, ..child },
                ],
                _ => vec![BlockSpec {
                    content: format!("task {word}"),
                    todo_state: Some("TODO".into()),
                    ..child
                }],
            }
        });
    (lead, arb_forest_of(arb_document_block())).prop_map(|(mut lead, forest)| {
        lead.extend(forest);
        lead
    })
}

/// Whether the text with ids beside it carries `spec` exactly. A block that
/// leaves a fence open is ended by the next line carrying an id, and only its
/// anchor line ended it before its property lines or its own last blank line.
fn document_text_carries(spec: &BlockSpec) -> bool {
    let checkbox = spec.todo_state.as_deref().and_then(import::task_marker_for);
    let (list_marker, task_marker) = match (checkbox, &spec.todo_state, spec.list_style) {
        (Some(c), ..) => ("- ", format!("[{c}] ")),
        (None, None, Some("bullet")) => ("- ", String::new()),
        (None, None, Some(_)) => ("1. ", String::new()),
        _ => ("", String::new()),
    };
    let open = push_block_bullet(
        &mut String::new(),
        ("", list_marker, &task_marker),
        &spec.content,
        &names(),
    )
    .open;
    let ends_blank = spec
        .content
        .rsplit_once('\n')
        .is_some_and(|(_, last)| last.trim().is_empty());
    let property_lines = (spec.todo_state.is_some() && checkbox.is_none())
        || spec.priority.is_some()
        || spec.scheduled_date.is_some()
        || spec.due_date.is_some()
        || !spec.properties.is_empty();
    !(open && (ends_blank || property_lines))
}

/// `text` read by the ids `line_ids` gives its lines, each block under the id
/// of the line it starts on.
fn read_by_ids(text: &str, line_ids: &[Option<String>]) -> import::ParseOutput {
    let id_lines = (1..=line_ids.len())
        .filter(|&line| line_ids[line - 1].is_some())
        .collect();
    let mut parsed = import::parse_document_text(text, &id_lines, &names());
    for block in &mut parsed.blocks {
        let line = block.line.expect("a buffer's block has a line");
        block.block_anchor.clone_from(&line_ids[line - 1]);
    }
    parsed
}

/// `text` as another editor may save it: with `\r\n` line ends
/// when `crlf`, after a byte order mark when `bom`.
fn saved_as(text: &str, (crlf, bom): (bool, bool)) -> String {
    let text = if crlf {
        text.replace('\n', "\r\n")
    } else {
        text.to_owned()
    };
    if bom { format!("\u{feff}{text}") } else { text }
}

/// A page with no properties reads back with none, and nothing refused: no
/// block's line opened front matter or read as a page property.
fn check_no_page_properties(md: &str, parsed: &import::ParseOutput) -> Result<(), TestCaseError> {
    prop_assert!(parsed.frontmatter.is_empty(), "md:\n{}", md);
    prop_assert_eq!(&parsed.frontmatter_refusal, &None, "md:\n{}", md);
    Ok(())
}

/// `block`, read back, as the spec [`build_page`] stores: the task columns,
/// the list style and the other properties as text rows, in the order read.
fn spec_of(block: &import::ParsedBlock) -> BlockSpec {
    let mut spec = plain(block.depth, &block.content);
    for (key, value) in &block.properties {
        let value = value.clone();
        match key.as_str() {
            "todo_state" => spec.todo_state = Some(value),
            "priority" => spec.priority = Some(value),
            "scheduled_date" => spec.scheduled_date = Some(value),
            "due_date" => spec.due_date = Some(value),
            "listStyle" => {
                spec.list_style = ["bullet", "ordered"]
                    .into_iter()
                    .find(|style| value == *style);
            }
            _ => {
                spec.properties.insert(key.clone(), (value, false));
            }
        }
    }
    spec
}

proptest! {
    /// Render → read is the tree, anchors included, but for [`as_document`].
    #[test]
    fn a_document_reads_back_as_the_tree_it_was_rendered_from(forest in arb_document_forest()) {
        let (data, expected) = build_page(&forest);
        let (md, _) = render_page_document(&data);
        let parsed = import::parse_document_outline_of(&md, &names());
        check_no_page_properties(&md, &parsed)?;
        check_read_back(&md, &parsed.blocks, &as_document(expected), true)?;
    }

    /// The buffer less its anchors holds one id entry per line, and read by
    /// those ids is the tree, for every block the text carries, saved with
    /// `\r\n` line ends or a BOM or not ([`saved_as`]).
    #[test]
    fn a_document_read_by_its_line_ids_is_the_tree_it_was_rendered_from(
        forest in arb_document_forest()
            .prop_filter("the text carries it", |forest| forest.iter().all(document_text_carries)),
        saved in any::<(bool, bool)>()
    ) {
        let (data, expected) = build_page(&forest);
        let (text, line_ids) = anchor_free(&saved_as(&render_page_document(&data).0, saved), &names());
        prop_assert_eq!(text.split('\n').count(), line_ids.len(), "text:\n{}", text);
        let parsed = read_by_ids(&text, &line_ids);
        check_no_page_properties(&text, &parsed)?;
        check_read_back(&text, &parsed.blocks, &as_document(expected), true)?;
    }

    /// A copy of every block, so each root carries its subtree, pastes back
    /// as the tree, but for [`as_document`].
    #[test]
    fn a_clipboard_copy_pastes_back_as_the_tree_it_was_rendered_from(
        forest in arb_document_forest()
    ) {
        let (data, expected) = build_page(&forest);
        let ids: Vec<String> = expected.iter().map(|(_, _, id, _)| id.clone()).collect();
        let md = render_clipboard_source(&data, &ids, true);
        check_read_back(&md, &import::read_pasted_text(&md, &names()).blocks, &as_document(expected), false)?;
    }

    /// The mirror's file has one id entry per line, a block's on the line it
    /// reads back as starting on, its anchor's id where it has one.
    #[test]
    fn a_files_line_ids_are_where_its_blocks_start(forest in arb_document_forest()) {
        let (data, _) = build_page(&forest);
        let file = render_page_file(&data);
        prop_assert_eq!(file.line_ids.len(), file.text.split('\n').count(), "text:\n{}", file.text);
        let blocks = import::parse_document_outline_of(&file.text, &names()).blocks;
        let starts: Vec<usize> = blocks.iter().filter_map(|block| block.line).collect();
        let id_lines: Vec<usize> = (1..=file.line_ids.len())
            .filter(|&line| file.line_ids[line - 1].is_some())
            .collect();
        prop_assert_eq!(id_lines, starts, "text:\n{}", file.text);
        // A `^word` that is no block id is content, as `anchor_free` reads it.
        let anchored = blocks.iter().filter(|block| {
            block.block_anchor.as_deref().is_some_and(|word| BlockId::from_string(word).is_ok())
        });
        for block in anchored {
            let line = block.line.expect("a block has a line");
            prop_assert_eq!(&file.line_ids[line - 1], &block.block_anchor, "text:\n{}", file.text);
        }
    }

    /// The mirror's file anchors exactly the addressed blocks,
    /// and with its anchors taken out it is the buffer's text with the
    /// buffer's ids on the same lines, so a save reads the file as it reads
    /// the buffer, also once another editor saved it with `\r\n` line
    /// ends or a BOM ([`saved_as`]).
    #[test]
    fn a_file_without_its_anchors_is_the_buffer_by_its_line_ids(
        (forest, addressed) in arb_document_forest().prop_flat_map(|forest| {
            let n = forest.len();
            (Just(forest), prop::collection::vec(any::<bool>(), n))
        }),
        saved in any::<(bool, bool)>()
    ) {
        // An unaddressed block of plain words, which never needs an anchor.
        let (mut forest, mut addressed) = (forest, addressed);
        forest.push(plain(0, "plain words"));
        addressed.push(false);
        let (mut data, expected) = build_page(&forest);
        data.addressed_blocks = expected
            .iter()
            .zip(&addressed)
            .filter(|(_, is)| **is)
            .map(|(block, _)| block.2.clone())
            .collect();
        let file = render_page_file(&data);
        // An unaddressed block is written as a block copy writes it, with an
        // anchor only when it would read back as other content; one of plain
        // words never needs one.
        for ((_, content, id, _), is) in expected.iter().zip(&addressed) {
            let anchored = file.text.contains(&format!("^{id}"));
            let plain = !content.trim().is_empty()
                && content.chars().all(|c| c.is_alphanumeric() || c == ' ');
            if *is || plain {
                prop_assert_eq!(anchored, *is, "{} in:\n{}", id, file.text);
            }
        }
        let (buffer_text, buffer_ids) = anchor_free(&render_page_document(&data).0, &names());
        let (file_text, _) = anchor_free(&saved_as(&file.text, saved), &names());
        let own_anchor_lines: HashSet<String> =
            expected.iter().map(|(_, _, id, _)| format!("^{id}")).collect();
        let file_ids: Vec<Option<String>> = file
            .text
            .split('\n')
            .zip(&file.line_ids)
            .filter(|(line, _)| !own_anchor_lines.contains(line.trim()))
            .map(|(_, id)| id.clone())
            .collect();
        let read = |text: &str, ids: &[Option<String>]| -> Vec<_> {
            read_by_ids(text, ids)
                .blocks
                .into_iter()
                .map(|block| (block.depth, block.content, block.properties, block.block_anchor))
                .collect()
        };
        prop_assert_eq!(
            read(&file_text, &file_ids),
            read(&buffer_text, &buffer_ids),
            "file:\n{}",
            file.text
        );
    }

    /// Render → read → render writes the same bytes.
    #[test]
    fn a_document_renders_its_own_reading_as_the_same_text(forest in arb_document_forest()) {
        let (data, _) = build_page(&forest);
        let (md, _) = render_page_document(&data);
        let read: Vec<BlockSpec> =
            import::parse_document_outline_of(&md, &names()).blocks.iter().map(spec_of).collect();
        let (again, _) = render_page_document(&build_page(&read).0);
        prop_assert_eq!(again, md);
    }

    /// A page's export, imported as a `Markdown` file, reads as
    /// `parse_document_outline` reads the same text less its title line: one
    /// reader (decision 1, #6277), whichever blocks something addresses, saved
    /// with `\r\n` line ends or a BOM or not ([`saved_as`]).
    #[test]
    fn an_export_imported_as_a_markdown_file_reads_as_the_document_reader_reads_it(
        forest in arb_document_forest(),
        addressed in prop::collection::vec(any::<bool>(), 10),
        saved in any::<(bool, bool)>()
    ) {
        let (mut data, expected) = build_page(&forest);
        data.addressed_blocks = expected
            .iter()
            .zip(&addressed)
            .filter(|(_, addressed)| **addressed)
            .map(|((_, _, id, _), _)| id.clone())
            .collect();
        let md = render_page_markdown(PAGE, &data);
        let imported = import_as_markdown_file(&saved_as(&md, saved));
        let mut read = import::parse_document_outline_of(
            &import::strip_title_heading(&md, "Title"),
            &names(),
        );
        // An import also writes foreign highlight, math and embeds in Agaric's form.
        normalize_foreign_forms(&mut read.blocks, import::embed_names_note);
        prop_assert_eq!(tree_of(&imported.blocks), tree_of(&read.blocks), "md:\n{}", md);
        prop_assert_eq!(&imported.frontmatter, &read.frontmatter, "md:\n{}", md);
    }

    /// With every block addressed, so each carries its `^ID`, a page's export
    /// imported as a `Markdown` file is the page's tree in the export's names:
    /// a ref as its title, a ref-typed value as a link to it, and a task with no list style
    /// ([`as_document`]).
    #[test]
    fn an_export_with_every_block_anchored_imports_as_its_tree(forest in arb_document_forest()) {
        let (mut data, expected) = build_page(&forest);
        data.addressed_blocks = expected.iter().map(|(_, _, id, _)| id.clone()).collect();
        let named: Vec<Expected> = as_document(expected)
            .into_iter()
            .zip(&forest)
            .map(|((depth, content, id, mut properties), spec)| {
                for (key, (value, is_ref)) in &spec.properties {
                    if *is_ref {
                        properties.insert(key.clone(), format!("[[{}]]", data.ref_titles[value]));
                    }
                }
                (depth, named_block_text(&content, &data), id, properties)
            })
            .collect();
        let md = render_page_markdown(PAGE, &data);
        check_read_back(&md, &import_as_markdown_file(&md).blocks, &named, true)?;
    }
}

/// A block that leaves a fence open is exported with its `^ID` on a line of
/// its own, which ends the fence, so the block after it reads back as its own:
/// unanchored, a paragraph's open fence would run to the end of the
/// file and take every later block into its code.
#[test]
fn an_export_ends_a_blocks_open_fence_with_its_anchor() {
    const A: &str = "01J0000000000000000000000A";
    const B: &str = "01J0000000000000000000000B";
    let data = page_data(vec![row(A, PAGE, 1, "```\ncode"), row(B, PAGE, 2, "after")]);
    let md = render_page_markdown(PAGE, &data);
    assert_eq!(md, format!("# Title\n\n```\ncode\n^{A}\n\nafter\n"));
    let read: Vec<(String, Option<String>)> = import_as_markdown_file(&md)
        .blocks
        .into_iter()
        .map(|block| (block.content, block.block_anchor))
        .collect();
    let expected = [
        ("```\ncode".to_string(), Some(A.to_string())),
        ("after".to_string(), None),
    ];
    assert_eq!(read, expected, "md:\n{md}");
}

/// A file's first block that opens with `# ` reads back as written, from the
/// export, the export less its title line as a ZIP writes it, and the mirror's
/// file: an import takes a bare `# Title` there for the page's title
/// (`import::strip_title_heading`), and a bare heading over `---` rules for an
/// older export's title over its front matter.
#[test]
fn a_file_opening_with_a_heading_imports_back_to_its_blocks() {
    let pages: [&[&str]; 2] = [
        &["# Title", "Intro"],
        &["# Weekly sync", "---", "Date: 2026-11-05", "---", "Agenda"],
    ];
    let mut lost = Vec::new();
    for contents in pages {
        let ids = ["A", "B", "C", "D", "E"].map(|tail| format!("01J0000000000000000000000{tail}"));
        let rows = contents
            .iter()
            .zip(&ids)
            .zip(1..)
            .map(|((content, id), position)| row(id, PAGE, position, content))
            .collect();
        let data = page_data(rows);
        let export = render_page_markdown(PAGE, &data);
        let zip = export.replacen("# Title\n\n", "", 1);
        for md in [export, zip, render_page_file(&data).text] {
            let read = import_as_markdown_file(&md);
            let blocks: Vec<String> = read.blocks.into_iter().map(|b| b.content).collect();
            if blocks != contents || !read.frontmatter.is_empty() {
                lost.push((md, blocks, read.frontmatter));
            }
        }
    }
    assert!(lost.is_empty(), "{lost:#?}");
}

/// `md`, a page's export, read as a file import reads a `Markdown` file named
/// after the page.
fn import_as_markdown_file(md: &str) -> import::ParseOutput {
    let file = Some("Title.md".to_string());
    parse_import_payload(md, file, ImportDialect::Markdown, None, None, &names())
        .expect("no attachments to budget")
        .0
}

/// A read block's depth, content, anchor and properties.
type BlockShape<'a> = (usize, &'a str, Option<&'a str>, &'a [(String, String)]);

/// Each block of `blocks` as its [`BlockShape`].
fn tree_of(blocks: &[import::ParsedBlock]) -> Vec<BlockShape<'_>> {
    blocks
        .iter()
        .map(|block| {
            let anchor = block.block_anchor.as_deref();
            (
                block.depth,
                block.content.as_str(),
                anchor,
                block.properties.as_slice(),
            )
        })
        .collect()
}

/// The hard cases of § g.3, by row, as #5691 D1–D4 settle them: each tree and the
/// text it is written as.
fn document_rows() -> Vec<(&'static str, Vec<BlockSpec>, &'static str)> {
    let with_properties = BlockSpec {
        priority: Some("1".into()),
        properties: BTreeMap::from([("k".into(), ("v".into(), false))]),
        ..plain(0, "a")
    };
    vec![
        (
            "1: a plain block is its own line",
            vec![plain(0, "text")],
            "text\n",
        ),
        (
            "2: a heading owns nothing; its child is a `+` item after a blank line (decision 2, #6277)",
            vec![plain(0, "## Findings"), plain(1, "**Bold** text")],
            "## Findings\n\n  + **Bold** text\n",
        ),
        (
            "3: a list block carries its marker, numbered by position; a task is `- [ ]`",
            vec![
                styled(0, "a", "bullet"),
                styled(0, "b", "ordered"),
                styled(0, "c", "ordered"),
                task(0, "d", "TODO"),
            ],
            "- a\n1. b\n2. c\n- [ ] d\n",
        ),
        (
            "3: an empty list block is its marker",
            vec![
                styled(0, "", "bullet"),
                styled(0, "", "ordered"),
                task(0, "", "TODO"),
            ],
            "- \n1. \n- [ ] \n",
        ),
        (
            "3: a task with a list style is a task, which ends a numbered run (D3)",
            vec![
                BlockSpec {
                    list_style: Some("ordered"),
                    ..task(0, "a", "TODO")
                },
                styled(0, "b", "ordered"),
            ],
            "- [ ] a\n1. b\n",
        ),
        (
            "3: past nine items the marker is wider, and so is the column of what sits under it",
            (1..=10)
                .map(|n| styled(0, if n == 10 { "ten\nmore" } else { "i" }, "ordered"))
                .chain([plain(1, "child")])
                .collect(),
            "1. i\n2. i\n3. i\n4. i\n5. i\n6. i\n7. i\n8. i\n9. i\n10. ten\n    more\n    + child\n",
        ),
        (
            "4: a block's lines stay together, a line that would start a block escaped",
            vec![
                plain(0, "line one\nline two\n- not a bullet\nkey:: v"),
                styled(0, "item\n## not a heading", "bullet"),
            ],
            "line one\nline two\n\\- not a bullet\n\\key:: v\n\n- item\n  \\## not a heading\n",
        ),
        (
            "5: a fence keeps its blank lines and its markup, and the lines after it continue it",
            vec![plain(0, "```sh\necho\n\n- x\n```\nafter")],
            "```sh\necho\n\n- x\n```\nafter\n",
        ),
        (
            "6: a table and a quote are one block each",
            vec![plain(0, "| a | b |\n| - | - |"), plain(0, "> a\n> b")],
            "| a | b |\n| - | - |\n\n> a\n> b\n",
        ),
        (
            "7: a paragraph under a paragraph is a `+` item after a blank line (decision 2, #6277)",
            vec![
                plain(0, "parent"),
                plain(1, "child"),
                plain(2, "grandchild"),
            ],
            "parent\n\n  + child\n    + grandchild\n",
        ),
        (
            "8: a list under a paragraph is indented after a blank line",
            vec![
                plain(0, "para"),
                styled(1, "a", "bullet"),
                styled(1, "b", "bullet"),
            ],
            "para\n\n  - a\n  - b\n",
        ),
        (
            "9: a blank line separates blocks, but not neighbouring list lines",
            vec![
                plain(0, "a"),
                styled(0, "b", "bullet"),
                styled(1, "c", "ordered"),
                plain(0, "d"),
            ],
            "a\n\n- b\n  1. c\n\nd\n",
        ),
        (
            "10: a plain block under a list block or a task is a `+` item",
            vec![
                styled(0, "a", "ordered"),
                plain(1, "b"),
                plain(2, "c"),
                task(0, "d", "TODO"),
                plain(1, "e"),
            ],
            "1. a\n   + b\n     + c\n- [ ] d\n  + e\n",
        ),
        (
            "11: property lines sit under their block at its text column",
            vec![
                with_properties,
                BlockSpec {
                    due_date: Some("2026-01-02".into()),
                    ..styled(0, "b", "ordered")
                },
            ],
            "a\n  priority:: 1\n  k:: v\n\n1. b\n   due_date:: 2026-01-02\n",
        ),
        (
            "12: each checkbox is its state; another state is a line, never a bullet",
            vec![
                task(0, "a", "DONE"),
                task(0, "b", "DOING"),
                task(0, "c", "CANCELLED"),
                BlockSpec {
                    list_style: Some("bullet"),
                    ..task(0, "d", "WAITING")
                },
            ],
            "- [x] a\n- [/] b\n- [-] c\n\nd\n  todo_state:: WAITING\n",
        ),
        (
            "9: a name beyond a to z is a property line in the space that has it, else text",
            vec![
                BlockSpec {
                    properties: BTreeMap::from([("Größe".into(), ("5".into(), false))]),
                    ..plain(0, "a\nGröße:: 6\nLänge:: 7")
                },
                plain(0, "Länge:: 8"),
            ],
            "a\n\\Größe:: 6\nLänge:: 7\n  Größe:: 5\n\nLänge:: 8\n",
        ),
        (
            "13: text shaped like markup opening a bare line is escaped",
            vec![
                plain(0, "- x"),
                plain(0, "* x"),
                plain(0, "+ x"),
                plain(0, "1. x"),
                plain(0, "1) x"),
                plain(0, "key:: v"),
                plain(0, "  x"),
                plain(0, "\\- x"),
                plain(0, "[ ] x"),
            ],
            "\\- x\n\n\\* x\n\n\\+ x\n\n\\1. x\n\n\\1) x\n\n\\key:: v\n\n\\  x\n\n\\\\- x\n\n[ ] x\n",
        ),
        (
            "13: a checkbox opening a list block's or a `+` item's text is escaped",
            vec![styled(0, "[ ] x", "bullet"), plain(1, "[x] y")],
            "- \\[ ] x\n  + \\[x] y\n",
        ),
        (
            "13: a first block opening with `---` is a `+` item, not front matter",
            vec![plain(0, "---"), plain(0, "---")],
            "+ ---\n\n---\n",
        ),
        (
            "14: an empty plain block and an interior blank line are a `\\` line",
            vec![plain(0, ""), plain(0, "a\n\nb\n")],
            "\\\n\na\n\\\nb\n\\\n",
        ),
        (
            "15: headings stay flat",
            vec![
                plain(0, "# H"),
                plain(0, "para"),
                plain(0, "## H2"),
                styled(0, "x", "bullet"),
            ],
            "# H\n\npara\n\n## H2\n\n- x\n",
        ),
        (
            "19: a list style on a heading keeps its marker",
            vec![styled(0, "## x", "bullet")],
            "- ## x\n",
        ),
        (
            "D1: a paragraph and the heading under it are two blocks",
            vec![plain(0, "para"), plain(0, "## Heading")],
            "para\n\n## Heading\n",
        ),
        (
            "D1: a heading is a block of one line, and the text under it the next block",
            vec![plain(0, "## Heading"), plain(0, "text")],
            "## Heading\n\ntext\n",
        ),
        (
            "D1: a paragraph and the fence under it are two blocks",
            vec![plain(0, "intro:"), plain(0, "```sh\nls\n```")],
            "intro:\n\n```sh\nls\n```\n",
        ),
        (
            "D1: a thematic break between paragraphs is a block of its own",
            vec![plain(0, "para"), plain(0, "---"), plain(0, "after")],
            "para\n\n---\n\nafter\n",
        ),
        (
            "D1: a heading line in a paragraph's text is escaped",
            vec![plain(0, "para\n## x")],
            "para\n\\## x\n",
        ),
        (
            "D1: a fence line in a paragraph's text is escaped, so no line after it is code",
            vec![plain(0, "intro:\n```sh\n- x\n```")],
            "intro:\n\\```sh\n\\- x\n\\```\n",
        ),
        (
            "D1: a thematic break in a paragraph's text is escaped, not read as a setext underline",
            vec![plain(0, "para\n---\n***")],
            "para\n\\---\n\\***\n",
        ),
        (
            "D1: a code block's lines are its own, a heading's and a break's too",
            vec![plain(0, "```\n## x\n---\n```")],
            "```\n## x\n---\n```\n",
        ),
        (
            "D1: a heading or a break with a line after it, as a hard break makes, is escaped",
            vec![
                plain(0, "## Heading\\\nsecond line"),
                plain(0, "---\nafter"),
            ],
            "\\## Heading\\\nsecond line\n\n\\---\nafter\n",
        ),
        (
            "D1: a backslash before a heading or a break opening a bare line is escaped too",
            vec![plain(0, "\\## x"), plain(0, "\\---")],
            "\\\\## x\n\n\\\\---\n",
        ),
        (
            "D1: the escape of a heading, fence or break line in a paragraph's text goes before its indent",
            vec![plain(0, "para\n  ## x\n  ```sh\n  ---")],
            "para\n\\  ## x\n\\  ```sh\n\\  ---\n",
        ),
        (
            "D1: a backslash before a heading, a fence or a break in a paragraph's text is escaped again",
            vec![plain(0, "para\n\\## x\n\\```sh\n\\---")],
            "para\n\\\\## x\n\\\\```sh\n\\\\---\n",
        ),
        (
            "D1: dashes before a multi-byte character, and a hash or dashes after one, are text",
            vec![plain(0, "para"), plain(0, "---é\n---é\né## x\n😀---")],
            "para\n\n---é\n---é\né## x\n😀---\n",
        ),
        (
            "D1: a break followed by a Unicode space is still a break, as the reader trims it",
            vec![plain(0, "para\n---\u{a0}")],
            "para\n\\---\u{a0}\n",
        ),
        (
            "#6277 D3: a task's priority, dates and rule are Tasks signifiers at the end of its line",
            vec![
                BlockSpec {
                    priority: Some("1".into()),
                    scheduled_date: Some("2026-10-01".into()),
                    due_date: Some("2026-10-05".into()),
                    properties: repeat("+1w"),
                    ..task(0, "a", "TODO")
                },
                BlockSpec {
                    priority: Some("3".into()),
                    properties: repeat(".+2d"),
                    ..task(0, "b", "DOING")
                },
            ],
            "- [ ] a ⏫ 🔁 every week ⏳ 2026-10-01 📅 2026-10-05\n\
             - [/] b 🔽 🔁 every 2 days when done\n",
        ),
        (
            "#6277 D3: a rule Tasks cannot express stays a `repeat::` line, and a block with no \
             checkbox keeps its `key::` lines",
            vec![
                BlockSpec {
                    due_date: Some("2026-10-05".into()),
                    properties: repeat("++1d"),
                    ..task(0, "c", "TODO")
                },
                BlockSpec {
                    priority: Some("2".into()),
                    due_date: Some("2026-10-05".into()),
                    ..styled(0, "d", "bullet")
                },
                BlockSpec {
                    due_date: Some("2026-10-05".into()),
                    ..task(0, "e", "WAITING")
                },
            ],
            "- [ ] c 📅 2026-10-05\n  repeat:: ++1d\n- d\n  priority:: 2\n  due_date:: 2026-10-05\n\n\
             e\n  todo_state:: WAITING\n  due_date:: 2026-10-05\n",
        ),
        (
            "#6277 D3: a task whose own text would not read back as written has its signifiers \
             escaped",
            vec![
                task(0, "call 📅 2026-01-01", "TODO"),
                BlockSpec {
                    due_date: Some("2026-10-05".into()),
                    ..task(0, "go ⏫", "TODO")
                },
                task(0, "start 🛫 2026-01-01", "TODO"),
                task(0, "\\📅 x", "TODO"),
            ],
            "- [ ] call \\📅 2026-01-01\n- [ ] go \\⏫ 📅 2026-10-05\n\
             - [ ] start \\🛫 2026-01-01\n- [ ] \\\\📅 x\n",
        ),
        (
            "#6277 F1: an embed of a page or a block whose name does not read back is written \
             as stored",
            vec![
                plain(0, "{{embed [[01J00000000000000000000RF1]]}}"),
                plain(0, "{{embed ((01J00000000000000000000RF2))}}"),
            ],
            "{{embed [[01J00000000000000000000RF1]]}}\n\n{{embed ((01J00000000000000000000RF2))}}\n",
        ),
        (
            "#6277 F2: a block ref, and a block embed, whose link no name snapshot reads back \
             is written as stored, even to a block of the page",
            vec![
                plain(0, "see ((01J00000000000000000000001))"),
                plain(0, "target"),
                plain(0, "{{embed ((01J00000000000000000000001))}}"),
            ],
            "see ((01J00000000000000000000001))\n\ntarget\n\n\
             {{embed ((01J00000000000000000000001))}}\n",
        ),
    ]
}

/// Text typed with no blank line between blocks (#5691 D1 as amended): each text and
/// the tree it reads as. A heading, a fence or a thematic break starts a block
/// of its own wherever it stands, under a list item's text too, a list item
/// still interrupts a paragraph, and a tab reaches the next multiple of four.
fn typed_rows() -> Vec<(&'static str, &'static str, Vec<BlockSpec>)> {
    vec![
        (
            "a heading typed under a paragraph starts its own block",
            "para\n## Heading",
            vec![plain(0, "para"), plain(0, "## Heading")],
        ),
        (
            "the line typed under a heading starts its own block",
            "## Heading\ntext",
            vec![plain(0, "## Heading"), plain(0, "text")],
        ),
        (
            "a fence typed under a paragraph starts its own block",
            "intro:\n```sh\nls\n```",
            vec![plain(0, "intro:"), plain(0, "```sh\nls\n```")],
        ),
        (
            "a thematic break typed under a paragraph is its own block, not a setext underline",
            "para\n---\nafter",
            vec![plain(0, "para"), plain(0, "---"), plain(0, "after")],
        ),
        (
            "under a list item's text, a heading, a fence and a break start blocks of their own",
            "- a\n## H\n- b\n  ```\n  x\n  ```\n- c\n  ***",
            vec![
                styled(0, "a", "bullet"),
                plain(0, "## H"),
                styled(0, "b", "bullet"),
                plain(1, "```\nx\n```"),
                styled(0, "c", "bullet"),
                plain(1, "***"),
            ],
        ),
        (
            "a list item still interrupts a paragraph",
            "para\n- a",
            vec![plain(0, "para"), styled(0, "a", "bullet")],
        ),
        (
            "#6277 D2: a task line's Tasks fields are its dates, priority and recurrence",
            "- [ ] a ⏫ 🔁 every 2 weeks ⏳ 2026-10-01 📅 2026-10-05\n",
            vec![BlockSpec {
                priority: Some("1".into()),
                scheduled_date: Some("2026-10-01".into()),
                due_date: Some("2026-10-05".into()),
                properties: repeat("+2w"),
                ..task(0, "a", "TODO")
            }],
        ),
        (
            "#6277 D2: each priority signifier is a level, `when done` the `.+` rule, and a \
             property line after them wins",
            "- [ ] b 🔺\n- [ ] c 🔼 🔁 every day when done\n- [/] d 🔽\n- [-] e ⏬\n  priority:: 2\n",
            vec![
                BlockSpec {
                    priority: Some("1".into()),
                    ..task(0, "b", "TODO")
                },
                BlockSpec {
                    priority: Some("2".into()),
                    properties: repeat(".+1d"),
                    ..task(0, "c", "TODO")
                },
                BlockSpec {
                    priority: Some("3".into()),
                    ..task(0, "d", "DOING")
                },
                BlockSpec {
                    priority: Some("2".into()),
                    ..task(0, "e", "CANCELLED")
                },
            ],
        ),
        (
            "#6277 D2: a signifier that does not parse, one with no field, `✅` on an open task \
             and any signifier off a task line stay text",
            "- [ ] f 📅 2026-02-30 🛫 2026-10-01 ⏳ 2026-10-02\n- [ ] g ✅ 2026-10-03\n\
             - h 📅 2026-10-05\n",
            vec![
                BlockSpec {
                    scheduled_date: Some("2026-10-02".into()),
                    ..task(0, "f 📅 2026-02-30 🛫 2026-10-01", "TODO")
                },
                task(0, "g ✅ 2026-10-03", "TODO"),
                styled(0, "h 📅 2026-10-05", "bullet"),
            ],
        ),
        (
            "a tab reaches the next tab stop, so a tab-indented numbered list nests (decision 2, #6277)",
            "1. a\n\t1. b",
            vec![styled(0, "a", "ordered"), styled(1, "b", "ordered")],
        ),
        (
            "a `key::` line valued only by a no-break space is text, not a clear",
            "- a\n  note::\u{a0}\n",
            vec![styled(0, "a\nnote::\u{a0}", "bullet")],
        ),
    ]
}

/// A `repeat` rule as a block's property.
fn repeat(rule: &str) -> BTreeMap<String, (String, bool)> {
    BTreeMap::from([("repeat".to_string(), (rule.to_string(), false))])
}

/// Text pasted from outside: each text and the tree a paste reads it
/// as. A paste reads the dialect as it reads any text from outside: no page
/// properties, a `key::` with no value is text, a fence ends with the list
/// item holding it, and a trailing `^word` that is no block id is text.
fn pasted_rows() -> Vec<(&'static str, &'static str, Vec<BlockSpec>)> {
    let with_key = |spec: BlockSpec| BlockSpec {
        properties: BTreeMap::from([("key".to_string(), ("v".to_string(), false))]),
        ..spec
    };
    vec![
        (
            "D2: `-` and `*` make bulleted blocks and `1.` a numbered one; D4: `+` a plain child",
            "- a\n* b\n1. c\n   + d\n",
            vec![
                styled(0, "a", "bullet"),
                styled(0, "b", "bullet"),
                styled(0, "c", "ordered"),
                plain(1, "d"),
            ],
        ),
        (
            "D3: a task has no list style, and its property lines are its own",
            "- [ ] t\n  key:: v\n1. [x] u\n",
            vec![with_key(task(0, "t", "TODO")), task(0, "u", "DONE")],
        ),
        (
            "a name beyond a to z is read in either Unicode form, if the space has it",
            "- a\n  Gro\u{308}ße:: 5\n  Länge:: 7\n",
            vec![BlockSpec {
                properties: BTreeMap::from([("Größe".into(), ("5".into(), false))]),
                ..styled(0, "a\nLänge:: 7", "bullet")
            }],
        ),
        (
            "front matter at byte 0 is no block (#6277 E4)",
            "---\ntitle: x\n---\n\n# T\n",
            vec![plain(0, "# T")],
        ),
        (
            "front matter after text is a break, a paragraph and a break",
            "x\n\n---\ntitle: x\n---\n",
            vec![
                plain(0, "x"),
                plain(0, "---"),
                plain(0, "title: x"),
                plain(0, "---"),
            ],
        ),
        (
            "a property line before any block is text",
            "key:: v\n\npara\n",
            vec![plain(0, "key:: v"), plain(0, "para")],
        ),
        (
            "a property line with no value is text",
            "- a\n  note::\n",
            vec![styled(0, "a\nnote::", "bullet")],
        ),
        (
            "a fence ends with the list item holding it",
            "- ```\n  code\nafter\n\nnext\n",
            vec![styled(0, "```\ncode\nafter", "bullet"), plain(0, "next")],
        ),
        (
            "a trailing `^word` that is no block id is text, and a block id, in either case, is not",
            "a ^word\n\nb ^01J0000000000000000000000B\n\nc ^01j0000000000000000000000c\n",
            vec![plain(0, "a ^word"), plain(0, "b"), plain(0, "c")],
        ),
        (
            "#6277 D2: a done task's `✅` is its `completed_at`, and the fields sit before a \
             trailing `^word`",
            "- [x] a ✅ 2026-10-03 📅 2026-10-01\n- [ ] b 📅 2026-10-05 ^word\n\
             - [ ] c ⏳ 2026-10-02 ^01J0000000000000000000000B\n",
            vec![
                BlockSpec {
                    due_date: Some("2026-10-01".into()),
                    properties: BTreeMap::from([(
                        "completed_at".to_string(),
                        ("2026-10-03".to_string(), false),
                    )]),
                    ..task(0, "a", "DONE")
                },
                BlockSpec {
                    due_date: Some("2026-10-05".into()),
                    ..task(0, "b ^word", "TODO")
                },
                BlockSpec {
                    scheduled_date: Some("2026-10-02".into()),
                    ..task(0, "c", "TODO")
                },
            ],
        ),
    ]
}

/// Each pasted text reads as its tree.
#[test]
fn a_paste_reads_each_pasted_text_as_its_tree() {
    for (name, text, forest) in pasted_rows() {
        let (_, expected) = build_page(&forest);
        let result = check_read_back(
            text,
            &import::read_pasted_text(text, &names()).blocks,
            &as_document(expected),
            false,
        );
        assert!(result.is_ok(), "{name}: {result:?}");
    }
}

/// Each typed text reads as its tree.
#[test]
fn a_heading_a_fence_or_a_break_typed_under_text_starts_its_own_block() {
    for (name, typed, forest) in typed_rows() {
        let (_, expected) = build_page(&forest);
        let read = import::parse_document_outline(typed);
        let result = check_no_page_properties(typed, &read)
            .and_then(|()| check_read_back(typed, &read.blocks, &as_document(expected), false));
        assert!(result.is_ok(), "{name}: {result:?}");
    }
}

/// Each row's tree is written as its text, and that text, read by its line
/// ids, is the tree, each block under its own id.
#[test]
fn each_hard_case_is_written_as_its_row_and_read_back() {
    for (name, forest, written) in document_rows() {
        let (data, expected) = build_page(&forest);
        let (text, line_ids) = anchor_free(&render_page_document(&data).0, &names());
        assert_eq!(text, written, "{name}");
        let read = read_by_ids(&text, &line_ids);
        let result = check_no_page_properties(&text, &read)
            .and_then(|()| check_read_back(&text, &read.blocks, &as_document(expected), true));
        assert!(result.is_ok(), "{name}: {result:?}");
    }
}

/// The mirror's file writes a task's fields as Tasks signifiers, escaped where
/// the task's own text would read as one, as the buffer does,
/// and an addressed task's `^ID` after them.
#[test]
fn a_file_writes_a_tasks_fields_as_signifiers() {
    let rows: Vec<_> = document_rows()
        .into_iter()
        .filter(|(name, ..)| name.starts_with("#6277 D3"))
        .collect();
    assert_eq!(rows.len(), 3);
    for (name, forest, written) in rows {
        let (data, _) = build_page(&forest);
        assert_eq!(render_page_file(&data).text, written, "{name}");
    }
    let (mut data, expected) = build_page(&[BlockSpec {
        due_date: Some("2026-10-05".into()),
        ..task(0, "go ⏫", "TODO")
    }]);
    let id = expected[0].2.clone();
    data.addressed_blocks.insert(id.clone());
    assert_eq!(
        render_page_file(&data).text,
        format!("- [ ] go \\⏫ 📅 2026-10-05 ^{id}\n")
    );
}

/// `conformance/document-lines.vectors.json`: each row as the tree it reads
/// back as, every block under its id, the text it is written as and the id
/// each line of the text carries, and each typed or pasted text with the tree
/// it reads as. Rust authors it (`CONFORMANCE_UPDATE=1`) from the rows above, which
/// assert it; the editor's reader asserts it too.
#[test]
fn the_document_lines_vectors_are_the_rows() {
    let cases: Vec<Value> = document_rows()
        .into_iter()
        .map(|(name, forest, _)| {
            let (data, expected) = build_page(&forest);
            let (text, line_ids) =
                anchor_free(&render_page_document(&data).0, &names());
            let tree: Vec<Value> = as_document(expected)
                .into_iter()
                .map(|(depth, content, id, properties)| {
                    json!({ "id": id, "depth": depth, "content": content, "properties": properties })
                })
                .collect();
            json!({ "name": name, "tree": tree, "text": text, "lineIds": line_ids })
        })
        .collect();
    let read = |rows: Vec<(&str, &str, Vec<BlockSpec>)>| -> Vec<Value> {
        rows.into_iter()
            .map(|(name, text, forest)| {
                let tree: Vec<Value> = as_document(build_page(&forest).1)
                    .into_iter()
                    .map(|(depth, content, _, properties)| {
                        json!({ "depth": depth, "content": content, "properties": properties })
                    })
                    .collect();
                json!({ "name": name, "tree": tree, "text": text })
            })
            .collect()
    };
    let typed = read(typed_rows());
    let pasted = read(pasted_rows());
    let vectors = json!({
        "description": "#5691 — Edit as Markdown's Document dialect, one case per hard case of the \
            line-split format: the tree, each block under its id, the text a page holding it is \
            written as, and the id each line of that text carries; under `typed`, text typed \
            with no blank line between blocks and the tree it reads as, ids aside; and under \
            `pasted`, text pasted from outside and the tree a paste reads it as (#6190). The \
            space has the property `names`. \
            Authored by `markdown_document_tests.rs` with CONFORMANCE_UPDATE=1; never hand-edit.",
        "names": names().iter().collect::<Vec<_>>(),
        "cases": cases,
        "typed": typed,
        "pasted": pasted,
    });
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../conformance/document-lines.vectors.json"
    );
    if std::env::var("CONFORMANCE_UPDATE").as_deref() == Ok("1") {
        let mut out = serde_json::to_string_pretty(&vectors).expect("vectors serialise");
        out.push('\n');
        std::fs::write(path, out).expect("write the document-lines vectors");
        return;
    }
    let written: Value = serde_json::from_str(
        &std::fs::read_to_string(path).expect("read the document-lines vectors"),
    )
    .expect("the document-lines vectors are JSON");
    assert_eq!(
        written, vectors,
        "the vectors drifted from the rows: re-author with CONFORMANCE_UPDATE=1"
    );
}
