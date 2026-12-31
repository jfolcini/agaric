//! `apply_page_source` over generated pages on a real pool: saving a
//! page's own Document buffer by its line ids writes nothing, and
//! saving its blocks rearranged lands exactly that tree with the fewest moves. The pages come
//! from the render proptests' generator ([`arb_forest`]).

use std::collections::{BTreeMap, BTreeSet};

use agaric_store::test_support::Part;
use tokio::runtime::Runtime;

use super::*;
use crate::commands::tests::common::{DEV, TEST_SPACE_ID, ensure_test_space, mark_block_as_space};
use crate::commands::{create_block_inner, create_page_in_space_inner};
use crate::db::init_pool;

const CASES: u32 = 24;

struct Fixture {
    pool: SqlitePool,
    materializer: Materializer,
    page: String,
    _dir: tempfile::TempDir,
}

/// An empty page in the test space, and the targets of the generator's refs:
/// two pages and a tag of that space.
async fn fixture() -> Fixture {
    let dir = tempfile::TempDir::new().unwrap();
    let pool = init_pool(&dir.path().join("test.db")).await.unwrap();
    let materializer = Materializer::new(pool.clone());
    ensure_test_space(&pool).await;
    mark_block_as_space(&pool, TEST_SPACE_ID).await;
    let page = create_page_in_space_inner(
        &pool,
        DEV,
        &materializer,
        None,
        "Generated".into(),
        TEST_SPACE_ID.into(),
    )
    .await
    .unwrap()
    .into_string();
    for (n, id) in REF_IDS.iter().enumerate() {
        let (block_type, content) = if n < 2 {
            ("page", format!("Page {n}"))
        } else {
            ("tag", format!("tag{n}"))
        };
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, page_id, space_id) \
             VALUES (?, ?, ?, ?, ?)",
        )
        .bind(id)
        .bind(block_type)
        .bind(content)
        .bind((block_type == "page").then_some(id))
        .bind(TEST_SPACE_ID)
        .execute(&pool)
        .await
        .unwrap();
    }
    Fixture {
        pool,
        materializer,
        page,
        _dir: dir,
    }
}

/// `forest`'s blocks under the page through the create command, so the engine
/// holds the tree, in depth-first order. Returns their ids in that order.
async fn create_forest(fx: &Fixture, forest: &[BlockSpec]) -> Vec<String> {
    let mut ids: Vec<String> = Vec::new();
    let mut ancestors: Vec<String> = Vec::new();
    for spec in forest {
        ancestors.truncate(spec.level);
        let parent = ancestors.last().unwrap_or(&fx.page);
        let row = create_block_inner(
            &fx.pool,
            DEV,
            &fx.materializer,
            "content".into(),
            spec.content.clone(),
            Some(BlockId::from_trusted(parent)),
            None,
        )
        .await
        .unwrap();
        let id = row.id.into_string();
        ancestors.push(id.clone());
        ids.push(id);
    }
    ids
}

/// Each block's task columns and property rows, written to the tables: the
/// option lists the commands check would refuse the generator's arbitrary
/// task states, and no write of the save under test should reach them.
async fn write_metadata(pool: &SqlitePool, ids: &[String], forest: &[BlockSpec]) {
    for (id, spec) in ids.iter().zip(forest) {
        sqlx::query(
            "UPDATE blocks SET todo_state = ?, priority = ?, scheduled_date = ?, due_date = ? \
             WHERE id = ?",
        )
        .bind(&spec.todo_state)
        .bind(&spec.priority)
        .bind(&spec.scheduled_date)
        .bind(&spec.due_date)
        .bind(id)
        .execute(pool)
        .await
        .unwrap();
        let style = spec.list_style.map(|style| (style.to_string(), false));
        for (key, (value, is_ref)) in spec
            .properties
            .iter()
            .map(|(key, value)| (key.as_str(), value.clone()))
            .chain(style.map(|style| ("listStyle", style)))
        {
            let (text, reference) = if is_ref {
                (None, Some(value))
            } else {
                (Some(value), None)
            };
            sqlx::query(
                "INSERT INTO block_properties (block_id, key, value_text, value_ref) \
                 VALUES (?, ?, ?, ?)",
            )
            .bind(id)
            .bind(key)
            .bind(text)
            .bind(reference)
            .execute(pool)
            .await
            .unwrap();
        }
    }
}

/// A page's front matter: its aliases, whether it carries the
/// fixture's tag, and its own properties.
#[derive(Debug, Clone)]
struct FrontSpec {
    aliases: BTreeSet<String>,
    tagged: bool,
    properties: BTreeMap<String, (String, bool)>,
}

impl FrontSpec {
    fn is_empty(&self) -> bool {
        self.aliases.is_empty() && !self.tagged && self.properties.is_empty()
    }
}

/// A page property's value: a block property's, but with no `\r`.
fn arb_front_value() -> impl Strategy<Value = (String, bool)> {
    arb_property_value().prop_filter("no carriage return", |(value, _)| !value.contains('\r'))
}

fn arb_front() -> impl Strategy<Value = FrontSpec> {
    let alias = prop_oneof!["[A-Za-z][a-z0-9 ]{0,6}[a-z0-9]", arb_unicode_word()];
    let key = arb_property_key().prop_filter("not a front matter list", |key| {
        key != "aliases" && key != "tags"
    });
    (
        prop::collection::btree_set(alias, 0..3),
        any::<bool>(),
        prop::collection::btree_map(key, arb_front_value(), 0..3),
    )
        .prop_map(|(aliases, tagged, properties)| FrontSpec {
            aliases,
            tagged,
            properties,
        })
}

