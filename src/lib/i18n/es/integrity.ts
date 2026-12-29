/**
 * i18n namespace: integrity — Spanish (`es`).
 *
 * Mirrors `src/lib/i18n/integrity.ts` key for key, in the same order.
 */

export const integrity: Record<string, string> = {
  'integrity.title': 'Comprobación de integridad',
  'integrity.description':
    'Comprueba que los recuentos, los enlaces, las etiquetas y la agenda coincidan con tus notas, sin cambiarlas.',
  'integrity.runButton': 'Ejecutar comprobación',
  'integrity.resultLabel': 'Resultado de la comprobación de integridad',
  'integrity.runFailed': 'La comprobación de integridad ha fallado',
  'integrity.cleanTitle': 'Todo está en orden',
  'integrity.cleanDetail_one': '{{count}} bloque comprobado.',
  'integrity.cleanDetail_other': '{{count}} bloques comprobados.',
  'integrity.divergedSummary_one':
    '{{count}} fila no coincide con una reconstrucción nueva ({{blocks}} bloques comprobados, {{date}}).',
  'integrity.divergedSummary_other':
    '{{count}} filas no coinciden con una reconstrucción nueva ({{blocks}} bloques comprobados, {{date}}).',
  'integrity.artefactLine_one': '{{count}} fila divergente en {{artefact}}',
  'integrity.artefactLine_other': '{{count}} filas divergentes en {{artefact}}',
  'integrity.sampleKeys': 'Ejemplos: {{keys}}',
  'integrity.copyButton': 'Copiar para un informe de error',
  'integrity.copyGroupButton': 'Copiar estas filas',
  'integrity.copied': 'Informe de integridad copiado',
  'integrity.copyFailed': 'No se ha podido copiar el informe de integridad',
  'integrity.reportTitle_one': 'Comprobación de integridad: {{count}} divergencia',
  'integrity.reportTitle_other': 'Comprobación de integridad: {{count}} divergencias',
  'integrity.summaryRebuildableOneTable_one':
    '{{count}} fila en {{table}} está desactualizada (reconstruible).',
  'integrity.summaryRebuildableOneTable_other':
    '{{count}} filas en {{table}} están desactualizadas (reconstruibles).',
  'integrity.summaryRebuildable_one':
    '{{count}} fila en {{tables}} cachés está desactualizada (reconstruible).',
  'integrity.summaryRebuildable_other':
    '{{count}} filas en {{tables}} cachés están desactualizadas (reconstruibles).',
  'integrity.summaryEngine_one': '{{count}} fila no coincide con el motor de sincronización.',
  'integrity.summaryEngine_other': '{{count}} filas no coinciden con el motor de sincronización.',
  'integrity.summaryScanned_one': '{{count}} bloque comprobado el {{date}}.',
  'integrity.summaryScanned_other': '{{count}} bloques comprobados el {{date}}.',
  'integrity.groupRebuildableTitle': 'Cachés desactualizadas (reconstruibles)',
  'integrity.groupRebuildableDetail':
    'Estas tablas son copias que la aplicación crea a partir de tus notas y se han quedado atrás, normalmente después de que una actualización cambiara cómo se crean. Reconstruirlas a partir de tus notas es seguro y no se pierde nada.',
  'integrity.groupRebuildableAction':
    'Si quieres informar del problema, copia primero el informe y después reconstruye.',
  'integrity.groupEngineTitle': 'Discrepancias con el motor de sincronización',
  'integrity.groupEngineDetail':
    'La base de datos de tus notas y el motor de sincronización tienen versiones distintas de estas filas. Una reconstrucción no lo soluciona, y sincronizar puede propagar cualquiera de las dos versiones.',
  'integrity.groupEngineAction':
    'Copia el informe y notifica el error antes de volver a sincronizar.',
  'integrity.summaryRecords_one':
    '{{count}} registro de tus archivos adjuntos o espacios no coincide con tus notas (una reconstrucción no lo soluciona).',
  'integrity.summaryRecords_other':
    '{{count}} registros de tus archivos adjuntos o espacios no coinciden con tus notas (una reconstrucción no lo soluciona).',
  'integrity.groupRecordsTitle': 'Registros que una reconstrucción no reescribe',
  'integrity.groupRecordsDetail':
    'La aplicación escribe su registro de archivos adjuntos y su lista de espacios mientras trabajas, en lugar de construirlos a partir de tus notas, y estas filas ya no coinciden con tus notas. Reconstruir las cachés no las reescribe.',
  'integrity.groupRecordsAction': 'Copia el informe y notifica el error.',
  'integrity.summaryIds_one':
    '{{count}} bloque tiene un ID con un formato no estándar (las acciones masivas de la papelera lo omiten).',
  'integrity.summaryIds_other':
    '{{count}} bloques tienen ID con un formato no estándar (las acciones masivas de la papelera los omiten).',
  'integrity.groupIdsTitle': 'Bloques con ID en un formato no estándar',
  'integrity.groupIdsDetail':
    'Estos bloques se guardaron con un ID escrito de forma distinta al formato estándar, probablemente por una versión anterior. Las acciones masivas de la papelera, como Vaciar papelera y Restaurar todo, los omiten. Una reconstrucción no cambia los ID.',
  'integrity.groupIdsAction':
    'Copia el informe y notifica el error para que se pueda decidir la reparación.',
  'integrity.problem.idForm': 'ID en un formato no estándar',
  'integrity.table.search': 'Índice de búsqueda',
  'integrity.table.pages': 'Lista de páginas',
  'integrity.table.pageLinks': 'Enlaces entre páginas',
  'integrity.table.blockLinks': 'Enlaces entre bloques',
  'integrity.table.unresolvedLinks': 'Enlaces a la espera de su destino',
  'integrity.table.inlineTags': 'Etiquetas en línea',
  'integrity.table.inheritedTags': 'Etiquetas heredadas',
  'integrity.table.tags': 'Lista de etiquetas',
  'integrity.table.agenda': 'Agenda',
  'integrity.table.projectedAgenda': 'Tareas repetitivas en la agenda',
  'integrity.table.attachmentFiles': 'Archivos adjuntos',
  'integrity.table.blockPlacement': 'Página y espacio de cada bloque',
  'integrity.table.spaces': 'Lista de espacios',
  'integrity.table.blocks': 'Bloques',
  'integrity.table.attachments': 'Adjuntos',
  'integrity.table.blockTags': 'Etiquetas de los bloques',
  'integrity.table.pageAliases': 'Alias de páginas',
  'integrity.table.properties': 'Propiedades',
  'integrity.table.propertyDefinitions': 'Definiciones de propiedades',
  'integrity.tableInline.search': 'el índice de búsqueda',
  'integrity.tableInline.pages': 'la lista de páginas',
  'integrity.tableInline.pageLinks': 'los enlaces entre páginas',
  'integrity.tableInline.blockLinks': 'los enlaces entre bloques',
  'integrity.tableInline.unresolvedLinks': 'los enlaces a la espera de su destino',
  'integrity.tableInline.inlineTags': 'las etiquetas en línea',
  'integrity.tableInline.inheritedTags': 'las etiquetas heredadas',
  'integrity.tableInline.tags': 'la lista de etiquetas',
  'integrity.tableInline.agenda': 'la agenda',
  'integrity.tableInline.projectedAgenda': 'las tareas repetitivas en la agenda',
  'integrity.tableInline.attachmentFiles': 'los archivos adjuntos',
  'integrity.tableInline.blockPlacement': 'la página y el espacio de cada bloque',
  'integrity.tableInline.spaces': 'la lista de espacios',
  'integrity.problem.olderStrip': 'texto indexado con una regla anterior',
  'integrity.problem.duplicate': 'bloques indexados más de una vez',
  'integrity.problem.rows': 'filas que faltan o que sobran',
  'integrity.problem.counts': 'recuentos desactualizados',
  'integrity.problem.sortKey': 'orden desactualizado',
  'integrity.problem.values': 'valores desactualizados',
  'integrity.problem.engineRows': 'filas que solo tiene una de las partes',
  'integrity.problem.engineValues': 'valores distintos de los del motor de sincronización',
  'integrity.problem.engineCopies': 'bloques que el motor de sincronización tiene más de una vez',
  'integrity.sampleExpected': 'Esperado: {{value}}',
  'integrity.sampleActual': 'Encontrado: {{value}}',
  'integrity.sampleIdForm': 'Encontrado: {{found}} (se esperaba {{expected}})',
  'integrity.sampleKeysMore_one': 'Ejemplos: {{keys}} y {{count}} más',
  'integrity.sampleKeysMore_other': 'Ejemplos: {{keys}} y {{count}} más',
  'integrity.rebuildButton': 'Reconstruir cachés',
  'integrity.rebuilt': 'Cachés reconstruidas',
  'integrity.rebuildFailed': 'No se han podido reconstruir las cachés',
}
