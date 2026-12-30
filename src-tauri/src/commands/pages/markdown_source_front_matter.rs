//! The page's own properties in its source buffer: the YAML front
//! matter the buffer opens with, the export's form, or Logseq's `key:: value`
//! lines above its first bullet. A save writes what they changed from the
//! source the edit started from, as the property drawer, the alias list and
//! the tag picker write them.

use super::*;
use crate::commands::tags::remove_tag_in_tx;

/// A page's properties, aliases and tags as its front matter writes them,
/// each property under the key it is written as, a YAML list's value its
/// items' text ([`frontmatter_values`]).
#[derive(Clone, Default)]
pub(super) struct FrontMatter {
    properties: Vec<(String, String)>,
    /// The keys of `properties` written as a YAML list.
    lists: HashSet<String>,
    aliases: Vec<String>,
    tags: Vec<String>,
}

impl FrontMatter {
    /// What a source buffer's parse opens with.
    pub(super) fn of(parsed: &import::ParseOutput) -> Self {
        let mut front = Self::default();
        for (key, value) in frontmatter_values(parsed) {
            let items = || -> Vec<String> {
                let items = frontmatter_items(parsed, &key, &value);
                items.into_iter().map(str::to_owned).collect()
            };
            match key.as_str() {
                "aliases" => front.aliases = items(),
                "tags" => front.tags = items(),
                _ => {
                    if parsed.frontmatter_list_items.contains_key(&key) {
                        front.lists.insert(key.clone());
                    }
                    front.properties.push((key, value));
                }
            }
        }
        front
    }
}

/// The front matter a buffer was edited from, and the one it writes: each of
/// the latter's keys names the reserved key or definition it folds to (#5160
/// D13), unless the former holds it as written, as a block's `key::` line is
/// read.
pub(super) struct FrontMatterEdit {
    from: FrontMatter,
    to: FrontMatter,
    /// Each of `to`'s keys as it was typed, and its line.
    typed: HashMap<String, (String, Option<usize>)>,
    /// The lines of a merged file no page property is read from.
    text: Vec<String>,
}

impl FrontMatterEdit {
    /// `parsed`'s front matter as edited from `from`. A merged file's lines
    /// that are no property are kept for [`Self::take_refused`], and with
    /// `keeps` for [`Self::take_text`], where any other save is refused.
    ///
    /// # Errors
    ///
    /// [`AppError::Validation`] naming the first front matter line no page
    /// property is read from, or the second of two keys that name one
    /// property.
    pub(super) fn read(
        parsed: &import::ParseOutput,
        from: FrontMatter,
        keeps: bool,
        lines: &mut PropertyLines,
        warnings: &mut Vec<String>,
    ) -> Result<Self, AppError> {
        let merges = keeps || lines.keeps_refused();
        if let Some((line, why)) = parsed.frontmatter_refusal.as_ref().filter(|_| !merges) {
            return Err(at_line(Some(*line), AppError::validation(why.clone())));
        }
        let mut text = parsed.frontmatter_text.clone();
        let mut to = FrontMatter::of(parsed);
        let mut typed = HashMap::new();
        for (as_typed, value) in std::mem::take(&mut to.properties) {
            let line = parsed.frontmatter_lines.get(as_typed.as_str()).copied();
            let held = from.properties.iter().any(|(held, _)| *held == as_typed);
            let key = if held {
                as_typed.clone()
            } else {
                lines.canonical_key(&as_typed)
            };
            if typed.contains_key(&key) {
                let why = format!("`{key}` is written twice");
                if !merges {
                    return Err(at_line(line, AppError::validation(why)));
                }
                keep_line(&as_typed, &value, &why, &mut text, warnings);
                continue;
            }
            if to.lists.contains(&as_typed) {
                lines.note_list(HeldBy::FrontMatter, key.clone(), value.clone());
            }
            typed.insert(key.clone(), (as_typed, line));
            to.properties.push((key, value));
        }
        Ok(Self {
            from,
            to,
            typed,
            text,
        })
    }

    /// The property values the buffer writes and those it was edited from,
    /// whose ref values the save resolves.
    pub(super) fn values(&self) -> impl Iterator<Item = &(String, String)> {
        self.to.properties.iter().chain(&self.from.properties)
    }