/// `front` on the fixture's page, written to the tables.
async fn write_front_matter(fx: &Fixture, front: &FrontSpec) {
    for alias in &front.aliases {
        sqlx::query("INSERT INTO page_aliases (page_id, alias) VALUES (?, ?)")
            .bind(&fx.page)
            .bind(alias)
            .execute(&fx.pool)
            .await
            .unwrap();
    }
    if front.tagged {
        sqlx::query("INSERT INTO block_tags (block_id, tag_id) VALUES (?, ?)")
            .bind(&fx.page)
            .bind(REF_IDS[2])
            .execute(&fx.pool)
            .await
            .unwrap();
    }
    for (key, (value, is_ref)) in &front.properties {
        let (text, reference) = if *is_ref {
            (None, Some(value))
        } else {
            (Some(value), None)
        };
        sqlx::query(
            "INSERT INTO block_properties (block_id, key, value_text, value_ref) \
             VALUES (?, ?, ?, ?)",
        )
        .bind(&fx.page)
        .bind(key)
        .bind(text)
        .bind(reference)
        .execute(&fx.pool)
        .await
        .unwrap();
    }
}

async fn op_counts(pool: &SqlitePool) -> BTreeMap<String, i64> {
    sqlx::query_as::<_, (String, i64)>("SELECT op_type, COUNT(*) FROM op_log GROUP BY op_type")
        .fetch_all(pool)
        .await
        .unwrap()
        .into_iter()
        .collect()
}

/// The ops appended between two [`op_counts`], by type.
fn appended(
    before: &BTreeMap<String, i64>,
    after: &BTreeMap<String, i64>,
) -> BTreeMap<String, i64> {
    after
        .iter()
        .map(|(op, n)| (op.clone(), n - before.get(op).copied().unwrap_or(0)))
        .filter(|(_, n)| *n != 0)
        .collect()
}

/// Save `text`, each line carrying the id `line_ids` gives, edited from
/// `base`.
async fn save(
    fx: &Fixture,
    (text, line_ids): (String, Vec<Option<String>>),
    base: &str,
) -> PageSourceReport {
    apply_page_source_inner(
        &fx.pool,
        DEV,
        &fx.materializer,
        &fx.page,
        text,
        base.to_owned(),
        SourceSaveFlags {
            merge: false,
            front_block: false,
            line_ids,
        },
    )
    .await
    .unwrap()
}

/// The page's rendered blocks rearranged: the `order`-th block of the page
/// at each place, at `levels` clamped to one below the block before it.
/// Returns the page's source rendered with that tree, and the tree as each
/// parent's children in order.
async fn rearranged_source(
    fx: &Fixture,
    ids: &[String],
    order: &[usize],
    levels: &[usize],
) -> (String, BTreeMap<String, Vec<String>>) {
    let mut conn = fx.pool.acquire().await.unwrap();
    let mut data = load_page_export_data(&mut conn, &fx.page, PageRead::Buffer)
        .await
        .unwrap();
    let mut children: BTreeMap<String, Vec<String>> = BTreeMap::new();
    let mut ancestors: Vec<String> = Vec::new();
    let mut previous: Option<usize> = None;
    let mut placed: HashMap<String, (String, i64)> = HashMap::new();
    for (&k, &level) in order.iter().zip(levels) {
        let level = previous.map_or(0, |p| level.min(p + 1));
        previous = Some(level);
        ancestors.truncate(level);
        let parent = ancestors.last().unwrap_or(&fx.page).clone();
        let siblings = children.entry(parent.clone()).or_default();
        siblings.push(ids[k].clone());
        placed.insert(
            ids[k].clone(),
            (parent, i64::try_from(siblings.len()).unwrap()),
        );
        ancestors.push(ids[k].clone());
    }
    for block in &mut data.descendants {
        let (parent, position) = placed[block.id.as_str()].clone();
        block.parent_id = Some(BlockId::from_trusted(&parent));
        block.position = Some(position);
    }
    (render_page_document(&data).0, children)
}

/// A level for each of `n` blocks, clamped where used to one below the block
/// before. Mostly flat, so that many blocks share a parent both before and
/// after a rearrangement, which is where the order of siblings is tested.
fn arb_levels(n: usize) -> impl Strategy<Value = Vec<usize>> {
    prop::collection::vec(prop_oneof![3 => Just(0usize), 2 => 1usize..=3], n)
}

/// A generated page at mostly flat levels, and its blocks' new order and
/// levels.
fn arb_rearrangement() -> impl Strategy<Value = (Vec<BlockSpec>, Vec<usize>, Vec<usize>)> {
    arb_forest().prop_flat_map(|forest| {
        let n = forest.len();
        let flattened = arb_levels(n).prop_map(move |levels| {
            let mut forest = forest.clone();
            let mut previous: Option<usize> = None;
            for (block, level) in forest.iter_mut().zip(levels) {
                block.level = previous.map_or(0, |p| level.min(p + 1));
                previous = Some(block.level);
            }
            forest
        });
        (
            flattened,
            Just((0..n).collect::<Vec<usize>>()).prop_shuffle(),
            arb_levels(n),
        )
    })
}

/// The moves the save promises: each block under a new parent, plus, for each
/// parent, the children it already had less the longest run of them the new
/// order keeps, found here by the quadratic recurrence.
async fn fewest_moves(pool: &SqlitePool, after: &BTreeMap<String, Vec<String>>) -> i64 {
    let mut moves = 0;
    for (parent, kids) in after {
        let before: Vec<String> = sqlx::query_scalar(
            "SELECT id FROM blocks WHERE parent_id = ? AND deleted_at IS NULL \
             ORDER BY position, id",
        )
        .bind(parent)
        .fetch_all(pool)
        .await
        .unwrap();
        let stayed: Vec<usize> = kids
            .iter()
            .filter_map(|kid| before.iter().position(|id| id == kid))
            .collect();
        let mut run = vec![1; stayed.len()];
        for i in 0..stayed.len() {
            for j in 0..i {
                if stayed[j] < stayed[i] {
                    run[i] = run[i].max(run[j] + 1);
                }
            }
        }
        let longest = run.iter().copied().max().unwrap_or(0);
        moves += i64::try_from(kids.len() - longest).unwrap();
    }
    moves
}

