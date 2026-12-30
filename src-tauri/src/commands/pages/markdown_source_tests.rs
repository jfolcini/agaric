//! The page's buffer: the fixtures and the generator the render→read
//! proptests run over ([`document`] holds them), and the buffer's names, the
//! clipboard copy and the stored-content vectors. A known limit, which the
//! generator excludes: a `\r` in content (line splitting takes it as a line
//! ending).

use std::collections::BTreeMap;

use proptest::prelude::*;

use super::*;

#[path = "markdown_source_apply_tests.rs"]
mod apply;

#[path = "markdown_document_tests.rs"]
mod document;

pub(super) const PAGE: &str = "01J0000000000000000000PAGE";

/// The ids content refs point at. Every one has a name, so the renderer tries
/// to write names, and with no snapshot to check them against must not.
const REF_IDS: [&str; 3] = [
    "01J00000000000000000000RF1",
    "01J00000000000000000000RF2",
    "01J00000000000000000000RF3",
];

pub(super) fn row(id: &str, parent: &str, position: i64, content: &str) -> BlockRow {
    BlockRow {
        id: BlockId::test_id(id),
        block_type: "content".into(),
        content: Some(content.into()),
        parent_id: Some(BlockId::test_id(parent)),
        position: Some(position),
        deleted_at: None,
        todo_state: None,
        priority: None,
        due_date: None,
        scheduled_date: None,
        page_id: Some(BlockId::test_id(PAGE)),
    }
}

/// The one name beyond a to z the space of these pages has.
pub(super) fn names() -> PropertyNames {
    ["Größe"].into_iter().collect()
}

pub(super) fn page_data(descendants: Vec<BlockRow>) -> PageExportData {
    let mut page = row(PAGE, PAGE, 0, "Title");
    page.block_type = "page".into();
    page.parent_id = None;
    PageExportData {
        page,
        descendants,
        attachments_by_block: HashMap::new(),
        tag_names: HashMap::new(),
        page_titles: HashMap::new(),
        block_ref_replacement: HashMap::new(),
        addressed_blocks: HashSet::new(),
        descendant_properties: HashMap::new(),
        list_styles: HashMap::new(),
        ref_titles: HashMap::new(),
        properties: Vec::new(),
        aliases: Vec::new(),
        tag_names_fm: Vec::new(),
        name_snapshot: NameSnapshot::default(),
        property_names: names(),
    }
}

pub(super) fn text_property(key: &str, value: &str) -> FrontmatterRow {
    FrontmatterRow {
        key: key.into(),
        value_text: Some(value.into()),
        value_date: None,
        value_num: None,
        value_ref: None,
        value_bool: None,
        value_list: None,
        list_of_refs: false,
        list_of_datetimes: false,
        text_under_list: false,
    }
}

pub(super) fn ref_property(key: &str, target: &str) -> FrontmatterRow {
    FrontmatterRow {
        value_text: None,
        value_ref: Some(target.into()),
        ..text_property(key, "")
    }
}

// ── generator ───────────────────────────────────────────────────────────────

fn arb_ref_id() -> impl Strategy<Value = &'static str> {
    proptest::sample::select(&REF_IDS[..])
}

/// A word shaped like an Obsidian Tasks field: one a task line's
/// reader reads, one it keeps as text, and one escaped.
pub(super) fn arb_signifier_word() -> impl Strategy<Value = String> {
    prop_oneof![
        "[📅⏳✅] 2026-0[1-9]-1[0-9]",
        "[🔺⏫🔼🔽⏬]",
        "🔁 every (day|2 weeks)( when done)?",
        "[🛫📅] [a-z]{1,4}",
        r"\\{1,2}[📅⏫]",
    ]
}

/// Words outside ASCII: decomposed (NFD) accents, emoji with a skin
/// tone and a joiner, and right-to-left scripts.
const UNICODE_WORDS: [&str; 7] = [
    "cafe\u{301}",
    "Ma\u{308}rchen",
    "🙂",
    "👩🏽\u{200d}💻",
    "שלום",
    "مرحبا",
    "漢字",
];

fn arb_unicode_word() -> impl Strategy<Value = String> {
    proptest::sample::select(&UNICODE_WORDS[..]).prop_map(str::to_owned)
}

/// One word of prose. No backtick, so a fence only ever comes from
/// [`arb_fence`].
fn arb_word() -> impl Strategy<Value = String> {
    prop_oneof![
        arb_signifier_word(),
        "[a-z0-9]{1,5}",
        "[a-z0-9#:^.()/*\\[\\]\\\\-]{1,5}",
        arb_ref_id().prop_map(|id| format!("[[{id}]]")),
        arb_ref_id().prop_map(|id| format!("#[{id}]")),
        arb_ref_id().prop_map(|id| format!("(({id}))")),
        "\\^[a-z0-9]{1,4}",
        arb_unicode_word(),
    ]
}

/// Words joined by single and double spaces, sometimes with a trailing space.
fn arb_prose() -> impl Strategy<Value = String> {
    let gap = prop_oneof![Just(" "), Just("  ")];
    (
        prop::collection::vec((arb_word(), gap), 0..4),
        any::<bool>(),
    )
        .prop_map(|(words, trailing)| {
            let mut line = String::new();
            for (i, (word, gap)) in words.into_iter().enumerate() {
                if i > 0 {
                    line.push_str(gap);
                }
                line.push_str(&word);
            }
            if trailing && !line.is_empty() {
                line.push(' ');
            }
            line
        })
}

/// Whether `line` holds what a foreign read takes as math, a `\(` or `\[` with
/// its closer later on the line, or as a highlight, two `^^`. No writer stores
/// either.
fn holds_foreign_form(line: &str) -> bool {
    let math = [("\\(", "\\)"), ("\\[", "\\]")]
        .iter()
        .any(|(open, close)| {
            line.split_once(open)
                .is_some_and(|(_, after)| after.contains(close))
        });
    math || line.matches("^^").count() > 1
}

/// A prose line, often opening with something the grammar reads as a marker,
/// an escape or a property.
/// The key of a line shaped like a property's: a plain one, or one beyond a to
/// z the space has or lacks, typed after a backslash or not.
fn arb_line_key() -> impl Strategy<Value = String> {
    const WIDE: [&str; 4] = ["Größe", "Länge", "\\Größe", "\\Länge"];
    prop_oneof![
        2 => "[a-z][a-z_-]{0,5}",
        1 => proptest::sample::select(&WIDE[..]).prop_map(str::to_owned),
    ]
}

