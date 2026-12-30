//! How a markdown surface reads a block's `key:: value` lines against the
//! property definitions: a key names the reserved key or definition it
//! folds to, and a value a definition refuses is kept as text by an
//! import and a paste, and refuses an Edit as Markdown save. Under a
//! key that holds a list, a line's value is the list's text
//! (`import::property_list_items`).

use agaric_core::date_validation::read_datetime;
use agaric_engine::block_ops::PropertyDeclaration;

use super::*;

/// The property definitions, and the values written under a `ref`-declared
/// key, of one import, paste, duplicate or source save, read once before
/// anything is written.
pub(super) struct PropertyLines {
    mode: PropertyWrite,
    declarations: HashMap<String, PropertyDeclaration>,
    /// Each folded key's definitions.
    spellings: HashMap<String, Vec<String>>,
    /// Each ref value's block id, or why it names none.
    refs: HashMap<String, Result<String, String>>,
    /// The key each canonical `key:: value` line of a source buffer was typed
    /// with, when it was typed otherwise, to name the line by.
    typed: HashMap<(String, String), String>,
    /// The `(holder, key, list text)` triples that write a list though no
    /// definition says the key holds one: a front matter YAML list's,
    /// and in a copy each list the copied blocks held ([`Self::note_list`]).
    /// The holder is `None` for the front matter, else the copied block's id.
    listed: HashSet<(Option<String>, String, String)>,
}

/// Whose `key:: value` line [`PropertyLines::read`] reads: the front matter's,
/// or a block's, by the id it carries in the text when it carries one. A list
/// noted for one holder is never read as a list for another.
#[derive(Clone, Copy)]
pub(super) enum HeldBy<'a> {
    FrontMatter,
    Block(Option<&'a str>),
}

impl HeldBy<'_> {
    /// The holder [`PropertyLines::listed`] names, or `None` for a block that
    /// carries no id and so was noted for no list.
    fn listed_as(self) -> Option<Option<String>> {
        match self {
            Self::FrontMatter => Some(None),
            Self::Block(id) => id.map(|id| Some(id.to_owned())),
        }
    }
}

impl PropertyLines {
    /// Read the definitions of `space_id`, the space the blocks are written
    /// in; with none, the built-ins only. A surface that writes typed
    /// values resolves its ref values next ([`Self::resolve_refs`]); a copy
    /// writes back the ids a block held.
    pub(super) async fn load(
        conn: &mut sqlx::SqliteConnection,
        space_id: Option<&str>,
        mode: PropertyWrite,
    ) -> Result<Self, AppError> {
        let rows = sqlx::query!(
            r#"SELECT key AS "key!", value_type, options, multiple AS "multiple: bool"
               FROM property_definitions WHERE space_id = ?"#,
            space_id,
        )
        .fetch_all(&mut *conn)
        .await?;
        let declarations: HashMap<String, PropertyDeclaration> = rows
            .into_iter()
            .map(|row| {
                let declaration = PropertyDeclaration {
                    value_type: row.value_type,
                    options: row.options,
                    multiple: row.multiple,
                };
                (row.key, declaration)
            })
            .chain(
                agaric_store::op::BUILTIN_PROPERTY_DEFS
                    .iter()
                    .map(|def| (def.key.to_owned(), def.into())),
            )
            .collect();
        let mut spellings: HashMap<String, Vec<String>> = HashMap::new();
        for key in declarations.keys() {
            spellings
                .entry(import::fold_property_key(key))
                .or_default()
                .push(key.clone());
        }
        Ok(Self {
            mode,
            declarations,
            spellings,
            refs: HashMap::new(),
            typed: HashMap::new(),
            listed: HashSet::new(),
        })
    }

    /// Whether a value its definition refuses is kept as text, as an import
    /// does, where an edited buffer's refuses the save.
    pub(super) fn keeps_refused(&self) -> bool {
        self.mode == PropertyWrite::Import
    }

