//! The property names beyond a to z a space has. This release handles such a
//! name wherever a space has it, and lets nobody make one: a device that does
//! not know them yet would lose or refuse it.

use std::collections::BTreeSet;

use agaric_core::error::AppError;
use agaric_core::text_utils::nfc_normalise;
use agaric_core::ulid::BlockId;

use crate::op::is_plain_property_key;
use crate::space::{SpaceId, resolve_block_space};

/// The names of a space's properties that are not [`is_plain_property_key`],
/// each as its rows spell it: those it declares, and those a block of it, one
/// in the Trash too, holds a value under.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct PropertyNames(BTreeSet<String>);

impl PropertyNames {
    /// No name beyond a to z.
    pub const NONE: &'static Self = &Self(BTreeSet::new());

    /// The property key `typed` names: itself for a plain key, and for any
    /// other the space's spelling of it, in either Unicode form. `None` for
    /// one the space does not have.
    pub fn key<'a>(&'a self, typed: &'a str) -> Option<&'a str> {
        if is_plain_property_key(typed) {
            return Some(typed);
        }
        if typed.is_ascii() || self.0.is_empty() {
            return None;
        }
        let same = |name: &&String| nfc_normalise(name) == nfc_normalise(typed);
        let held = self.0.get(typed).or_else(|| self.0.iter().find(same));
        held.map(String::as_str)
    }

    /// Whether `key` is one of them, in this very spelling.
    pub fn holds(&self, key: &str) -> bool {
        self.0.contains(key)
    }

    pub fn iter(&self) -> impl Iterator<Item = &str> {
        self.0.iter().map(String::as_str)
    }

    /// Whether `block` may take a value under `key`: an ASCII name, whose form
    /// the write itself checks, or one its space has.
    ///
    /// # Errors
    ///
    /// [`AppError::Database`] when the read fails.
    pub async fn block_takes(
        conn: &mut sqlx::SqliteConnection,
        block: &BlockId,
        key: &str,
    ) -> Result<bool, AppError> {
        Ok(key.is_ascii() || Self::of_block(conn, block).await?.holds(key))
    }

    /// Whether `space_id` may take a value or a definition under `key`, as
    /// [`Self::block_takes`].
    ///
    /// # Errors
    ///
    /// [`AppError::Database`] when the read fails.
    pub async fn space_takes(
        conn: &mut sqlx::SqliteConnection,
        space_id: &str,
        key: &str,
    ) -> Result<bool, AppError> {
        Ok(key.is_ascii() || Self::of_space(conn, Some(space_id)).await?.holds(key))
    }

    /// The names the space of `block` has.
    ///
    /// # Errors
    ///
    /// [`AppError::Database`] when the read fails.
    pub async fn of_block(
        conn: &mut sqlx::SqliteConnection,
        block: &BlockId,
    ) -> Result<Self, AppError> {
        let space = resolve_block_space(&mut *conn, block).await?;
        Self::of_space(conn, space.as_ref().map(SpaceId::as_str)).await
    }

    /// The names `space_id` has.
    ///
    /// # Errors
    ///
    /// [`AppError::Database`] when the read fails.
    pub async fn of_space(
        conn: &mut sqlx::SqliteConnection,
        space_id: Option<&str>,
    ) -> Result<Self, AppError> {
        // `keys` steps from each key in use to the next through
        // `idx_block_props_key`, reading one row a key.
        let names = sqlx::query_scalar!(
            r#"WITH RECURSIVE keys(key) AS (
                   SELECT MIN(key) FROM block_properties
                   UNION ALL
                   SELECT (SELECT MIN(p.key) FROM block_properties p WHERE p.key > keys.key)
                   FROM keys WHERE keys.key IS NOT NULL
               )
               SELECT key AS "key!: String" FROM property_definitions
               WHERE space_id IS ?1 AND key GLOB '*[^ -~]*'
               UNION
               SELECT key FROM keys
               WHERE key GLOB '*[^ -~]*' AND EXISTS (
                   SELECT 1 FROM block_properties p JOIN blocks b ON b.id = p.block_id
                   WHERE p.key = keys.key AND b.space_id IS ?1
               )"#,
            space_id,
        )
        .fetch_all(conn)
        .await?;
        Ok(Self(names.into_iter().collect()))
    }
}

