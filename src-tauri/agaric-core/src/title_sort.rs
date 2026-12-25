//! The key the Pages view's Alphabetical sort orders by.
//!
//! SQLite's `COLLATE NOCASE` folds ASCII only, so `Émile` sorted after
//! `Zebra`. The key is computed here and stored in
//! `pages_cache.title_sort_key`, whose `BINARY` (UTF-8 byte) order is the sort
//! order. The tauri-mock mirrors it in `titleSortKey`
//! (`src/lib/tauri-mock/handlers/shared.ts`); change both together.

use std::cmp::Ordering;

use unicode_normalization::UnicodeNormalization;
use unicode_normalization::char::is_combining_mark;

/// The title NFKD-decomposed, combining marks stripped, then lowercased:
/// `Émile` → `emile`, `ﬁle` → `file`.
pub fn title_sort_key(title: &str) -> String {
    title
        .nfkd()
        .filter(|c| !is_combining_mark(*c))
        .collect::<String>()
        .to_lowercase()
}

/// The order of [`title_sort_key`]'s keys, without building them: SQLite's
/// `TEXT_ORDER` collation calls it once per comparison of a sort.
pub fn cmp_sort_key(a: &str, b: &str) -> Ordering {
    if a.is_ascii() && b.is_ascii() {
        let lower = |c: u8| c.to_ascii_lowercase();
        return a.bytes().map(lower).cmp(b.bytes().map(lower));
    }
    folded(a).cmp(folded(b))
}

fn folded(s: &str) -> impl Iterator<Item = char> + '_ {
    s.nfkd()
        .filter(|c| !is_combining_mark(*c))
        .flat_map(char::to_lowercase)
}

#[cfg(test)]
mod tests {
    use super::{cmp_sort_key, title_sort_key};

    /// The comparison is the keys' own, pair by pair. A word-final sigma is
    /// the one letter `str::to_lowercase` folds by its place, so none is here.
    #[test]
    fn cmp_sort_key_orders_as_the_keys_do() {
        let texts = [
            "",
            "a",
            "A",
            "ab",
            "Zebra",
            "zeta",
            "Émile",
            "emile",
            "e\u{0301}cole",
            "\u{FB01}le",
            "file",
            "Straße",
            "ÁNGEL",
            "ángel",
            "10",
            "9",
            "日本",
        ];
        for a in texts {
            for b in texts {
                assert_eq!(
                    cmp_sort_key(a, b),
                    title_sort_key(a).cmp(&title_sort_key(b)),
                    "{a:?} against {b:?}"
                );
            }
        }
    }

    /// The tauri-mock's `titleSortKey` shares only the first four titles here,
    /// through `sort-cursor.vectors.json`; every other case is pinned on this
    /// side only.
    #[test]
    fn pinned_known_values() {
        for (title, key) in [
            ("Émile", "emile"),
            ("ángel", "angel"),
            ("Zebra", "zebra"),
            ("zeta", "zeta"),
            ("e\u{0301}cole", "ecole"),
            ("\u{FB01}le", "file"),
            ("\u{FF21}BC", "abc"),
            ("\u{0130}stanbul", "istanbul"),
            ("ΣΊΣΥΦΟΣ", "σισυφος"),
            ("Straße", "straße"),
            ("", ""),
        ] {
            assert_eq!(title_sort_key(title), key, "key of {title:?}");
        }
    }

    /// The reason the key exists: byte order over the keys puts accented
    /// titles with their base letter, where byte order over the titles
    /// (`NOCASE` included) puts them after `z`.
    #[test]
    fn accented_titles_sort_with_their_base_letter() {
        let mut titles = ["Zebra", "zeta", "Émile", "ángel", "apple"];
        titles.sort_by_key(|t| title_sort_key(t));
        assert_eq!(titles, ["ángel", "apple", "Émile", "Zebra", "zeta"]);
    }
}