    /// The lines that are no property as the text of a block, or `None` when
    /// there are none ([`front_matter_block`]).
    pub(super) fn take_text(&mut self) -> Option<import::ParsedBlock> {
        front_matter_block(&std::mem::take(&mut self.text))
    }

    /// Take out of a merged file's front matter each value its property
    /// refuses, and return those lines and the ones that are no property as the
    /// text of a block, or `None` when there are none ([`front_matter_block`]).
    /// The property keeps the value the page holds ([`keep_refused`]).
    pub(super) fn take_refused(
        &mut self,
        lines: &PropertyLines,
        warnings: &mut Vec<String>,
    ) -> Option<import::ParsedBlock> {
        let (from, text) = (&self.from, &mut self.text);
        self.to.properties.retain_mut(|(key, value)| {
            let held = from.properties.iter().find(|(held, _)| held == key);
            let held = held.map(|(_, held)| held);
            if value.trim().is_empty() || held == Some(value) {
                return true;
            }
            let by = HeldBy::FrontMatter;
            let refused = lines.read(by, key, value).err();
            if let Some(reason) = &refused {
                keep_line(key, value, reason, text, warnings);
            }
            match held {
                Some(held) if refused.is_some() || lines.read_alike(by, key, held, value) => {
                    value.clone_from(held);
                }
                None if refused.is_some() => return false,
                _ => {}
            }
            true
        });
        front_matter_block(text)
    }

    /// The property writes: each value the buffer changed that the page does
    /// not hold already, and each key the buffer left out that the page still
    /// holds. A key with no value is left out. Of a property changed on both
    /// sides the buffer's value is written; of one that a side deleted and the
    /// other changed, the page's side stays. `warnings` names the value lost.
    ///
    /// # Errors
    ///
    /// [`AppError::Validation`] naming the line of a value its definition
    /// refuses, as the property drawer refuses it.
    fn property_changes(
        &self,
        now: &FrontMatter,
        lines: &PropertyLines,
        warnings: &mut Vec<String>,
    ) -> Result<PropertyChanges, AppError> {
        let (from, to, now) = (valued(&self.from), valued(&self.to), valued(now));
        let mut changes = PropertyChanges::default();
        for (&key, &value) in &to {
            let (loaded, held) = (from.get(key), now.get(key));
            if loaded == Some(&value) || held == Some(&value) {
                continue;
            }
            if loaded.is_some() && held.is_none() {
                warnings.push(format!(
                    "property '{key}' was deleted on the page; your '{value}' was not saved"
                ));
                continue;
            }
            if let Err(reason) = lines.read(HeldBy::FrontMatter, key, value) {
                let (typed, line) = &self.typed[key];
                let why = format!("`{typed}: {value}` cannot be saved: {reason}");
                return Err(at_line(*line, AppError::validation(why)));
            }
            if let Some(theirs) = held
                && held != loaded
            {
                warnings.push(format!(
                    "property '{key}' was changed here and on the page; your '{value}' kept, not \
                     the page's '{theirs}'"
                ));
            }
            changes.set.push((key.to_owned(), value.to_owned()));
        }
        for (&key, loaded) in &from {
            if to.contains_key(key) {
                continue;
            }
            match now.get(key) {
                None => {}
                Some(held) if held == loaded => changes.deleted.push(key.to_owned()),
                Some(held) => warnings.push(format!(
                    "property '{key}' changed on the page to '{held}'; your delete was not applied"
                )),
            }
        }
        Ok(changes)
    }
}

/// Add the front matter line of `key` to `text`, the lines kept as text, with
/// the warning that says `why`.
fn keep_line(
    key: &str,
    value: &str,
    why: &str,
    text: &mut Vec<String>,
    warnings: &mut Vec<String>,
) {
    let line = format!("{key}: {value}");
    warnings.push(format!("front matter `{line}` was kept as text: {why}"));
    text.push(line);
}

/// `front`'s properties that hold a value, by key.
fn valued(front: &FrontMatter) -> BTreeMap<&str, &str> {
    front
        .properties
        .iter()
        .filter(|(_, value)| !value.is_empty())
        .map(|(key, value)| (key.as_str(), value.as_str()))
        .collect()
}

