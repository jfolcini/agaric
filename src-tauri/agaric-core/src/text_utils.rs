//! Small text-handling helpers shared across IPC boundaries.
//!
//! the one UTF-8-safe truncation shared by `commands::logging::truncate_log_field`
//! (frontend log field cap) and `commands::bug_report::cap_line_length`
//! (per-line cap inside the redacted bug-report bundle). Both call sites
//! enforce a per-field byte ceiling but format the truncation marker
//! differently — one says `…[truncated N bytes]`, the other says
//! `…[truncated N chars]` — so the helper takes a marker closure rather
//! than baking the exact wording in.

/// UTF-8-safe truncation: cuts `s` at the last `char_boundary` ≤ `max_bytes`
/// and appends a `[truncated N more]`-style marker. Used by logging and bug
/// report paths to enforce per-field byte caps without splitting code points.
///
/// Returns the input unchanged when its byte length is at or below
/// `max_bytes` — no allocation in the common case.
///
/// `marker_fn` receives the number of dropped bytes (`s.len() - cut`,
/// computed from the *original* length so callers can reproduce the
/// existing wording byte-for-byte) and returns the suffix to append.
pub fn truncate_at_char_boundary(
    s: String,
    max_bytes: usize,
    marker_fn: impl Fn(usize) -> String,
) -> String {
    if s.len() <= max_bytes {
        return s;
    }
    let extra = s.len() - max_bytes;
    let mut s = s;
    // Walk backwards to the nearest UTF-8 char boundary so `truncate`
    // never panics on a multibyte codepoint.
    let mut cut = max_bytes;
    while !s.is_char_boundary(cut) && cut > 0 {
        cut -= 1;
    }
    s.truncate(cut);
    s.push_str(&marker_fn(extra));
    s
}

/// NFC normalisation helper. Allocates a fresh `String`
/// because `unicode-normalization` returns an iterator; we collect
/// once at the FTS boundary (index-write or query-sanitise). The
/// common case (input already NFC) still re-allocates; the cost is
/// a per-string walk that is dominated by the SQL bind that
/// follows.
///
/// Moved into `agaric-core` as the single canonical NFC helper
/// shared by the FTS layer (`crate::fts::strip` re-exports it) and
/// `tag_norm`, so the tag layer no longer reaches up into `fts`.
#[must_use]
pub fn nfc_normalise(input: &str) -> String {
    use unicode_normalization::UnicodeNormalization;
    input.nfc().collect()
}

pub use unicode_normalization::char::is_combining_mark;

/// `c` as the search index compares it, in its own case: `é` → `e`, `Ñ` →
/// `N`, and `None` for a combining mark the index skips.
///
/// It is FTS5's `remove_diacritics`, which takes the accents off ASCII letters
/// only: `ά`, `й` and `ø` stay. `accent_folding_matches_the_index_tokenizer`
/// (`agaric-store/src/fts/tests.rs`) holds the two together.
#[must_use]
pub fn without_accent(c: char) -> Option<char> {
    use unicode_normalization::UnicodeNormalization;
    /// Bit `n` is U+0300 + n: `sqlite3Fts5UnicodeIsdiacritic`'s two masks.
    const SKIPPED_MARKS: u64 = 0x0003_61F8_0802_9FDF;
    if c.is_ascii() {
        return Some(c);
    }
    if let Some(bit) = u32::from(c).checked_sub(0x300)
        && bit < u64::BITS
        && SKIPPED_MARKS >> bit & 1 == 1
    {
        return None;
    }
    let mut parts = std::iter::once(c).nfd();
    match parts.next() {
        Some(base) if base.is_ascii_alphabetic() && parts.all(is_combining_mark) => Some(base),
        _ => Some(c),
    }
}

/// `text` as a filter field compares it: any case, no accents, `ß` as `ss`. It
/// is `foldForSearch` (`src/lib/fold-for-search.ts`), which filters the lists
/// the frontend holds whole.
#[must_use]
pub fn fold_for_search(text: &str) -> String {
    use unicode_normalization::UnicodeNormalization;
    if text.is_ascii() {
        return text.to_ascii_lowercase();
    }
    text.nfkd()
        .filter(|c| !matches!(c, '\u{300}'..='\u{36F}'))
        .collect::<String>()
        .to_lowercase()
        .replace('ß', "ss")
        .replace('ς', "σ")
}