/// The page's blocks shuffled and re-indented, each line keeping its id: the
/// save lands exactly that tree, with moves only, and no more of them than
/// the tree needs.
fn a_rearranged_source_lands_its_tree_with_the_fewest_moves(part: Part) {
    let config = ProptestConfig {
        cases: part.share(CASES),
        source_file: Some(file!()),
        ..ProptestConfig::default()
    };
    proptest!(config, |((forest, order, levels) in arb_rearrangement())| {
        Runtime::new().unwrap().block_on(async {
            let fx = fixture().await;
            let ids = create_forest(&fx, &forest).await;
            let base = get_page_buffer_inner(&fx.pool, &fx.page).await.unwrap().source;
            let (source, tree) = rearranged_source(&fx, &ids, &order, &levels).await;
            let expected_moves = fewest_moves(&fx.pool, &tree).await;
            let before = op_counts(&fx.pool).await;

            let report = save(&fx, anchor_free(&source, PropertyNames::NONE), &base).await;

            let after = op_counts(&fx.pool).await;
            let moves = [("move_block".to_string(), expected_moves)];
            prop_assert_eq!(
                appended(&before, &after),
                moves.into_iter().filter(|(_, n)| *n != 0).collect::<BTreeMap<_, _>>(),
                "base:\n{}\nsource:\n{}",
                base,
                source
            );
            prop_assert_eq!(i64::from(report.moved), expected_moves);
            let saved = get_page_buffer_inner(&fx.pool, &fx.page).await.unwrap().source;
            prop_assert_eq!(saved, source, "the page is now the rearranged tree");
            Ok(())
        })?;
    });
}
agaric_store::in_parts! {
    a_rearranged_source_lands_its_tree_with_the_fewest_moves:
        part_0 part_1
}

/// #5691 G1 — the page's own Document buffer, saved by its line ids, writes
/// nothing, a task whose list style the buffer hides among the blocks
/// the generator writes, under the page's front matter.
fn saving_a_pages_own_document_by_its_line_ids_writes_nothing(part: Part) {
    let config = ProptestConfig {
        cases: part.share(CASES),
        source_file: Some(file!()),
        ..ProptestConfig::default()
    };
    proptest!(config, |((forest, front) in (arb_forest(), arb_front()))| {
        Runtime::new().unwrap().block_on(async {
            let fx = fixture().await;
            let ids = create_forest(&fx, &forest).await;
            write_metadata(&fx.pool, &ids, &forest).await;
            write_front_matter(&fx, &front).await;
            let buffer = get_page_buffer_inner(&fx.pool, &fx.page).await.unwrap();
            prop_assert_eq!(
                buffer.text.starts_with("---\n"),
                !front.is_empty(),
                "text:\n{}",
                buffer.text
            );
            let before = op_counts(&fx.pool).await;

            let report = save(
                &fx,
                (buffer.text.clone(), buffer.line_ids.clone()),
                &buffer.source,
            )
            .await;

            let after = op_counts(&fx.pool).await;
            prop_assert_eq!(appended(&before, &after), BTreeMap::new(), "text:\n{}", buffer.text);
            prop_assert_eq!(
                (report.created, report.edited, report.moved, report.deleted),
                (0, 0, 0, 0),
                "text:\n{}",
                buffer.text
            );
            prop_assert_eq!((report.properties_set, report.properties_deleted), (0, 0));
            prop_assert!(report.names_created.is_empty());
            prop_assert!(
                report.warnings.iter().all(|warning| warning.contains("code fence")),
                "{:?}",
                report.warnings
            );
            Ok(())
        })?;
    });
}
agaric_store::in_parts! {
    saving_a_pages_own_document_by_its_line_ids_writes_nothing:
        part_0 part_1
}

/// A task with a list style shows as a task in a Document buffer. Saved
/// unedited, it keeps the style it hides; edited, in its text or its
/// checkbox, it loses it.
#[test]
fn a_tasks_hidden_list_style_goes_only_with_an_edit() {
    Runtime::new().unwrap().block_on(async {
        let fx = fixture().await;
        let task = |content: &str, style: &'static str| BlockSpec {
            level: 0,
            content: content.to_string(),
            todo_state: Some("TODO".to_string()),
            priority: None,
            scheduled_date: None,
            due_date: None,
            list_style: Some(style),
            properties: BTreeMap::new(),
        };
        let forest = [
            task("text", "ordered"),
            task("checkbox", "bullet"),
            task("kept", "ordered"),
        ];
        let ids = create_forest(&fx, &forest).await;
        write_metadata(&fx.pool, &ids, &forest).await;
        let styled = || async {
            sqlx::query_scalar::<_, String>(
                "SELECT block_id FROM block_properties WHERE key = 'listStyle' ORDER BY block_id",
            )
            .fetch_all(&fx.pool)
            .await
            .unwrap()
        };
        let buffer = get_page_buffer_inner(&fx.pool, &fx.page).await.unwrap();
        assert_eq!(buffer.text, "- [ ] text\n- [ ] checkbox\n- [ ] kept\n");

        let before = op_counts(&fx.pool).await;
        let report = save(
            &fx,
            (buffer.text.clone(), buffer.line_ids.clone()),
            &buffer.source,
        )
        .await;
        assert_eq!(
            appended(&before, &op_counts(&fx.pool).await),
            BTreeMap::new()
        );
        assert_eq!((report.edited, report.properties_deleted), (0, 0));
        let mut all = ids.clone();
        all.sort();
        assert_eq!(styled().await, all, "an unedited task keeps its style");

        let edited = buffer
            .text
            .replacen("- [ ] text", "- [ ] text edited", 1)
            .replacen("- [ ] checkbox", "- [/] checkbox", 1);
        let report = save(&fx, (edited, buffer.line_ids.clone()), &buffer.source).await;
        assert_eq!((report.edited, report.properties_deleted), (1, 2));
        assert_eq!(
            styled().await,
            [ids[2].clone()],
            "only the unedited task keeps it"
        );
    });
}

