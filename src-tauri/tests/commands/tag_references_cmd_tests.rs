//! The tags whose pages a page-reference key takes (`tag_referenced_by`).
//!
//! Every fixture is built through the production commands and settled.

use super::prelude::*;
use agaric_store::op::{PropertyDefState, PropertyList, PropertyListItem, PropertyValueFields};
use agaric_store::space::SpaceId;

struct Fixture {
    pool: SqlitePool,
    mat: Materializer,
    _dir: tempfile::TempDir,
    space: String,
}

async fn fixture() -> Fixture {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let space = create_space_inner(&pool, DEV, &mat, "S".into(), None)
        .await
        .unwrap()
        .into_string();
    Fixture {
        pool,
        mat,
        _dir,
        space,
    }
}

impl Fixture {
    async fn tag(&self, name: &str, space: &str) -> BlockId {
        create_block_inner_with_space(
            &self.pool,
            DEV,
            &self.mat,
            "tag".into(),
            name.into(),
            None,
            None,
            &SpaceScope::Active(SpaceId::from_trusted(space)),
            None,
        )
        .await
        .unwrap()
        .id
    }

    async fn takes(&self, tag: &BlockId, keys: &[&str]) -> Result<(), AppError> {
        let items = keys.iter().map(|k| PropertyListItem::Text((*k).into()));
        self.set(
            tag,
            "tag_referenced_by",
            PropertyValueFields {
                value_list: Some(PropertyList(items.collect())),
                ..Default::default()
            },
        )
        .await
    }

    async fn set(
        &self,
        block: &BlockId,
        key: &str,
        value: PropertyValueFields,
    ) -> Result<(), AppError> {
        let id = block.as_str().into();
        set_property_list_inner(&self.pool, DEV, &self.mat, id, key.into(), value)
            .await
            .map(|_| ())
    }

    async fn page(&self, title: &str, tag: Option<&BlockId>) -> BlockId {
        let (title, space) = (title.to_owned(), self.space.clone());
        let page = create_page_in_space_inner(&self.pool, DEV, &self.mat, None, title, space)
            .await
            .unwrap();
        if let Some(tag) = tag {
            add_tag_inner(&self.pool, DEV, &self.mat, page.clone(), tag.clone())
                .await
                .unwrap();
        }
        page
    }

    /// Each tag `key` takes by name, with its pages.
    async fn classes(&self, key: &str) -> Vec<(String, Vec<String>)> {
        settle(&self.mat).await;
        list_reference_classes_inner(&self.pool, &self.space, key)
            .await
            .unwrap()
            .into_iter()
            .map(|class| (class.name, class.page_ids))
            .collect()
    }
}

fn text(text: &str) -> PropertyValueFields {
    PropertyValueFields {
        value_text: Some(text.into()),
        ..Default::default()
    }
}