    /// [`Self::load`] in the space `block_id` belongs to.
    pub(super) async fn load_for_block(
        conn: &mut sqlx::SqliteConnection,
        block_id: &BlockId,
        mode: PropertyWrite,
    ) -> Result<Self, AppError> {
        let space = agaric_store::space::resolve_block_space(&mut *conn, block_id).await?;
        Self::load(conn, space.as_ref().map(SpaceId::as_str), mode).await
    }

    /// Resolve in `space_id` the values `properties` write under a
    /// `ref`-declared key.
    pub(super) async fn resolve_refs<'a>(
        &mut self,
        conn: &mut sqlx::SqliteConnection,
        space_id: Option<&str>,
        properties: impl IntoIterator<Item = &'a (String, String)>,
    ) -> Result<(), AppError> {
        let mut names: Vec<String> = Vec::new();
        for (key, value) in properties {
            match self.declarations.get(&self.canonical_key(key)) {
                Some(declared) if declared.value_type != "ref" => {}
                Some(declared) if declared.multiple => names.extend(
                    import::property_list_items(value)
                        .iter()
                        .map(|item| ref_name(item).to_owned()),
                ),
                Some(_) => names.push(ref_name(value).to_owned()),
                None => {}
            }
        }
        self.refs = resolve_ref_values(conn, space_id, names).await?;
        Ok(())
    }

    /// The titles ref values name that no page holds, as [`Self::resolve_refs`]
    /// found them.
    pub(super) fn missing_titles(&self) -> Vec<String> {
        let mut titles: Vec<String> = self
            .refs
            .iter()
            .filter(|(name, found)| found.is_err() && BlockId::from_string(name.as_str()).is_err())
            .map(|(name, _)| name.clone())
            .collect();
        titles.sort();
        titles
    }

    /// Name `id` as what the ref value `name` refers to.
    pub(super) fn name_ref(&mut self, name: String, id: String) {
        self.refs.insert(name, Ok(id));
    }

    /// The key `typed` names: the one definition it folds to, the
    /// built-in ones included. Two that fold alike are never guessed
    /// between, and a key none folds to is a custom key: both stay as typed.
    pub(super) fn canonical_key(&self, typed: &str) -> String {
        match self
            .spellings
            .get(&import::fold_property_key(typed))
            .map(Vec::as_slice)
        {
            Some([single]) => single.clone(),
            _ => typed.to_string(),
        }
    }

    /// Give each of `blocks`' properties its [`Self::canonical_key`], except a
    /// key the block with its anchor in `held` holds as written: keys were
    /// stored as typed before they folded to a definition, so that line is that
    /// property. A `key::` line with no value clears a key the block holds; for
    /// any other key
    /// it clears nothing, so it is what the user typed and stays as text in
    /// the block.
    pub(super) fn canonicalize(
        &mut self,
        blocks: &mut [import::ParsedBlock],
        held: &[import::ParsedBlock],
    ) {
        let held: HashSet<(&str, &str)> = held
            .iter()
            .filter_map(|block| Some((block.block_anchor.as_deref()?, &block.properties)))
            .flat_map(|(anchor, properties)| {
                properties
                    .iter()
                    .map(move |(key, _)| (anchor, key.as_str()))
            })
            .collect();
        for block in blocks {
            let anchor = block.block_anchor.as_deref().unwrap_or_default();
            for (typed, value) in std::mem::take(&mut block.properties) {
                if held.contains(&(anchor, typed.as_str())) {
                    block.properties.push((typed, value));
                    continue;
                }
                let key = self.canonical_key(&typed);
                if value.is_empty() && !held.contains(&(anchor, key.as_str())) {
                    push_text_line(&mut block.content, &format!("{typed}::"));
                    continue;
                }
                if key != typed {
                    self.typed.insert((key.clone(), value.clone()), typed);
                }
                block.properties.push((key, value));
            }
        }
    }

    /// The `key:: value` line a source buffer wrote for canonical `key`, as
    /// the user typed it.
    pub(super) fn typed_line(&self, key: &str, value: &str) -> String {
        let pair = (key.to_owned(), value.to_owned());
        let typed = self.typed.get(&pair).map_or(key, String::as_str);
        format!("{typed}:: {value}")
    }

    /// The declaration `key` is written under. A copy writes back values a
    /// block held, so options the key has since narrowed are not checked.
    pub(super) fn declaration(&self, key: &str) -> Option<PropertyDeclaration> {
        let mut declaration = self.declarations.get(key).cloned()?;
        if self.mode == PropertyWrite::Copy {
            declaration.options = None;
        }
        Some(declaration)
    }

    fn is_ref(&self, key: &str) -> bool {
        self.declarations
            .get(key)
            .is_some_and(|declaration| declaration.value_type == "ref")
    }

    /// The block a ref value names: a copy's is the id it held; any other is
    /// a block id or a page title in the space ([`Self::resolve_refs`]).
    fn ref_id(&self, value: &str) -> Result<String, String> {
        if self.mode == PropertyWrite::Copy {
            return Ok(value.to_string());
        }
        let found = self.refs.get(ref_name(value)).cloned();
        found.unwrap_or_else(|| Err(format!("'{value}' names no block")))
    }

    /// The list `value` writes under a key declared to hold one of
    /// `value_type` items: a ref item as a single ref value is read, a number
    /// item by the number rule, any other as its text.
    fn read_list(&self, value: &str, value_type: &str) -> Result<PropertyValueFields, String> {
        let items = import::property_list_items(value)
            .into_iter()
            .map(|item| match value_type {
                "ref" => self.ref_id(&item).map(PropertyListItem::Text),
                "number" => Ok(item
                    .trim()
                    .parse()
                    .map_or(PropertyListItem::Text(item), PropertyListItem::Num)),
                // One the reader does not read stays as written, and the
                // definition refuses it.
                "datetime" => Ok(PropertyListItem::Text(
                    read_datetime(item.trim(), &chrono::Local).map_or(item, |read| read.canonical),
                )),
                _ => Ok(PropertyListItem::Text(item)),
            })
            .collect::<Result<Vec<_>, _>>()?;
        if items.is_empty() {
            return Err("it has no value".to_string());
        }
        Ok(PropertyValueFields {
            value_list: Some(PropertyList(items)),
            ..Default::default()
        })
    }

    /// Read `text`, the text of `items` ([`import::write_property_list`]),
    /// under `key` of `held_by` as the list it is, whether or not the key is
    /// declared to hold one: a YAML list in front matter, or a list a copied
    /// block held.
    pub(super) fn note_list(&mut self, held_by: HeldBy<'_>, key: String, text: String) {
        if let Some(holder) = held_by.listed_as() {
            self.listed.insert((holder, key, text));
        }
    }

    /// The value `value` is written as under `key`, a canonical key, or why
    /// its definition refuses it. A list [`Self::note_list`] names is a list
    /// under an undeclared key, but one the app keeps for itself, and under a
    /// key that holds one value its items joined by `, `, as a list's text
    /// was before lists.
    pub(super) fn read(
        &self,
        held_by: HeldBy<'_>,
        key: &str,
        value: &str,
    ) -> Result<PropertyValueFields, String> {
        let declaration = self.declarations.get(key);
        let listed = || {
            held_by.listed_as().is_some_and(|holder| {
                self.listed
                    .contains(&(holder, key.to_owned(), value.to_owned()))
            })
        };
        if declaration.is_none_or(|d| !d.multiple) && listed() {
            if declaration.is_some() || agaric_store::op::is_internal_property_key(key) {
                return self.read_value(key, &import::property_list_items(value).join(", "));
            }
            return self.read_list(value, "text");
        }
        self.read_value(key, value)
    }

    /// Whether `one` and `other` are one value under `key`, as `A` and `1` are
    /// one priority.
    pub(super) fn read_alike(
        &self,
        held_by: HeldBy<'_>,
        key: &str,
        one: &str,
        other: &str,
    ) -> bool {
        let read = self.read(held_by, key, one);
        read.is_ok() && read == self.read(held_by, key, other)
    }

    /// `value` names seconds that a `datetime` key does not keep:
    /// [`Self::read`] drops them, and an import says so.
    pub(super) fn drops_seconds(&self, key: &str, value: &str) -> bool {
        let dropped = |text: &str| {
            read_datetime(text.trim(), &chrono::Local).is_some_and(|read| read.seconds_dropped)
        };
        match self.declarations.get(key) {
            Some(d) if d.value_type == "datetime" && d.multiple => {
                import::property_list_items(value)
                    .iter()
                    .any(|item| dropped(item))
            }
            Some(d) if d.value_type == "datetime" => dropped(value),
            _ => false,
        }
    }

    /// `value` in the spelling of the option of `declaration` it equals ignoring
    /// case, else as it is.
    fn option_spelling(declaration: Option<&PropertyDeclaration>, value: String) -> String {
        let options = declaration.and_then(|declared| declared.options.as_deref());
        let options: Vec<String> = options
            .and_then(|json| serde_json::from_str(json).ok())
            .unwrap_or_default();
        if options.contains(&value) {
            return value;
        }
        let folded = value.to_lowercase();
        let same = |option: &String| option.to_lowercase() == folded;
        options.into_iter().find(same).unwrap_or(value)
    }

    /// [`Self::read`] of a value no list text names.
    fn read_value(&self, key: &str, value: &str) -> Result<PropertyValueFields, String> {
        let declaration = self.declaration(key);
        let value_type = declaration.as_ref().map(|d| d.value_type.as_str());
        let fields = |args: agaric_engine::block_ops::TypedPropertyArgs| PropertyValueFields {
            value_text: args.0,
            value_num: args.1,
            value_date: args.2,
            value_ref: args.3.map(BlockId::from),
            value_bool: args.4,
            value_list: None,
        };
        if let Some(declared) = declaration.as_ref().filter(|d| d.multiple) {
            let mut list = self.read_list(value, &declared.value_type)?;
            if self.mode != PropertyWrite::Copy {
                for item in list.value_list.iter_mut().flat_map(|items| &mut items.0) {
                    if let PropertyListItem::Text(text) = item {
                        *text = Self::option_spelling(Some(declared), std::mem::take(text));
                    }
                }
                agaric_engine::block_ops::check_property_fields(key, list.clone(), Some(declared))
                    .map_err(refusal)?;
            }
            return Ok(list);
        }
        if self.mode == PropertyWrite::Copy {
            return Ok(fields(match value_type {
                Some("ref") => (None, None, None, Some(value.to_string()), None),
                _ => agaric_engine::block_ops::typed_property_args_for_registry_value(
                    key,
                    value.to_string(),
                    value_type,
                ),
            }));
        }
        if value.trim().is_empty() {
            return Err("it has no value".to_string());
        }
        if key == "repeat" {
            agaric_engine::recurrence::validate_repeat_rule(value).map_err(refusal)?;
        }
        let value = match (self.mode, key) {
            (PropertyWrite::Import, "priority") => import_priority_value(value),
            _ => value.to_string(),
        };
        let value = Self::option_spelling(declaration.as_ref(), value);
        let args = if value_type == Some("ref") {
            (None, None, None, Some(self.ref_id(&value)?), None)
        } else {
            agaric_engine::block_ops::typed_property_args_for_registry_value(key, value, value_type)
        };
        agaric_engine::block_ops::check_property_value(key, &args, declaration.as_ref())
            .map_err(refusal)?;
        Ok(fields(args))
    }

    /// Give each of `blocks`' properties its canonical key, and keep each line
    /// whose value [`Self::read`] refuses as text, as it was written at the end
    /// of its block, with one warning naming it. A refused ref value
    /// names no one page, so its `[[` is escaped: the name pass neither creates
    /// that page nor warns again.
    pub(super) fn keep_refused_as_text(
        &self,
        blocks: &mut [import::ParsedBlock],
        warnings: &mut Vec<String>,
    ) {
        for block in blocks {
            for (typed, value) in std::mem::take(&mut block.properties) {
                let key = self.canonical_key(&typed);
                let held_by = HeldBy::Block(block.block_anchor.as_deref());
                let Err(reason) = self.read(held_by, &key, &value) else {
                    if self.drops_seconds(&key, &value) {
                        warnings.push(seconds_dropped(&format!("{typed}:: {value}")));
                    }
                    block.properties.push((key, value));
                    continue;
                };
                let line = self.typed_line(&typed, &value);
                warnings.push(format!("`{line}` was kept as text: {reason}"));
                let text = if self.is_ref(&key) {
                    escape_page_links(&line)
                } else {
                    line
                };
                push_text_line(&mut block.content, &text);
            }
        }
    }
}

