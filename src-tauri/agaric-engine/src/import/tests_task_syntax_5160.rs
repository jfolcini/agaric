use super::{
    ParsedBlock, parse_document_outline, parse_logseq_markdown, parse_markdown_file,
    parse_pasted_text,
};

fn property<'a>(block: &'a ParsedBlock, key: &str) -> Option<&'a str> {
    block
        .properties
        .iter()
        .rev()
        .find(|(k, _)| k == key)
        .map(|(_, v)| v.as_str())
}

/// Every keyword maps to its state and leaves the text; the block's
/// content is what follows the keyword.
#[test]
fn a_task_keyword_opening_a_bullet_is_its_state() {
    for (keyword, state) in [
        ("TODO", "TODO"),
        ("LATER", "TODO"),
        ("WAIT", "TODO"),
        ("WAITING", "TODO"),
        ("DOING", "DOING"),
        ("NOW", "DOING"),
        ("IN-PROGRESS", "DOING"),
        ("DONE", "DONE"),
        ("CANCEL", "CANCELLED"),
        ("CANCELED", "CANCELLED"),
        ("CANCELLED", "CANCELLED"),
    ] {
        let md = format!("- {keyword} write the report\n* {keyword}\n");
        let blocks = parse_logseq_markdown(&md).blocks;
        assert_eq!(blocks.len(), 2, "{md:?}");
        assert_eq!(property(&blocks[0], "todo_state"), Some(state), "{md:?}");
        assert_eq!(blocks[0].content, "write the report", "{md:?}");
        assert_eq!(property(&blocks[1], "todo_state"), Some(state), "{md:?}");
        assert_eq!(blocks[1].content, "", "{md:?}");
    }
}

/// Logseq's `STARTED` is DOING, and an export escapes a block whose text
/// opens with it, so the escaped word reads back as text.
#[test]
fn a_logseq_started_task_is_doing() {
    let block = &parse_logseq_markdown("- STARTED write the report").blocks[0];
    assert_eq!(property(block, "todo_state"), Some("DOING"));
    assert_eq!(block.content, "write the report");
    assert!(super::needs_task_syntax_escape("STARTED x"));
    let block = &parse_logseq_markdown("- \\STARTED x").blocks[0];
    assert_eq!(property(block, "todo_state"), None);
    assert_eq!(block.content, "STARTED x");
}

/// Anything else stays text: a lowercase or glued keyword, one not at the
/// start of the first line, a checkbox's own text, and an unknown cookie.
#[test]
fn other_words_stay_text() {
    for md in [
        "- todo x",
        "- TODO: x",
        "- TODOx",
        "- fix TODO x",
        "- a\n  TODO x",
        "- [#D] x",
        "- [#a] x",
        "- [#A]x",
    ] {
        let block = &parse_logseq_markdown(md).blocks[0];
        assert!(
            block.properties.is_empty(),
            "{md:?} read {:?}",
            block.properties
        );
    }
    // After a checkbox the keyword is the task's text.
    let block = &parse_logseq_markdown("- [ ] TODO x").blocks[0];
    assert_eq!(property(block, "todo_state"), Some("TODO"));
    assert_eq!(block.content, "TODO x");
}

/// `[#A]`–`[#C]` are the priority letters, after a keyword or alone; the
/// import command maps each to the definition's option.
#[test]
fn an_org_priority_cookie_is_the_priority_letter() {
    for (md, letter, state, content) in [
        ("- TODO [#A] x", "A", Some("TODO"), "x"),
        ("- NOW [#B] x", "B", Some("DOING"), "x"),
        ("- [#C] x", "C", None, "x"),
        ("- [x] [#A] x", "A", Some("DONE"), "x"),
        ("- DONE [#B]", "B", Some("DONE"), ""),
    ] {
        let block = &parse_logseq_markdown(md).blocks[0];
        assert_eq!(property(block, "priority"), Some(letter), "{md:?}");
        assert_eq!(property(block, "todo_state"), state, "{md:?}");
        assert_eq!(block.content, content, "{md:?}");
    }
}