/// Write what the buffer's front matter changed from the source the edit
/// started from over the page, which holds `now`: a key or item the buffer
/// left as it was writes nothing, so a merge keeps what the page changed
/// since, and `warnings` names each property value a merge loses. The
/// properties are written as a block's `key::` lines are, the aliases as the
/// alias editor writes them, and the tags are added and removed. Returns the
/// tags created.
///
/// # Errors
///
/// [`AppError::Validation`] naming the line of a value its definition refuses.
pub(super) async fn write_front_matter(
    mut tx: CommandTx,
    save: &mut Save<'_>,
    data: &PageExportData,
    now: &FrontMatter,
    edit: FrontMatterEdit,
    warnings: &mut Vec<String>,
) -> Result<(CommandTx, Vec<BlockRow>), AppError> {
    let page = data.page.id.as_str();
    let changes = edit.property_changes(now, save.lines, warnings)?;
    let prior = PriorTaskState::default();
    let held_by = HeldBy::FrontMatter;
    Box::pin(write_properties(
        &mut tx, save, page, held_by, changes, &prior,
    ))
    .await?;
    let aliases = edited_list(&edit.from.aliases, &edit.to.aliases, &now.aliases);
    if aliases.iter().collect::<BTreeSet<_>>() != now.aliases.iter().collect::<BTreeSet<_>>() {
        let (materializer, device_id) = (save.materializer, save.device_id);
        apply_frontmatter_aliases(&mut tx, materializer, device_id, page, &aliases, warnings)
            .await?;
    }
    let (tx, created) = Box::pin(write_tags(tx, save, data, now, &edit, warnings)).await?;
    crate::commands::ensure_batch_within_cap("ops", tx.pending_len())?;
    Ok((tx, created))
}

/// `now` less what `to` removed from `from`, then what it added.
fn edited_list(from: &[String], to: &[String], now: &[String]) -> Vec<String> {
    let added = to
        .iter()
        .filter(|item| !from.contains(item) && !now.contains(item));
    now.iter()
        .filter(|item| to.contains(item) || !from.contains(item))
        .chain(added)
        .cloned()
        .collect()
}

/// Remove the page's tags the buffer removed, and add those it added, each
/// name resolved in the page's space as a typed `#tag` is and created where no
/// tag has it. A tag counts as its normalised name. Returns the tags created.
async fn write_tags(
    mut tx: CommandTx,
    save: &Save<'_>,
    data: &PageExportData,
    now: &FrontMatter,
    edit: &FrontMatterEdit,
    warnings: &mut Vec<String>,
) -> Result<(CommandTx, Vec<BlockRow>), AppError> {
    let page = data.page.id.as_str();
    let (from, to) = (&edit.from.tags, &edit.to.tags);
    let removed = from
        .iter()
        .filter(|name| !holds(to, name) && holds(&now.tags, name));
    let loro = save.materializer.loro_state();
    for tag in data.name_snapshot.tags(removed.cloned().collect()).values() {
        let removed = remove_tag_in_tx(&mut tx, loro, save.device_id, page, tag).await?;
        if let Some(op) = removed {
            tx.enqueue_background(op);
        }
    }
    let added: BTreeSet<String> = to
        .iter()
        .filter(|name| !holds(from, name) && !holds(&now.tags, name))
        .cloned()
        .collect();
    let names = Names {
        tags: added.clone(),
        ..Names::default()
    };
    let (mut tx, resolved) = Box::pin(resolve_new_names(
        tx,
        save.materializer,
        save.device_id,
        &data.page,
        names,
        warnings,
    ))
    .await?;
    for name in &added {
        let Some(tag) = resolved.tags.get(name) else {
            warnings.push(format!(
                "tag '{name}' names no tag of the page's space; not applied"
            ));
            continue;
        };
        associate_page_tag(
            &mut tx,
            save.materializer,
            save.device_id,
            page,
            tag,
            name,
            warnings,
        )
        .await;
    }
    Ok((tx, resolved.created))
}

/// Whether `list` holds the tag `name` names: its normalised name.
fn holds(list: &[String], name: &str) -> bool {
    let name = agaric_core::tag_norm::normalize_tag_name(name);
    list.iter()
        .any(|held| agaric_core::tag_norm::normalize_tag_name(held) == name)
}