fn arb_line() -> impl Strategy<Value = String> {
    const PREFIXES: [&str; 20] = [
        "", "- ", "-", "1. ", "* ", "+ ", "1) ", "-\t", "# ", "## ", "[ ] ", "[x] ", "[/] ",
        "[-] ", "\\", "\\- ", "\\* ", "\\## ", "\\[ ] ", "  ",
    ];
    // A planning line, which only an import reads, bare and escaped.
    const PLANNING: [&str; 2] = ["SCHEDULED", "\\DEADLINE"];
    prop_oneof![
        4 => (proptest::sample::select(&PREFIXES[..]), arb_prose())
            .prop_map(|(prefix, prose)| format!("{prefix}{prose}")),
        1 => (arb_line_key(), arb_prose()).prop_map(|(key, value)| format!("{key}:: {value}")),
        1 => (proptest::sample::select(&PLANNING[..]), arb_prose())
            .prop_map(|(keyword, prose)| format!("{keyword}: <2026-10-01> {prose}")),
    ]
    .prop_filter("no foreign form", |line| !holds_foreign_form(line))
}

/// A fenced code block of backticks or tildes, sometimes left open: its body
/// holds blank lines, indentation, lines that outside a fence would be a
/// bullet, a heading or a property, shorter fence runs, and lines that read as
/// an anchor line or an anchored bullet.
fn arb_fence() -> impl Strategy<Value = Vec<String>> {
    let body_line = prop_oneof![
        Just(String::new()),
        " {0,6}[a-z(){};=]{1,6}",
        Just("- x".to_string()),
        Just("* x".to_string()),
        Just("## x".to_string()),
        Just("key:: v".to_string()),
        Just("[ ] x".to_string()),
        Just("\\- x".to_string()),
        Just("```".to_string()),
        Just("~~~".to_string()),
        r" ?\\{0,2}\^01J0000000000000000000ANCH",
        r"\\{0,2}- x \^01J0000000000000000000ANCH",
    ];
    let run = proptest::sample::select(&["```", "````", "~~~"][..]);
    let lang = prop_oneof![Just(""), Just("sh")];
    (
        run,
        lang,
        prop::collection::vec(body_line, 0..4),
        any::<bool>(),
    )
        .prop_map(|(run, lang, body, closed)| {
            let mut lines = vec![format!("{run}{lang}")];
            lines.extend(body);
            if closed {
                lines.push(run.to_string());
            }
            lines
        })
}

fn arb_content() -> impl Strategy<Value = String> {
    let segment = prop_oneof![
        4 => arb_line().prop_map(|line| vec![line]),
        1 => Just(vec![String::new()]),
        1 => arb_fence(),
    ];
    prop::collection::vec(segment, 0..4).prop_map(|segments| segments.concat().join("\n"))
}

fn arb_todo_state() -> impl Strategy<Value = Option<String>> {
    prop_oneof![
        Just(None),
        proptest::sample::select(&["TODO", "DONE", "DOING", "CANCELLED"][..])
            .prop_map(|state| Some(state.to_string())),
        "[A-Za-z]{1,8}"
            .prop_filter("a state outside the checkbox alphabet", |state| {
                import::task_marker_for(state).is_none()
            })
            .prop_map(Some),
    ]
}

/// A custom property value: text; text a `key:: value` line cannot carry as
/// it is, with line breaks, surrounding whitespace, quotes and backslashes;
/// or a ref, which the buffer writes as the raw id even though it
/// has a title.
fn arb_property_value() -> impl Strategy<Value = (String, bool)> {
    prop_oneof![
        "[a-z0-9]([a-z0-9 :#^.-]{0,8}[a-z0-9])?".prop_map(|text| (text, false)),
        "[a-n \"\\\\\t\r\n]{1,8}".prop_map(|text| (text, false)),
        arb_ref_id().prop_map(|id| (id.to_string(), true)),
    ]
}

fn arb_property_key() -> impl Strategy<Value = String> {
    const RESERVED: [&str; 14] = [
        "space",
        "is_space",
        "created_at",
        "completed_at",
        "repeat",
        "repeat-until",
        "repeat-count",
        "repeat-seq",
        "repeat-origin",
        "template",
        "todo_state",
        "priority",
        "due_date",
        "scheduled_date",
    ];
    let plain = "[a-z][a-z0-9_-]{0,6}".prop_filter("a non-reserved key", |key| {
        !RESERVED.contains(&key.as_str())
    });
    prop_oneof![7 => plain, 1 => Just("Größe".to_owned())]
}

#[derive(Debug, Clone)]
struct BlockSpec {
    level: usize,
    content: String,
    todo_state: Option<String>,
    priority: Option<String>,
    scheduled_date: Option<String>,
    due_date: Option<String>,
    list_style: Option<&'static str>,
    properties: BTreeMap<String, (String, bool)>,
}

fn arb_block() -> impl Strategy<Value = BlockSpec> {
    let date = || proptest::option::of("2026-0[1-9]-[12][0-9]");
    (
        0usize..=4,
        arb_content(),
        arb_todo_state(),
        proptest::option::of("[1-3]"),
        date(),
        date(),
        proptest::sample::select(&[None, Some("bullet"), Some("ordered")][..]),
        prop::collection::btree_map(arb_property_key(), arb_property_value(), 0..=3),
    )
        .prop_map(
            |(
                level,
                content,
                todo_state,
                priority,
                scheduled_date,
                due_date,
                list_style,
                properties,
            )| {
                BlockSpec {
                    level,
                    content,
                    todo_state,
                    priority,
                    scheduled_date,
                    due_date,
                    list_style,
                    properties,
                }
            },
        )
}

/// A forest in depth-first order: each block at most one level below the one
/// before it.
fn arb_forest() -> impl Strategy<Value = Vec<BlockSpec>> {
    arb_forest_of(arb_block())
}

/// [`arb_forest`] of `block`s.
fn arb_forest_of(block: impl Strategy<Value = BlockSpec>) -> impl Strategy<Value = Vec<BlockSpec>> {
    prop::collection::vec(block, 0..8).prop_map(|mut blocks| {
        let mut previous: Option<usize> = None;
        for block in &mut blocks {
            block.level = previous.map_or(0, |p| block.level.min(p + 1));
            previous = Some(block.level);
        }
        blocks
    })
}

/// What one block must read back as: its depth, content, anchor, and the
/// last-wins property map.
type Expected = (usize, String, String, BTreeMap<String, String>);