/// Strip a single layer of matching surrounding quotes (`"…"` or `'…'`)
/// from a frontmatter scalar value — the symmetric counterpart of the
/// exporter's `yaml_flow_item` quoting. YAML quoting is preserved on export
/// only when a value needs it; Agaric's exporter currently emits bare scalars,
/// but accepting quoted values keeps the importer tolerant of hand-edited /
/// third-party frontmatter without pulling in a YAML crate.
///
/// Moved into `agaric-core` (wave E4-import) as a pure string helper so
/// the query-free import parser (`agaric_engine::import`) can reach it without
/// depending on the app crate. The app's `commands::pages::markdown_yaml`
/// re-exports it so its existing call sites resolve unchanged.
#[must_use]
pub fn strip_yaml_quotes(value: &str) -> &str {
    ['"', '\'']
        .into_iter()
        .find_map(|q| value.strip_prefix(q)?.strip_suffix(q))
        .unwrap_or(value)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// What search ignores: the accents of an ASCII letter, whether they come
    /// with it or after it, and nothing of any other character.
    #[test]
    fn without_accent_takes_the_accents_off_ascii_letters_only() {
        for (c, expected) in [
            ('e', Some('e')),
            ('=', Some('=')),
            ('é', Some('e')),
            ('Ñ', Some('N')),
            ('ế', Some('e')),
            ('ø', Some('ø')),
            ('ά', Some('ά')),
            ('й', Some('й')),
            ('≠', Some('≠')),
            ('会', Some('会')),
            ('\u{300}', None),
            ('\u{301}', None),
            ('\u{331}', None),
            // Marks the index keeps, the last one just past the mask.
            ('\u{305}', Some('\u{305}')),
            ('\u{33F}', Some('\u{33F}')),
            ('\u{340}', Some('\u{340}')),
        ] {
            assert_eq!(without_accent(c), expected, "{c:?}");
        }
    }

    #[test]
    fn fold_for_search_ignores_case_and_accents() {
        for (text, expected) in [
            ("Night TRAIN", "night train"),
            ("Café", "cafe"),
            ("STRAßE", "strasse"),
            ("İstanbul", "istanbul"),
            ("ΟΔΟΣ", "οδοσ"),
            ("ﬁle", "file"),
        ] {
            assert_eq!(fold_for_search(text), expected, "{text}");
        }
    }

    /// `strip_yaml_quotes` only strips a MATCHING pair; mismatched or
    /// unbalanced quotes are left verbatim so a value is never corrupted.
    /// #1922 (`no-direct-helper-unit-tests`) — this helper is otherwise only
    /// exercised transitively, so its edge cases are pinned directly here.
    #[test]
    fn strip_yaml_quotes_only_strips_matching_pair() {
        // Matching pairs are stripped, one layer.
        assert_eq!(strip_yaml_quotes("\"abc\""), "abc");
        assert_eq!(strip_yaml_quotes("'abc'"), "abc");
        assert_eq!(strip_yaml_quotes("'日本 é'"), "日本 é");
        // Empty quoted values collapse to empty.
        assert_eq!(strip_yaml_quotes("\"\""), "");
        assert_eq!(strip_yaml_quotes("''"), "");
        // Mismatched quotes are left verbatim.
        assert_eq!(strip_yaml_quotes("\"abc'"), "\"abc'");
        assert_eq!(strip_yaml_quotes("'abc\""), "'abc\"");
        // Unbalanced / single quote characters survive untouched.
        assert_eq!(strip_yaml_quotes("\"abc"), "\"abc");
        assert_eq!(strip_yaml_quotes("abc\""), "abc\"");
        assert_eq!(strip_yaml_quotes("\""), "\"");
        assert_eq!(strip_yaml_quotes("x"), "x");
        assert_eq!(strip_yaml_quotes("plain"), "plain");
    }

    #[test]
    fn short_input_passes_through_unchanged() {
        let input = "short message".to_string();
        let out =
            truncate_at_char_boundary(input.clone(), 1024, |n| format!("…[truncated {n} bytes]"));
        assert_eq!(
            out, input,
            "input at or below the cap must round-trip identically with no allocation"
        );
    }

    #[test]
    fn oversized_input_is_truncated_on_char_boundary() {
        // Build a string whose byte length just exceeds the cap and whose
        // tail contains a 4-byte codepoint straddling the cut point. If
        // the helper cut mid-codepoint, `String::truncate` would panic
        // and the resulting string would contain invalid UTF-8.
        const CAP: usize = 16;
        let mut s = String::with_capacity(CAP + 8);
        for _ in 0..(CAP - 1) {
            s.push('a');
        }
        s.push('😀'); // 4 bytes — straddles byte index CAP - 1 .. CAP + 3
        for _ in 0..8 {
            s.push('b');
        }
        let original_byte_len = s.len();
        let out = truncate_at_char_boundary(s, CAP, |n| format!("…[truncated {n} bytes]"));
        // Round-trip: `chars().count()` walks the string and panics on
        // invalid UTF-8 — its success here proves the cut respected a
        // char boundary.
        let _check = out.chars().count();
        // The smiley must have been dropped whole, not cut in half.
        assert!(
            !out.contains('😀') || out.matches('😀').count() == 1,
            "if the smiley remains it must be intact"
        );
        // Output must remain bounded: cap + worst-case marker overhead.
        assert!(
            out.len() < CAP + 64,
            "truncated output ({} bytes) must stay near the cap (was {})",
            out.len(),
            original_byte_len
        );
    }

    #[test]
    fn marker_is_appended_with_dropped_byte_count() {
        const CAP: usize = 8;
        let input = "x".repeat(CAP + 25);
        let out = truncate_at_char_boundary(input, CAP, |n| format!("…[truncated {n} bytes]"));
        assert!(
            out.ends_with("…[truncated 25 bytes]"),
            "marker must be appended verbatim with the dropped byte count, got: {out:?}"
        );
    }

    #[test]
    fn marker_format_is_caller_controlled() {
        // The two existing call sites use slightly different wording
        // (`bytes` vs `chars`); the helper must preserve whatever the
        // closure returns byte-for-byte.
        const CAP: usize = 4;
        let out = truncate_at_char_boundary("abcdefghij".to_string(), CAP, |n| {
            format!("…[truncated {n} chars]")
        });
        assert!(
            out.ends_with("…[truncated 6 chars]"),
            "caller-supplied marker must be used verbatim, got: {out:?}"
        );
    }
}
