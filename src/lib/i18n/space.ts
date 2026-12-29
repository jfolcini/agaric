/**
 * i18n namespace: space
 *
 * Flat dotted keys merged into the `en.translation` resource
 * by `src/lib/i18n/index.ts`. Do not import this file directly
 * from app code; use `t('namespace.key')` via the index.
 */

export const space: Record<string, string> = {
  // Translators: SpaceSwitcher, the dropdown at the top of the Sidebar that picks the active space
  // (a separate set of pages, e.g. "Personal" or "Work"): its screen-reader label / placeholder,
  // and its last item, which opens Settings › Spaces.
  'space.switch': 'Switch space',
  'space.manage': 'Manage spaces…',

  // Translators: moving a page to another space: a PageHeader kebab (⋮) menu item that expands into
  // the list of spaces, then a success toast ({{space}} = target space name) or an error toast.
  'space.moveTo': 'Move to space',
  'space.movedToast': 'Page moved to {{space}}',
  'space.moveFailed': 'Failed to move page',

  // Translators: ConfirmDialog before moving a page to a space that defines some of its properties
  // (typed fields) differently, so their values are removed; {{space}} = target space name.
  'spaceMove.lossTitle': 'Move and remove properties?',
  'spaceMove.lossDescription':
    '{{space}} does not define these properties the same way, so the move removes their values. A page’s history can put them back.',
  'spaceMove.lossConfirm': 'Move and remove',
  // Translators: note in that dialog when the list changed after the user confirmed.
  'spaceMove.lossChanged': 'Something changed since you confirmed. Check the list again.',
  // Translators: screen-reader label of the list of properties in that dialog.
  'spaceMove.lossListLabel': 'Properties the move removes',
  // Translators: chip (very short) beside each property; {{count}} = number of values removed.
  'spaceMove.valueCount_one': '{{count}} value',
  'spaceMove.valueCount_other': '{{count}} values',
  // Translators: small badge on a value whose block is in the Trash; also in the property
  // type-change dialogs.
  'spaceMove.inTrash': 'In Trash',
  // Translators: error shown in place of the list of values when it cannot be loaded; also in the
  // property type-change dialogs.
  'spaceMove.valuesFailed': 'Could not load the values',

  // Translators: error toast when an action needs the active space but spaces are still loading.
  'space.notReady': 'Loading spaces…',

  // Translators: warning toast; {{space}} = name of the space the app switched to.
  'space.activeDeletedNotification':
    'Your active space was deleted on another device. Switched to {{space}}.',

  // Translators: Settings › Spaces (SpacesTab), one row per space: label of the name field and
  // of the color picker (the code adds ":" after it).
  'space.renameLabel': 'Rename space',
  'space.accentColorLabel': 'Accent color',

  // Translators: Settings › Spaces, delete (trash-can) button of a space: screen-reader label,
  // the reasons and a hint explaining why it is disabled, the screen-reader label of the (i)
  // button beside it that shows the reason, its ConfirmDialog ({{name}} = the space name;
  // {{count}} = number of items in that space's Trash, which nothing lists once the space is
  // gone, or, in the two "Views" texts, of its saved views; {{trash}} = the text about the
  // Trash, two whole sentences), and an error toast.
  'space.deleteSpaceLabel': 'Delete space',
  'space.deleteSpaceTooltipDisabled':
    'Delete every page in this space first — spaces can only be deleted when empty.',
  'space.deleteSpaceInlineHint': 'Move or delete the pages in this space first to enable deletion.',
  'space.deleteLastTooltipDisabled':
    'You must keep at least one space — delete is disabled on the last remaining space.',
  'space.deleteDisabledInfo': 'Why this space cannot be deleted',
  'space.deleteConfirmTitle': 'Delete the space “{{name}}”?',
  'space.deleteConfirmDescription': "It's empty. You can't undo this.",
  'space.deleteConfirmTrashDescription_one':
    "{{count}} item in its Trash goes with it. You can't undo this.",
  'space.deleteConfirmTrashDescription_other':
    "{{count}} items in its Trash go with it. You can't undo this.",
  'space.deleteConfirmViewsDescription_one':
    "It has no pages. Its {{count}} saved view is deleted with it. You can't undo this.",
  'space.deleteConfirmViewsDescription_other':
    "It has no pages. Its {{count}} saved views are deleted with it. You can't undo this.",
  'space.deleteConfirmViewsTrashDescription_one':
    'Its {{count}} saved view is deleted with it. {{trash}}',
  'space.deleteConfirmViewsTrashDescription_other':
    'Its {{count}} saved views are deleted with it. {{trash}}',
  'space.deleteFailed': 'Failed to delete space',

  // Translators: error toasts in Settings › Spaces.
  'space.renameFailed': 'Failed to rename space',
  'space.accentFailed': 'Failed to update accent color',

  // Translators: Settings › Spaces: "Create new space" button that opens a form (name field with
  // a placeholder, color picker, Cancel and Create buttons), and an error toast. The Cancel label
  // is also the cancel button of the delete-space dialog.
  'space.createSpaceLabel': 'Create new space',
  'space.createSpaceCta': 'Create',
  'space.createSpaceFailed': 'Failed to create space',
  'space.newSpacePlaceholder': 'New space name',
  'space.cancelLabel': 'Cancel',

  // Translators: SpaceAccentBadge, the colored space indicator shown when the Sidebar is shrunk to
  // icons; a click switches to the next space. Screen-reader label, then tooltip;
  // {{name}} = the space name.
  'space.accentBadge': '{{name}} space — click to switch',

  // Translators: SpaceSwitcher (Sidebar dropdown of spaces): tooltip heading of a list of spaces with
  // their keys; and a dropdown item shown when the user has only one space, which opens Settings ›
  // Spaces.
  'spaceSwitcher.shortcutHint': 'Switch spaces from the keyboard:',
  'spaceSwitcher.createAnotherHint': 'Create another space\u2026',
}