/// A property line the save changes, removes or adds on a task is an edit
/// of the block too, and takes the style the buffer hides with it.
#[test]
fn a_tasks_hidden_list_style_goes_with_an_edit_to_its_property_lines() {
    Runtime::new().unwrap().block_on(async {
        let fx = fixture().await;
        let k = || BTreeMap::from([("k".to_string(), ("v".to_string(), false))]);
        let task = |content: &str, style: &'static str, properties: BTreeMap<_, _>| BlockSpec {
            level: 0,
            content: content.to_string(),
            todo_state: Some("TODO".to_string()),
            priority: None,
            scheduled_date: None,
            due_date: None,
            list_style: Some(style),
            properties,
        };
        let forest = [
            task("changed", "ordered", k()),
            task("removed", "bullet", k()),
            task("added", "ordered", BTreeMap::new()),
            task("kept", "bullet", k()),
        ];
        let ids = create_forest(&fx, &forest).await;
        write_metadata(&fx.pool, &ids, &forest).await;
        let buffer = get_page_buffer_inner(&fx.pool, &fx.page).await.unwrap();
        assert_eq!(
            buffer.text,
            "- [ ] changed\n  k:: v\n- [ ] removed\n  k:: v\n- [ ] added\n- [ ] kept\n  k:: v\n"
        );

        let mut lines: Vec<(String, Option<String>)> = buffer
            .text
            .split('\n')
            .map(String::from)
            .zip(buffer.line_ids.iter().cloned())
            .collect();
        lines[1].0 = "  k:: w".to_string();
        lines.remove(3);
        lines.insert(4, ("  k:: v".to_string(), None));
        let text = lines
            .iter()
            .map(|(line, _)| line.as_str())
            .collect::<Vec<_>>()
            .join("\n");
        let line_ids = lines.iter().map(|(_, id)| id.clone()).collect();
        let report = save(&fx, (text, line_ids), &buffer.source).await;

        assert_eq!(report.edited, 0);
        assert_eq!((report.properties_set, report.properties_deleted), (2, 4));
        let styled = sqlx::query_scalar::<_, String>(
            "SELECT block_id FROM block_properties WHERE key = 'listStyle' ORDER BY block_id",
        )
        .fetch_all(&fx.pool)
        .await
        .unwrap();
        assert_eq!(styled, [ids[3].clone()], "only the untouched task keeps it");
    });
}

/// #5691 G2b — a page holding a block of every kind the Document dialect
/// writes: its own buffer, saved, appends no op.
#[test]
fn a_pages_own_document_with_every_kind_of_block_appends_no_op() {
    Runtime::new().unwrap().block_on(async {
        let fx = fixture().await;
        let block = |level: usize, content: &str| BlockSpec {
            level,
            content: content.to_string(),
            todo_state: None,
            priority: None,
            scheduled_date: None,
            due_date: None,
            list_style: None,
            properties: BTreeMap::new(),
        };
        let forest = [
            block(0, "## Findings"),
            block(0, "```sh\necho hi\n```"),
            block(0, "---"),
            BlockSpec {
                list_style: Some("bullet"),
                ..block(0, "bullet")
            },
            block(1, "plain child"),
            BlockSpec {
                list_style: Some("ordered"),
                ..block(0, "numbered")
            },
            BlockSpec {
                todo_state: Some("TODO".into()),
                ..block(0, "task")
            },
            block(0, ""),
            BlockSpec {
                priority: Some("2".into()),
                properties: BTreeMap::from([("note".into(), ("yes".into(), false))]),
                ..block(0, "properties")
            },
        ];
        let ids = create_forest(&fx, &forest).await;
        write_metadata(&fx.pool, &ids, &forest).await;
        let buffer = get_page_buffer_inner(&fx.pool, &fx.page).await.unwrap();
        assert_eq!(
            buffer.text,
            "## Findings\n\n```sh\necho hi\n```\n\n---\n\n- bullet\n  + plain child\n1. numbered\n\
             - [ ] task\n\n\\\n\nproperties\n  priority:: 2\n  note:: yes\n"
        );

        let before = op_counts(&fx.pool).await;
        let report = apply_page_source_inner(
            &fx.pool,
            DEV,
            &fx.materializer,
            &fx.page,
            buffer.text.clone(),
            buffer.source.clone(),
            SourceSaveFlags {
                merge: false,
                front_block: false,
                line_ids: buffer.line_ids.clone(),
            },
        )
        .await
        .unwrap();

        assert_eq!(
            appended(&before, &op_counts(&fx.pool).await),
            BTreeMap::new()
        );
        assert_eq!(
            (report.created, report.edited, report.moved, report.deleted),
            (0, 0, 0, 0)
        );
        assert_eq!((report.properties_set, report.properties_deleted), (0, 0));
    });
}