/// The warning for `line`, a property whose datetime value named seconds.
pub(super) fn seconds_dropped(line: &str) -> String {
    format!("`{line}` was read to the minute: a datetime keeps no seconds")
}

/// Append `line` to `content` as a line of its own.
fn push_text_line(content: &mut String, line: &str) {
    if !content.is_empty() {
        content.push('\n');
    }
    content.push_str(line);
}

/// `text` with each `[[` that opens a page link escaped. A `[[`
/// is escaped already when the text between it and the `[[` before it ends in
/// an odd run of backslashes.
pub(super) fn escape_page_links(text: &str) -> String {
    let mut escaped = String::with_capacity(text.len() + 2);
    let mut before: Option<&str> = None;
    for piece in text.split("[[") {
        if let Some(before) = before {
            if !is_escaped(before, before.len()) {
                escaped.push('\\');
            }
            escaped.push_str("[[");
        }
        escaped.push_str(piece);
        before = Some(piece);
    }
    escaped
}

/// A validation error as the reason a line is refused.
fn refusal(err: AppError) -> String {
    match err {
        AppError::Validation { message, .. } => message,
        other => other.to_string(),
    }
}

/// The name a ref value is written as: `[[Title]]` less its brackets, or the
/// value.
fn ref_name(value: &str) -> &str {
    let value = value.trim();
    value
        .strip_prefix("[[")
        .and_then(|name| name.strip_suffix("]]"))
        .map_or(value, str::trim)
}

