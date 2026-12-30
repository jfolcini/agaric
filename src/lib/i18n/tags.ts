/**
 * i18n namespace: tags
 *
 * Flat dotted keys merged into the `en.translation` resource
 * by `src/lib/i18n/index.ts`. Do not import this file directly
 * from app code; use `t('namespace.key')` via the index.
 */

export const tags: Record<string, string> = {
  // Translators: Tags view (and tag pickers) error and success toasts. "deep-work" is an example
  // tag name: it may be localized but must stay hyphenated, without spaces. renameFailed is
  // followed by ": " and a technical error.
  'tags.loadFailed': "Couldn't load your tags",
  'tags.nameTooLong': 'Tag name must be under 100 characters',
  'tags.duplicateName': 'A tag with that name already exists.',
  'tags.nameHasWhitespace': "A tag name can't contain spaces. Use - instead, as in deep-work.",
  'tags.renameFailed': 'Failed to rename tag',

  // Translators: Tags view: Rename tag dialog title, body text and input placeholder.
  'tags.renameTitle': 'Rename tag',
  'tags.renameDescription': 'Enter a new name for this tag.',
  'tags.renamePlaceholder': 'Tag name',

  // Translators: Tags view: delete confirmation dialog (ConfirmDialog): title, body and confirm
  // button. {{name}} = tag name; {{count}} = blocks that carry the tag; the third body is for a tag
  // no block carries.
  'tags.deleteTitle': 'Delete the tag “{{name}}”?',
  'tags.deleteDescription_one':
    'It goes to the Trash and comes off {{count}} block. Restoring it puts it back.',
  'tags.deleteDescription_other':
    'It goes to the Trash and comes off {{count}} blocks. Restoring it puts it back.',
  'tags.deleteDescriptionUnused': 'It goes to the Trash.',
  'tags.deleteConfirm': 'Delete tag',

  // Translators: Tags view: toasts after a tag is deleted, with an Undo button, and after that
  // Undo. {{name}} = the tag, as in #design; {{count}} = blocks that carried it. The third is for a
  // tag no block carried.
  'tags.deleted_one': 'Deleted {{name}} from {{count}} block',
  'tags.deleted_other': 'Deleted {{name}} from {{count}} blocks',
  'tags.deletedUnused': 'Deleted {{name}}',
  'tags.restored': 'Tag restored',
  'tags.restoreFailed': 'Failed to restore tag',

  // Translators: Tags view: empty state of the tag list; "above" is the new-tag field at the top of
  // the view.
  'tagList.empty': 'No tags yet. Type a name above to create one.',

  // Translators: A tag's own page (opened by clicking a tag): sections listing the pages and the
  // blocks that carry the tag. Section headings, a block list's aria-label ({{title}} = page
  // title), the one line shown when nothing at all carries the tag ({{tag}} = the tag as
  // it is typed in a note, like "#book"), error.
  'taggedItems.title': 'Title',
  // Translators: Switch above a tag's table: it then also lists what carries a tag nested under it
  // ("book/novel" on the page of "book"). "Nothing matches" is the table's one row when its column
  // filters leave none.
  'taggedItems.includeNested': 'Include nested tags',
  'taggedItems.alsoTagged': 'Also tagged {{n}}',
  'taggedItems.new': 'New',
  'taggedItems.noneMatch': 'Nothing matches these filters',
  // Translators: Menu of a page's row in a tag's table, then the toast of it. {{name}} = tag name,
  // keep the # before it; {{title}} = the page.
  'taggedItems.removeTag': 'Remove #{{name}}',
  'taggedItems.tagRemoved': '#{{name}} is no longer on {{title}}',
  'taggedItems.newPage': 'New page with #{{name}}',
  'taggedItems.pageTagged': '{{title}} was there already and now has #{{name}}',
  'taggedItems.pageHadTag': '{{title}} already has #{{name}}',
  'taggedItems.tagFailed': '{{title}} did not get #{{name}}. The page is there without it.',
  'taggedItems.pages': 'Pages',
  'taggedItems.blocks': 'Blocks',
  'taggedItems.blocksIn': 'Blocks in {{title}}',
  'taggedItems.nothing': 'Nothing has this tag yet. Write {{tag}} in a note to use it.',
  'taggedItems.loadFailed': 'Failed to load what this tag is on.',
  // Translators: Tag page: a toast when a change to its table (its order) was not saved.
  'taggedItems.tableSaveFailed': 'Failed to save the table.',
  // Translators: Table of a tag, columns menu: back to every property the tag lists, in its order.
  'taggedItems.columnsOfTag': 'Columns as the tag lists them',

  // Translators: A tag's own page, an expanded block: shown when it has no child blocks, or when
  // some are hidden ({{count}} = hidden blocks).
  'taggedItems.noChildren': 'No child blocks.',
  'taggedItems.moreChildren_one': '{{count}} more block \u2014 open the block to see it',
  'taggedItems.moreChildren_other': '{{count}} more blocks \u2014 open the block to see them',

  // Translators: A tag's own page: link button that opens Search on everything under the tag,
  // including blocks that inherit it. {{name}} = tag name; keep the # before it.
  'taggedItems.searchUnder': 'Search everything under #{{name}}',

  // Translators: A tag's own page: the section holding the notes written on the tag (the blocks of
  // its page "Tag/<name>"). Section heading, the one-line button shown before any note exists, error
  // toasts.
  'tagNotes.title': 'Notes',
  'tagNotes.add': 'Add notes about this tag',
  'tagNotes.createFailed': 'Failed to start the notes of this tag',
  'tagNotes.loadFailed': 'Failed to load the notes of this tag',

  // Translators: A page titled "Tag/<name>" holds the notes of the tag <name>: link button under
  // its title that opens the tag. {{name}} = tag name; keep the # before it.
  'tagNotes.openTag': 'Notes of the tag #{{name}}',

  // Translators: Error when a page is created with a title starting "Tag/", renamed into such a
  // title, or a tag's notes page renamed out of it: those pages are made by their tag. Keep "Tag/" as
  // it is, it is the literal start of the title.
  'tags.pageTitleReserved':
    'Pages under "Tag/" belong to their tags. Create or rename the tag instead.',

  // Translators: Toast after a typed link [[Tag/<name>]] whose name held spaces made the tag with
  // dashes instead, and the page titled with them. {{title}} = the page title made, e.g.
  // "Tag/deep-work".
  'tags.linkPageDashed': 'Linked {{title}}: a tag name holds no spaces',

  // Translators: Error when renaming a tag or its notes page "Tag/<name>": the two are renamed
  // together, and another page or tag already has the new name.
  'tags.pageTitleTaken':
    'A tag and its notes page are renamed together, and another page or tag already has that name. Rename or delete it first.',

  // Translators: Error toasts: adding a tag to a block failed; taking a tag off a block, which
  // leaves the tag itself, failed; deleting a tag in the Tags view failed; creating a tag failed.
  'tags.addFailed': 'Failed to add tag',
  'tags.removeFailed': "Couldn't remove the tag",
  'tags.deleteFailed': 'Failed to delete tag',
  'tags.createFailed': 'Failed to create tag',

  // Translators: Tags view, a tag row: the delete and rename entries of its ⋮ menu, the rename
  // dialog input, the name of that menu ({{name}} = the tag), its color entry and the color picker's
  // preset group.
  'tagList.deleteTagLabel': 'Delete tag',
  'tagList.renameTagLabel': 'Rename tag',
  'tagList.renameInputLabel': 'New tag name',
  'tagList.tagActions': 'Actions for {{name}}',
  'tagList.colorTagLabel': 'Set tag color',
  'tagList.colorPaletteLabel': 'Color palette',

  // One per `TAG_COLOR_PRESETS` name (`src/lib/tag-colors.ts`).
  // Translators: Tags view color picker: aria-labels of the preset color swatches (color names).
  'tagList.color.emerald': 'Emerald',
  'tagList.color.blue': 'Blue',
  'tagList.color.violet': 'Violet',
  'tagList.color.amber': 'Amber',
  'tagList.color.rose': 'Rose',
  'tagList.color.slate': 'Slate',
  'tagList.color.orange': 'Orange',

  // Translators: Tags view color picker: a toggle that shows the custom color picker, the label of
  // its hex color field, the error shown under that field for a value that is not a hex color, and a
  // button that removes the tag's color.
  'tagList.customColorLabel': 'Custom color',
  'tagList.hexColorLabel': 'Hex color',
  'tagList.hexColorInvalid': 'Enter a hex color, like #3b82f6',
  'tagList.clearColor': 'Clear color',

  // Translators: Tags view: the field at the top, which finds tags as you type and offers to create
  // the name none has, and a choice of the sort order beside it: the tags on the most blocks first.
  'tagList.fieldLabel': 'Find or create a tag',
  'tagList.sortMostUsed': 'Most used',
}