/// #6033 S4 — a save writes the foreign highlight and math of a block it
/// rewrites or creates in Agaric's form, and leaves a block it does not touch
/// as it is, even one holding a `^^` stored before the editor escaped it.
#[test]
fn a_save_normalizes_only_the_blocks_it_writes() {
    Runtime::new().unwrap().block_on(async {
        let fx = fixture().await;
        let block = |content: &str| BlockSpec {
            level: 0,
            content: content.to_string(),
            todo_state: None,
            priority: None,
            scheduled_date: None,
            due_date: None,
            list_style: None,
            properties: BTreeMap::new(),
        };
        let forest = [block("kept ^^x^^"), block("edited ^^y^^")];
        create_forest(&fx, &forest).await;
        let buffer = get_page_buffer_inner(&fx.pool, &fx.page).await.unwrap();
        let text = buffer
            .text
            .replacen("edited ^^y^^", r"edited ^^y^^ and \(z\)", 1)
            + "\nnew \\[\\alpha\\]\n";
        let mut line_ids = buffer.line_ids.clone();
        line_ids.extend([None, None]);

        let report = save(&fx, (text, line_ids), &buffer.source).await;

        assert_eq!((report.created, report.edited), (1, 1));
        let contents: Vec<String> = sqlx::query_scalar(
            "SELECT content FROM blocks WHERE parent_id = ? AND deleted_at IS NULL \
             ORDER BY position, id",
        )
        .bind(&fx.page)
        .fetch_all(&fx.pool)
        .await
        .unwrap();
        assert_eq!(
            contents,
            ["kept ^^x^^", "edited ==y== and $z$", "new $\\alpha$"],
            "only the edited and the new block are normalized"
        );
    });
}

/// A save reads an Obsidian comment typed as a block as import and
/// paste do: a `comment` callout of its text.
#[test]
fn a_save_reads_a_comment_block_as_a_comment_callout() {
    Runtime::new().unwrap().block_on(async {
        let fx = fixture().await;
        let buffer = get_page_buffer_inner(&fx.pool, &fx.page).await.unwrap();
        let text = buffer.text.clone() + "\n%%one line%%\n\n%%\nfirst\nsecond\n%%\n";
        let mut line_ids = buffer.line_ids.clone();
        line_ids.extend(std::iter::repeat_n(None, 7));

        let report = save(&fx, (text, line_ids), &buffer.source).await;

        assert_eq!(report.created, 2);
        let contents: Vec<String> = sqlx::query_scalar(
            "SELECT content FROM blocks WHERE parent_id = ? AND deleted_at IS NULL \
             ORDER BY position, id",
        )
        .bind(&fx.page)
        .fetch_all(&fx.pool)
        .await
        .unwrap();
        assert_eq!(
            contents,
            [
                "> [!comment]\n> one line",
                "> [!comment]\n> first\n> second"
            ]
        );
    });
}

/// Tasks signifiers typed at the end of a task's line are saved as
/// the fields a typed task keeps: its dates, priority and rule, and a done
/// task's `completed_at`, the `✅` date and not the day of the save. One that
/// cannot be read stays in the text, with a warning.
#[test]
fn tasks_signifiers_typed_on_a_task_line_save_as_its_fields() {
    Runtime::new().unwrap().block_on(async {
        let fx = fixture().await;
        let task = |content: &str| BlockSpec {
            level: 0,
            content: content.to_string(),
            todo_state: Some("TODO".to_string()),
            priority: None,
            scheduled_date: None,
            due_date: None,
            list_style: None,
            properties: BTreeMap::new(),
        };
        let forest = [task("plan"), task("ship"), task("call")];
        let ids = create_forest(&fx, &forest).await;
        write_metadata(&fx.pool, &ids, &forest).await;
        let buffer = get_page_buffer_inner(&fx.pool, &fx.page).await.unwrap();
        assert_eq!(buffer.text, "- [ ] plan\n- [ ] ship\n- [ ] call\n");

        let edited = buffer
            .text
            .replacen(
                "- [ ] plan",
                "- [ ] plan ⏫ 🔁 every week ⏳ 2026-10-01 📅 2026-10-05",
                1,
            )
            .replacen("- [ ] ship", "- [x] ship ✅ 2026-10-03", 1)
            .replacen("- [ ] call", "- [ ] call 📅 2026-13-01", 1);
        let report = save(&fx, (edited, buffer.line_ids.clone()), &buffer.source).await;

        assert_eq!(
            report.warnings,
            ["1 Tasks signifier(s) could not be read and were kept as text"]
        );
        type Row = (
            String,
            Option<String>,
            Option<String>,
            Option<String>,
            Option<String>,
        );
        let row = |id: &String| {
            sqlx::query_as::<_, Row>(
                "SELECT content, todo_state, priority, scheduled_date, due_date FROM blocks \
                 WHERE id = ?",
            )
            .bind(id.clone())
            .fetch_one(&fx.pool)
        };
        let some = |s: &str| Some(s.to_string());
        assert_eq!(
            row(&ids[0]).await.unwrap(),
            (
                "plan".into(),
                some("TODO"),
                some("1"),
                some("2026-10-01"),
                some("2026-10-05")
            )
        );
        assert_eq!(
            row(&ids[1]).await.unwrap(),
            ("ship".into(), some("DONE"), None, None, None)
        );
        assert_eq!(
            row(&ids[2]).await.unwrap(),
            ("call 📅 2026-13-01".into(), some("TODO"), None, None, None)
        );
        let property = |id: &String, key: &'static str| {
            sqlx::query_scalar::<_, Option<String>>(
                "SELECT COALESCE(value_text, value_date) FROM block_properties \
                 WHERE block_id = ? AND key = ?",
            )
            .bind(id.clone())
            .bind(key)
            .fetch_optional(&fx.pool)
        };
        assert_eq!(
            property(&ids[0], "repeat").await.unwrap(),
            Some(some("+1w"))
        );
        assert_eq!(
            property(&ids[1], "completed_at").await.unwrap(),
            Some(some("2026-10-03"))
        );
    });
}