/// A planning line under the bullet, however indented, is consumed into the
/// dates; a repeater becomes `repeat`; the day name and a time are dropped.
#[test]
fn planning_lines_become_the_dates_and_the_repeater() {
    let md = "- TODO [#A] write\n  SCHEDULED: <2026-10-01 Thu>\n\
              - DONE book\n\tDEADLINE: <2026-10-05 Mon 10:00-11:30 .+1m>\n\
              - LATER both\n  SCHEDULED: <2026-10-01 Thu +1w> DEADLINE: <2026-10-03 Sat +1w>\n\
              * TODO org\nSCHEDULED: <2026-10-02 Fri ++1d>\n";
    let out = parse_logseq_markdown(md);
    assert!(out.warnings.is_empty(), "{:?}", out.warnings);
    let shapes: Vec<(&str, Vec<(String, String)>)> = out
        .blocks
        .iter()
        .map(|b| (b.content.as_str(), b.properties.clone()))
        .collect();
    let p = |pairs: &[(&str, &str)]| -> Vec<(String, String)> {
        pairs
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect()
    };
    assert_eq!(
        shapes,
        [
            (
                "write",
                p(&[
                    ("todo_state", "TODO"),
                    ("priority", "A"),
                    ("scheduled_date", "2026-10-01"),
                ])
            ),
            (
                "book",
                p(&[
                    ("todo_state", "DONE"),
                    ("due_date", "2026-10-05"),
                    ("repeat", ".+1m"),
                ])
            ),
            (
                "both",
                p(&[
                    ("todo_state", "TODO"),
                    ("scheduled_date", "2026-10-01"),
                    ("due_date", "2026-10-03"),
                    ("repeat", "+1w"),
                ])
            ),
            (
                "org",
                p(&[
                    ("todo_state", "TODO"),
                    ("scheduled_date", "2026-10-02"),
                    ("repeat", "++1d"),
                ])
            ),
        ]
    );
}

/// A planning line the grammar cannot read in full stays text, with one
/// warning for all of them: an unparseable date, a repeater the repeat
/// rule cannot express, two repeaters that differ, a `CLOSED:` entry, and
/// a bare keyword; a warning period on such a line adds no warning of its
/// own. A line that does not open with `SCHEDULED:` or `DEADLINE:` and a
/// `<` timestamp, and a planning-shaped paragraph of its own, are text
/// with no warning.
#[test]
fn an_unreadable_planning_line_stays_text_with_a_warning() {
    let lines = [
        "SCHEDULED: <2026-13-01 Thu>",
        "SCHEDULED: <2026-10-01 Thu -2d +1h>",
        "DEADLINE: <2026-10-01 Thu +1h>",
        "SCHEDULED: <2026-10-01 Thu +1w> DEADLINE: <2026-10-02 Fri +2w>",
        "SCHEDULED: <2026-10-01 Thu> CLOSED: [2026-10-01 Thu 10:00]",
        "SCHEDULED: <2026-10-01 Thu> DEADLINE:",
        "DEADLINE:<when>",
    ];
    let md: String = lines
        .iter()
        .map(|line| format!("- TODO x\n  {line}\n"))
        .collect();
    let out = parse_logseq_markdown(&md);
    assert_eq!(out.blocks.len(), lines.len());
    for (block, line) in out.blocks.iter().zip(lines) {
        assert_eq!(block.content, format!("x\n{line}"));
        assert_eq!(
            block.properties,
            [("todo_state".to_string(), "TODO".to_string())],
            "{line:?}"
        );
    }
    assert_eq!(
        out.warnings,
        [format!(
            "{} SCHEDULED/DEADLINE line(s) could not be read and were kept as text",
            lines.len()
        )]
    );

    let out = parse_logseq_markdown(
        "SCHEDULED: <2026-10-01 Thu>\n\n- a\n  CLOSED: [2026-10-01 Thu] SCHEDULED: <2026-10-01 Thu>\n\
         - Deploy plan\n  DEADLINE: when we're ready\n  SCHEDULED: 2026-10-01\n",
    );
    assert_eq!(out.blocks[0].content, "SCHEDULED: <2026-10-01 Thu>");
    assert_eq!(
        out.blocks[1].content,
        "a\nCLOSED: [2026-10-01 Thu] SCHEDULED: <2026-10-01 Thu>"
    );
    assert_eq!(
        out.blocks[2].content,
        "Deploy plan\nDEADLINE: when we're ready\nSCHEDULED: 2026-10-01"
    );
    assert!(out.blocks.iter().all(|b| b.properties.is_empty()));
    assert!(out.warnings.is_empty(), "{:?}", out.warnings);
}