/// The page data for `forest` and, in the same depth-first order, what each
/// block must read back as.
fn build_page(forest: &[BlockSpec]) -> (PageExportData, Vec<Expected>) {
    let mut descendants = Vec::new();
    let mut expected = Vec::new();
    let mut list_styles = HashMap::new();
    let mut properties = HashMap::new();
    let mut ancestors: Vec<String> = Vec::new();
    let mut child_count: HashMap<String, i64> = HashMap::new();
    for (i, spec) in forest.iter().enumerate() {
        let id = format!("01J{i:023}");
        ancestors.truncate(spec.level);
        let parent = ancestors.last().map_or(PAGE.to_string(), Clone::clone);
        let position = child_count.entry(parent.clone()).or_insert(0);
        *position += 1;
        let mut block = row(&id, &parent, *position, &spec.content);
        block.todo_state.clone_from(&spec.todo_state);
        block.priority.clone_from(&spec.priority);
        block.scheduled_date.clone_from(&spec.scheduled_date);
        block.due_date.clone_from(&spec.due_date);
        descendants.push(block);
        ancestors.push(id.clone());

        let mut expected_properties = BTreeMap::new();
        if let Some(style) = spec.list_style {
            list_styles.insert(id.clone(), style.to_string());
            expected_properties.insert("listStyle".to_string(), style.to_string());
        }
        for (key, value) in [
            ("todo_state", &spec.todo_state),
            ("priority", &spec.priority),
            ("scheduled_date", &spec.scheduled_date),
            ("due_date", &spec.due_date),
        ] {
            if let Some(value) = value {
                expected_properties.insert(key.to_string(), value.clone());
            }
        }
        let rows: Vec<FrontmatterRow> = spec
            .properties
            .iter()
            .map(|(key, (value, is_ref))| {
                expected_properties.insert(key.clone(), value.clone());
                if *is_ref {
                    ref_property(key, value)
                } else {
                    text_property(key, value)
                }
            })
            .collect();
        properties.insert(id.clone(), rows);
        expected.push((spec.level, spec.content.clone(), id, expected_properties));
    }
    let mut data = page_data(descendants);
    data.list_styles = list_styles;
    data.descendant_properties = properties;
    for (n, id) in REF_IDS.iter().enumerate() {
        data.page_titles.insert(id.to_string(), format!("Page {n}"));
        data.tag_names.insert(id.to_string(), format!("tag{n}"));
        data.ref_titles.insert(id.to_string(), format!("Page {n}"));
    }
    (data, expected)
}

/// `parsed` is `expected` block by block, anchors included when `anchored`.
fn check_read_back(
    md: &str,
    parsed: &[import::ParsedBlock],
    expected: &[Expected],
    anchored: bool,
) -> Result<(), TestCaseError> {
    prop_assert_eq!(parsed.len(), expected.len(), "md:\n{}", md);
    for (block, (depth, content, id, properties)) in parsed.iter().zip(expected) {
        prop_assert_eq!(block.depth, *depth, "md:\n{}", md);
        prop_assert_eq!(&block.content, content, "md:\n{}", md);
        if anchored {
            prop_assert_eq!(
                block.block_anchor.as_deref(),
                Some(id.as_str()),
                "md:\n{}",
                md
            );
        }
        let read_back: BTreeMap<String, String> = block.properties.iter().cloned().collect();
        prop_assert_eq!(&read_back, properties, "md:\n{}", md);
    }
    Ok(())
}

// ── fixtures ────────────────────────────────────────────────────────────────

/// A block that leaves its fence open gets its anchor on a line of its own,
/// which ends the fence before the child, a `+` item (decision 2, #6277).
#[test]
fn an_open_fence_ends_at_its_blocks_anchor_line() {
    const A: &str = "01J0000000000000000000000A";
    const B: &str = "01J0000000000000000000000B";
    let data = page_data(vec![row(A, PAGE, 1, "````"), row(B, A, 1, "B")]);
    assert_eq!(
        render_page_document(&data).0,
        format!("````\n^{A}\n\n  + B ^{B}\n")
    );
}

/// A copy writes no `^ID` a block reads back without, so a plain subtree has
/// none. It is written in the Document dialect, which a paste reads.
#[test]
fn a_clipboard_copy_of_a_plain_subtree_has_no_anchor() {
    const A: &str = "01J0000000000000000000000A";
    const B: &str = "01J0000000000000000000000B";
    const C: &str = "01J0000000000000000000000C";
    let mut child = row(B, A, 1, "child");
    child.todo_state = Some("DONE".into());
    let data = page_data(vec![
        row(A, PAGE, 1, "parent\nsecond line"),
        child,
        row(C, PAGE, 2, "sibling"),
    ]);
    assert_eq!(
        render_clipboard_source(&data, &[A.into(), C.into()], true),
        "parent\nsecond line\n\n  - [x] child\n\nsibling\n"
    );
}

/// The blocks that would read back as something else without their `^ID`
/// keep it: one leaving a fence open, whose anchor line ends the fence before
/// its child, and one ending in ` ^` and a block id, which a paste takes as
/// an anchor. One ending in ` ^word` or in a blank line reads back without one.
/// The child is a `+` item (decision 2, #6277).
#[test]
fn a_clipboard_copy_keeps_the_anchors_blocks_need_to_read_back() {
    const A: &str = "01J0000000000000000000000A";
    const B: &str = "01J0000000000000000000000B";
    const C: &str = "01J0000000000000000000000C";
    const D: &str = "01J0000000000000000000000D";
    const E: &str = "01J0000000000000000000000E";
    let data = page_data(vec![
        row(A, PAGE, 1, "````"),
        row(B, A, 1, "B"),
        row(C, PAGE, 2, "ends in ^word"),
        row(D, PAGE, 3, "ends in a blank line\n"),
        row(E, PAGE, 4, &format!("ends in ^{B}")),
    ]);
    let ids = [A.into(), C.into(), D.into(), E.into()];
    let copy = render_clipboard_source(&data, &ids, true);
    assert_eq!(
        copy,
        format!(
            "````\n^{A}\n\n  + B\n\nends in ^word\n\nends in a blank line\n\\\n\nends in ^{B} ^{E}\n"
        )
    );
    let pasted: Vec<String> = import::parse_pasted_text(&copy)
        .into_iter()
        .map(|block| block.content)
        .collect();
    let written = ["````", "B", "ends in ^word", "ends in a blank line\n"];
    let expected: Vec<String> = written
        .into_iter()
        .map(str::to_string)
        .chain([format!("ends in ^{B}")])
        .collect();
    assert_eq!(pasted, expected, "copy:\n{copy}");
}

/// `key::` is text, and with the anchor after it would be a property line.
#[test]
fn a_last_line_the_anchor_makes_property_shaped_reads_back_as_text() {
    const A: &str = "01J0000000000000000000000A";
    let md = render_page_document(&page_data(vec![row(A, PAGE, 1, "a\nkey::")])).0;
    let block = &import::parse_document_outline(&md).blocks[0];
    assert_eq!(block.content, "a\nkey::", "md:\n{md}");
    assert_eq!(block.block_anchor.as_deref(), Some(A), "md:\n{md}");
    assert!(block.properties.is_empty(), "md:\n{md}");
}

