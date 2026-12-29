/**
 * i18n namespace: space — German (`de`).
 *
 * Mirrors `src/lib/i18n/space.ts` key for key, in the same order.
 */

export const space: Record<string, string> = {
  'space.switch': 'Bereich wechseln',
  'space.manage': 'Bereiche verwalten…',
  'space.moveTo': 'In Bereich verschieben',
  'space.movedToast': 'Seite in den Bereich {{space}} verschoben',
  'space.moveFailed': 'Seite konnte nicht verschoben werden',
  'spaceMove.lossTitle': 'Verschieben und Eigenschaften entfernen?',
  'spaceMove.lossDescription':
    '{{space}} definiert diese Eigenschaften nicht auf dieselbe Weise, daher entfernt das Verschieben ihre Werte. Im Verlauf einer Seite lassen sie sich wiederherstellen.',
  'spaceMove.lossConfirm': 'Verschieben und entfernen',
  'spaceMove.lossChanged':
    'Seit deiner Bestätigung hat sich etwas geändert. Prüfe die Liste erneut.',
  'spaceMove.lossListLabel': 'Eigenschaften, die beim Verschieben entfernt werden',
  'spaceMove.valueCount_one': '{{count}} Wert',
  'spaceMove.valueCount_other': '{{count}} Werte',
  'spaceMove.inTrash': 'Im Papierkorb',
  'spaceMove.valuesFailed': 'Die Werte konnten nicht geladen werden',
  'space.notReady': 'Bereiche werden geladen…',
  'space.activeDeletedNotification':
    'Dein aktiver Bereich wurde auf einem anderen Gerät gelöscht. Zum Bereich {{space}} gewechselt.',
  'space.renameLabel': 'Bereich umbenennen',
  'space.accentColorLabel': 'Akzentfarbe',
  'space.deleteSpaceLabel': 'Bereich löschen',
  'space.deleteSpaceTooltipDisabled':
    'Lösche zuerst alle Seiten in diesem Bereich — Bereiche können nur gelöscht werden, wenn sie leer sind.',
  'space.deleteSpaceInlineHint':
    'Verschiebe oder lösche zuerst die Seiten in diesem Bereich, um ihn löschen zu können.',
  'space.deleteLastTooltipDisabled':
    'Du musst mindestens einen Bereich behalten — der letzte verbleibende Bereich kann nicht gelöscht werden.',
  'space.deleteDisabledInfo': 'Warum dieser Bereich nicht gelöscht werden kann',
  'space.deleteConfirmTitle': 'Bereich „{{name}}“ löschen?',
  'space.deleteConfirmDescription': 'Er ist leer. Das kann nicht rückgängig gemacht werden.',
  'space.deleteConfirmTrashDescription_one':
    '{{count}} Element in seinem Papierkorb wird mitgelöscht. Das kann nicht rückgängig gemacht werden.',
  'space.deleteConfirmTrashDescription_other':
    '{{count}} Elemente in seinem Papierkorb werden mitgelöscht. Das kann nicht rückgängig gemacht werden.',
  'space.deleteConfirmViewsDescription_one':
    'Er enthält keine Seiten. Seine {{count}} gespeicherte Ansicht wird mitgelöscht. Das kann nicht rückgängig gemacht werden.',
  'space.deleteConfirmViewsDescription_other':
    'Er enthält keine Seiten. Seine {{count}} gespeicherten Ansichten werden mitgelöscht. Das kann nicht rückgängig gemacht werden.',
  'space.deleteConfirmViewsTrashDescription_one':
    'Seine {{count}} gespeicherte Ansicht wird mitgelöscht. {{trash}}',
  'space.deleteConfirmViewsTrashDescription_other':
    'Seine {{count}} gespeicherten Ansichten werden mitgelöscht. {{trash}}',
  'space.deleteFailed': 'Bereich konnte nicht gelöscht werden',
  'space.renameFailed': 'Bereich konnte nicht umbenannt werden',
  'space.accentFailed': 'Akzentfarbe konnte nicht aktualisiert werden',
  'space.createSpaceLabel': 'Neuen Bereich erstellen',
  'space.createSpaceCta': 'Erstellen',
  'space.createSpaceFailed': 'Bereich konnte nicht erstellt werden',
  'space.newSpacePlaceholder': 'Name des neuen Bereichs',
  'space.cancelLabel': 'Abbrechen',
  'space.accentBadge': 'Bereich {{name}} — zum Wechseln klicken',

  'spaceSwitcher.shortcutHint': 'Tipp: Mit Alt+1–9 wechselst du den Bereich',
  'spaceSwitcher.createAnotherHint': 'Weiteren Bereich erstellen…',
}