/// Logseq writes `SCHEDULED:` and `DEADLINE:` on lines of their own: a
/// block repeats one way, so a second line whose repeater is not the
/// block's stays text with the warning alone, its warning period
/// uncounted, as the pair on one line does, and the same repeater twice is
/// read.
#[test]
fn a_second_planning_line_with_another_repeater_stays_text() {
    let out = parse_logseq_markdown(
        "- TODO a\n  SCHEDULED: <2026-10-01 Thu +1w>\n  DEADLINE: <2026-10-02 Fri +2w -1d>\n\
         - TODO b\n  SCHEDULED: <2026-10-01 Thu +1w>\n  DEADLINE: <2026-10-02 Fri +1w>\n",
    );
    let property = |block: &ParsedBlock, key: &str| -> Vec<String> {
        block
            .properties
            .iter()
            .filter(|(k, _)| k == key)
            .map(|(_, v)| v.clone())
            .collect()
    };
    let [a, b] = &out.blocks[..] else {
        panic!("{:?}", out.blocks);
    };
    assert_eq!(a.content, "a\nDEADLINE: <2026-10-02 Fri +2w -1d>");
    assert_eq!(property(a, "repeat"), ["+1w"]);
    assert_eq!(property(a, "due_date"), Vec::<String>::new());
    assert_eq!(b.content, "b");
    assert_eq!(property(b, "due_date"), ["2026-10-02"]);
    assert_eq!(property(b, "repeat"), ["+1w"]);
    assert_eq!(
        out.warnings,
        ["1 SCHEDULED/DEADLINE line(s) could not be read and were kept as text"]
    );
}

/// #6032 N6 — a token with no digit is a day name, in any language, and a
/// warning period or delay (`-3d`, `--3d`) is dropped with a warning: the
/// date stays. A `-` token in another unit is still unreadable.
#[test]
fn a_warning_period_or_a_foreign_day_name_keeps_the_date() {
    let dropped = "1 SCHEDULED/DEADLINE warning period(s) or delay(s) were dropped; \
                   their dates were kept";
    for (line, key, repeat, warned) in [
        ("DEADLINE: <2026-10-01 Thu -3d>", "due_date", None, true),
        (
            "SCHEDULED: <2026-10-01 Thu --3d>",
            "scheduled_date",
            None,
            true,
        ),
        (
            "DEADLINE: <2026-10-01 Thu +1w -1w>",
            "due_date",
            Some("+1w"),
            true,
        ),
        ("DEADLINE: <2026-10-01 jeu.>", "due_date", None, false),
        ("DEADLINE: <2026-10-01 周四>", "due_date", None, false),
        ("DEADLINE: <2026-10-01 jeu. -3d>", "due_date", None, true),
    ] {
        let out = parse_logseq_markdown(&format!("- TODO x\n  {line}\n"));
        let block = &out.blocks[0];
        assert_eq!(property(block, key), Some("2026-10-01"), "{line:?}");
        assert_eq!(block.content, "x", "{line:?}");
        assert_eq!(property(block, "repeat"), repeat, "{line:?}");
        let warnings: &[&str] = if warned { &[dropped] } else { &[] };
        assert_eq!(out.warnings, warnings, "{line:?}");
    }

    let out = parse_logseq_markdown("- TODO x\n  DEADLINE: <2026-10-01 Thu -3x>\n");
    assert_eq!(out.blocks[0].content, "x\nDEADLINE: <2026-10-01 Thu -3x>");
    assert_eq!(property(&out.blocks[0], "due_date"), None);
}

