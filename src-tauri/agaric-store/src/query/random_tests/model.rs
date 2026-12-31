//! The small vault a random query runs over: rows in memory, which
//! `evaluate.rs` reads, and the same rows written to a database, which the
//! engine reads.
//!
//! A row is a **slot**, and a slot always has the same id, kind and creation
//! time. So a filter can name a row without knowing the vault it will run on,
//! and a failing vault shrinks without its filter changing meaning.

use std::collections::BTreeMap;

use sqlx::SqlitePool;

use crate::cache;

pub(super) const PAGES: usize = 5;
pub(super) const TAGS: usize = 8;
pub(super) const CONTENTS: usize = 14;
pub(super) const SLOTS: usize = PAGES + TAGS + CONTENTS;

/// The space a query runs in, which is the conformance fixtures' own, and the
/// one it must not reach into.
pub(super) const SPACES: [&str; 2] = ["01TESTSPACE000000000000001", "01TESTSPACE000000000000002"];

const DAY_MS: i64 = 86_400_000;
/// 2026-01-01T00:00:00Z.
const FIRST_DAY_MS: i64 = 1_767_225_600_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Kind {
    Page,
    Tag,
    Content,
}

pub(super) fn kind(slot: usize) -> Kind {
    match slot {
        s if s < PAGES => Kind::Page,
        s if s < PAGES + TAGS => Kind::Tag,
        _ => Kind::Content,
    }
}

/// When `slot` was created: within the first days of 2026, two slots to a
/// moment, and in no order the tree or the slots follow. In the quarter of an
/// hour from 10:00 UTC, so that its day is the same on every machine from
/// UTC-10 to the Chatham Islands, where CI runs and that quarter ends the day.
pub(super) fn created_ms(slot: usize) -> i64 {
    let pair = i64::try_from(slot / 2).unwrap();
    let after_ten = [0, 1, 450_000, 899_999][slot / 2 % 4];
    FIRST_DAY_MS + (pair * 5 % 13) * DAY_MS + 36_000_000 + after_ten
}

pub(super) fn id(slot: usize) -> String {
    let ms = u64::try_from(created_ms(slot)).unwrap();
    ulid::Ulid::from_parts(ms, u128::try_from(slot).unwrap() + 1).to_string()
}

#[derive(Debug, Clone, PartialEq)]
pub(super) enum Item {
    Text(String),
    Num(f64),
}

/// A stored property value, one variant per `block_properties` column.
#[derive(Debug, Clone, PartialEq)]
pub(super) enum Value {
    Text(String),
    Num(f64),
    Date(String),
    Ref(usize),
    Bool(bool),
    List(Vec<Item>),
}

/// When a row was last edited, if its history still says.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(super) enum Edited {
    /// Its history was compacted away.
    Unknown,
    HoursAgo(i64),
    At(i64),
}

#[derive(Clone)]
pub(super) struct Row {
    /// A page's title, a tag's name or a block's words.
    pub text: String,
    /// A block that is a `{{query …}}`.
    pub is_query: bool,
    /// The row a content block sits under; pages and tags sit under none.
    pub parent: Option<usize>,
    /// Index into [`SPACES`].
    pub space: usize,
    pub position: Option<i64>,
    pub trashed: bool,
    pub todo: Option<String>,
    pub priority: Option<String>,
    pub due: Option<String>,
    pub scheduled: Option<String>,
    /// Tags attached to the row.
    pub tags: Vec<usize>,
    /// Tags written in its text.
    pub inline_tags: Vec<usize>,
    /// Rows its text links to.
    pub links: Vec<usize>,
    pub props: BTreeMap<String, Value>,
    pub edited: Edited,
}

#[derive(Debug, Clone)]
pub(super) struct Vault {
    /// The rows that exist, by slot.
    pub rows: BTreeMap<usize, Row>,
    /// `now` when the vault was built, for [`Edited::HoursAgo`].
    pub now_ms: i64,
}