/// Only an import reads a planning line, so the buffer and a copy write
/// one, and a `\SCHEDULED:` the user typed, as the text it is.
#[test]
fn a_planning_line_is_written_as_text_in_the_buffer_and_a_copy() {
    const A: &str = "01J0000000000000000000000A";
    for content in [
        "a\nSCHEDULED: <2026-10-01 Thu>",
        "a\n\\DEADLINE: <2026-10-01 Thu>",
    ] {
        let data = page_data(vec![row(A, PAGE, 1, content)]);
        let md = render_page_document(&data).0;
        assert_eq!(md, format!("{content} ^{A}\n"));
        let copy = render_clipboard_source(&data, &[A.into()], true);
        assert_eq!(copy, format!("{content}\n"));
    }
}

const PROJECT: &str = "01J00000000000000000PAGEP1";
const OTHER_PROJECT: &str = "01J00000000000000000PAGEP2";
const C_SHARP: &str = "01J00000000000000000PAGEP3";
const ELSEWHERE: &str = "01J00000000000000000PAGEP4";
const IN_SPACE_ELSEWHERE: &str = "01J00000000000000000PAGEP5";
const WORK: &str = "01J000000000000000000TAGT1";
const DEEP_WORK: &str = "01J000000000000000000TAGT2";
const WORK_LOSER: &str = "01J000000000000000000TAGT3";
const BLOCK: &str = "01J0000000000000000000000A";

/// `content` as a one-block page's buffer, with every ref above named and
/// `names` as what the importer would resolve against.
fn source_with_names(content: &str, pages: &[(&str, &[&str])], tags: &[(&str, &str)]) -> String {
    render_page_document(&data_with_names(content, pages, tags)).0
}

/// A one-block page holding `content`, with every ref above named and `names`
/// as what the importer would resolve against.
fn data_with_names(
    content: &str,
    pages: &[(&str, &[&str])],
    tags: &[(&str, &str)],
) -> PageExportData {
    let mut data = page_data(vec![row(BLOCK, PAGE, 1, content)]);
    data.page_titles = [
        (PROJECT, "Project"),
        (C_SHARP, "C# Notes"),
        (ELSEWHERE, "Elsewhere"),
    ]
    .into_iter()
    .map(|(id, title)| (id.to_string(), title.to_string()))
    .collect();
    data.tag_names = [
        (WORK, "work"),
        (DEEP_WORK, "deep work"),
        (WORK_LOSER, "Work"),
    ]
    .into_iter()
    .map(|(id, name)| (id.to_string(), name.to_string()))
    .collect();
    let mut matches = LinkMatches::default();
    for (title, ids) in pages {
        for id in *ids {
            let key = agaric_core::tag_norm::name_key(title);
            LinkMatches::push(&mut matches.folded, key, id.to_string());
        }
    }
    data.name_snapshot = NameSnapshot {
        pages: matches,
        tag_id_by_norm: tags
            .iter()
            .map(|(norm, id)| (norm.to_string(), id.to_string()))
            .collect(),
    };
    data
}

/// Stored text holding `\(a\)` reads back from the export as the math
/// `$a$`, as a foreign file's would: no writer stores it, so the
/// round trip need not keep it.
#[test]
fn a_stored_latex_inline_span_reads_back_as_math() {
    for (stored, read) in [("\\(a\\)", "$a$"), ("x \\(a\\)", "x $a$")] {
        let data = page_data(vec![row(BLOCK, PAGE, 1, stored)]);
        let export = render_page_markdown(PAGE, &data);
        let blocks =
            import::parse_logseq_markdown(&import::strip_title_heading(&export, "Title")).blocks;
        let contents: Vec<String> = blocks
            .iter()
            .map(|block| import::normalize_foreign_inline(&block.content).into_owned())
            .collect();
        assert_eq!(contents, [read], "export:\n{export}");
    }
}

#[test]
fn a_name_that_reads_back_to_its_id_is_written() {
    let md = source_with_names(
        &format!("see [[{PROJECT}]] #[{WORK}] #[{DEEP_WORK}]"),
        &[("Project", &[PROJECT])],
        &[("work", WORK), ("deep work", DEEP_WORK)],
    );
    assert_eq!(
        md,
        format!("see [[Project]] #work #[[deep work]] ^{BLOCK}\n")
    );
}

/// A title two pages share names the lowest id: a link to that page
/// is written as the title, and one to the other page stays raw.
#[test]
fn a_title_two_pages_share_names_the_lowest_id() {
    let pages: &[(&str, &[&str])] = &[("Project", &[OTHER_PROJECT, PROJECT])];
    let held = format!("see [[{PROJECT}]]");
    assert_eq!(
        source_with_names(&held, pages, &[]),
        format!("see [[Project]] ^{BLOCK}\n")
    );
    let twin = format!("see [[{OTHER_PROJECT}]]");
    let mut data = data_with_names(&twin, pages, &[]);
    data.page_titles
        .insert(OTHER_PROJECT.into(), "Project".into());
    assert_eq!(render_page_document(&data).0, format!("{twin} ^{BLOCK}\n"));
}

/// Titles a case apart are one name: the page that holds it is written
/// by its own spelling, and the other, whose spelling is exactly the one a
/// link would type, stays raw.
#[test]
fn a_page_does_not_win_its_name_by_spelling_it() {
    let pages: &[(&str, &[&str])] = &[("project", &[PROJECT]), ("Project", &[OTHER_PROJECT])];
    let source = |linked: &str| {
        let mut data = data_with_names(&format!("see [[{linked}]]"), pages, &[]);
        data.page_titles.insert(PROJECT.into(), "project".into());
        data.page_titles
            .insert(OTHER_PROJECT.into(), "Project".into());
        render_page_document(&data).0
    };
    assert_eq!(source(PROJECT), format!("see [[project]] ^{BLOCK}\n"));
    assert_eq!(
        source(OTHER_PROJECT),
        format!("see [[{OTHER_PROJECT}]] ^{BLOCK}\n")
    );
}

/// The linked page is in another space, and this space has its own page of
/// that title: the name is unique here and still names a different page.
#[test]
fn a_title_from_another_space_stays_raw() {
    let content = format!("see [[{ELSEWHERE}]]");
    let md = source_with_names(&content, &[("Elsewhere", &[IN_SPACE_ELSEWHERE])], &[]);
    assert_eq!(md, format!("{content} ^{BLOCK}\n"));
}

/// `[[C# Notes]]` reads back as that page when it is in the space,
/// and otherwise as a link to `C` with an anchor, so the block's other link,
/// which would read back fine, goes out raw with it.
#[test]
fn a_title_with_a_hash_is_written_only_when_that_page_reads_back() {
    let content = format!("[[{PROJECT}]] and [[{C_SHARP}]]");
    let pages: &[(&str, &[&str])] = &[("Project", &[PROJECT]), ("C# Notes", &[C_SHARP])];
    assert_eq!(
        source_with_names(&content, pages, &[]),
        format!("[[Project]] and [[C# Notes]] ^{BLOCK}\n")
    );
    let only_c: &[(&str, &[&str])] = &[("Project", &[PROJECT]), ("C", &[OTHER_PROJECT])];
    assert_eq!(
        source_with_names(&content, only_c, &[]),
        format!("{content} ^{BLOCK}\n")
    );
}

