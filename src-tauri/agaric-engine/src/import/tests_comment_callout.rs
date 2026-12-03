use super::{callout_as_comment, comment_as_callout, inline_comment_count};

#[test]
fn a_whole_block_comment_is_a_comment_callout() {
    assert_eq!(
        comment_as_callout("%%one line%%").as_deref(),
        Some("> [!comment]\n> one line")
    );
    assert_eq!(
        comment_as_callout("%%\nfirst\n\nsecond\n%%").as_deref(),
        Some("> [!comment]\n> first\n>\n> second")
    );
}

#[test]
fn anything_else_is_not_a_comment() {
    for content in [
        "text %%aside%% more",
        "%%a%% and %%b%%",
        "%%never closed",
        "%%%%",
        "%%\n%%",
        "%",
        "plain",
    ] {
        assert_eq!(comment_as_callout(content), None, "{content:?}");
    }
}

#[test]
fn a_comment_callout_writes_back_as_the_comment() {
    for content in ["%%one line%%", "%%first\n\nsecond%%"] {
        let callout = comment_as_callout(content).unwrap();
        assert_eq!(callout_as_comment(&callout).as_deref(), Some(content));
    }
    assert_eq!(callout_as_comment("> [!note]\n> x"), None);
    assert_eq!(callout_as_comment("> [!comment]\nbare"), None);
}

#[test]
fn inline_comments_are_counted_outside_code_spans() {
    assert_eq!(inline_comment_count("a %%b%% c %%d%%"), 2);
    assert_eq!(inline_comment_count("a `%%b%%` c"), 0);
    assert_eq!(inline_comment_count("100%% sure"), 0);
}