fn ids(pages: &[&BlockId]) -> Vec<String> {
    pages.iter().map(|page| page.as_str().to_owned()).collect()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_key_takes_the_live_pages_of_its_tag_and_its_nested_ones_7857() {
    let f = fixture().await;
    let person = f.tag("Person", &f.space).await;
    let writer = f.tag("person/writer", &f.space).await;
    let personal = f.tag("personal", &f.space).await;
    assert_eq!(f.classes("author").await, vec![], "no tag lists the key");
    f.takes(&person, &["author", "editor"]).await.unwrap();

    let frank = f.page("Frank", Some(&person)).await;
    let ursula = f.page("Ursula", Some(&writer)).await;
    f.page("Diary", Some(&personal)).await;
    f.page("Plain", None).await;
    let inline = f
        .page(&format!("Octavia #[{}]", person.as_str()), None)
        .await;
    let block = append_child(&f.pool, &f.mat, &frank, "a note").await;
    add_tag_inner(&f.pool, DEV, &f.mat, block, person.clone())
        .await
        .unwrap();
    let gone = f.page("Gone", Some(&person)).await;
    delete_block_inner(&f.pool, DEV, &f.mat, gone)
        .await
        .unwrap();
    let form = f.page("Form", Some(&person)).await;
    f.set(&form, "template", text("true")).await.unwrap();
    let view = f.page("View", Some(&person)).await;
    f.set(&view, "saved_view", text("{}")).await.unwrap();

    let found = vec![("Person".to_owned(), ids(&[&frank, &ursula, &inline]))];
    assert_eq!(f.classes("author").await, found);
    assert_eq!(f.classes("editor").await, found);
    assert_eq!(f.classes("auth").await, vec![]);

    delete_block_inner(&f.pool, DEV, &f.mat, person)
        .await
        .unwrap();
    assert_eq!(f.classes("author").await, vec![], "a tag in the Trash");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_key_takes_tags_of_its_own_space_by_name_7857() {
    let f = fixture().await;
    let other = create_space_inner(&f.pool, DEV, &f.mat, "Other".into(), None)
        .await
        .unwrap()
        .into_string();
    let foreign = f.tag("agent", &other).await;
    f.takes(&foreign, &["author"]).await.unwrap();
    let person = f.tag("Person", &f.space).await;
    let group = f.tag("group", &f.space).await;
    for tag in [&person, &group] {
        f.takes(tag, &["author"]).await.unwrap();
    }
    let page = f.page("Band", Some(&group)).await;
    let none = Vec::new();
    assert_eq!(
        f.classes("author").await,
        vec![
            ("group".to_owned(), ids(&[&page])),
            ("Person".to_owned(), none)
        ]
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_tag_is_referenced_by_user_keys_alone_7857() {
    let f = fixture().await;
    let person = f.tag("person", &f.space).await;
    for key in ["due_date", "tag_properties"] {
        let refused = f.takes(&person, &[key]).await;
        assert!(
            matches!(&refused, Err(AppError::Validation { message, .. })
                if message.contains("'tag_referenced_by' lists property keys")),
            "{key}: {refused:?}"
        );
    }
    assert!(
        f.set(&person, "tag_referenced_by", text("author"))
            .await
            .is_err()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_renamed_key_takes_the_same_pages_7857() {
    let f = fixture().await;
    f.define(&f.space, "author", false, "ref").await;
    let person = f.tag("person", &f.space).await;
    f.takes(&person, &["author"]).await.unwrap();
    let (old, new) = ("author".to_owned(), "writer".to_owned());
    rename_property_key_inner(&f.pool, DEV, &f.mat, &f.space, old, new)
        .await
        .unwrap();
    assert_eq!(f.classes("author").await, vec![]);
    assert_eq!(
        f.classes("writer").await,
        vec![("person".to_owned(), vec![])]
    );
}

impl Fixture {
    async fn define(&self, space: &str, key: &str, multiple: bool, value_type: &str) {
        let state = PropertyDefState {
            value_type: value_type.into(),
            options: None,
            multiple,
            description: None,
        };
        let key = key.to_owned();
        create_property_def_state_inner(&self.pool, DEV, &self.mat, space, key, state)
            .await
            .unwrap();
    }

    async fn hold(&self, block: &BlockId, key: &str, page: &BlockId) {
        let value = PropertyValueFields {
            value_ref: Some(page.clone()),
            ..Default::default()
        };
        self.set(block, key, value).await.unwrap();
    }

    /// Each key under which `page` is a value, with the tags that list it.
    async fn referencing(&self, page: &BlockId) -> Vec<(String, Vec<String>)> {
        settle(&self.mat).await;
        list_referencing_keys_inner(&self.pool, page.clone())
            .await
            .unwrap()
            .into_iter()
            .map(|held| (held.key, held.tags))
            .collect()
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_page_knows_the_keys_that_hold_it_7857() {
    let f = fixture().await;
    for key in [
        "author", "reviewer", "viewer", "owner", "lender", "guest", "host",
    ] {
        f.define(&f.space, key, false, "ref").await;
    }
    f.define(&f.space, "editors", true, "ref").await;
    f.define(&f.space, "mentions", true, "text").await;
    let list = |items: &[&str]| PropertyValueFields {
        value_list: Some(PropertyList(
            items
                .iter()
                .map(|i| PropertyListItem::Text((*i).into()))
                .collect(),
        )),
        ..Default::default()
    };
    let other = create_space_inner(&f.pool, DEV, &f.mat, "Other".into(), None)
        .await
        .unwrap()
        .into_string();
    f.define(&other, "lender", false, "ref").await;
    for (tag, space) in [
        ("Book", &f.space),
        ("article", &f.space),
        ("old", &f.space),
        ("zine", &other),
    ] {
        let id = f.tag(tag, space).await;
        f.set(&id, "tag_properties", list(&["author"]))
            .await
            .unwrap();
        if tag == "old" {
            delete_block_inner(&f.pool, DEV, &f.mat, id).await.unwrap();
        }
    }
    let frank = f.page("Frank", None).await;
    assert_eq!(f.referencing(&frank).await, vec![], "no value holds it");

    let dune = f.page("Dune", None).await;
    f.hold(&dune, "author", &frank).await;
    let note = append_child(&f.pool, &f.mat, &dune, "a note").await;
    f.set(&note, "editors", list(&[dune.as_str(), frank.as_str()]))
        .await
        .unwrap();
    let journal = f.page("Journal template", None).await;
    f.set(&journal, "journal-template", text("true"))
        .await
        .unwrap();
    let plain = append_child(&f.pool, &f.mat, &journal, "not a task").await;
    f.hold(&plain, "host", &frank).await;
    // Not one of these holds it where a query would list it.
    f.set(&note, "mentions", list(&[frank.as_str()]))
        .await
        .unwrap();
    let form = f.page("Form", None).await;
    f.hold(&form, "reviewer", &frank).await;
    f.set(&form, "template", text("true")).await.unwrap();
    let task = append_child(&f.pool, &f.mat, &journal, "a task").await;
    f.set(&task, "todo_state", text("TODO")).await.unwrap();
    f.hold(&task, "guest", &frank).await;
    let view = f.page("View", None).await;
    f.hold(&view, "viewer", &frank).await;
    f.set(&view, "saved_view", text("{}")).await.unwrap();
    let loan = f.page("Loan", None).await;
    f.hold(&loan, "lender", &frank).await;
    move_blocks_to_space_inner(&f.pool, DEV, &f.mat, vec![loan], other.clone(), &[])
        .await
        .unwrap();
    let gone = f.page("Gone", None).await;
    f.hold(&gone, "owner", &frank).await;
    delete_block_inner(&f.pool, DEV, &f.mat, gone)
        .await
        .unwrap();

    let names = |tags: &[&str]| tags.iter().map(|t| (*t).to_owned()).collect::<Vec<_>>();
    assert_eq!(
        f.referencing(&frank).await,
        vec![
            ("author".to_owned(), names(&["article", "Book"])),
            ("editors".to_owned(), names(&[])),
            ("host".to_owned(), names(&[])),
        ]
    );
    assert_eq!(
        f.referencing(&dune).await,
        vec![("editors".to_owned(), names(&[]))]
    );
}