/// `[[Project|Plan]]` reads back as the page `Project` labelled `Plan` unless
/// a page is titled `Project|Plan`, which the whole body names first (#5160
/// D10).
#[test]
fn a_labelled_link_is_written_only_when_no_longer_title_claims_it() {
    let content = format!("see [[{PROJECT}|Plan]]");
    assert_eq!(
        source_with_names(&content, &[("Project", &[PROJECT])], &[]),
        format!("see [[Project|Plan]] ^{BLOCK}\n")
    );
    let longer: &[(&str, &[&str])] = &[("Project", &[PROJECT]), ("Project|Plan", &[OTHER_PROJECT])];
    assert_eq!(
        source_with_names(&content, longer, &[]),
        format!("{content} ^{BLOCK}\n")
    );
}

/// A block that is one page embed whose name reads back is written
/// as Obsidian's embed, in the buffer, a copy and the mirror's file; an embed
/// among text, a block embed, which these write by id as they write a block
/// ref, and one whose name stays raw are written as stored, bar their names.
#[test]
fn a_page_embed_block_is_written_as_obsidians_embed_when_its_name_reads_back() {
    let pages: &[(&str, &[&str])] = &[("Project", &[PROJECT])];
    let data = data_with_names(&format!("{{{{embed [[{PROJECT}]]}}}}"), pages, &[]);
    assert_eq!(
        render_page_document(&data).0,
        format!("![[Project]] ^{BLOCK}\n")
    );
    assert_eq!(
        render_clipboard_source(&data, &[BLOCK.into()], true),
        "![[Project]]\n"
    );
    assert_eq!(render_page_file(&data).text, "![[Project]]\n");
    for (content, written) in [
        (
            format!("see {{{{embed [[{PROJECT}]]}}}}"),
            "see {{embed [[Project]]}}".to_owned(),
        ),
        (
            format!("{{{{embed (({PROJECT}))}}}}"),
            format!("{{{{embed (({PROJECT}))}}}}"),
        ),
        (
            format!("{{{{embed [[{OTHER_PROJECT}]]}}}}"),
            format!("{{{{embed [[{OTHER_PROJECT}]]}}}}"),
        ),
    ] {
        assert_eq!(
            source_with_names(&content, pages, &[]),
            format!("{written} ^{BLOCK}\n"),
            "{content}"
        );
    }
}

/// The export writes a block that is one embed, of a page or of a
/// block on another page or its own, as Obsidian's; one whose target would
/// read back as a file, a label or no embed, an embed among text and one
/// whose target has no name are written as the export writes them otherwise.
#[test]
fn the_export_writes_an_embed_block_as_obsidians_embed() {
    let titles: HashMap<String, String> = [
        (PROJECT, "Project"),
        (OTHER_PROJECT, "paper.pdf"),
        (C_SHARP, "A|B"),
    ]
    .into_iter()
    .map(|(id, title)| (id.to_string(), title.to_string()))
    .collect();
    let refs: HashMap<String, String> = [
        (BLOCK.to_string(), format!("[[#^{BLOCK}]]")),
        (ELSEWHERE.to_string(), format!("[[Project#^{ELSEWHERE}]]")),
    ]
    .into();
    let export = |content: &str| resolve_ulids_for_export(content, &HashMap::new(), &titles, &refs);
    let embed = |inner: &str| format!("{{{{embed {inner}}}}}");
    for (content, written) in [
        (embed(&format!("[[{PROJECT}]]")), "![[Project]]".to_owned()),
        (
            embed(&format!("(({ELSEWHERE}))")),
            format!("![[Project#^{ELSEWHERE}]]"),
        ),
        (embed(&format!("(({BLOCK}))")), format!("![[#^{BLOCK}]]")),
        (
            embed(&format!("[[{OTHER_PROJECT}]]")),
            embed("[[paper.pdf]]"),
        ),
        (embed(&format!("[[{C_SHARP}]]")), embed("[[A|B]]")),
        (
            format!("see {}", embed(&format!("[[{PROJECT}]]"))),
            format!("see {}", embed("[[Project]]")),
        ),
        (
            embed(&format!("[[{IN_SPACE_ELSEWHERE}]]")),
            embed(&format!("[[{IN_SPACE_ELSEWHERE}]]")),
        ),
        (
            embed(&format!("(({WORK}))")),
            embed("(unresolved block reference)"),
        ),
    ] {
        assert_eq!(export(&content), written, "{content}");
    }
}

/// A block of the page, and one of `Project`'s.
const OWN: &str = "01J0000000000000000000000B";
const THEIRS: &str = "01J0000000000000000000000T";

/// [`data_with_names`] for `content` beside the page's block [`OWN`], with
/// the blocks a block link may name in the snapshot, as `read_ref_blocks`
/// reads them: `OWN` on the page and [`THEIRS`] on `Project`. `OWN` is
/// addressed, as a ref from the page makes it.
fn data_with_block_refs(content: &str) -> PageExportData {
    let pages: &[(&str, &[&str])] = &[("Title", &[PAGE]), ("Project", &[PROJECT])];
    let mut data = data_with_names(content, pages, &[]);
    data.descendants.push(row(OWN, PAGE, 2, "own"));
    data.addressed_blocks.insert(OWN.into());
    let snapshot = &mut data.name_snapshot.pages;
    snapshot.titles.extend([
        (PAGE.to_owned(), "Title".to_owned()),
        (PROJECT.to_owned(), "Project".to_owned()),
    ]);
    snapshot.blocks.extend([
        (OWN.to_owned(), PAGE.to_owned()),
        (THEIRS.to_owned(), PROJECT.to_owned()),
    ]);
    snapshot.own_page = Some(PAGE.into());
    data
}

/// [`data_with_block_refs`] for `content`, its block alone as the buffer
/// writes it.
fn source_with_block_refs(content: &str) -> String {
    let text = render_page_document(&data_with_block_refs(content)).0;
    let (first, _) = text.split_once("\n\n").expect("two blocks");
    format!("{first}\n")
}

/// A file's line ids count lines, not bytes: each block's id is on the
/// line it starts on after multi-byte lines.
#[test]
fn a_files_line_ids_follow_multi_byte_lines() {
    let data = page_data(vec![
        row(BLOCK, PAGE, 0, "日本\n語 🙂"),
        row(OWN, PAGE, 1, "é"),
    ]);
    let file = render_page_file(&data);
    assert_eq!(file.text, "日本\n語 🙂\n\né\n");
    assert_eq!(
        file.line_ids,
        [
            Some(BLOCK.to_owned()),
            None,
            None,
            Some(OWN.to_owned()),
            None
        ]
    );
}

