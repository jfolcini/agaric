//! A tag's defaults (`tag_defaults`): the value a block that gets the tag is
//! given under each key it lacks, in the write that tags it.
//!
//! Every fixture is built through the production commands and settled.

use std::collections::BTreeMap;

use super::prelude::*;
use agaric_lib::commands::meeting_attachments::{
    AddMeetingRequest, MeetingLink, MeetingTarget, add_meeting_inner,
};
use agaric_lib::commands::pages::create_page_from_source_inner;
use agaric_store::op::{
    OpRef, PropertyDefState, PropertyList, PropertyListItem, PropertyValueFields,
};
use agaric_store::space::SpaceId;

struct Fixture {
    pool: SqlitePool,
    mat: Materializer,
    dir: tempfile::TempDir,
    dev: &'static str,
    space: String,
    book: BlockId,
    novel: BlockId,
    page: BlockId,
}

fn text(value: &str) -> PropertyValueFields {
    PropertyValueFields {
        value_text: Some(value.into()),
        ..Default::default()
    }
}

fn keys(items: &[&str]) -> PropertyValueFields {
    PropertyValueFields {
        value_list: Some(PropertyList(
            items
                .iter()
                .map(|k| PropertyListItem::Text((*k).to_owned()))
                .collect(),
        )),
        ..Default::default()
    }
}