/// What each of `names` refers to: a block id is the live block,
/// unless it is in a space other than `space_id`; anything else is the title
/// of a page in `space_id` by the link rule (the title under `name_key`, then
/// an alias; where several pages hold it, the lowest id).
async fn resolve_ref_values(
    conn: &mut sqlx::SqliteConnection,
    space_id: Option<&str>,
    names: Vec<String>,
) -> Result<HashMap<String, Result<String, String>>, AppError> {
    let (ids, titles): (Vec<String>, Vec<String>) = names
        .into_iter()
        .partition(|name| BlockId::from_string(name).is_ok_and(|id| id.as_str() == name));
    let mut resolved = HashMap::new();
    if !ids.is_empty() {
        let ids_json = serde_json::to_string(&ids)?;
        let rows = sqlx::query!(
            r#"SELECT b.id AS "id!", COALESCE(b.space_id, p.space_id) AS "space_id?: String"
               FROM blocks b
               LEFT JOIN blocks p ON p.id = b.page_id AND p.deleted_at IS NULL
               WHERE b.id IN (SELECT value FROM json_each(?1))
                 AND b.deleted_at IS NULL"#,
            ids_json,
        )
        .fetch_all(&mut *conn)
        .await?;
        let live: HashMap<String, Option<String>> =
            rows.into_iter().map(|row| (row.id, row.space_id)).collect();
        for id in ids {
            let outcome = match live.get(&id) {
                None => Err(format!("'{id}' is not the id of a live block")),
                Some(Some(target)) if space_id.is_some_and(|space| space != target) => {
                    Err(format!("'{id}' is a block of another space"))
                }
                Some(_) => Ok(id.clone()),
            };
            resolved.insert(id, outcome);
        }
    }
    let matches = match space_id {
        Some(space) if !titles.is_empty() => {
            snapshot_page_link_matches(conn, space, &titles).await?
        }
        _ => LinkMatches::default(),
    };
    for title in titles {
        let outcome = matches
            .find(&title)
            .map(str::to_owned)
            .ok_or_else(|| format!("no page is titled '{title}' in this space"));
        resolved.insert(title, outcome);
    }
    Ok(resolved)
}