/// A block ref is written as an Obsidian block link where the link
/// reads back as the ref: `[[#^id]]` to a block of the page in the buffer and
/// the mirror's file, which are the page's own text, and `[[Title#^id]]` to
/// another page's block, and to the page's own in a copy, which leaves it.
#[test]
fn a_block_ref_is_written_as_an_obsidian_block_link() {
    let data = data_with_block_refs(&format!("see (({OWN})) and (({THEIRS}))"));
    assert_eq!(
        render_page_document(&data).0,
        format!("see [[#^{OWN}]] and [[Project#^{THEIRS}]] ^{BLOCK}\n\nown ^{OWN}\n")
    );
    assert_eq!(
        render_page_file(&data).text,
        format!("see [[#^{OWN}]] and [[Project#^{THEIRS}]]\n\nown ^{OWN}\n")
    );
    assert_eq!(
        render_clipboard_source(&data, &[BLOCK.into()], true),
        format!("see [[Title#^{OWN}]] and [[Project#^{THEIRS}]]\n")
    );
}

/// A ref whose block the snapshot does not hold stays raw beside
/// one that is named: a deleted block, one in another space, a page. So does
/// an escaped one, and every ref of a block whose link would read back as
/// another page: a title holding a `#`, or one another page holds.
#[test]
fn a_block_ref_that_would_not_read_back_stays_raw() {
    let held = format!("(({ELSEWHERE})) and (({THEIRS})) and \\(({THEIRS}))");
    assert_eq!(
        source_with_block_refs(&held),
        format!("(({ELSEWHERE})) and [[Project#^{THEIRS}]] and \\(({THEIRS})) ^{BLOCK}\n")
    );
    let content = format!("see (({THEIRS}))");
    for title in ["C# Notes", "Title"] {
        let mut data = data_with_block_refs(&content);
        let snapshot = &mut data.name_snapshot.pages;
        snapshot.titles.insert(PROJECT.into(), title.into());
        let key = agaric_core::tag_norm::name_key("C");
        snapshot.folded.insert(key, OTHER_PROJECT.into());
        assert_eq!(
            render_clipboard_source(&data, &[BLOCK.into()], true),
            format!("{content}\n"),
            "{title}"
        );
    }
}

/// A block that is one block embed whose link reads back is written
/// as Obsidian's embed, `![[#^id]]` or `![[Title#^id]]`, as the export writes
/// it; an embed among text keeps `{{embed …}}` around the link.
#[test]
fn a_block_embed_block_is_written_as_obsidians_embed() {
    for (content, buffer, copy) in [
        (
            format!("{{{{embed (({OWN}))}}}}"),
            format!("![[#^{OWN}]]"),
            format!("![[Title#^{OWN}]]"),
        ),
        (
            format!("{{{{embed (({THEIRS}))}}}}"),
            format!("![[Project#^{THEIRS}]]"),
            format!("![[Project#^{THEIRS}]]"),
        ),
        (
            format!("see {{{{embed (({THEIRS}))}}}}"),
            format!("see {{{{embed [[Project#^{THEIRS}]]}}}}"),
            format!("see {{{{embed [[Project#^{THEIRS}]]}}}}"),
        ),
    ] {
        assert_eq!(
            source_with_block_refs(&content),
            format!("{buffer} ^{BLOCK}\n"),
            "{content}"
        );
        let data = data_with_block_refs(&content);
        assert_eq!(
            render_clipboard_source(&data, &[BLOCK.into()], true),
            format!("{copy}\n"),
            "{content}"
        );
    }
}

/// `Work` and `work` normalise alike, and the importer resolves both to the
/// smallest-id tag, which is not this one.
#[test]
fn a_tag_that_is_not_the_winner_for_its_name_stays_raw() {
    let content = format!("#[{WORK_LOSER}]");
    let md = source_with_names(&content, &[], &[("work", WORK)]);
    assert_eq!(md, format!("{content} ^{BLOCK}\n"));
}

#[test]
fn a_name_inside_code_stays_raw() {
    let pages: &[(&str, &[&str])] = &[("Project", &[PROJECT])];
    // Four backticks pair up as inline-code spans among themselves, so only
    // the fence keeps the link raw.
    let fenced = format!("````\n[[{PROJECT}]]\n````");
    assert_eq!(
        source_with_names(&fenced, pages, &[]),
        format!("````\n[[{PROJECT}]]\n````\n^{BLOCK}\n")
    );
    let data = data_with_names(&fenced, pages, &[]);
    assert_eq!(
        render_clipboard_source(&data, &[BLOCK.into()], true),
        format!("````\n[[{PROJECT}]]\n````\n"),
        "a copy"
    );
    let inline = format!("`[[{PROJECT}]]`");
    assert_eq!(
        source_with_names(&inline, pages, &[]),
        format!("{inline} ^{BLOCK}\n")
    );
}

/// A one-block page whose front matter and block both hold `owner`, a ref to
/// `target` titled `title` (none: no live page), with `pages` as what the
/// importer resolves against.
fn ref_value_page(target: &str, title: Option<&str>, pages: &[(&str, &[&str])]) -> PageExportData {
    let mut data = data_with_names("a", pages, &[]);
    data.properties = vec![ref_property("owner", target)];
    data.descendant_properties
        .insert(BLOCK.into(), vec![ref_property("owner", target)]);
    if let Some(title) = title {
        data.ref_titles.insert(target.into(), title.into());
    }
    data
}

/// `ref_value_page`'s value as each surface writes it: `buffer` in the
/// buffer, the file and a copy, `export` in the export, in front matter and
/// on the block's line.
fn assert_ref_value_written(data: &PageExportData, case: &str, buffer: &str, export: &str) {
    // The buffer anchors every block, the file and the export only an
    // addressed one, and the export follows its front matter with the title.
    let written = |value: &str, anchor: &str, title: &str| {
        let front = if value.starts_with("[[") {
            format!("\"{value}\"")
        } else {
            value.to_string()
        };
        format!("---\nowner: {front}\n---\n\n{title}a{anchor}\n  owner:: {value}\n")
    };
    let anchor = format!(" ^{BLOCK}");
    let document = render_page_document(data).0;
    assert_eq!(document, written(buffer, &anchor, ""), "{case}: the buffer");
    let file = render_page_file(data).text;
    assert_eq!(file, written(buffer, "", ""), "{case}: the file");
    let copy = render_clipboard_source(data, &[BLOCK.into()], true);
    assert_eq!(copy, format!("a\n  owner:: {buffer}\n"), "{case}: a copy");
    let export_md = render_page_markdown(PAGE, data);
    assert_eq!(
        export_md,
        written(export, "", "# Title\n\n"),
        "{case}: the export"
    );
}

