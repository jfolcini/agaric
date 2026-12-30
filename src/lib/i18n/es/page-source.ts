/**
 * i18n namespace: page-source — Spanish (`es`).
 *
 * Mirrors `src/lib/i18n/page-source.ts` key for key, in the same order.
 */

export const pageSource: Record<string, string> = {
  'pageSource.edit': 'Editar como Markdown',
  'pageSource.editorLabel': 'Código fuente Markdown',
  'pageSource.blockMenuTip': 'Acciones del bloque en el cursor',
  'pageSource.hintTouch':
    'Una línea en blanco separa los bloques; los elementos de lista no la necesitan. «Nueva línea», en la barra de herramientas, empieza una línea nueva en el mismo bloque. Borrar las líneas de un bloque lo elimina, y unir dos bloques elimina el segundo.',
  'pageSource.hint':
    'Una línea en blanco separa los bloques; los elementos de lista no la necesitan. Enter empieza un bloque nuevo y Shift+Enter una línea nueva en el mismo. Cada bloque conserva su id mientras lo editas, y un bloque que cortas y pegas se mueve. Borrar las líneas de un bloque lo elimina, y unir dos bloques elimina el segundo. Escape sale del editor y, si has hecho cambios, pregunta antes.',
  'pageSource.draftRestored': 'Se han restaurado tus cambios sin guardar.',
  'pageSource.ulidHint': 'Apunta a {{title}}',
  'pageSource.ulidHintDeleted': 'Apunta a {{title}}, que se ha eliminado o no existe',
  'pageSource.unresolvedTokens_one': '{{count}} referencia no apunta a nada: {{tokens}}',
  'pageSource.unresolvedTokens_other': '{{count}} referencias no apuntan a nada: {{tokens}}',
  'pageSource.legacyDraft':
    'Los cambios sin guardar de una versión anterior de Editar como Markdown no se pueden abrir aquí. Copia lo que necesites de ellos: guardar, descartar o editar el Markdown de esta página los sustituye.',
  'pageSource.copyLegacyDraft': 'Copiar los cambios anteriores',
  'pageSource.legacyDraftCopied': 'Cambios anteriores copiados',
  'pageSource.copyFailed': 'No se han podido copiar los cambios anteriores',
  'pageSource.loadFailed': 'No se ha podido cargar el código fuente Markdown',
  'pageSource.saveFailed': 'No se ha podido guardar el código fuente Markdown',
  'pageSource.saved': 'Markdown guardado',
  'pageSource.countDeleted_one': '{{count}} bloque eliminado',
  'pageSource.countDeleted_other': '{{count}} bloques eliminados',
  'pageSource.countCreated_one': '{{count}} creado',
  'pageSource.countCreated_other': '{{count}} creados',
  'pageSource.countEdited_one': '{{count}} editado',
  'pageSource.countEdited_other': '{{count}} editados',
  'pageSource.countMoved_one': '{{count}} movido',
  'pageSource.countMoved_other': '{{count}} movidos',
  'pageSource.reportCreated': 'Creados:',
  'pageSource.reportWarnings': 'Guardado de forma distinta a como se escribió:',
  'pageSource.undoStale':
    'La página ha cambiado después de guardar, así que ya no se puede deshacer aquí',
  'pageSource.discardTitle': '¿Descartar los cambios?',
  'pageSource.discardBody':
    'Tus cambios en el Markdown no están guardados. Si los descartas, la página se queda como está.',
  'pageSource.discard': 'Descartar',
  'pageSource.deleteAllTitle': '¿Eliminar todos los bloques de esta página?',
  'pageSource.deleteAllBody':
    'El código fuente está vacío, así que al guardarlo se eliminan todos los bloques de esta página y las propiedades, los alias y las etiquetas de la página.',
  'pageSource.deleteAll': 'Eliminar todo',
  'pageSource.conflictTitle': 'Esta página ha cambiado',
  'pageSource.conflictDescription':
    'Desde que abriste el código fuente, esto ha cambiado en otro lugar:',
  'pageSource.onlyOrderChanged': 'Solo ha cambiado el orden de los bloques.',
  'pageSource.changeAdded': 'Añadido:',
  'pageSource.changeRemoved': 'Eliminado:',
  'pageSource.changeChanged': 'Modificado:',
  'pageSource.view': 'Mostrar',
  'pageSource.modeEdit': 'Editar',
  'pageMode.switchLabel': 'Modo de edición',
  'pageMode.blocks': 'Bloques',
  'pageMode.page': 'Página',
  'pageMode.pageHint': 'Edita toda la página como un solo documento',
  'pageMode.editAsPage': 'Editar como página',
  'pageMode.editAsBlocks': 'Editar como bloques',
  'pageMode.editorLabel': 'Texto de la página',

  'pageMode.todoToggleTip': 'Poner o quitar TODO',
  'pageMode.saveFailed':
    'Algunos cambios de esta página aún no se han podido guardar. Tu texto se conserva y se volverá a guardar con tu próxima edición.',
  'pageMode.saveFailedCopyNow':
    'Algunos cambios de esta página no se han podido guardar ni se ha podido conservar una copia de seguridad de tu texto. Cópialo ahora.',
  'pageMode.placeholder':
    'Escribe [[ para enlazar, @ para etiquetar, (( para referenciar un bloque · Shift+Enter para un salto de línea',
  'pageMode.footerHint.markdown': 'Admite Markdown',
  'pageMode.footerHint.commands': 'Escribe / para ver los comandos',
  'referenceSheet.markdown.title': 'Markdown',
  'referenceSheet.markdown.description': 'Lo que puedes escribir y en qué se convierte.',
  'referenceSheet.markdown.filter': 'Filtrar Markdown',
  'referenceSheet.commands.title': 'Comandos de barra',
  'referenceSheet.commands.description':
    'Escribe / en el texto y, a continuación, el nombre de un comando.',
  'referenceSheet.commands.filter': 'Filtrar comandos',
  'referenceSheet.noMatches': 'Nada coincide con “{{filter}}”',
  'pageMode.keptAsNew_one':
    'Un bloque que estabas editando se ha eliminado en otro lugar. Tu texto se conserva como un bloque nuevo.',
  'pageMode.keptAsNew_other':
    '{{count}} bloques que estabas editando se han eliminado en otro lugar. Tu texto se conserva como bloques nuevos.',
  'pageMode.switchedToBlocks': '{{reason}} Esta página ha vuelto al modo bloques.',
  'pageMode.linkActions': 'Acciones del enlace',
  'pageMode.codeActions': 'Acciones del bloque de código',
  'pageMode.codeCopy': 'Copiar código',
  'pageMode.codeCopied': 'Código copiado al portapapeles',
  'pageMode.codeCopyFailed': 'No se ha podido copiar el código',
  'pageMode.blocked.overCap':
    'El modo página abre páginas de hasta {{cap}} bloques; esta tiene {{blocks}}.',
  'pageMode.blockedInfo': 'Por qué el modo página no está disponible',
  'pageSource.preview': 'Vista previa',
  'pageSource.changes': 'Cambios',
  'pageSource.saveChanges_one': 'Guardar ({{count}} cambio)',
  'pageSource.saveChanges_other': 'Guardar ({{count}} cambios)',
  'pageSource.noChanges': 'Aún no hay cambios en el Markdown.',
  'pageSource.previewEmpty': 'Si se guarda así, la página no tendrá bloques.',
  'pageSource.unchangedLines_one': '{{count}} línea sin cambios',
  'pageSource.unchangedLines_other': '{{count}} líneas sin cambios',
  'pageSource.keepEditing': 'Seguir editando',
  'pageSource.merge': 'Fusionar',
  'pageSource.mergeHint':
    'Fusionar guarda tu texto incorporando los cambios hechos en otro lugar. Donde ambos lados cambiaron un bloque de forma distinta, se conservan las dos versiones.',
  'pageSource.overwrite': 'Sobrescribir',
  'pageSource.overwriteWarning':
    'Sobrescribir impone tu texto sobre todo lo que haya cambiado en otro lugar desde que lo abriste: las ediciones hechas allí se revierten, los bloques añadidos allí se eliminan, los bloques eliminados allí vuelven como copias nuevas y una página renombrada allí queda enlazada por su nombre antiguo, lo que crea una página nueva.',
}