/// A text value `set_property` writes under `key` on `block_id`, as
/// `(value_text, value_ref)`: under a `ref` definition, the block a live block
/// id, `[[Title]]` or a title of a page in the block's space names, as a typed
/// `key:: value` line reads it; under any other key, the text.
///
/// # Errors
///
/// [`AppError::Validation`] naming why a ref value names no block.
pub(crate) async fn read_typed_ref(
    conn: &mut sqlx::SqliteConnection,
    block_id: &str,
    key: &str,
    text: String,
) -> Result<(Option<String>, Option<String>), AppError> {
    let block = BlockId::from_trusted(block_id);
    let space = agaric_store::space::resolve_block_space(&mut *conn, &block).await?;
    let space_id = space.as_ref().map(SpaceId::as_str);
    let declared =
        agaric_engine::block_ops::property_declaration(&mut *conn, space_id, key).await?;
    if declared.is_none_or(|declaration| declaration.value_type != "ref") {
        return Ok((Some(text), None));
    }
    let name = ref_name(&text);
    let id = resolve_ref_values(conn, space_id, vec![name.to_owned()])
        .await?
        .remove(name)
        .expect("resolve_ref_values answers each name it is given")
        .map_err(AppError::validation)?;
    Ok((None, Some(id)))
}

/// Replace each item of `list`, written under a `ref` definition that holds a
/// list on `block_id`, that is not a block id by the block its `[[Title]]` or
/// title names in the block's space ([`read_typed_ref`]).
///
/// # Errors
///
/// [`AppError::Validation`] naming why an item names no block.
pub(crate) async fn read_typed_ref_list(
    conn: &mut sqlx::SqliteConnection,
    block_id: &str,
    list: &mut PropertyList,
) -> Result<(), AppError> {
    let is_id = |text: &str| BlockId::from_string(text).is_ok_and(|id| id.as_str() == text);
    let names: Vec<String> = list
        .texts()
        .filter(|text| !is_id(text))
        .map(|text| ref_name(text).to_owned())
        .collect();
    if names.is_empty() {
        return Ok(());
    }
    let block = BlockId::from_trusted(block_id);
    let space = agaric_store::space::resolve_block_space(&mut *conn, &block).await?;
    let space_id = space.as_ref().map(SpaceId::as_str);
    let resolved = resolve_ref_values(conn, space_id, names).await?;
    for item in &mut list.0 {
        let PropertyListItem::Text(text) = item else {
            continue;
        };
        if is_id(text) {
            continue;
        }
        let found = resolved.get(ref_name(text)).cloned();
        *text = found
            .expect("resolve_ref_values answers each name it is given")
            .map_err(AppError::validation)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Each `[[` an odd backslash run does not already escape gains
    /// one, after multi-byte text and back to back alike.
    #[test]
    fn each_unescaped_page_link_opener_is_escaped() {
        assert_eq!(
            escape_page_links(r"é [[日本]] \[[a]] 🙂[[[[b]] \\[[c]]"),
            r"é \[[日本]] \[[a]] 🙂\[[\[[b]] \\\[[c]]"
        );
        assert_eq!(escape_page_links("ü"), "ü");
    }
}
