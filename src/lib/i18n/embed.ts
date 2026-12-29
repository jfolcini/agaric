/**
 * i18n namespace: embed
 *
 * Flat dotted keys merged into the `en.translation` resource
 * by `src/lib/i18n/index.ts`. Do not import this file directly
 * from app code; use `t('namespace.key')` via the index.
 */

export const embed: Record<string, string> = {
  // ── Embeds ────────────────────────────────────────────────
  // `{{embed ((ULID))}}` renders the target's subtree inline. Read-only in
  // The two exits are `embed.openSource` and the block-ref chips
  // inside the embedded content.
  // Translators: Embed: a block or page shown inline inside another page. Header strip of the
  // embed. {{page}} = source page title, {{title}} = embedded block title. containerLabel and
  // breadcrumbLabel are screen-reader only; "Open source" is a button (go to the original block).
  'embed.containerLabel': 'Embedded from {{page}}: {{title}}',
  'embed.breadcrumbLabel': 'Embed source',
  'embed.sourcePrefix': 'Embedded from {{page}}',
  'embed.openSource': 'Open source',
  // Translators: aria-label of the chevron button in the embed header.
  'embed.collapse': 'Collapse embed',
  'embed.expand': 'Expand embed',

  // Translators: Embed states. The short texts appear in the header strip; the *Label keys are
  // screen-reader names of the embed. {{title}} = embedded block title. "Restore from Trash" button
  // opens the Trash view; "Unresolved embed" is a very short chip.
  'embed.loading': 'Loading embedded content\u2026',
  'embed.loadingLabel': 'Loading embedded content',
  'embed.loadFailed': "Couldn't load the embedded content",
  'embed.sourceDeleted': 'Source deleted',
  'embed.deletedLabel': 'Embedded block deleted: {{title}}',
  'embed.restore': 'Restore from Trash',
  'embed.unresolved': 'Source unavailable',
  'embed.unresolvedLabel': 'Embedded block unavailable',
  'embed.unresolvedChip': 'Unresolved embed',

  // The cycle / depth stubs are real text, not a `::before`, so a screen
  // reader announces where the loop closes.
  // Translators: Shown instead of an embed that would repeat itself (a loop) or nest too deep;
  // followed by a chip naming the block and an "Open source" button.
  'embed.cycleStub': 'Already shown above',
  'embed.depthStub': 'Nested too deep',

  // Translators: Inside an embed: empty states, and a button at the bottom when rows are hidden.
  // {{count}} = number of hidden blocks; "source" = the page that holds the block.
  'embed.emptySource': 'The embedded block has no content.',
  'embed.missingInSource': 'The embedded block is no longer on this page.',
  'embed.showAllInSource_one': '{{count}} more block \u2014 show all in source',
  'embed.showAllInSource_other': '{{count}} more blocks \u2014 show all in source',

  // Translators: Editor picker opened by typing {{ (SuggestionList popup): the item that switches
  // to embed search ("…" = more input follows), and the popup's screen-reader label.
  'embed.pickerItem': 'Insert embed\u2026',
  'embed.pickerHeader': 'Embed a block or page',

  // Edit in place, behind a per-embed unlock that is never
  // persisted. The hint is permanent rather than a toast fired on a blocked
  // chord: the restriction is a property of the region, so it belongs beside
  // the state that created it.
  // Translators: Editing an embed in place: aria-label of the lock toggle in the embed header,
  // header strip text while editing ({{page}} = source page title), hint line under the header
  // (only text can change; restructure on the source page), and a live announcement.
  'embed.unlock': 'Edit this embed in place',
  'embed.lock': 'Stop editing this embed',
  'embed.editingPrefix': 'Editing {{page}}',
  'embed.editHint': 'Text edits only \u2014 open the source to restructure',
  'embed.unlockedAnnouncement': 'Editing {{page}} in place. Text edits only.',
}