/// An old export stays the text it was through the outline reading (D7,
/// decision 3, #6277): Agaric's old Logseq-style export escaped a first
/// line the outline reading reads as a keyword or a cookie, after a
/// checkbox too, and a planning-shaped continuation line; that reading
/// removes exactly that escape and reads no task syntax. The escape is
/// injective.
#[test]
fn the_export_escape_keeps_task_syntax_as_text() {
    for (md, state, content) in [
        ("- \\TODO x", None, "TODO x"),
        ("- \\[#A] x", None, "[#A] x"),
        ("- \\TODO [#A] x", None, "TODO [#A] x"),
        ("- [ ] \\[#A] x", Some("TODO"), "[#A] x"),
        ("- [x] \\TODO x", Some("DONE"), "TODO x"),
        ("- \\\\TODO x", None, "\\TODO x"),
        ("- - \\NOW x", None, "NOW x"),
        ("- \\alpha", None, "\\alpha"),
        (
            "- a\n  \\SCHEDULED: <2026-10-01 Thu>",
            None,
            "a\nSCHEDULED: <2026-10-01 Thu>",
        ),
    ] {
        let block = &parse_logseq_markdown(md).blocks[0];
        let properties: Vec<(&str, &str)> = block
            .properties
            .iter()
            .filter(|(k, _)| k != "listStyle")
            .map(|(k, v)| (k.as_str(), v.as_str()))
            .collect();
        let expected: Vec<(&str, &str)> = state.into_iter().map(|s| ("todo_state", s)).collect();
        assert_eq!(properties, expected, "{md:?}");
        assert_eq!(block.content, content, "{md:?}");
    }
    for text in ["TODO x", "[#B]", "WAIT", "\\DONE x", "\\\\[#C] x"] {
        assert!(super::needs_task_syntax_escape(text), "{text:?}");
    }
    for text in ["todo x", "TODO: x", "[#D] x", "x TODO", "\\alpha", ""] {
        assert!(!super::needs_task_syntax_escape(text), "{text:?}");
    }
    for line in ["SCHEDULED: <2026-10-01 Thu>", "  \\DEADLINE: <2026-10-01>"] {
        assert!(super::needs_planning_line_escape(line), "{line:?}");
        assert!(!super::continuation_line_is_ambiguous(line), "{line:?}");
    }
    for line in [
        "CLOSED: [2026-10-01]",
        "DEADLINE: x",
        "\\SCHEDULED: 2026-10-01",
    ] {
        assert!(!super::needs_planning_line_escape(line), "{line:?}");
    }
}

/// `LogseqOrg` only (D7): a paste, the buffer and a Markdown file keep the
/// keyword, the cookie and the planning line as the text they are, a bare
/// `TODO` included (decision 1, #6277).
#[test]
fn paste_and_buffer_keep_the_logseq_syntax_as_text() {
    let md = "- TODO [#A] x\n  SCHEDULED: <2026-10-01 Thu>\n";
    // Each reads `- ` as a bulleted block (#6190).
    let bullet = vec![("listStyle".to_string(), "bullet".to_string())];
    for (parser, blocks, properties) in [
        ("buffer", parse_document_outline(md).blocks, bullet.clone()),
        ("paste", parse_pasted_text(md), bullet.clone()),
        ("markdown file", parse_markdown_file(md).blocks, bullet),
    ] {
        assert_eq!(blocks.len(), 1, "{parser}");
        assert_eq!(
            blocks[0].content, "TODO [#A] x\nSCHEDULED: <2026-10-01 Thu>",
            "{parser}"
        );
        assert_eq!(blocks[0].properties, properties, "{parser}");
    }
    // So is a typed `\SCHEDULED:` line, backslash and all.
    let md = "- a\n  \\SCHEDULED: <2026-10-01 Thu>\n";
    assert_eq!(
        parse_document_outline(md).blocks[0].content,
        "a\n\\SCHEDULED: <2026-10-01 Thu>"
    );
    assert_eq!(
        parse_pasted_text(md)[0].content,
        "a\n\\SCHEDULED: <2026-10-01 Thu>"
    );
    // The checkbox is read by all three, and `[#A]` stays text after it
    // outside an import.
    let md = "- [/] [#A] x";
    assert_eq!(parse_document_outline(md).blocks[0].content, "[#A] x");
    assert_eq!(parse_pasted_text(md)[0].content, "[#A] x");
    assert_eq!(parse_logseq_markdown(md).blocks[0].content, "x");
}