/// A task whose stored text ends in a Tasks signifier is written
/// with it escaped, so a save that edits the block keeps the signifier as its
/// text and reads no field from it.
#[test]
fn a_tasks_own_signifier_text_survives_an_edit_of_its_block() {
    Runtime::new().unwrap().block_on(async {
        let fx = fixture().await;
        let forest = [BlockSpec {
            level: 0,
            content: "call 📅 2026-01-01".to_string(),
            todo_state: Some("TODO".to_string()),
            priority: None,
            scheduled_date: None,
            due_date: None,
            list_style: None,
            properties: BTreeMap::new(),
        }];
        let ids = create_forest(&fx, &forest).await;
        write_metadata(&fx.pool, &ids, &forest).await;
        let buffer = get_page_buffer_inner(&fx.pool, &fx.page).await.unwrap();

        let edited = buffer.text.replacen("- [ ] call", "- [ ] call mom", 1);
        let report = save(&fx, (edited, buffer.line_ids.clone()), &buffer.source).await;

        assert_eq!(report.warnings, Vec::<String>::new());
        let (content, due): (String, Option<String>) =
            sqlx::query_as("SELECT content, due_date FROM blocks WHERE id = ?")
                .bind(&ids[0])
                .fetch_one(&fx.pool)
                .await
                .unwrap();
        assert_eq!((content.as_str(), due), ("call mom 📅 2026-01-01", None));
    });
}

/// A done task's `✅` is its done date, which only the task state
/// writes and clears: taking it off a done task's line keeps the date, and
/// unticking the task clears it once.
#[test]
fn a_done_tasks_check_line_leaves_its_done_date_to_the_task_state() {
    Runtime::new().unwrap().block_on(async {
        let fx = fixture().await;
        let done = |content: &str| BlockSpec {
            level: 0,
            content: content.to_string(),
            todo_state: Some("DONE".to_string()),
            priority: None,
            scheduled_date: None,
            due_date: None,
            list_style: None,
            properties: BTreeMap::new(),
        };
        let forest = [done("kept"), done("unticked")];
        let ids = create_forest(&fx, &forest).await;
        write_metadata(&fx.pool, &ids, &forest).await;
        for id in &ids {
            sqlx::query(
                "INSERT INTO block_properties (block_id, key, value_date) \
                 VALUES (?, 'completed_at', '2026-10-03')",
            )
            .bind(id)
            .execute(&fx.pool)
            .await
            .unwrap();
        }
        let buffer = get_page_buffer_inner(&fx.pool, &fx.page).await.unwrap();
        assert_eq!(
            buffer.text,
            "- [x] kept ✅ 2026-10-03\n- [x] unticked ✅ 2026-10-03\n"
        );

        let edited = "- [x] kept\n- [ ] unticked\n".to_string();
        save(&fx, (edited, buffer.line_ids.clone()), &buffer.source).await;

        let completed = |id: &String| {
            sqlx::query_scalar::<_, Option<String>>(
                "SELECT value_date FROM block_properties WHERE block_id = ? \
                 AND key = 'completed_at'",
            )
            .bind(id.clone())
            .fetch_optional(&fx.pool)
        };
        assert_eq!(
            completed(&ids[0]).await.unwrap(),
            Some(Some("2026-10-03".to_string()))
        );
        assert_eq!(completed(&ids[1]).await.unwrap(), None);
    });
}

/// A date no next occurrence can be counted from refuses the save, naming the
/// line of the task that holds it.
#[test]
fn a_ticked_repeat_that_cannot_be_shifted_names_its_line() {
    Runtime::new().unwrap().block_on(async {
        let fx = fixture().await;
        let task = |content: &str, due_date: &str| BlockSpec {
            level: 0,
            content: content.to_string(),
            todo_state: Some("TODO".to_string()),
            priority: None,
            scheduled_date: None,
            due_date: Some(due_date.to_string()),
            list_style: None,
            properties: BTreeMap::from([("repeat".to_string(), ("++1d".to_string(), false))]),
        };
        let forest = [task("near", "2026-10-05"), task("far", "1950-01-01")];
        let ids = create_forest(&fx, &forest).await;
        write_metadata(&fx.pool, &ids, &forest).await;
        let buffer = get_page_buffer_inner(&fx.pool, &fx.page).await.unwrap();
        let edited = buffer.text.replace("- [ ] ", "- [x] ");
        let line = 1 + edited
            .lines()
            .position(|line| line.contains("far"))
            .unwrap();

        let refused = apply_page_source_inner(
            &fx.pool,
            DEV,
            &fx.materializer,
            &fx.page,
            edited,
            buffer.source,
            SourceSaveFlags {
                merge: false,
                front_block: false,
                line_ids: buffer.line_ids,
            },
        )
        .await
        .unwrap_err()
        .to_string();

        assert!(
            refused.contains(&format!("line {line}: recurrence ++ cap exceeded")),
            "{refused}"
        );
    });
}

/// A repeating task ticked in the buffer makes its next occurrence as a click
/// does; one with neither date makes none, and the save's report says why.
#[test]
fn a_ticked_repeat_with_no_date_makes_no_occurrence_and_warns() {
    Runtime::new().unwrap().block_on(async {
        let fx = fixture().await;
        let task = |content: &str, due_date: Option<&str>| BlockSpec {
            level: 0,
            content: content.to_string(),
            todo_state: Some("TODO".to_string()),
            priority: None,
            scheduled_date: None,
            due_date: due_date.map(str::to_string),
            list_style: None,
            properties: BTreeMap::from([("repeat".to_string(), ("daily".to_string(), false))]),
        };
        // Two dated ones, or a warning for the dated task alone would pass.
        let forest = [
            task("dated", Some("2026-10-05")),
            task("dated too", Some("2026-10-05")),
            task("undated", None),
        ];
        let ids = create_forest(&fx, &forest).await;
        write_metadata(&fx.pool, &ids, &forest).await;
        let buffer = get_page_buffer_inner(&fx.pool, &fx.page).await.unwrap();

        let edited = buffer.text.replace("- [ ] ", "- [x] ");
        let report = save(&fx, (edited, buffer.line_ids.clone()), &buffer.source).await;

        assert_eq!(
            report.warnings,
            ["a repeating task has no due or scheduled date, so no next occurrence was made"]
        );
        let open: Vec<String> = sqlx::query_scalar(
            "SELECT content FROM blocks WHERE todo_state = 'TODO' AND deleted_at IS NULL ORDER BY content",
        )
        .fetch_all(&fx.pool)
        .await
        .unwrap();
        assert_eq!(open, ["dated", "dated too"]);
    });
}

