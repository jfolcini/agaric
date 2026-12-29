/**
 * i18n namespace: space — Spanish (`es`).
 *
 * Mirrors `src/lib/i18n/space.ts` key for key, in the same order.
 */

export const space: Record<string, string> = {
  'space.switch': 'Cambiar de espacio',
  'space.manage': 'Gestionar espacios…',
  'space.moveTo': 'Mover a un espacio',
  'space.movedToast': 'Página movida a {{space}}',
  'space.moveFailed': 'No se ha podido mover la página',
  'spaceMove.lossTitle': '¿Mover y quitar propiedades?',
  'spaceMove.lossDescription':
    '{{space}} no define estas propiedades del mismo modo, así que al mover se quitan sus valores. Se pueden recuperar desde el historial de una página.',
  'spaceMove.lossConfirm': 'Mover y quitar',
  'spaceMove.lossChanged': 'Algo ha cambiado desde que confirmaste. Vuelve a revisar la lista.',
  'spaceMove.lossListLabel': 'Propiedades que se quitan al mover',
  'spaceMove.valueCount_one': '{{count}} valor',
  'spaceMove.valueCount_other': '{{count}} valores',
  'spaceMove.inTrash': 'En la papelera',
  'spaceMove.valuesFailed': 'No se han podido cargar los valores',
  'space.notReady': 'Cargando espacios…',
  'space.activeDeletedNotification':
    'Tu espacio activo se ha eliminado en otro dispositivo. Se ha cambiado a {{space}}.',
  'space.renameLabel': 'Renombrar espacio',
  'space.accentColorLabel': 'Color de acento',
  'space.deleteSpaceLabel': 'Eliminar espacio',
  'space.deleteSpaceTooltipDisabled':
    'Elimina primero todas las páginas de este espacio — solo se pueden eliminar espacios vacíos.',
  'space.deleteSpaceInlineHint':
    'Mueve o elimina primero las páginas de este espacio para poder eliminarlo.',
  'space.deleteLastTooltipDisabled':
    'Debes conservar al menos un espacio — no se puede eliminar el último que queda.',
  'space.deleteDisabledInfo': 'Por qué no se puede eliminar este espacio',
  'space.deleteConfirmTitle': '¿Eliminar el espacio «{{name}}»?',
  'space.deleteConfirmDescription': 'Está vacío. No se puede deshacer.',
  'space.deleteConfirmTrashDescription_one':
    '{{count}} elemento de su papelera se elimina con él. No se puede deshacer.',
  'space.deleteConfirmTrashDescription_other':
    '{{count}} elementos de su papelera se eliminan con él. No se puede deshacer.',
  'space.deleteConfirmViewsDescription_one':
    'No tiene páginas. Su {{count}} vista guardada se elimina con él. No se puede deshacer.',
  'space.deleteConfirmViewsDescription_other':
    'No tiene páginas. Sus {{count}} vistas guardadas se eliminan con él. No se puede deshacer.',
  'space.deleteConfirmViewsTrashDescription_one':
    'Su {{count}} vista guardada se elimina con él. {{trash}}',
  'space.deleteConfirmViewsTrashDescription_other':
    'Sus {{count}} vistas guardadas se eliminan con él. {{trash}}',
  'space.deleteFailed': 'No se ha podido eliminar el espacio',
  'space.renameFailed': 'No se ha podido renombrar el espacio',
  'space.accentFailed': 'No se ha podido actualizar el color de acento',
  'space.createSpaceLabel': 'Crear espacio nuevo',
  'space.createSpaceCta': 'Crear',
  'space.createSpaceFailed': 'No se ha podido crear el espacio',
  'space.newSpacePlaceholder': 'Nombre del nuevo espacio',
  'space.cancelLabel': 'Cancelar',
  'space.accentBadge': 'Espacio {{name}} — haz clic para cambiar',

  'spaceSwitcher.shortcutHint': 'Consejo: Alt+1–9 para cambiar de espacio',
  'spaceSwitcher.createAnotherHint': 'Crear otro espacio…',
}