/// A ref-typed value is written as a link, `"[[Title]]"` in front
/// matter and `[[Title]]` on a `key::` line, where the name reads back as its
/// target, and as the raw id where it would not: a title the lower id of two
/// pages holds, a page of another space, a deleted target, a title holding a
/// `]`, a title shaped like a block id. The export writes every other page's
/// title, as it writes page links.
#[test]
fn a_ref_value_is_written_as_a_link_where_it_reads_back() {
    let data = ref_value_page(PROJECT, Some("Project"), &[("Project", &[PROJECT])]);
    assert_ref_value_written(&data, "reads back", "[[Project]]", "[[Project]]");
    let twins: &[(&str, &[&str])] = &[("Project", &[PROJECT, OTHER_PROJECT])];
    let data = ref_value_page(OTHER_PROJECT, Some("Project"), twins);
    assert_ref_value_written(&data, "a shared title", OTHER_PROJECT, "[[Project]]");
    let here: &[(&str, &[&str])] = &[("Elsewhere", &[IN_SPACE_ELSEWHERE])];
    let data = ref_value_page(ELSEWHERE, Some("Elsewhere"), here);
    assert_ref_value_written(&data, "another space", ELSEWHERE, "[[Elsewhere]]");
    let data = ref_value_page(PROJECT, None, &[]);
    assert_ref_value_written(&data, "deleted", PROJECT, PROJECT);
    let data = ref_value_page(C_SHARP, Some("C]"), &[("C]", &[C_SHARP])]);
    assert_ref_value_written(&data, "a bracket", C_SHARP, "[[C]]]");
    // A title shaped like a block id reads back as that id, not as the page.
    let data = ref_value_page(PROJECT, Some(ELSEWHERE), &[(ELSEWHERE, &[PROJECT])]);
    assert_ref_value_written(&data, "a block id title", PROJECT, PROJECT);
}

// ── shared stored-content vectors ───────────────────────────────────

/// `conformance/block-content.vectors.json`: stored block content and the
/// meaning Rust and the block editor must agree on. This side reads each
/// content through the buffer as one block with that content and no
/// properties, and authors each row's `rustReads` and `fts` and the
/// `corpusBlocks` rows ([`the_block_content_vectors_carry_what_rust_reads`]);
/// `block-content-conformance.test.ts` runs the editor's save flush over the
/// same rows, parses each content into the same code blocks and rules, writes
/// every row back as it was stored, and indexes each `blocks` content through
/// the mock's search strip as Rust does.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct BlockContentVectors {
    blocks: Vec<StoredBlockVector>,
    task_markers: Vec<TaskMarkerVector>,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredBlockVector {
    name: String,
    content: String,
}

/// A checkbox as typed after the list marker, the `todo_state` it stands for,
/// and whether it is the one both sides write for that state.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct TaskMarkerVector {
    marker: char,
    todo_state: Option<String>,
    canonical: bool,
}

const BLOCK_CONTENT_VECTORS: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../conformance/block-content.vectors.json"
);

fn block_content_vectors() -> BlockContentVectors {
    serde_json::from_str(include_str!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../conformance/block-content.vectors.json"
    )))
    .expect("block-content conformance vectors must be valid JSON")
}

/// The code blocks and thematic breaks Rust's grammar reads in `content`, in
/// order, as a paste reads text.
fn rust_reads(content: &str) -> Vec<&'static str> {
    import::parse_pasted_text(content)
        .iter()
        .filter_map(|block| {
            if block.is_code {
                Some("code")
            } else if block.properties.is_empty() && import::is_thematic_break(&block.content) {
                Some("rule")
            } else {
                None
            }
        })
        .collect()
}

/// The id an import into an empty space gives the page or tag `key` names,
/// fixed so the vectors stay the same from run to run.
fn fixed_ulid(key: &str) -> String {
    let hash = blake3::hash(key.as_bytes());
    let mut bytes = [0u8; 16];
    bytes.copy_from_slice(&hash.as_bytes()[..16]);
    ulid::Ulid::from_bytes(bytes).to_string()
}

/// `block` as stored: its foreign highlight and math in Agaric's form, then
/// its names as ids by the importer's own name collection and rewrite, each
/// page and tag resolved as an empty space resolves it, by creating it, here
/// under a [`fixed_ulid`].
fn stored_form(block: &import::ParsedBlock) -> String {
    let mut block = block.clone();
    normalize_foreign_forms(std::slice::from_mut(&mut block), import::embed_names_note);
    let block = &block;
    let blocks = std::slice::from_ref(block);
    let mut links = PageLinks::default();
    let mut titles = HashMap::new();
    for body in collect_inbound_page_link_bodies(blocks) {
        let (name, label) = read_link_body(&body, &LinkMatches::default());
        // An anchor names no heading in a page just created, so the link
        // links the page.
        let page = split_wikilink_anchor(name).0;
        if page.is_empty() {
            continue;
        }
        let id = fixed_ulid(&format!("page {page}"));
        titles.insert(id.clone(), page.to_string());
        links.ids.insert(name.to_string(), id);
        let reading = (name.to_string(), label.map(str::to_string));
        links.readings.insert(body.clone(), reading);
    }
    let tags = collect_inbound_tag_names(blocks)
        .into_iter()
        .map(|name| {
            let norm = agaric_core::tag_norm::normalize_tag_name(&name);
            (name, fixed_ulid(&format!("tag {norm}")))
        })
        .collect();
    rewrite_block_content_for_import(block, &links, &titles, &tags)
}

/// Each distinct block the Document reader reads in the import corpus, as
/// `(name, stored content)`, in file and block order.
fn corpus_blocks() -> Vec<(String, String)> {
    let dir = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/agaric-engine/tests/markdown-corpus"
    );
    let mut paths: Vec<_> = std::fs::read_dir(dir)
        .expect("the corpus directory")
        .map(|entry| entry.expect("a corpus entry").path())
        .collect();
    paths.sort();
    let mut seen = HashSet::new();
    let mut rows = Vec::new();
    for path in paths {
        let stem = path
            .file_stem()
            .and_then(std::ffi::OsStr::to_str)
            .expect("a UTF-8 file name")
            .to_string();
        let text = std::fs::read_to_string(&path).expect("a UTF-8 document");
        for (n, block) in import::parse_document_outline(&text)
            .blocks
            .iter()
            .enumerate()
        {
            let content = stored_form(block);
            if seen.insert(content.clone()) {
                rows.push((format!("{stem} block {}", n + 1), content));
            }
        }
    }
    rows
}

