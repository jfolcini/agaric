use super::*;

fn embeds(content: &str) -> String {
    rewrite_obsidian_note_embeds(content, embed_names_note)
}

/// A block that is one note embed, of the note, a heading of it or a block
/// of it, becomes the embed block; a label has no place in one.
#[test]
fn a_block_that_is_one_note_embed_becomes_an_embed_block() {
    for (block, embed) in [
        ("![[Note]]", "{{embed [[Note]]}}"),
        ("![[Note#Heading]]", "{{embed [[Note#Heading]]}}"),
        ("![[Note#^step-2]]", "{{embed [[Note#^step-2]]}}"),
        ("![[#^here]]", "{{embed [[#^here]]}}"),
        ("![[Note|shown as]]", "{{embed [[Note]]}}"),
        ("  ![[ folder/Note ]] ", "{{embed [[folder/Note]]}}"),
    ] {
        assert_eq!(embeds(block), embed, "{block:?}");
    }
}

/// Among other text a note embed is the link it would be without the `!`,
/// its label kept, since an Agaric embed is a whole block.
#[test]
fn a_note_embed_among_other_text_becomes_a_link() {
    assert_eq!(
        embeds("see ![[Note]] and ![[Note#^step|the step]]"),
        "see [[Note]] and [[Note#^step|the step]]"
    );
    assert_eq!(embeds("![[Note]] ![[Other]]"), "[[Note]] [[Other]]");
    assert_eq!(embeds("## ![[Note#Heading]]"), "## [[Note#Heading]]");
}

/// A file embed is the attachment pass's, and stays as written, beside a
/// note embed too.
#[test]
fn a_file_embed_is_left_for_the_attachment_pass() {
    for block in [
        "![[img.png]]",
        "![[img.png|100]]",
        "![[assets/talk.mp3]]",
        "see ![[paper.pdf#page=3]] here",
    ] {
        assert_eq!(embeds(block), block, "{block:?}");
    }
    assert_eq!(embeds("![[img.png]] ![[Note]]"), "![[img.png]] [[Note]]");
}

/// A GFM table cell escapes an embed's pipe as `\|`, which reads as the
/// `|`: the name ends before it, so a sized file embed is the file's, with
/// its size, and a note embed is the note's.
#[test]
fn an_escaped_pipe_ends_an_embed_name() {
    let row = embeds(r"| ![[pic.png\|300]] | ![[Note\|x]] |");
    assert_eq!(row, r"| ![[pic.png\|300]] | [[Note\|x]] |");
    assert_eq!(embeds(r"![[Note\|x]]"), "{{embed [[Note]]}}");
    assert_eq!(
        detect_attachment_refs(&row, &[]),
        [AttachmentRef {
            alt: "|300".into(),
            original_ref: "pic.png".into(),
            full_match: r"![[pic.png\|300]]".into(),
        }]
    );
}

/// An embed in inline code, or escaped, is text.
#[test]
fn an_embed_in_code_or_escaped_is_text() {
    for block in [
        "`![[Note]]`",
        r"\![[Note]]",
        r"see \![[Note]] here",
        "a `![[Note]]` b",
    ] {
        assert_eq!(embeds(block), block, "{block:?}");
    }
    assert_eq!(embeds(r"\\![[Note]]"), r"\\[[Note]]");
}

/// A name names a note unless its last segment ends in a file extension:
/// letters and digits, one a letter, after its last `.`.
#[test]
fn an_embed_names_a_note_unless_it_ends_in_a_file_extension() {
    for name in [
        "Note",
        "2024.01.05",
        "v1.2 notes",
        "Dr. Smith",
        "sub.dir/Note",
        "Note.",
        "",
    ] {
        assert!(embed_names_note(name), "{name:?} names a note");
    }
    for name in [
        "img.png",
        "notes/paper.PDF",
        "talk.mp3",
        "a.7z",
        "Drawing.excalidraw",
    ] {
        assert!(!embed_names_note(name), "{name:?} names a file");
    }
}

/// The caller's reading of a name decides: a note of the folder whose name
/// looks like a file is still a note.
#[test]
fn the_callers_reading_of_a_name_decides() {
    let names_note = |name: &str| name == "Mr.Robot" || embed_names_note(name);
    assert_eq!(
        rewrite_obsidian_note_embeds("![[Mr.Robot]]", names_note),
        "{{embed [[Mr.Robot]]}}"
    );
    assert_eq!(
        rewrite_obsidian_note_embeds("![[Mrs.Robot]]", names_note),
        "![[Mrs.Robot]]"
    );
}

const OTHER: &str = "6560a1b2-0000-4000-8000-000000000001";
const OWN: &str = "6560a1b2-0000-4000-8000-000000000003";

fn contents(output: &ParseOutput) -> Vec<&str> {
    output.blocks.iter().map(|b| b.content.as_str()).collect()
}

/// A note of a folder import keeps its `((uuid))` refs to blocks of other
/// notes, for the end of the import to link; a lone file strips them.
#[test]
fn a_folder_note_keeps_its_refs_to_other_notes() {
    let md = format!(
        "- {{{{embed (({OTHER}))}}}}\n- see (({OTHER})) and (({OWN}))\n- mine\n  id:: {OWN}\n"
    );
    let kept = parse_vault_markdown(&md);
    assert_eq!(
        contents(&kept),
        [
            format!("{{{{embed (({OTHER}))}}}}"),
            format!("see (({OTHER})) and (({OWN}))"),
            "mine".to_string(),
        ]
    );
    assert_eq!(kept.warnings, Vec::<String>::new());
    assert_eq!(kept.blocks[2].block_anchor.as_deref(), Some(OWN));

    let lone = parse_logseq_markdown(&md);
    let see = format!("see and (({OWN}))");
    assert_eq!(contents(&lone)[1..], [see.as_str(), "mine"]);
    assert_eq!(
        lone.warnings,
        [
            "2 ((block-ref)) reference(s) were stripped from imported content and could not \
          be preserved"
        ]
    );
}

/// At the end of a folder import a `((uuid))` some note's `id::` names is
/// a ref to its block, and any other is stripped as an import strips it,
/// counted; one in inline code is text, and a line with none is as it was.
#[test]
fn the_end_of_a_folder_import_links_or_strips_each_logseq_ref() {
    let target = |uuid: &str| (uuid == OTHER).then(|| "01J00000000000000000BLOCK1".to_string());
    let content = format!("{{{{embed (({OTHER}))}}}}\nsee (({OWN})) and `(({OWN}))`\nplain  line ");
    assert_eq!(
        link_logseq_refs(&content, target),
        (
            format!(
                "{{{{embed ((01J00000000000000000BLOCK1))}}}}\nsee and `(({OWN}))`\nplain  line "
            ),
            1
        )
    );
    assert_eq!(
        link_logseq_refs("no refs", target),
        ("no refs".to_string(), 0)
    );
}
