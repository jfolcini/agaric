use super::{property_list_items, write_property_list};

fn strings(items: &[&str]) -> Vec<String> {
    items.iter().map(ToString::to_string).collect()
}

#[test]
fn splits_at_commas_and_trims_each_item() {
    assert_eq!(property_list_items("Ann,  Bob , Cy"), ["Ann", "Bob", "Cy"]);
}

#[test]
fn keeps_a_comma_inside_brackets_and_inside_a_quoted_item() {
    assert_eq!(
        property_list_items(r#"[[Smith, John]], "Doe, Jane", x"#),
        ["[[Smith, John]]", "Doe, Jane", "x"]
    );
}

#[test]
fn drops_blank_items_a_quoted_blank_one_included() {
    assert_eq!(property_list_items(r#" , a,, "  " ,"#), ["a"]);
}

#[test]
fn keeps_a_malformed_quote_as_written() {
    assert_eq!(property_list_items(r#""open, b"#), [r#""open, b"#]);
}

#[test]
fn quotes_only_an_item_the_split_would_change() {
    assert_eq!(
        write_property_list(&strings(&["Ann", "Doe, Jane", "say \"hi\"", " pad"])),
        r#"Ann, "Doe, Jane", "say \"hi\"", " pad""#
    );
    assert_eq!(
        write_property_list(&strings(&["[[Page]]", "a]b", "a [b"])),
        r#"[[Page]], a]b, "a [b""#
    );
    assert_eq!(
        write_property_list(&strings(&["two\nlines", "cr\r"])),
        r#""two\nlines", "cr\r""#
    );
}

#[test]
fn reads_back_as_the_items_it_was_given() {
    let items = strings(&[
        "Doe, Jane",
        "[[A, B]]",
        "say \"hi\"",
        " pad ",
        "plain",
        "a [b",
        "[[Page]]",
        "two\nlines",
        "last",
    ]);
    assert_eq!(property_list_items(&write_property_list(&items)), items);
}
