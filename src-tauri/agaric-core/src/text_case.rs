//! Letters without their case, for the texts a filter compares.
//!
//! SQLite's `NOCASE` and `LIKE` fold `A` to `Z` only. [`cmp_ignoring_case`]
//! (the `IGNORE_CASE` collation) folds every letter, and [`spellings`] names
//! the letters it holds equal, for a `GLOB` pattern to spell out. The
//! tauri-mock mirrors [`fold`] in `foldCase` (`src/lib/sqlite-collation.ts`);
//! change both together.

use std::cmp::Ordering;
use std::collections::HashMap;
use std::sync::LazyLock;

/// `c` without its case. An ASCII letter equals ASCII letters only, as `LIKE`
/// has it, so the Kelvin sign is no `k`; a letter whose lower case is two
/// characters (`İ`) stays as it is; and the sigma that ends a word is a sigma.
fn fold(c: char) -> char {
    if c.is_ascii() {
        return c.to_ascii_lowercase();
    }
    let mut lower = c.to_lowercase();
    match (lower.next(), lower.next()) {
        (Some('ς'), None) => 'σ',
        (Some(one), None) if !one.is_ascii() => one,
        _ => c,
    }
}

/// Texts in the order of their letters without case.
pub fn cmp_ignoring_case(a: &str, b: &str) -> Ordering {
    a.chars().map(fold).cmp(b.chars().map(fold))
}

/// Every letter outside ASCII that has another case, under its [`fold`].
static CASES: LazyLock<HashMap<char, String>> = LazyLock::new(|| {
    let mut cases: HashMap<char, String> = HashMap::new();
    // No letter past the Supplementary Multilingual Plane has a case.
    for c in '\u{80}'..='\u{1FFFF}' {
        let folded = fold(c);
        if folded != c {
            cases
                .entry(folded)
                .or_insert_with(|| folded.to_string())
                .push(c);
        }
    }
    cases
});

/// `c` in each case, itself included: every character [`cmp_ignoring_case`]
/// holds equal to it.
pub fn spellings(c: char) -> String {
    if c.is_ascii_alphabetic() {
        return [c.to_ascii_lowercase(), c.to_ascii_uppercase()]
            .iter()
            .collect();
    }
    CASES
        .get(&fold(c))
        .cloned()
        .unwrap_or_else(|| c.to_string())
}

#[cfg(test)]
mod tests {
    use super::{cmp_ignoring_case, spellings};
    use std::cmp::Ordering::Equal;

    #[test]
    fn a_word_is_the_same_in_every_case_of_its_letters() {
        for (a, b) in [
            ("École", "école"),
            ("ZOË", "zoë"),
            ("Привет", "ПРИВЕТ"),
            ("ΟΔΟΣ", "οδος"),
            ("Straẞe", "straße"),
            ("Dune", "dUNE"),
            ("", ""),
        ] {
            assert_eq!(cmp_ignoring_case(a, b), Equal, "{a} is {b}");
        }
        for (a, b) in [
            ("École", "Ecole"),
            ("ı", "i"),
            ("\u{212A}", "k"),
            ("Straße", "Strasse"),
            ("a", "ab"),
        ] {
            assert_ne!(cmp_ignoring_case(a, b), Equal, "{a} is not {b}");
        }
    }

    /// The two halves agree on every character: what one holds equal, the
    /// other spells out, and nothing else.
    #[test]
    fn the_spellings_of_a_letter_are_the_letters_equal_to_it() {
        for c in ('\0'..='\u{2FFFF}').filter(|c| c.is_alphanumeric()) {
            let spelled = spellings(c);
            assert!(spelled.contains(c), "{c} is a spelling of itself");
            for other in spelled.chars() {
                assert_eq!(
                    cmp_ignoring_case(&c.to_string(), &other.to_string()),
                    Equal,
                    "{c} and {other}"
                );
            }
            for other in c.to_lowercase().chain(c.to_uppercase()) {
                let equal = cmp_ignoring_case(&c.to_string(), &other.to_string()) == Equal;
                assert_eq!(spelled.contains(other), equal, "{c} and {other}");
            }
        }
    }
}
