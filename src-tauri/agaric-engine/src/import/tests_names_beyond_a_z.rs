use super::*;

fn names() -> PropertyNames {
    ["Größe", "Prüf-Datum", "重要度"].into_iter().collect()
}

fn owned(pairs: &[(&str, &str)]) -> Vec<(String, String)> {
    let owned = |(key, value): &(&str, &str)| ((*key).to_owned(), (*value).to_owned());
    pairs.iter().map(owned).collect()
}

/// Every reader takes a line under a name the space has as the property, and
/// one under any other as the text it was.
#[test]
fn a_line_under_a_name_the_space_has_is_the_property() {
    let text = "- table\n  Größe:: groß\n  Länge:: 5\n  重要度:: 高\n";
    let names = names();
    let read = [
        parse_document_outline_of(text, &names),
        parse_document_text(text, &[1].into(), &names),
        read_pasted_text(text, &names),
        parse_file(text, ImportDialect::Markdown, false, &names),
        parse_file(text, ImportDialect::LogseqOrg, false, &names),
    ];
    for output in read {
        assert_eq!(output.blocks.len(), 1);
        assert_eq!(output.blocks[0].content, "table\nLänge:: 5");
        let properties = &output.blocks[0].properties;
        let own = properties.iter().filter(|(k, _)| k != "listStyle").cloned();
        assert_eq!(
            own.collect::<Vec<_>>(),
            owned(&[("Größe", "groß"), ("重要度", "高")])
        );
    }
}

/// So do a page's front matter and the lines above its first block.
#[test]
fn the_front_matter_reads_a_name_the_space_has() {
    let text = "---\nGröße: groß\nPrüf Datum: morgen\n---\n\n重要度:: 高\n\n- table\n";
    let expected = owned(&[
        ("Größe", "groß"),
        ("Prüf-Datum", "morgen"),
        ("重要度", "高"),
    ]);
    let names = names();
    let buffer = parse_document_outline_of(text, &names);
    assert_eq!(
        (&buffer.frontmatter, &buffer.frontmatter_refusal),
        (&expected, &None)
    );
    let file = parse_file(text, ImportDialect::Markdown, false, &names);
    assert_eq!(file.frontmatter, expected);

    let file = parse_file(
        "---\nLänge: 5\na: b\n---\n",
        ImportDialect::Markdown,
        false,
        &names,
    );
    assert_eq!(file.frontmatter, owned(&[("a", "b")]));
    assert_eq!(file.frontmatter_text, ["Länge: 5"]);
}

/// `ö` may be one character or an `o` and a mark: one name, in the space's
/// spelling of it.
#[test]
fn both_unicode_forms_of_a_name_are_the_one_the_space_has() {
    let decomposed = "Gro\u{308}ße";
    for (held, typed) in [("Größe", decomposed), (decomposed, "Größe")] {
        let names = [held].into_iter().collect();
        let read = parse_document_outline_of(&format!("table\n{typed}:: groß\n"), &names);
        assert_eq!(read.blocks[0].properties, owned(&[(held, "groß")]));
    }
    // A space with both, as they arrived, keeps them apart.
    let both = ["Größe", decomposed].into_iter().collect();
    let text = format!("table\nGröße:: a\n{decomposed}:: b\n");
    let read = parse_document_outline_of(&text, &both);
    assert_eq!(
        read.blocks[0].properties,
        owned(&[("Größe", "a"), (decomposed, "b")])
    );
}

/// Text that would read as the property is written escaped where the space has
/// the name, and as typed where it does not; both read back in either space.
#[test]
fn text_shaped_like_the_property_reads_back_as_text() {
    let names = names();
    for (line, escaped) in [
        ("Größe:: 5", true),
        ("Länge:: 5", false),
        ("\\Länge:: 5", true),
    ] {
        assert_eq!(
            needs_document_line_escape(line, Some(&names)),
            escaped,
            "{line}"
        );
        assert_eq!(
            needs_bare_line_escape(line, true, Some(&names)),
            escaped,
            "{line}"
        );
        let written = if escaped {
            format!("\\{line}")
        } else {
            line.to_owned()
        };
        let spaces = if escaped {
            [&names, PropertyNames::NONE]
        } else {
            [&names, &names]
        };
        for space in spaces {
            let first = parse_document_outline_of(&format!("{written}\n"), space);
            assert_eq!(first.blocks[0].content, line);
            let later = parse_document_outline_of(&format!("a\n{written}\n"), space);
            assert_eq!(later.blocks[0].content, format!("a\n{line}"));
        }
    }
}
