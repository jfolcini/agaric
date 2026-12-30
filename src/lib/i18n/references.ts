/**
 * i18n namespace: references
 *
 * Flat dotted keys merged into the `en.translation` resource
 * by `src/lib/i18n/index.ts`. Do not import this file directly
 * from app code; use `t('namespace.key')` via the index.
 */

export const references: Record<string, string> = {
  // Translators: Under a page (PageEditor) or a journal day: collapsible header of the list of blocks
  // that link to this page with [[…]] or ((…)) (also the list's screen-reader name). The number of
  // links follows it as a separate muted count, so this is the noun phrase alone.
  'references.incomingLinks': 'Incoming links',

  // Translators: Incoming links and Outgoing links lists: "Load more" button under the list.
  'references.loadMore': 'Load more',

  // Translators: Incoming links error messages (toast or inline error card): the list itself, the
  // property keys offered by the filter form, the tags offered by the filter form.
  'references.loadFailed': 'Failed to load incoming links',
  'references.loadPropertiesFailed': 'Failed to load property keys',
  'references.loadTagsFailed': 'Failed to load tags',

  // Translators: Incoming links and Outgoing links lists: "Untitled" stands in for a page with no
  // title in a group heading; "(empty)" stands in for a block with no text.
  'references.untitled': 'Untitled',
  'references.empty': '(empty)',

  // Translators: Screen-reader labels (aria-label) of the Incoming links "Load more" button, while
  // loading and when idle.
  'references.loadingMore': 'Loading more incoming links',
  'references.loadMoreLabel': 'Load more incoming links',

  // Translators: aria-label (screen-reader only) of one page group in the Incoming links list.
  // {{title}} = title of the page whose blocks link here.
  'references.backlinksFrom': 'Links from {{title}}',

  // Translators: Tooltip and aria-label of the chevron button on an Incoming links row (also on a
  // tag's page) that shows or hides the block's child blocks.
  'references.showChildren': 'Show child blocks',
  'references.hideChildren': 'Hide child blocks',

  // The link-kind segmented control above the backlink filter builder.
  // Translators: Segmented control above the Incoming links and Outgoing links lists: aria-label,
  // then its three short segments. "Page links" = [[page]] links, "Block refs" = ((block)) references.
  'references.kindFilterLabel': 'Filter by link kind',
  'references.kindAll': 'All',
  'references.kindPageLinks': 'Page links',
  'references.kindBlockRefs': 'Block refs',

  // Translators: Small badge beside the Incoming mentions header: only the number of active filters
  // (keep {{count}} as is), and the screen-reader label that goes with it.
  'references.filtersAppliedBadge': '{{count}}',
  'references.filtersAppliedAriaLabel_one': '{{count}} filter applied',
  'references.filtersAppliedAriaLabel_other': '{{count}} filters applied',

  // Translators: Under a page, first in its references, a section per property that has this page as
  // its value: on a person's page, the books with that person as author. {{title}} = its heading,
  // the tag and the property's name, like "#book · Author". Error.
  'referencing.loadFailed': 'Failed to load {{title}}',

  // ── Outgoing links ────────────────────────────────────────
  // Translators: Under a page (PageEditor), beside Incoming links: what this page's blocks link to,
  // grouped by target page. Collapsible header (also the list's screen-reader name; the number of
  // links follows it as a separate muted count), empty state (only when a link kind is chosen),
  // error.
  'outgoingLinks.header': 'Outgoing links',
  'outgoingLinks.empty': 'No block on this page links anywhere.',
  'outgoingLinks.loadFailed': 'Failed to load outgoing links',
  // Translators: Group heading for link targets that no longer resolve (in the Trash, purged or in
  // another space). Short adjective.
  'outgoingLinks.unresolved': 'Unresolved',
  // Translators: aria-label of one group's list; {{title}} = title of the page the links point to.
  'outgoingLinks.listLabel': 'Links to {{title}}',

  // ── Reference count on a referenced block ─────────────────
  // Translators: Tooltip and aria-label of the small count chip beside a block that other blocks
  // reference with ((…)); clicking it zooms into the block, which lists the references. {{count}} =
  // number of referencing blocks.
  'refCount.label_one': 'Referenced by {{count}} block — zoom in to list it',
  'refCount.label_other': 'Referenced by {{count}} blocks — zoom in to list them',

  // ── Block-reference peek ──────────────────────────────────
  // The chip shows one capped line; the peek shows what it cannot — the
  // target's full content, where it lives, and how many blocks point at it.
  // Translators: Reference peek: small popover that opens on hovering or focusing a ((block
  // reference)) chip and previews the target. Screen-reader labels of the popover and of its
  // location line; {{title}} = the referenced block's or page's title.
  'refPeek.dialogLabel': 'Preview of {{title}}',
  'refPeek.dialogLabelUnknown': 'Block reference preview',
  'refPeek.breadcrumbLabel': 'Location of the referenced block',
  // Translators: Location line in the peek: {{space}} = space name, {{page}} = page title; keep the
  // › separator.
  'refPeek.breadcrumb': '{{space}} › {{page}}',

  // Translators: Reference peek body: loading text, empty target, and the count of blocks that
  // reference the target ({{count}}).
  'refPeek.loading': 'Loading preview…',
  'refPeek.empty': 'This block has no content.',
  'refPeek.references_one': '{{count}} reference',
  'refPeek.references_other': '{{count}} references',

  // Translators: Reference peek buttons: "Open" is the verb (go to the referenced block); "Copy
  // reference" copies the ((…)) reference to the clipboard.
  'refPeek.open': 'Open',
  'refPeek.copyReference': 'Copy reference',

  // Translators: Reference peek messages when the target cannot be shown. {{title}} = the block's
  // title; "Trash" is the app's Trash view.
  'refPeek.deleted': '{{title}} is in the Trash. Restore it from Trash to follow this reference.',
  'refPeek.unresolved':
    'This block is not in the current space. Switch space to follow the reference.',
  'refPeek.error': 'Could not load this block just now.',

  // A `[[page]]` chip peeks on Ctrl/Cmd + hover: the page's title and first blocks.
  // Translators: Same peek for a [[page link]] chip (Ctrl/Cmd + hover): screen-reader label when
  // the title is unknown, then messages shown instead of the page's first blocks.
  'refPeek.pageDialogLabelUnknown': 'Page preview',
  'refPeek.pageEmpty': 'This page is empty.',
  'refPeek.pageNoPreview': 'The first blocks of this page are blank.',
  'refPeek.pageUnresolved':
    'This page is not in the current space. Switch space to follow the link.',
  'refPeek.pageError': 'Could not load this page just now.',

  // Translators: Button on each Incoming mentions row that turns the mention into a [[link]]. Short
  // verb phrase.
  'unlinkedRefs.linkIt': 'Link it',

  // Translators: Incoming mentions list: "Load more" button; "Loading…" while the list first loads.
  'unlinkedRefs.loadMore': 'Load more',
  'unlinkedRefs.loading': 'Loading\u2026',

  // Translators: Incoming mentions errors: loadFailed is the open list's inline alert, or a toast
  // while the section is collapsed; linkFailed is a toast after "Link it" fails.
  'unlinkedRefs.loadFailed': 'Failed to load mentions',
  'unlinkedRefs.linkFailed': 'Failed to link the mention',
  // Translators: unlinkedRefs.linked is the toast after "Link it", with an Undo button; {{text}} = the
  // line the link is in.
  'unlinkedRefs.linked': 'Linked in “{{text}}”',

  // Translators: Incoming mentions list: empty state (only while filters are set); "Untitled" stands
  // in for a page with no title; "(empty)" for a block with no text.
  'unlinkedRefs.noResults': 'No mentions found.',
  'unlinkedRefs.untitled': 'Untitled',
  'unlinkedRefs.empty': '(empty)',

  // Translators: Incoming mentions list: screen-reader labels of the "Load more" button, a page
  // group's aria-label ({{title}} = page title), and a note under the list when the results were
  // cut off.
  'unlinkedRefs.loadingMore': 'Loading more mentions',
  'unlinkedRefs.loadMoreLabel': 'Load more mentions',
  'unlinkedRefs.mentionsFrom': 'Mentions from {{title}}',
  'unlinkedRefs.truncated': 'Results truncated — refine search',

  // Translators: References panel, "Add filter" menu: its rows. "Source page" = the page a
  // reference is written on; "Block type" = page, text block or tag; "Contains" = text search;
  // "Tag prefix" = tags starting with some text.
  'backlink.sourcePageOption': 'Source page',
  'backlink.typeOption': 'Block type',
  'backlink.statusOption': 'State',
  'backlink.priorityOption': 'Priority',
  'backlink.containsOption': 'Contains',
  'backlink.propertyOption': 'Property',
  'backlink.createdDateOption': 'Created date',
  'backlink.hasTagOption': 'Has tag',
  'backlink.tagPrefixOption': 'Tag prefix',

  // Translators: task states as the References panel names them. TODO/DOING/DONE are task keywords
  // written in blocks (normally left in English).
  'backlink.todoStatus': 'TODO',
  'backlink.doingStatus': 'DOING',
  'backlink.doneStatus': 'DONE',

  // Translators: Task-state choices in the References panel State filter and in Search › Add
  // filter › State. TODO… are the task keywords written in blocks (normally left in English);
  // "None" = no task state (also "no priority" in the Priority filter).
  'filterState.todo': 'TODO',
  'filterState.doing': 'DOING',
  'filterState.done': 'DONE',
  'filterState.cancelled': 'CANCELLED',
  'filterState.none': 'None',

  // Translators: References panel › Add filter › Contains: text input placeholder and aria-label.
  'backlink.searchTextPlaceholder': 'Search text...',
  'backlink.containsTextLabel': 'Contains text',

  // Translators: References panel › Add filter › Source page: the two choices (lowercase, read
  // "Source page is / is not <page>"; "is not" hides the references written on that page).
  'backlink.sourcePageIs': 'is',
  'backlink.sourcePageIsNot': 'is not',

  // Translators: References panel › Add filter: tag field labels (screen-reader).
  'backlink.tagLabel': 'Tag',
  'backlink.tagPrefixLabel': 'Tag prefix',

  // Translators: References panel: toast when the same filter is added twice.
  'backlink.filterAlreadyApplied': 'Filter already applied',

  // Translators: References panel › Add filter › Tag prefix: the field's placeholder.
  'backlink.tagPrefixPlaceholder': 'Tag prefix...',

  // Translators: References panel sort control: aria-labels, the short "Sort:" prefix before the
  // current field, dropdown section headings (built-in fields vs the user's own property names),
  // and the built-in fields. "Completed" = completion date.
  'backlink.sortGroupLabel': 'Sort references',
  'backlink.sortByLabel': 'Sort by',
  'backlink.sortPrefix': 'Sort:',
  'backlink.sortGroupBuiltin': 'Built-in',
  'backlink.sortGroupProperties': 'Your properties',
  'backlink.sortCreated': 'Created',
  'backlink.sortDue': 'Due date',
  'backlink.sortScheduled': 'Scheduled',
  'backlink.sortPriority': 'Priority',
  'backlink.sortCompleted': 'Completed',
  // Translators: Tooltip and aria-label of the sort direction button; {{direction}} = "ascending"
  // or "descending" (lowercase).
  'backlink.sortDirectionLabel': 'Sorted {{direction}}, click to reverse',

  // Translators: References panel: line under the filter bar while filters are active; {{filtered}}
  // = blocks shown, {{total}} = all linking blocks.
  'backlink.showingCount': 'Showing {{filtered}} of {{total}} incoming links',

  // Translators: aria-label of the "Link it" button on an Incoming mentions row; {{text}} = the
  // start of the block's text.
  'backlinks.linkMention': 'Link it: {{text}}',

  // Translators: Under a page (PageEditor): the small label heading its three reference sections
  // (Incoming links, Incoming mentions, Outgoing links), under a horizontal rule.
  'references.panelLabel': 'References',
  // Translators: Under a page (PageEditor), after Incoming links: collapsible header of the list of
  // blocks that mention this page's title (or an alias) as plain text, without a [[link]] (also the
  // list's screen-reader name). The number of such blocks follows it as a separate muted count.
  'unlinkedRefs.panelLabel': 'Incoming mentions',

  // Translators: References panel: screen-reader names of the filter area and of the list of active
  // filter chips.
  'backlink.filtersLabel': 'Incoming link filters',
  'backlink.appliedFiltersLabel': 'Applied filters',

  // Translators: References panel filters: screen-reader legend, and a live announcement of the
  // number of filters ({{count}}).
  'backlink.filtersLegend': 'Incoming link filters',
  'backlink.filtersApplied_one': '{{count}} filter applied',
  'backlink.filtersApplied_other': '{{count}} filters applied',

  // Translators: Batch toolbar (Pages view, Trash, History) when rows are multi-selected: badge and
  // screen-reader label; {{count}} = selected rows.
  'batch.selectedCount': '{{count}} selected',

  // Translators: Screen-reader names of result lists: Incoming mentions, Search, Incoming links.
  'unlinkedRefs.listLabel': 'Blocks mentioning this page',
  'search.resultsListLabel': 'Search results',
  'linkedRefs.listLabel': 'Blocks linking to this page',
}