/// The keys the first space declares: key, type, and whether it holds a list.
/// `note` and `mark` are left undeclared, and the second space declares `mark`
/// a datetime, which must not change how the first reads it.
pub(super) const DEFINITIONS: [(usize, &str, &str, bool); 13] = [
    (0, "rating", "number", false),
    (0, "status", "select", false),
    (0, "author", "ref", false),
    (0, "finished", "date", false),
    (0, "done", "boolean", false),
    (0, "starts", "datetime", false),
    (0, "site", "url", false),
    (0, "names", "text", true),
    (0, "scores", "number", true),
    (0, "days", "date", true),
    (0, "people", "ref", true),
    (0, "slots", "datetime", true),
    (1, "mark", "datetime", false),
];

/// What `status`, the one select, offers.
pub(super) const OPTIONS: [&str; 2] = ["open", "Shut"];

/// One line, naming only what the row has, so that a failing vault can be read.
impl std::fmt::Debug for Row {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{:?} in space {}", self.text, self.space)?;
        let mut say = |name: &str, held: Option<String>| {
            held.map_or(Ok(()), |held| write!(f, ", {name} {held}"))
        };
        let slots = |slots: &[usize]| (!slots.is_empty()).then(|| format!("{slots:?}"));
        say("a query", self.is_query.then(String::new))?;
        say("trashed", self.trashed.then(String::new))?;
        say("under", self.parent.map(|p| p.to_string()))?;
        say("at", self.position.map(|p| p.to_string()))?;
        say("state", self.todo.clone())?;
        say("priority", self.priority.clone())?;
        say("due", self.due.clone())?;
        say("scheduled", self.scheduled.clone())?;
        say("tagged", slots(&self.tags))?;
        say("writes tags", slots(&self.inline_tags))?;
        say("links to", slots(&self.links))?;
        say(
            "edited",
            (self.edited != Edited::Unknown).then(|| format!("{:?}", self.edited)),
        )?;
        say(
            "holds",
            (!self.props.is_empty()).then(|| format!("{:?}", self.props)),
        )
    }
}

impl Row {
    pub(super) fn content(&self) -> String {
        let mut out = self.text.clone();
        for tag in &self.inline_tags {
            out.push_str(&format!(" #[{}]", id(*tag)));
        }
        for link in &self.links {
            out.push_str(&format!(" [[{}]]", id(*link)));
        }
        if self.is_query {
            format!("{{{{query {out}}}}}")
        } else {
            out
        }
    }
}

impl Vault {
    /// Write the vault's rows, let the caches derive from them as they do in
    /// the app, then trash what is trashed: a link target or an attached tag
    /// deleted after it was used leaves its uses behind, a tag written in a
    /// text does not.
    pub(super) async fn write(&self, pool: &SqlitePool) {
        let mut tx = pool.begin().await.unwrap();
        for space in SPACES {
            sqlx::query("INSERT INTO blocks (id, block_type, content, page_id) VALUES (?1, 'page', 'space', ?1)")
                .bind(space)
                .execute(&mut *tx)
                .await
                .unwrap();
            sqlx::query("INSERT INTO spaces (id) VALUES (?)")
                .bind(space)
                .execute(&mut *tx)
                .await
                .unwrap();
        }
        for (space, key, value_type, multiple) in DEFINITIONS {
            sqlx::query(
                "INSERT INTO property_definitions (space_id, key, value_type, multiple, options, created_at) \
                 VALUES (?, ?, ?, ?, ?, '2026-01-01T00:00:00Z')",
            )
            .bind(SPACES[space])
            .bind(key)
            .bind(value_type)
            .bind(multiple)
            .bind((value_type == "select").then(|| serde_json::json!(OPTIONS).to_string()))
            .execute(&mut *tx)
            .await
            .unwrap();
        }
        for (slot, row) in &self.rows {
            write_row(&mut tx, *slot, row).await;
        }
        for (slot, row) in &self.rows {
            write_uses(&mut tx, *slot, row, self.now_ms).await;
        }
        tx.commit().await.unwrap();

        cache::rebuild_page_ids(pool).await.unwrap();
        cache::rebuild_space_ids(pool).await.unwrap();
        cache::rebuild_block_tag_refs_cache(pool).await.unwrap();
        cache::rederive_block_links(pool).await.unwrap();
        // A page moved to another space keeps the links to it and from it.
        for (slot, row) in &self.rows {
            for link in &row.links {
                sqlx::query(
                    "INSERT OR IGNORE INTO block_links (source_id, target_id) VALUES (?, ?)",
                )
                .bind(id(*slot))
                .bind(id(*link))
                .execute(pool)
                .await
                .unwrap();
            }
        }
        crate::tag_inheritance::rebuild_all(pool).await.unwrap();
        for slot in self.rows.iter().filter(|(_, r)| r.trashed).map(|(s, _)| s) {
            sqlx::query("UPDATE blocks SET deleted_at = 1 WHERE id = ?")
                .bind(id(*slot))
                .execute(pool)
                .await
                .unwrap();
        }
        cache::rebuild_block_tag_refs_cache(pool).await.unwrap();
        cache::rebuild_pages_cache(pool).await.unwrap();
    }
}