/// A space whose tag `book` lists `stage` and gives `draft` to it, the nested
/// tag `book/novel`, and a page.
async fn fixture() -> Fixture {
    let (pool, dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let space = create_space_inner(&pool, DEV, &mat, "S".into(), None)
        .await
        .unwrap()
        .into_string();
    let page = create_page_in_space_inner(&pool, DEV, &mat, None, "Shelf".into(), space.clone())
        .await
        .unwrap();
    let mut f = Fixture {
        pool,
        mat,
        dir,
        dev: DEV,
        space,
        book: page.clone(),
        novel: page.clone(),
        page,
    };
    f.define("stage", "select", Some(r#"["draft","final"]"#), false)
        .await;
    f.book = f.tag("book").await;
    f.novel = f.tag("book/novel").await;
    f.gives(&f.book, &["stage"], r#"{"stage":"draft"}"#).await;
    f
}

impl Fixture {
    async fn define(&self, key: &str, value_type: &str, options: Option<&str>, multiple: bool) {
        create_property_def_state_inner(
            &self.pool,
            self.dev,
            &self.mat,
            &self.space,
            key.into(),
            PropertyDefState {
                value_type: value_type.into(),
                options: options.map(Into::into),
                multiple,
                description: None,
            },
        )
        .await
        .unwrap();
        settle(&self.mat).await;
    }

    async fn tag(&self, name: &str) -> BlockId {
        let tag = create_block_inner_with_space(
            &self.pool,
            self.dev,
            &self.mat,
            "tag".into(),
            name.into(),
            None,
            None,
            &SpaceScope::Active(SpaceId::from_trusted(&self.space)),
            None,
        )
        .await
        .unwrap()
        .id;
        settle(&self.mat).await;
        tag
    }

    async fn set(
        &self,
        block: &BlockId,
        key: &str,
        value: PropertyValueFields,
    ) -> Result<(), AppError> {
        let set = set_property_list_inner(
            &self.pool,
            self.dev,
            &self.mat,
            block.as_str().into(),
            key.into(),
            value,
        )
        .await;
        settle(&self.mat).await;
        set.map(|_| ())
    }

    async fn gives(&self, tag: &BlockId, listed: &[&str], defaults: &str) {
        self.set(tag, "tag_properties", keys(listed)).await.unwrap();
        self.set(tag, "tag_defaults", text(defaults)).await.unwrap();
    }

    async fn page(&self, title: &str) -> BlockId {
        let page = create_page_in_space_inner(
            &self.pool,
            self.dev,
            &self.mat,
            None,
            title.into(),
            self.space.clone(),
        )
        .await
        .unwrap();
        settle(&self.mat).await;
        page
    }

    async fn block(&self, content: &str) -> BlockId {
        let block = append_child(&self.pool, &self.mat, &self.page, content).await;
        settle(&self.mat).await;
        block
    }

    async fn attach(&self, block: &BlockId, tag: &BlockId) -> Vec<OpRef> {
        self.refs(add_tag_inner(
            &self.pool,
            self.dev,
            &self.mat,
            block.clone(),
            tag.clone(),
        ))
        .await
    }

    async fn edit(&self, block: &BlockId, content: &str) -> Vec<OpRef> {
        self.refs(edit_block_inner(
            &self.pool,
            self.dev,
            &self.mat,
            block.clone(),
            content.into(),
        ))
        .await
    }

    /// `write`'s op refs, its background work settled.
    async fn refs<T>(&self, write: impl Future<Output = Result<T, AppError>>) -> Vec<OpRef> {
        let done = Box::pin(capture_op_refs(write)).await.unwrap();
        settle(&self.mat).await;
        done.op_refs
    }

    async fn undo(&self, refs: Vec<OpRef>) {
        undo_ops_inner(&self.pool, self.dev, &self.mat, refs)
            .await
            .unwrap();
        settle(&self.mat).await;
    }

    /// The value `block` holds under `key`, as text.
    async fn value(&self, block: &BlockId, key: &str) -> Option<String> {
        get_property_inner(&self.pool, block, key)
            .await
            .unwrap()
            .and_then(|row| {
                row.value_text
                    .or(row.value_date)
                    .or(row.value_num.map(|n| n.to_string()))
                    .or(row.value_bool.map(|b| b.to_string()))
            })
    }

    async fn stage(&self, block: &BlockId) -> Option<String> {
        self.value(block, "stage").await
    }

    /// How many `set_property` ops wrote `key` on `block`.
    async fn writes(&self, block: &BlockId, key: &str) -> i64 {
        sqlx::query_scalar(
            "SELECT COUNT(*) FROM op_log WHERE block_id = ? AND op_type = 'set_property' \
             AND json_extract(payload, '$.key') = ?",
        )
        .bind(block.as_str())
        .bind(key)
        .fetch_one(&self.pool)
        .await
        .unwrap()
    }

    /// The one live block whose text is `content`.
    async fn found(&self, content: &str) -> BlockId {
        let id: String =
            sqlx::query_scalar("SELECT id FROM blocks WHERE content = ? AND deleted_at IS NULL")
                .bind(content)
                .fetch_one(&self.pool)
                .await
                .unwrap_or_else(|err| panic!("{content}: {err}"));
        BlockId::from_trusted(&id)
    }

    fn inline(&self, words: &str) -> String {
        format!("{words} #[{}]", self.book.as_str())
    }
}

fn some(value: &str) -> Option<String> {
    Some(value.to_owned())
}

/// A tag's `tag_defaults` takes the JSON object of a text for each key a user
/// can set and nothing else.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn tag_defaults_takes_a_text_per_user_key_7857() {
    let f = fixture().await;
    f.set(&f.book, "tag_defaults", text("{}"))
        .await
        .expect("no default");
    for bad in [
        text("draft"),
        text(r#"["draft"]"#),
        text(r#"{"stage":1}"#),
        text(r#"{"stage":""}"#),
        text(r#"{"due_date":"today"}"#),
        text(r#"{"template":"true"}"#),
        text(r#"{"bad key":"x"}"#),
        keys(&["stage"]),
    ] {
        let refused = f.set(&f.book, "tag_defaults", bad.clone()).await;
        let Err(AppError::Validation { message, .. }) = refused else {
            panic!("{bad:?} is refused, got {refused:?}");
        };
        assert!(message.contains("tag_defaults"), "{message}");
    }
    assert_eq!(f.value(&f.book, "tag_defaults").await, some("{}"));
}

/// Attaching the tag writes its default once, and one undo takes both back.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn attaching_a_tag_writes_its_default_in_one_undo_7857() {
    let f = fixture().await;
    let block = f.block("Dune").await;
    let refs = f.attach(&block, &f.book).await;
    assert_eq!(refs.len(), 2, "the tag and its default");
    assert_eq!(f.stage(&block).await, some("draft"));

    f.undo(refs).await;
    assert_eq!(f.stage(&block).await, None);
    assert_eq!(
        list_tags_for_block_inner(&f.pool, block.clone())
            .await
            .unwrap(),
        Vec::<String>::new()
    );
}

/// `#book` typed into a block, new or edited, gives the default; an edit that
/// leaves the tag where it was does not give it again.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_tag_written_in_a_block_gives_its_default_once_7857() {
    let f = fixture().await;
    let created = f.block(&f.inline("Dune")).await;
    assert_eq!(f.stage(&created).await, some("draft"), "a new block");

    let block = f.block("Emma").await;
    let refs = f.edit(&block, &f.inline("Emma")).await;
    assert_eq!(refs.len(), 2, "the edit and the default");
    assert_eq!(f.stage(&block).await, some("draft"), "an edited block");
    f.undo(refs).await;
    assert_eq!(f.stage(&block).await, None);

    delete_property_inner(
        &f.pool,
        DEV,
        &f.mat,
        created.as_str().into(),
        "stage".into(),
    )
    .await
    .unwrap();
    settle(&f.mat).await;
    f.edit(&created, &f.inline("Dune, again")).await;
    assert_eq!(f.stage(&created).await, None, "the tag was there before");
    f.attach(&created, &f.book).await;
    assert_eq!(f.stage(&created).await, None, "and in the text before");

    let attached = f.block("Ulysses").await;
    f.attach(&attached, &f.book).await;
    delete_property_inner(
        &f.pool,
        DEV,
        &f.mat,
        attached.as_str().into(),
        "stage".into(),
    )
    .await
    .unwrap();
    f.edit(&attached, &f.inline("Ulysses")).await;
    assert_eq!(
        f.stage(&attached).await,
        None,
        "attached before it was typed"
    );
}

/// The bulk edit gives the default to each block that lacks the key and got
/// the tag, all in one undo; a value a block holds stays.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_bulk_tag_gives_the_default_where_the_key_is_missing_7857() {
    let f = fixture().await;
    let bare = f.block("bare").await;
    let held = f.block("held").await;
    f.set(&held, "stage", text("final")).await.unwrap();
    let tagged = f.block("tagged").await;
    f.set(&f.book, "tag_defaults", text("{}")).await.unwrap();
    f.attach(&tagged, &f.book).await;
    f.set(&f.book, "tag_defaults", text(r#"{"stage":"draft"}"#))
        .await
        .unwrap();

    let ids = vec![bare.clone(), held.clone(), tagged.clone()];
    let refs = f
        .refs(add_tags_by_ids_inner(
            &f.pool,
            DEV,
            &f.mat,
            ids,
            f.book.clone(),
        ))
        .await;
    assert_eq!(refs.len(), 3, "two tags and one default");
    assert_eq!(f.stage(&bare).await, some("draft"));
    assert_eq!(f.stage(&held).await, some("final"), "a value stays");
    assert_eq!(f.stage(&tagged).await, None, "it had the tag already");
    f.undo(refs).await;
    assert_eq!(f.stage(&bare).await, None);
}

/// A tag in the Trash gives nothing, neither through a tag nested under it
/// nor through its own `#[ULID]` still in a text; nor does the tag it was
/// nested under, or one a page is named as if nested under.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_tag_in_the_trash_gives_no_default_7857() {
    let f = fixture().await;
    let trashed = f.tag("book/essay").await;
    delete_block_inner(&f.pool, DEV, &f.mat, trashed.clone())
        .await
        .unwrap();
    settle(&f.mat).await;
    let page = f.page("book/list").await;
    for id in [trashed, page] {
        let block = f.block("names one").await;
        f.edit(&block, &format!("names one #[{id}]")).await;
        assert_eq!(f.stage(&block).await, None);
    }
    delete_block_inner(&f.pool, DEV, &f.mat, f.book.clone())
        .await
        .unwrap();
    settle(&f.mat).await;
    let nested = f.block("nested").await;
    f.attach(&nested, &f.novel).await;
    assert_eq!(f.stage(&nested).await, None);
    let written = f.block("written").await;
    f.edit(&written, &format!("written #[{}]", f.book)).await;
    assert_eq!(f.stage(&written).await, None);
}

/// `book` gives to `book/novel` in its own space only.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_nested_tag_of_another_space_gets_no_default_7857() {
    let mut f = fixture().await;
    f.space = create_space_inner(&f.pool, DEV, &f.mat, "T".into(), None)
        .await
        .unwrap()
        .into_string();
    let theirs = f.tag("book/novel").await;
    let page = f.page("Theirs").await;
    f.attach(&page, &theirs).await;
    assert_eq!(f.stage(&page).await, None);
}

/// A page whose tag `book` becomes `book/novel` in *Edit as Markdown* was
/// under `book` already, so it is not given what the user left out.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_tag_narrowed_to_a_nested_one_gives_no_parents_default_7857() {
    let f = fixture().await;
    let page = f.page("Dune").await;
    f.set(&f.book, "tag_defaults", text("{}")).await.unwrap();
    f.attach(&page, &f.book).await;
    f.set(&f.book, "tag_defaults", text(r#"{"stage":"draft"}"#))
        .await
        .unwrap();
    let buffer = get_page_buffer_inner(&f.pool, page.as_str()).await.unwrap();
    assert!(buffer.text.contains("book"), "{}", buffer.text);
    let refs = f
        .refs(apply_page_source_inner(
            &f.pool,
            DEV,
            &f.mat,
            page.as_str(),
            buffer.text.replace("book", "book/novel"),
            buffer.source,
            SourceSaveFlags {
                merge: false,
                front_block: false,
                line_ids: buffer.line_ids,
            },
        ))
        .await;
    assert_eq!(refs.len(), 2, "one tag off, one on");
    assert_eq!(f.stage(&page).await, None);
}

/// Two tags and five defaults each are as many changes as one undo takes back
/// here; six each are more, and refused whole, the tag with them.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_write_one_undo_cannot_take_back_is_refused_7857() {
    let f = fixture().await;
    let many: Vec<String> = (0..6).map(|n| format!("k{n}")).collect();
    let listed: Vec<&str> = many.iter().map(String::as_str).collect();
    let mut ids = Vec::new();
    for n in 0..4 {
        ids.push(append_child(&f.pool, &f.mat, &f.page, &n.to_string()).await);
    }
    let refused_ids = ids.split_off(2);
    let one = refused_ids[0].clone();
    let give = async |keys: &[&str]| {
        let defaults: BTreeMap<&str, &str> = keys.iter().map(|key| (*key, "v")).collect();
        f.gives(&f.book, keys, &serde_json::to_string(&defaults).unwrap())
            .await;
    };
    let tag = async |ids| {
        let adding = add_tags_by_ids_inner(&f.pool, DEV, &f.mat, ids, f.book.clone());
        pagination::with_lowered_cap(12, adding).await
    };

    give(&listed[..5]).await;
    let last = ids[1].clone();
    assert_eq!(tag(ids).await.unwrap(), 2);
    settle(&f.mat).await;
    assert_eq!(f.value(&last, "k4").await, some("v"));

    give(&listed).await;
    let refused = tag(refused_ids).await;
    assert!(
        matches!(&refused, Err(AppError::Validation { message, .. }) if message.contains("14 changes")),
        "{refused:?}"
    );
    settle(&f.mat).await;
    assert_eq!(f.value(&one, "k0").await, None);
    let tagged: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM block_tags WHERE tag_id = ?")
        .bind(f.book.as_str())
        .fetch_one(&f.pool)
        .await
        .unwrap();
    assert_eq!(tagged, 2, "the tag is refused with its defaults");
}

/// A default is written under its key's type, `today` as the device's day; one
/// that does not fit, one of a key that takes a list and one of a key the tag
/// no longer lists are left out, and the tag lands all the same.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_default_is_written_as_its_key_takes_it_7857() {
    let f = fixture().await;
    f.define("pages", "number", None, false).await;
    f.define("started", "date", None, false).await;
    f.define("owned", "boolean", None, false).await;
    f.define("note", "text", None, false).await;
    f.define("genres", "text", None, true).await;
    f.gives(
        &f.book,
        &["stage", "pages", "started", "owned", "note", "genres"],
        r#"{"stage":"lost","pages":"300","started":"today","owned":"true","note":"today",
            "genres":"sf","unlisted":"x"}"#,
    )
    .await;
    let block = f.block("Dune").await;
    let before = chrono::Local::now().format("%Y-%m-%d").to_string();
    let refs = f.attach(&block, &f.book).await;
    let after = chrono::Local::now().format("%Y-%m-%d").to_string();
    assert_eq!(refs.len(), 5, "the tag and the four that fit");
    assert_eq!(f.value(&block, "pages").await, some("300"));
    let started = f.value(&block, "started").await.unwrap();
    assert!(started == before || started == after, "{started}");
    assert_eq!(f.value(&block, "owned").await, some("1"));
    assert_eq!(f.value(&block, "note").await, some("today"), "a text");
    assert_eq!(f.stage(&block).await, None, "no option of the key");
    let row = get_property_inner(&f.pool, &block, "genres").await.unwrap();
    assert!(row.is_none(), "a key of several values takes no default");
    assert_eq!(f.value(&block, "unlisted").await, None);

    let created = f.block(&f.inline("Emma")).await;
    let on_agenda: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM agenda_cache WHERE block_id = ?")
        .bind(created.as_str())
        .fetch_one(&f.pool)
        .await
        .unwrap();
    assert_eq!(on_agenda, 1, "its `started` is on the agenda");
}

/// A nested tag gives its own default before its parent's; a block that has a
/// tag of the parent already gets nothing from the parent again.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_nested_tag_gives_its_own_default_then_its_parents_7857() {
    let f = fixture().await;
    f.define("shelf", "text", None, false).await;
    f.gives(
        &f.book,
        &["stage", "shelf"],
        r#"{"stage":"draft","shelf":"A"}"#,
    )
    .await;
    let plain = f.block("plain").await;
    f.attach(&plain, &f.novel).await;
    assert_eq!(f.stage(&plain).await, some("draft"), "its parent's");

    f.gives(&f.novel, &["stage"], r#"{"stage":"final"}"#).await;
    let novel = f.block("novel").await;
    f.attach(&novel, &f.novel).await;
    assert_eq!(f.stage(&novel).await, some("final"), "the nearest tag's");
    assert_eq!(f.value(&novel, "shelf").await, some("A"));

    delete_property_inner(&f.pool, DEV, &f.mat, novel.as_str().into(), "shelf".into())
        .await
        .unwrap();
    f.attach(&novel, &f.book).await;
    assert_eq!(f.value(&novel, "shelf").await, None, "given once");

    let bookish = f.tag("bookish").await;
    let other = f.block("other").await;
    f.attach(&other, &bookish).await;
    assert_eq!(f.stage(&other).await, None, "no nested name");
}

/// Blocks that only inherit the tag, a template's blocks, a saved view, a query
/// block and a file's blocks get no default; a template's copy does.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn no_default_by_inheritance_template_or_import_7857() {
    let f = fixture().await;
    let child = f.block("child").await;
    let refs = f.attach(&f.page, &f.book).await;
    assert_eq!(refs.len(), 2, "the page alone");
    assert_eq!(
        f.stage(&f.page).await,
        some("draft"),
        "a page is tagged too"
    );
    assert_eq!(f.stage(&child).await, None, "its block only inherits");

    let template = f.page("T").await;
    f.set(&template, "template", text("true")).await.unwrap();
    let slot = append_child(&f.pool, &f.mat, &template, "slot").await;
    f.attach(&slot, &f.book).await;
    f.attach(&template, &f.book).await;
    assert_eq!(f.stage(&slot).await, None, "a template's block");
    assert_eq!(f.stage(&template).await, None, "a template");
    let view = f.page("V").await;
    f.set(&view, "saved_view", text("{}")).await.unwrap();
    f.attach(&view, &f.book).await;
    assert_eq!(f.stage(&view).await, None, "a saved view");
    let query = f.block(&format!("{{{{query tag:#[{}]}}}}", f.book)).await;
    assert_eq!(f.stage(&query).await, None, "a query for the tag");
    let tag = f.tag("paper").await;
    f.attach(&tag, &f.book).await;
    assert_eq!(f.stage(&tag).await, None, "a tag");

    for (title, content) in [("New", "- one #book"), ("New", "- one #book\n- two #book")] {
        import_markdown_inner(
            &f.pool,
            DEV,
            &f.mat,
            f.dir.path(),
            content.into(),
            Some(format!("{title}.md")),
            f.space.clone(),
            None,
        )
        .await
        .unwrap();
        settle(&f.mat).await;
    }
    for words in ["one", "two"] {
        let block = f.found(&f.inline(words)).await;
        assert_eq!(f.stage(&block).await, None, "imported: {words}");
    }
}

/// Every other write that tags a block gives the default: a batch create, a
/// paste, an outline appended, a split, a merge, a batch edit, the page's
/// source and a quick capture. A value the write brings wins.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn every_write_that_tags_a_block_gives_the_default_7857() {
    let f = fixture().await;
    let (pool, mat) = (&f.pool, &f.mat);
    let spec = |content: String, stage: Option<&str>| CreateBlockSpec {
        block_type: "content".into(),
        content,
        parent_id: Some(f.page.clone()),
        properties: stage
            .map(|v| ("stage".to_owned(), v.to_owned()))
            .into_iter()
            .collect(),
        parent_index: None,
        block_id: None,
        position: None,
        typed_properties: std::collections::HashMap::default(),
    };
    let specs = vec![
        spec(f.inline("spec"), None),
        spec(f.inline("spec held"), Some("final")),
    ];
    f.refs(create_blocks_batch_inner(pool, DEV, mat, specs))
        .await;
    assert_eq!(
        f.stage(&f.found(&f.inline("spec")).await).await,
        some("draft")
    );
    let held = f.found(&f.inline("spec held")).await;
    assert_eq!(f.stage(&held).await, some("final"), "the spec's own value");
    assert_eq!(f.writes(&held, "stage").await, 1);

    let anchor = f.block("anchor").await;
    let input = PasteInput::Text {
        text: "- pasted #book\n- pasted held #book\n  stage:: final".into(),
    };
    f.refs(paste_blocks_inner(
        pool,
        DEV,
        mat,
        anchor.clone(),
        input,
        None,
    ))
    .await;
    assert_eq!(
        f.stage(&f.found(&f.inline("pasted")).await).await,
        some("draft")
    );
    let held = f.found(&f.inline("pasted held")).await;
    assert_eq!(f.stage(&held).await, some("final"), "the line pasted");

    f.refs(append_markdown_inner(
        pool,
        DEV,
        mat,
        f.page.clone(),
        "- appended #book",
        None,
    ))
    .await;
    let appended = f.found(&f.inline("appended")).await;
    assert_eq!(f.stage(&appended).await, some("draft"));

    // A tag the split's, or the merge's, own text brings.
    let split = f.block("left right").await;
    let right = BlockId::new();
    f.refs(split_block_inner(
        pool,
        DEV,
        mat,
        SplitBlockRequest {
            block_id: split.clone(),
            new_block_id: right.clone(),
            before: "left".into(),
            after: f.inline("right"),
            base_text: None,
        },
    ))
    .await;
    assert_eq!(f.stage(&right).await, some("draft"));
    let plain = f.block("plain").await;
    f.refs(merge_blocks_inner(
        pool,
        DEV,
        mat,
        MergeBlocksRequest {
            block_id: plain,
            into_id: split.clone(),
            merged_text: f.inline("left plain"),
            base_text: None,
        },
    ))
    .await;
    assert_eq!(f.stage(&split).await, some("draft"));

    let replaced = f.block("replaced").await;
    let edits = vec![BlockEdit {
        block_id: replaced.clone(),
        expected: "replaced".into(),
        to_text: f.inline("replaced"),
    }];
    f.refs(edit_blocks_batch_inner(pool, DEV, mat, edits)).await;
    assert_eq!(f.stage(&replaced).await, some("draft"));

    let sourced = f.page("Sourced").await;
    let first = append_child(pool, mat, &sourced, "first").await;
    settle(mat).await;
    let buffer = get_page_buffer_inner(pool, sourced.as_str()).await.unwrap();
    let flags = SourceSaveFlags {
        merge: false,
        front_block: false,
        line_ids: buffer.line_ids,
    };
    let source = buffer.text.replace("first", "first #book");
    f.refs(apply_page_source_inner(
        pool,
        DEV,
        mat,
        sourced.as_str(),
        source,
        buffer.source,
        flags,
    ))
    .await;
    assert_eq!(f.stage(&first).await, some("draft"));

    let captured = quick_capture_block_inner(pool, DEV, mat, f.inline("captured"), &f.space)
        .await
        .unwrap();
    assert_eq!(
        f.stage(&captured.appended.blocks[0].id).await,
        some("draft")
    );
    let task = quick_capture_block_inner(
        pool,
        DEV,
        mat,
        format!("- [ ] {}", f.inline("task")),
        &f.space,
    )
    .await
    .unwrap();
    assert_eq!(f.stage(&task.appended.blocks[0].id).await, some("draft"));

    let drafted = f.block("drafted").await;
    agaric_engine::draft::save_draft(pool, DEV, drafted.as_str(), &f.inline("drafted"), None)
        .await
        .unwrap();
    flush_draft_inner(pool, DEV, drafted.clone(), mat)
        .await
        .unwrap();
    assert_eq!(f.stage(&drafted).await, some("draft"));
    let left = f.block("left").await;
    agaric_engine::draft::save_draft(pool, DEV, left.as_str(), &f.inline("left"), None)
        .await
        .unwrap();
    flush_all_drafts_inner(pool, DEV, mat).await.unwrap();
    assert_eq!(f.stage(&left).await, some("draft"));
}

/// A page that is made gives its blocks, and its title, their tags' defaults.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn every_page_made_gives_the_default_7857() {
    let f = fixture().await;
    let (pool, mat) = (&f.pool, &f.mat);
    let titled = f.page(&f.inline("Titled")).await;
    assert_eq!(f.stage(&titled).await, some("draft"));

    let source = "# Written\n\n- from a file #book\n".to_owned();
    f.refs(create_page_from_source_inner(
        pool,
        DEV,
        mat,
        &f.space,
        "Written",
        source,
        vec![None; 4],
    ))
    .await;
    let written = f.found(&f.inline("from a file")).await;
    assert_eq!(f.stage(&written).await, some("draft"));

    let date = |day| chrono::NaiveDate::from_ymd_opt(2031, 3, day).unwrap();
    f.refs(capture_to_journal_inner(
        pool,
        DEV,
        mat,
        &f.space,
        date(14),
        "- told an agent #book",
    ))
    .await;
    let told = f.found(&f.inline("told an agent")).await;
    assert_eq!(f.stage(&told).await, some("draft"));

    let template = f.page("Day").await;
    f.set(&template, "journal-template", text("true"))
        .await
        .unwrap();
    let kept = append_child(pool, mat, &template, &f.inline("read <% page title %>")).await;
    assert_eq!(
        f.stage(&kept).await,
        None,
        "the journal template's own block"
    );
    f.refs(journal_for_date_inner(pool, DEV, mat, date(15), &f.space))
        .await;
    let day: String = sqlx::query_scalar(
        "SELECT b.id FROM blocks b JOIN blocks p ON p.id = b.page_id \
         WHERE p.content = '2031-03-15' AND b.block_type = 'content'",
    )
    .fetch_one(pool)
    .await
    .unwrap();
    assert_eq!(
        f.stage(&BlockId::from_trusted(&day)).await,
        some("draft"),
        "the day's copy of the template"
    );

    let meeting = f.tag("meeting").await;
    f.gives(&meeting, &["stage"], r#"{"stage":"final"}"#).await;
    let request = AddMeetingRequest {
        space_id: f.space.clone(),
        target: MeetingTarget::New {
            title: "Design review".into(),
            date: date(16),
            template_id: None,
            link: MeetingLink::Block(f.page.clone()),
        },
        audio: None,
        transcript: None,
        summary: None,
    };
    let made = add_meeting_inner(pool, DEV, mat, f.dir.path(), request)
        .await
        .unwrap();
    settle(mat).await;
    assert_eq!(f.stage(&made.page_id).await, some("final"));
}

/// Text that a split or a merge moves brings its tags along: they are not new
/// to it, so the value left behind, or gone, is not replaced by the default.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_tag_moved_by_a_split_or_a_merge_gives_no_default_7857() {
    let f = fixture().await;
    let (pool, mat) = (&f.pool, &f.mat);
    let held = f.block(&f.inline("Dune")).await;
    f.set(&held, "stage", text("final")).await.unwrap();
    let below = BlockId::new();
    f.refs(split_block_inner(
        pool,
        DEV,
        mat,
        SplitBlockRequest {
            block_id: held.clone(),
            new_block_id: below.clone(),
            before: String::new(),
            after: f.inline("Dune"),
            base_text: None,
        },
    ))
    .await;
    assert_eq!(f.stage(&held).await, some("final"));
    assert_eq!(f.stage(&below).await, None, "the tag moved here");

    let above = f.block("above").await;
    f.refs(merge_blocks_inner(
        pool,
        DEV,
        mat,
        MergeBlocksRequest {
            block_id: below,
            into_id: above.clone(),
            merged_text: f.inline("above Dune"),
            base_text: None,
        },
    ))
    .await;
    assert_eq!(f.stage(&above).await, None);
}

/// `Book` is the parent of `book/novel`, as tag names compare.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_parent_is_found_whatever_its_case_7857() {
    let f = fixture().await;
    let film = f.tag("Film").await;
    f.gives(&film, &["stage"], r#"{"stage":"final"}"#).await;
    let short = f.tag("film/short").await;
    let block = f.block("Night").await;
    f.attach(&block, &short).await;
    assert_eq!(f.stage(&block).await, some("final"));
}

/// A duplicate is the block as it is: one whose value was taken off has a copy
/// without it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_duplicate_gets_no_default_7857() {
    let f = fixture().await;
    let block = f.block(&f.inline("Dune")).await;
    delete_property_inner(&f.pool, DEV, &f.mat, block.as_str().into(), "stage".into())
        .await
        .unwrap();
    duplicate_block_inner(&f.pool, DEV, &f.mat, block.clone())
        .await
        .unwrap();
    settle(&f.mat).await;
    let copies: Vec<String> = sqlx::query_scalar("SELECT id FROM blocks WHERE content = ?")
        .bind(f.inline("Dune"))
        .fetch_all(&f.pool)
        .await
        .unwrap();
    assert_eq!(copies.len(), 2);
    for copy in copies {
        assert_eq!(f.stage(&BlockId::from_trusted(&copy)).await, None);
    }
}