impl<S: Into<String>> FromIterator<S> for PropertyNames {
    fn from_iter<I: IntoIterator<Item = S>>(names: I) -> Self {
        Self(names.into_iter().map(Into::into).collect())
    }
}

#[cfg(test)]
mod tests {
    use super::PropertyNames;
    use crate::test_support::{insert_block, test_pool};

    const SPACE: &str = "01J0000000000000000000SPCA";
    const OTHER: &str = "01J0000000000000000000SPCB";

    #[test]
    fn a_name_is_known_in_either_unicode_form_and_plain_keys_always_are() {
        let names: PropertyNames = ["Größe"].into_iter().collect();
        for typed in ["Größe", "Gro\u{308}ße"] {
            assert_eq!(names.key(typed), Some("Größe"), "{typed:?}");
        }
        assert_eq!(names.key("status"), Some("status"));
        for typed in ["Länge", "größe", "two words", ""] {
            assert_eq!(names.key(typed), None, "{typed:?}");
        }
        assert!(
            !names.holds("Gro\u{308}ße"),
            "only the spelling its rows have"
        );
    }

    #[test]
    fn a_space_with_both_forms_of_a_name_keeps_them_apart() {
        let both: PropertyNames = ["Größe", "Gro\u{308}ße"].into_iter().collect();
        assert_eq!(both.key("Größe"), Some("Größe"));
        assert_eq!(both.key("Gro\u{308}ße"), Some("Gro\u{308}ße"));
    }

    #[tokio::test]
    async fn a_space_has_the_names_it_declares_and_the_ones_its_blocks_hold() {
        let (pool, _dir) = test_pool().await;
        for space in [SPACE, OTHER] {
            insert_block(&pool, space, "page", "Space", None, None).await;
            sqlx::query("INSERT INTO spaces (id) VALUES (?)")
                .bind(space)
                .execute(&pool)
                .await
                .unwrap();
        }
        for (space, block, key) in [
            (SPACE, "01J000000000000000000BLCK1", "Größe"),
            (SPACE, "01J000000000000000000BLCK2", "status"),
            (OTHER, "01J000000000000000000BLCK3", "Länge"),
        ] {
            insert_block(&pool, block, "content", "a", None, Some(1)).await;
            sqlx::query("UPDATE blocks SET space_id = ? WHERE id = ?")
                .bind(space)
                .bind(block)
                .execute(&pool)
                .await
                .unwrap();
            sqlx::query(
                "INSERT INTO block_properties (block_id, key, value_text) VALUES (?, ?, 'x')",
            )
            .bind(block)
            .bind(key)
            .execute(&pool)
            .await
            .unwrap();
        }
        // A block in the Trash keeps its values, for its restore.
        sqlx::query("UPDATE blocks SET deleted_at = 1 WHERE id = '01J000000000000000000BLCK1'")
            .execute(&pool)
            .await
            .unwrap();
        for (space, key) in [(SPACE, "Straße"), (SPACE, "rating"), (OTHER, "Höhe")] {
            sqlx::query(
                "INSERT INTO property_definitions (space_id, key, value_type, created_at) \
                 VALUES (?, ?, 'text', '2026-01-01T00:00:00Z')",
            )
            .bind(space)
            .bind(key)
            .execute(&pool)
            .await
            .unwrap();
        }
        let mut conn = pool.acquire().await.unwrap();
        let names = PropertyNames::of_space(&mut conn, Some(SPACE))
            .await
            .unwrap();
        assert_eq!(names.iter().collect::<Vec<_>>(), ["Größe", "Straße"]);
    }
}