/// Cancelling a repeating task trashes its open next occurrence, the last op
/// of the save, and it counts against what one undo reverts.
#[test]
fn a_save_whose_ended_series_is_over_one_undo_of_ops_is_refused() {
    Runtime::new().unwrap().block_on(async {
        let fx = fixture().await;
        let forest = [BlockSpec {
            level: 0,
            content: "water".to_string(),
            todo_state: Some("TODO".to_string()),
            priority: None,
            scheduled_date: None,
            due_date: Some("2026-10-05".to_string()),
            list_style: None,
            properties: BTreeMap::from([("repeat".to_string(), ("daily".to_string(), false))]),
        }];
        let ids = create_forest(&fx, &forest).await;
        write_metadata(&fx.pool, &ids, &forest).await;
        let open = get_page_buffer_inner(&fx.pool, &fx.page).await.unwrap();
        let ticked = open.text.replace("- [ ] ", "- [x] ");
        save(&fx, (ticked, open.line_ids), &open.source).await;
        let done = get_page_buffer_inner(&fx.pool, &fx.page).await.unwrap();
        let stamp = format!(" ✅ {}", chrono::Local::now().format("%Y-%m-%d"));
        let cancelled = done.text.replace("- [x] ", "- [-] ").replace(&stamp, "");
        let page = BlockId::from_string(&fx.page).unwrap();
        // The ops of the save, `queued` ones before it included.
        let ops_after = async |queued: usize| {
            let mut tx = CommandTx::begin_immediate(&fx.pool, "test").await?;
            tx.arm_engine_rollback(fx.materializer.loro_state());
            for _ in 0..queued {
                tx.enqueue_without_dispatch(crate::db::tests::fake_op_record(
                    DEV,
                    1,
                    "create_block",
                ));
            }
            let (tx, ..) = Box::pin(apply_page_source_in_tx(
                tx,
                DEV,
                &fx.materializer,
                &page,
                cancelled.clone(),
                done.source.clone(),
                SourceSaveFlags {
                    merge: false,
                    front_block: false,
                    line_ids: done.line_ids.clone(),
                },
                None,
            ))
            .await?;
            let ops = tx.pending_len();
            tx.rollback().await?;
            Ok::<usize, AppError>(ops)
        };
        let cap = agaric_store::pagination::MAX_BATCH_BLOCK_IDS;
        let room = cap - ops_after(0).await.unwrap();

        assert_eq!(ops_after(room).await.unwrap(), cap);
        let over = ops_after(room + 1).await;
        assert!(matches!(over, Err(AppError::Validation { .. })), "{over:?}");
    });
}

/// Obsidian's older singular front matter keys: a buffer's `alias:`
/// is the page's alias and its `tag:` the page's tag, not text properties.
#[test]
fn a_buffers_yaml_alias_and_tag_are_the_pages_aliases_and_tags() {
    Runtime::new().unwrap().block_on(async {
        let fx = fixture().await;
        let body = BlockSpec {
            level: 0,
            content: "body".to_string(),
            todo_state: None,
            priority: None,
            scheduled_date: None,
            due_date: None,
            list_style: None,
            properties: BTreeMap::new(),
        };
        create_forest(&fx, &[body]).await;
        let buffer = get_page_buffer_inner(&fx.pool, &fx.page).await.unwrap();
        let text = format!("---\nalias: Atlas\ntag: project\n---\n{}", buffer.text);
        let line_ids = [vec![None; 4], buffer.line_ids.clone()].concat();

        let report = save(&fx, (text, line_ids), &buffer.source).await;

        assert_eq!(report.properties_set, 0, "no text property: {report:?}");
        assert_eq!(
            crate::commands::pages::get_page_aliases_inner(&fx.pool, &fx.page)
                .await
                .unwrap(),
            ["Atlas"]
        );
        let tags: Vec<String> = sqlx::query_scalar(
            "SELECT t.content FROM block_tags bt JOIN blocks t ON t.id = bt.tag_id \
             WHERE bt.block_id = ?",
        )
        .bind(&fx.page)
        .fetch_all(&fx.pool)
        .await
        .unwrap();
        assert_eq!(tags, ["project"]);
    });
}

/// #6033 S5b — a save reads an Obsidian note embed in a block it rewrites or
/// creates as import does: one that is the whole block embeds the page, one
/// among text links it. A block the save does not touch keeps its text.
#[test]
fn a_save_reads_note_embeds_only_in_the_blocks_it_writes() {
    Runtime::new().unwrap().block_on(async {
        let fx = fixture().await;
        let block = |content: &str| BlockSpec {
            level: 0,
            content: content.to_string(),
            todo_state: None,
            priority: None,
            scheduled_date: None,
            due_date: None,
            list_style: None,
            properties: BTreeMap::new(),
        };
        create_forest(&fx, &[block("kept ![[Page 1]]"), block("edited")]).await;
        let buffer = get_page_buffer_inner(&fx.pool, &fx.page).await.unwrap();
        let text = buffer.text.replacen("edited", "![[Page 0]]", 1) + "\nnew ![[Page 1]]\n";
        let mut line_ids = buffer.line_ids.clone();
        line_ids.extend([None, None]);

        let report = save(&fx, (text, line_ids), &buffer.source).await;

        assert_eq!((report.created, report.edited), (1, 1));
        let contents: Vec<String> = sqlx::query_scalar(
            "SELECT content FROM blocks WHERE parent_id = ? AND deleted_at IS NULL \
             ORDER BY position, id",
        )
        .bind(&fx.page)
        .fetch_all(&fx.pool)
        .await
        .unwrap();
        assert_eq!(
            contents,
            [
                "kept ![[Page 1]]".to_string(),
                format!("{{{{embed [[{}]]}}}}", REF_IDS[0]),
                format!("new [[{}]]", REF_IDS[1]),
            ],
            "only the edited and the new block read their embeds"
        );
    });
}