async fn write_row(conn: &mut sqlx::SqliteConnection, slot: usize, row: &Row) {
    let block_type = match kind(slot) {
        Kind::Page => "page",
        Kind::Tag => "tag",
        Kind::Content => "content",
    };
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, parent_id, page_id, space_id, position, \
         todo_state, priority, due_date, scheduled_date) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(id(slot))
    .bind(block_type)
    .bind(row.content())
    .bind(row.parent.map(id))
    .bind((kind(slot) == Kind::Page).then(|| id(slot)))
    .bind(SPACES[row.space])
    .bind(row.position)
    .bind(&row.todo)
    .bind(&row.priority)
    .bind(&row.due)
    .bind(&row.scheduled)
    .execute(&mut *conn)
    .await
    .unwrap();
}

/// What a row says about other rows, once every row exists.
async fn write_uses(conn: &mut sqlx::SqliteConnection, slot: usize, row: &Row, now_ms: i64) {
    for tag in &row.tags {
        sqlx::query("INSERT INTO block_tags (block_id, tag_id) VALUES (?, ?)")
            .bind(id(slot))
            .bind(id(*tag))
            .execute(&mut *conn)
            .await
            .unwrap();
    }
    for (key, value) in &row.props {
        write_property(conn, slot, key, value).await;
    }
    if let Some(edited) = row.edited.op_ms(now_ms) {
        // An older op first, so that only the newest one answers.
        for (seq, at) in [(1, edited - 90 * DAY_MS), (2, edited)] {
            sqlx::query(
                "INSERT INTO op_log (device_id, seq, hash, op_type, payload, created_at, block_id) \
                 VALUES (?, ?, 'h', 'edit_block', '{}', ?, ?)",
            )
            .bind(format!("device-{slot}"))
            .bind(seq)
            .bind(at)
            .bind(id(slot))
            .execute(&mut *conn)
            .await
            .unwrap();
        }
    }
}

async fn write_property(conn: &mut sqlx::SqliteConnection, slot: usize, key: &str, value: &Value) {
    let insert = |column: &str| {
        sqlx::AssertSqlSafe(format!(
            "INSERT INTO block_properties (block_id, key, {column}) VALUES (?, ?, ?)"
        ))
    };
    let owner = id(slot);
    let query = match value {
        Value::Text(v) => sqlx::query(insert("value_text"))
            .bind(&owner)
            .bind(key)
            .bind(v),
        Value::Num(v) => sqlx::query(insert("value_num"))
            .bind(&owner)
            .bind(key)
            .bind(v),
        Value::Date(v) => sqlx::query(insert("value_date"))
            .bind(&owner)
            .bind(key)
            .bind(v),
        Value::Ref(v) => sqlx::query(insert("value_ref"))
            .bind(&owner)
            .bind(key)
            .bind(id(*v)),
        Value::Bool(v) => sqlx::query(insert("value_bool"))
            .bind(&owner)
            .bind(key)
            .bind(v),
        Value::List(items) => {
            let json: Vec<serde_json::Value> = items
                .iter()
                .map(|item| match item {
                    Item::Text(t) => t.as_str().into(),
                    Item::Num(n) => (*n).into(),
                })
                .collect();
            sqlx::query(insert("value_list"))
                .bind(&owner)
                .bind(key)
                .bind(serde_json::to_string(&json).unwrap())
        }
    };
    query.execute(&mut *conn).await.unwrap();
}

impl Edited {
    /// The time of the row's newest op, if it still has one.
    pub(super) fn op_ms(self, now_ms: i64) -> Option<i64> {
        match self {
            Edited::Unknown => None,
            Edited::HoursAgo(hours) => Some(now_ms - hours * 3_600_000),
            Edited::At(ms) => Some(ms),
        }
    }
}
