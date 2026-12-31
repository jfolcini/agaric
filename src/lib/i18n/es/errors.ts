/**
 * i18n namespace: errors — Spanish (`es`).
 *
 * Mirrors `src/lib/i18n/errors.ts` key for key, in the same order, so a
 * translation review is a side-by-side read. Merged into the `es`
 * resource bundle by `src/lib/i18n/es/index.ts`, which is loaded lazily —
 * never import this file from app code; use `t('namespace.key')`.
 *
 * Register and voice follow the English catalog: `tú`, sentence case,
 * neutral Spanish (no Spain- or Latin-America-specific vocabulary).
 */

export const errors: Record<string, string> = {
  'empty.noBlocks': 'Aún no hay bloques. Pulsa + Añadir bloque abajo para empezar a escribir.',
  'empty.noPages': 'Aún no hay páginas. Crea una para empezar.',
  'loadMore.progress': 'Se han cargado {{loaded}} de {{total}}',
  'error.generic': 'Algo ha salido mal',
  'error.loadFailed': 'No se han podido cargar los datos',
  'error.spacesLoadFailed': 'No se han podido actualizar los espacios',
  'error.saveFailed': 'No se ha podido guardar',
  'error.blockNotSaved':
    'No se ha podido guardar este bloque. Tu texto sigue en él, marcado como «Sin guardar», y se volverá a guardar con tu próxima edición o al salir de la página.',
  'error.blockNotSavedNoDraft':
    'No se ha podido guardar este bloque ni conservar una copia de seguridad de tu texto. Solo está en pantalla: cópialo ahora.',
  'error.copyMyText': 'Copiar mi texto',
  'error.createBlockFailed': 'No se ha podido crear el bloque',
  'error.blockNotFound': 'No se ha encontrado ese bloque en la página',
  'error.sectionCrashed': '{{section}} ha encontrado un error',
  'error.unexpected': 'Se ha producido un error inesperado',
  'storage.full':
    'El disco está lleno, así que los cambios no se están guardando. Libera algo de espacio y vuelve a intentarlo.',
  'storage.readOnly':
    'Agaric no puede escribir en su carpeta de datos, así que los cambios no se están guardando. Comprueba que se puede escribir en la carpeta y en su disco.',
  'storage.corrupt':
    'La base de datos está dañada, así que algunas acciones fallan. Exporta tus notas (Configuración › Datos) antes de cambiar nada más.',
  'errorBoundary.dataSafe': 'Tus datos están a salvo — Reintentar vuelve a cargar este panel.',
  'errorBoundary.section.pageEditor': 'Editor de páginas',
  'errorBoundary.section.sidePane': 'Panel lateral',
  'errorBoundary.section.tabBar': 'Barra de pestañas',
  'errorBoundary.section.quickAccess': 'Acceso rápido',
  'errorBoundary.section.findInPage': 'Buscar en la página',
  'errorBoundary.section.commandPalette': 'Paleta de comandos',
  'errorBoundary.section.searchSheet': 'Panel de búsqueda',
  'errorBoundary.section.keyboardShortcuts': 'Atajos de teclado',
  'errorBoundary.section.welcome': 'Bienvenida',
  'errorBoundary.section.gestureCoachMark': 'Guía de gestos',
  'errorBoundary.section.bugReport': 'Informe de error',
  'errorBoundary.section.bottomBar': 'Barra inferior',
  'errorBoundary.section.quickCapture': 'Captura rápida',
  'errorBoundary.section.newPage': 'Nueva página',
  'errorBoundary.section.newMeeting': 'Nueva reunión',
  'errorBoundary.section.syncSetup': 'Configuración de sincronización',
  'errorBoundary.section.notifications': 'Notificaciones',
  'error.loadBlocksFailed': 'No se han podido cargar los bloques',
  'error.pageNotInCurrentSpace': 'Esta página se ha movido a otro espacio',
  'error.pageInTrash': 'Esta página está en la papelera',
  'error.deleteBlockFailed': 'No se ha podido eliminar el bloque',
  'error.reorderBlockFailed': 'No se ha podido reordenar el bloque',
  'error.moveBlockFailed': 'No se ha podido mover el bloque',
  'error.indentBlockFailed': 'No se ha podido aumentar la sangría del bloque',
  'error.maxNestingReached': 'Se ha alcanzado el nivel máximo de anidamiento',
  'error.dedentBlockFailed': 'No se ha podido reducir la sangría del bloque',
  'error.moveBlockUpFailed': 'No se ha podido mover el bloque hacia arriba',
  'error.moveBlockDownFailed': 'No se ha podido mover el bloque hacia abajo',
  'error.createPageFailed': 'No se ha podido crear la página',
  'error.pasteBlocksFailed': 'No se han podido pegar los bloques',
  'error.settingsSaveFailed':
    'No se han podido guardar tus cambios en este dispositivo — puede que el almacenamiento local esté lleno',
  'error.internal': 'Algo ha salido mal.',
  'error.copyDetails': 'Copiar detalles',
  'errorCode.invalidGlob': 'Ese patrón de nombre de página no es válido.',
  'errorCode.invalidRegex': 'Esa expresión regular no es válida.',
  'errorCode.invalidDateFilter':
    'Ese filtro de fecha no es válido. Usa fechas YYYY-MM-DD, con el inicio de un intervalo antes de su final.',
  'errorCode.requiresRefresh':
    'Esto ha cambiado desde que se cargó. Vuelve a cargarlo e inténtalo de nuevo.',
  'errorCode.invalidRepeatRule':
    'Esa regla de repetición no es válida. Usa `daily`, `weekly`, `monthly`, `yearly`, o `+Nd` / `+Nw` / `+Nm` / `+Ny` con N de 1 o más, opcionalmente precedido de `.+` (contar desde que la completas) o `++` (ponerse al día hasta hoy).',
  'errorCode.duplicateAgentName': 'Ya hay otro agente con este nombre.',
  'errorCode.builtinPropertyLocked': 'Esta propiedad es predefinida, así que no se puede cambiar.',
  'errorCode.unacknowledgedPropertyLoss':
    'Los valores han cambiado desde la vista previa. Vuelve a verla antes de confirmar.',
  'errorCode.moveUnderItself': 'Un bloque no puede moverse a una página que está debajo de él.',
  'errorCode.moveTooDeep':
    'Los bloques quedarían anidados a demasiada profundidad, así que no se ha movido nada.',
  'errorCode.alreadyReversed': 'Eso ya está deshecho.',
  'errorCode.mirrorFolderNotEmpty':
    'Esa carpeta contiene archivos. Elige una carpeta vacía o una que este dispositivo ya use como espejo.',
  'errorCode.mirrorFolderOtherDevice':
    'Esa carpeta es el espejo de otro dispositivo. Cada dispositivo necesita su propia carpeta.',
  'errorCode.mirrorFolderHoldsData':
    'Esa carpeta contiene los datos de Agaric o está dentro de ellos. Elige otra.',
  'errorCode.batchTooLarge':
    'Eso es más de lo que se puede deshacer de una vez, así que no se ha cambiado nada. Hazlo por partes más pequeñas.',
}