/// Two devices that tag one block while apart end with one value, the same on
/// both.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn two_devices_that_tag_one_block_apart_end_with_one_value_7857() {
    use agaric_engine::loro::doc_key::DocKey;
    use agaric_sync::sync_protocol::loro_sync::{apply_remote, prepare_outgoing};

    async fn ship(from: &Fixture, to: &Fixture) {
        settle(&from.mat).await;
        let registry = &from.mat.loro_state().registry;
        let msg = prepare_outgoing(&from.pool, registry, &DocKey::vault(), from.dev, None)
            .await
            .unwrap();
        apply_remote(&to.pool, &to.mat.loro_state().registry, to.dev, msg)
            .await
            .unwrap();
        settle(&to.mat).await;
    }

    let a = fixture().await;
    a.define("shelf", "text", None, false).await;
    a.gives(
        &a.book,
        &["stage", "shelf"],
        r#"{"stage":"draft","shelf":"A"}"#,
    )
    .await;
    let block = a.block("Dune").await;
    let (pool, dir) = test_pool().await;
    let b = Fixture {
        mat: Materializer::new(pool.clone()),
        pool,
        dir,
        dev: "device-B",
        space: a.space.clone(),
        book: a.book.clone(),
        novel: a.novel.clone(),
        page: a.page.clone(),
    };
    ship(&a, &b).await;
    let writes = b.writes(&block, "stage").await;
    assert_eq!(b.stage(&block).await, None);

    a.attach(&block, &a.book).await;
    b.attach(&block, &b.book).await;
    assert_eq!(b.stage(&block).await, some("draft"), "b's own tagging");
    b.set(&block, "stage", text("final")).await.unwrap();
    ship(&a, &b).await;
    ship(&b, &a).await;
    ship(&a, &b).await;

    for dev in [&a, &b] {
        assert_eq!(dev.value(&block, "shelf").await, some("A"), "{}", dev.dev);
        let rows = get_properties_inner(&dev.pool, block.clone())
            .await
            .unwrap();
        assert_eq!(rows.len(), 2, "one value per key on {}", dev.dev);
    }
    assert_eq!(a.stage(&block).await, b.stage(&block).await);
    assert_eq!(
        b.writes(&block, "stage").await,
        writes + 2,
        "none by the sync"
    );
}