/// The text the search index holds for `content`, with each
/// `blockRefTargets` id resolving to its target's first line.
fn fts_text(content: &str, block_ref_targets: &serde_json::Value) -> String {
    let block_titles = block_ref_targets
        .as_object()
        .expect("`blockRefTargets` maps an id to its content")
        .iter()
        .map(|(id, target)| {
            let first_line = target.as_str().unwrap_or_default().lines().next();
            (id.clone(), first_line.unwrap_or_default().to_owned())
        })
        .collect();
    agaric_store::fts::strip::strip_for_fts_with_maps(
        "vector",
        content,
        &std::collections::HashMap::new(),
        &std::collections::HashMap::new(),
        &block_titles,
    )
}

/// Each stored block row carries `rustReads` and `fts`, and `corpusBlocks`
/// holds each corpus block's stored form; Rust authors all three
/// (`CONFORMANCE_UPDATE=1` writes them). The editor's parse asserts
/// `rustReads`, the mock's search strip `fts`, and the editor's round trip
/// `corpusBlocks`. A corpus row keeps the fields a reviewer wrote on it
/// (`editorCanonical`, `knownLoss`) while its name stays.
#[test]
fn the_block_content_vectors_carry_what_rust_reads() {
    let written: serde_json::Value = serde_json::from_str(
        &std::fs::read_to_string(BLOCK_CONTENT_VECTORS).expect("read the block-content vectors"),
    )
    .expect("the block-content vectors are JSON");
    let mut authored = written.clone();
    let block_ref_targets = written["blockRefTargets"].clone();
    for row in authored["blocks"]
        .as_array_mut()
        .expect("the vectors hold `blocks`")
    {
        let content = row["content"]
            .as_str()
            .expect("a row has `content`")
            .to_owned();
        row["rustReads"] = serde_json::json!(rust_reads(&content));
        row["fts"] = serde_json::json!(fts_text(&content, &block_ref_targets));
    }
    let reviewed: HashMap<&str, &serde_json::Value> = written["corpusBlocks"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|row| Some((row["name"].as_str()?, row)))
        .collect();
    authored["corpusBlocks"] = corpus_blocks()
        .into_iter()
        .map(|(name, content)| {
            let mut row = reviewed
                .get(name.as_str())
                .map_or_else(|| serde_json::json!({}), |&row| row.clone());
            row["name"] = serde_json::json!(name);
            row["content"] = serde_json::json!(content);
            row
        })
        .collect();
    if std::env::var("CONFORMANCE_UPDATE").as_deref() == Ok("1") {
        let mut out = serde_json::to_string_pretty(&authored).expect("vectors serialise");
        out.push('\n');
        std::fs::write(BLOCK_CONTENT_VECTORS, out).expect("write the block-content vectors");
        return;
    }
    assert_eq!(
        written, authored,
        "`rustReads`, `fts` or `corpusBlocks` drifted from Rust: re-author with CONFORMANCE_UPDATE=1"
    );
}

#[test]
fn a_stored_block_vector_reads_back_as_one_block() {
    for vector in block_content_vectors().blocks {
        let md = render_page_document(&page_data(vec![row(BLOCK, PAGE, 1, &vector.content)])).0;
        let parsed = import::parse_document_outline(&md).blocks;
        assert_eq!(parsed.len(), 1, "{:?}, md:\n{md}", vector.name);
        assert_eq!(
            parsed[0].content, vector.content,
            "{:?}, md:\n{md}",
            vector.name
        );
        assert_eq!(
            parsed[0].block_anchor.as_deref(),
            Some(BLOCK),
            "{:?}",
            vector.name
        );
        assert!(
            parsed[0].properties.is_empty(),
            "{:?} read back {:?}, md:\n{md}",
            vector.name,
            parsed[0].properties
        );
    }
}

/// A checkbox typed after the bullet is the row's `todo_state`, or stays text
/// when the row has none, in the buffer and in an import alike, and
/// `task_marker_for` writes the canonical ones.
#[test]
fn the_checkbox_alphabet_vector_is_read_by_the_buffer_and_import() {
    for vector in block_content_vectors().task_markers {
        let marker = vector.marker;
        let md = format!("- [{marker}] task");
        for (parser, parsed) in [
            ("buffer", import::parse_document_outline(&md).blocks),
            ("import", import::parse_logseq_markdown(&md).blocks),
        ] {
            assert_eq!(parsed.len(), 1, "{parser}: {md:?}");
            let state = parsed[0]
                .properties
                .iter()
                .find(|(key, _)| key == "todo_state")
                .map(|(_, value)| value.as_str());
            assert_eq!(state, vector.todo_state.as_deref(), "{parser}: {md:?}");
            let content = match vector.todo_state {
                Some(_) => "task".to_string(),
                None => format!("[{marker}] task"),
            };
            assert_eq!(parsed[0].content, content, "{parser}: {md:?}");
        }
        if vector.canonical {
            let state = vector
                .todo_state
                .as_deref()
                .expect("a canonical marker has a state");
            assert_eq!(import::task_marker_for(state), Some(marker), "{state}");
        }
    }
}

proptest! {
    /// A block property's value reads back from the export, a ref's as a link
    /// to its title, as an import reads it, and from the buffer an agent reads, a
    /// ref's as its id, as a paste reads it: one with a line break or
    /// surrounding spaces is quoted, or its later lines would become blocks of
    /// their own.
    #[test]
    fn a_property_value_survives_the_export_and_the_agent_read(
        properties in prop::collection::btree_map(arb_property_key(), arb_property_value(), 1..=3)
    ) {
        let spec = BlockSpec {
            level: 0,
            content: "block".into(),
            todo_state: None,
            priority: None,
            scheduled_date: None,
            due_date: None,
            list_style: None,
            properties,
        };
        let (data, _) = build_page(std::slice::from_ref(&spec));
        let expected = |named: bool| -> BTreeMap<String, String> {
            spec.properties
                .iter()
                .map(|(key, (value, is_ref))| {
                    let value = if *is_ref && named {
                        format!("[[{}]]", data.ref_titles[value])
                    } else {
                        value.clone()
                    };
                    (key.clone(), value)
                })
                .collect()
        };
        let export = render_page_markdown(PAGE, &data);
        let (agent, _) = render_page_document(&data);
        for (md, parsed, named) in [
            (
                &export,
                import::parse_file(
                    &import::strip_title_heading(&export, "Title"),
                    ImportDialect::LogseqOrg,
                    false,
                    &names(),
                )
                .blocks,
                true,
            ),
            (&agent, import::read_pasted_text(&agent, &names()).blocks, false),
        ] {
            let blocks: Vec<&str> = parsed.iter().map(|block| block.content.as_str()).collect();
            prop_assert_eq!(blocks, ["block"], "md:\n{}", md);
            let read_back: BTreeMap<String, String> = parsed[0].properties.iter().cloned().collect();
            prop_assert_eq!(&read_back, &expected(named), "md:\n{}", md);
        }
    }
}