/// A page property holding a carriage return, alone, in a CRLF line or
/// beside a literal `\r` in a quoted value, keeps one buffer line per `\n`, and
/// the page's own buffer saved by its line ids writes nothing.
#[test]
fn a_page_property_with_a_carriage_return_saves_by_its_line_ids() {
    Runtime::new().unwrap().block_on(async {
        let fx = fixture().await;
        let front = FrontSpec {
            aliases: BTreeSet::new(),
            tagged: false,
            properties: [("a", "\r"), ("b", "one\r\ntwo"), ("c", "path: C:\\repo\r")]
                .into_iter()
                .map(|(key, value)| (key.to_string(), (value.to_string(), false)))
                .collect(),
        };
        write_front_matter(&fx, &front).await;
        let buffer = get_page_buffer_inner(&fx.pool, &fx.page).await.unwrap();
        assert_eq!(
            buffer.text,
            "---\na: \"\\r\"\nb: \"one\\r\\ntwo\"\nc: \"path: C:\\\\repo\\r\"\n---\n\n"
        );
        assert_eq!(buffer.text.split('\n').count(), buffer.line_ids.len());
        let before = op_counts(&fx.pool).await;

        let report = save(
            &fx,
            (buffer.text.clone(), buffer.line_ids.clone()),
            &buffer.source,
        )
        .await;

        assert_eq!(
            appended(&before, &op_counts(&fx.pool).await),
            BTreeMap::new()
        );
        assert_eq!((report.properties_set, report.properties_deleted), (0, 0));

        let edited = buffer.text.replace("a: \"\\r\"", "a: \"x\\ry \\\\n\"");
        let base = get_page_buffer_inner(&fx.pool, &fx.page)
            .await
            .unwrap()
            .source;
        let report = save(&fx, (edited, buffer.line_ids), &base).await;

        assert_eq!(report.properties_set, 1);
        let stored: String = sqlx::query_scalar(
            "SELECT value_text FROM block_properties WHERE block_id = ? AND key = 'a'",
        )
        .bind(&fx.page)
        .fetch_one(&fx.pool)
        .await
        .unwrap();
        assert_eq!(stored, "x\ry \\n");
    });
}

/// A buffer holding block refs, written as Obsidian block links,
/// `[[#^id]]` to a block of the page and `[[Title#^id]]` to another page's,
/// and a block embed of each as Obsidian's, saves as nothing; edited, each
/// link and embed saves as the ref or embed it was written from.
#[test]
fn a_buffer_holding_block_refs_saves_as_nothing() {
    Runtime::new().unwrap().block_on(async {
        let fx = fixture().await;
        let other = create_page_in_space_inner(
            &fx.pool,
            DEV,
            &fx.materializer,
            None,
            "Other".into(),
            TEST_SPACE_ID.into(),
        )
        .await
        .unwrap()
        .into_string();
        let child = |parent: &str, content: String| {
            let (pool, mat) = (fx.pool.clone(), &fx.materializer);
            let parent = BlockId::from_trusted(parent);
            async move {
                create_block_inner(
                    &pool,
                    DEV,
                    mat,
                    "content".into(),
                    content,
                    Some(parent),
                    None,
                )
                .await
                .unwrap()
                .id
                .into_string()
            }
        };
        let theirs = child(&other, "theirs".into()).await;
        let own = child(&fx.page, "own".into()).await;
        let refs = format!("see (({own})) and (({theirs}))");
        let stored = [
            "own".to_owned(),
            refs.clone(),
            format!("{{{{embed (({own}))}}}}"),
            format!("{{{{embed (({theirs}))}}}}"),
        ];
        for content in &stored[1..] {
            child(&fx.page, content.clone()).await;
        }
        let buffer = get_page_buffer_inner(&fx.pool, &fx.page).await.unwrap();
        let links = format!("see [[#^{own}]] and [[Other#^{theirs}]]");
        for written in [
            &links,
            &format!("![[#^{own}]]"),
            &format!("![[Other#^{theirs}]]"),
        ] {
            assert!(
                buffer.text.contains(&format!("\n{written}\n")),
                "{}",
                buffer.text
            );
        }
        let before = op_counts(&fx.pool).await;

        let report = save(
            &fx,
            (buffer.text.clone(), buffer.line_ids.clone()),
            &buffer.source,
        )
        .await;

        assert_eq!(
            appended(&before, &op_counts(&fx.pool).await),
            BTreeMap::new()
        );
        assert_eq!((report.created, report.edited), (0, 0));

        let edited = buffer
            .text
            .replacen(&links, &format!("{links} too"), 1)
            .replacen("own\n", &format!("own [[#^{own}]]\n"), 1)
            .replacen(
                &format!("![[Other#^{theirs}]]"),
                &format!("![[#^{own}]]"),
                1,
            );
        let report = save(&fx, (edited, buffer.line_ids), &buffer.source).await;

        assert_eq!((report.created, report.edited), (0, 3));
        let contents: Vec<String> = sqlx::query_scalar(
            "SELECT content FROM blocks WHERE parent_id = ? AND deleted_at IS NULL \
             ORDER BY position, id",
        )
        .bind(&fx.page)
        .fetch_all(&fx.pool)
        .await
        .unwrap();
        assert_eq!(
            contents,
            [
                format!("own (({own}))"),
                format!("{refs} too"),
                stored[2].clone(),
                stored[2].clone(),
            ]
        );
    });
}
