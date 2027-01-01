/**
 * i18n namespace: data — Spanish (`es`).
 *
 * Mirrors `src/lib/i18n/data.ts` key for key, in the same order.
 */

export const data: Record<string, string> = {
  'data.importTitle': 'Importar',
  'data.importDesc':
    'Importa como páginas archivos Markdown, de texto y Org, grafos de Logseq, bóvedas de Obsidian, exportaciones de Notion y notas de Evernote y Joplin.',
  'data.importButton': 'Elegir archivos',
  'data.importFolderButton': 'Importar carpeta',
  'data.importObsidianButton': 'Importar bóveda de Obsidian',
  'data.importEnexButton': 'Importar Evernote (.enex)',
  'data.importEnexParseFailed':
    'No se ha podido leer {{name}}: no es una exportación de Evernote válida.',
  'data.importJexButton': 'Importar Joplin (.jex)',
  'data.importJexParseFailed':
    'No se ha podido leer {{name}}: no es una exportación de Joplin válida.',
  'data.importEnexNoteLinks_one':
    '{{count}} enlace a una nota de Evernote se queda como enlace de Evernote: su texto no nombra ninguna nota de su archivo.',
  'data.importEnexNoteLinks_other':
    '{{count}} enlaces a notas de Evernote se quedan como enlaces de Evernote: su texto no nombra ninguna nota de su archivo.',
  'data.importJexSkipped_one': 'Se ha omitido {{count}} elemento ilegible o cifrado.',
  'data.importJexSkipped_other': 'Se han omitido {{count}} elementos ilegibles o cifrados.',
  'data.importFolderSkipped_one':
    'Se ha omitido {{count}} archivo que no es una nota, una imagen ni un PDF.',
  'data.importFolderSkipped_other':
    'Se han omitido {{count}} archivos que no son notas, imágenes ni PDF.',
  'data.importZipSkipped_one':
    'Esta carpeta contiene un archivo .zip que no se ha leído. Descomprímelo y elige la carpeta que contiene.',
  'data.importZipSkipped_other':
    'Esta carpeta contiene {{count}} archivos .zip que no se han leído. Descomprímelos y elige la carpeta que contienen.',
  'data.importLogseqQueriesKept_one':
    '{{count}} consulta de Logseq no tiene equivalente aquí y se ha conservado como bloque de código para rehacerla.',
  'data.importLogseqQueriesKept_other':
    '{{count}} consultas de Logseq no tienen equivalente aquí y se han conservado como bloques de código para rehacerlas.',
  'data.importNotionDatabases_one':
    'Se ha omitido {{count}} tabla de base de datos de Notion (.csv); sus filas se importan como páginas.',
  'data.importNotionDatabases_other':
    'Se han omitido {{count}} tablas de bases de datos de Notion (.csv); sus filas se importan como páginas.',
  'data.importBibliographyButton': 'Importar bibliografía (.bib/.json)',
  'data.importFilesLabel': 'Archivos Markdown, de texto u Org',
  'data.importFolderLabel':
    'Carpeta (grafo de Logseq, exportación de Notion o cualquier carpeta Markdown)',
  'data.importObsidianLabel': 'Bóveda de Obsidian',
  'data.importEnexLabel': 'Evernote',
  'data.importJexLabel': 'Joplin',
  'data.importBibliographyLabel': 'Bibliografía',
  'data.importBibliographyResult_one':
    'Se ha importado {{count}} página de referencia (entradas omitidas: {{skipped}})',
  'data.importBibliographyResult_other':
    'Se han importado {{count}} páginas de referencia (entradas omitidas: {{skipped}})',
  'data.importBibliographyUnsupported':
    'No se puede importar {{name}}: solo se admiten archivos de bibliografía .bib y .json.',
  'data.importBibliographyEmpty': 'No se puede importar {{name}}: el archivo está vacío.',
  'data.importCancelButton': 'Cancelar',
  'data.importStopping': 'Deteniendo...',
  'data.importCancelled_one': 'Importación cancelada — {{count}} archivo importado.',
  'data.importCancelled_other': 'Importación cancelada — {{count}} archivos importados.',
  'data.importTargetSpace': 'Importando en: {{name}}',
  'data.importViewAction': 'Ver',
  'data.importingMessage': 'Importando...',
  'data.importSpaceNotReady': 'Selecciona un espacio antes de importar.',
  'data.importAlreadyRunning':
    'Otra importación sigue en curso. Espera a que termine o cancélala primero.',
  'data.importingProgress': 'Importando archivo {{index}} de {{total}}: {{name}}',
  'data.importingProgressDetail': '{{blocks}} bloques · {{bytes}} procesados',
  'data.importingBlocks': 'Bloque {{done}} de {{total}}',
  'data.importedBlocks_one': '{{count}} bloque',
  'data.importedBlocks_other': '{{count}} bloques',
  'data.importedMessage_one': 'Importado: {{blocks}} de {{count}} archivo',
  'data.importedMessage_other': 'Importado: {{blocks}} de {{count}} archivos',
  'data.importedNotesMessage_one': 'Importado: {{blocks}} de {{count}} nota',
  'data.importedNotesMessage_other': 'Importado: {{blocks}} de {{count}} notas',
  'data.importResultSummary_one': 'Se ha importado “{{title}}”: {{count}} bloque',
  'data.importResultSummary_other': 'Se ha importado “{{title}}”: {{count}} bloques',
  'data.importResultProperties_one': '{{count}} propiedad',
  'data.importResultProperties_other': '{{count}} propiedades',
  'data.importResultPages_one': 'Se ha importado {{count}} página',
  'data.importResultPages_other': 'Se han importado {{count}} páginas',
  'data.importResultBlocks_one': '{{count}} bloque',
  'data.importResultBlocks_other': '{{count}} bloques',
  'data.importNoContent': 'No se ha importado ningún contenido.',
  'data.importUpToDate': 'Ya está actualizado',
  'data.importAllFailed_one': 'No se ha podido importar {{count}} archivo.',
  'data.importAllFailed_other': 'No se ha podido importar ninguno de los {{count}} archivos.',
  'data.importFailuresHeading_one': 'No se ha podido importar {{count}} archivo',
  'data.importFailuresHeading_other': 'No se han podido importar {{count}} archivos',
  'data.importWarningsHeading_one': '{{count}} advertencia',
  'data.importWarningsHeading_other': '{{count}} advertencias',
  'data.importFailedFile': 'No se ha podido importar {{name}}',
  'data.importFailedFileDetail': 'No se ha podido importar {{name}}: {{reason}}',
  'data.importLinkingFailed':
    'No se han podido completar los enlaces entre las notas importadas: {{reason}}',
  'data.importSpaceFileFailed':
    'No se ha podido restaurar el archivo .agaric/space.json de la exportación: {{reason}}',
  'data.importTimeDropped': '{{name}}: “{{line}}” se ha leído como un día, sin la hora.',
  'data.importNameKeptAsText':
    '{{name}}: “{{line}}” se ha quedado como texto: ninguna propiedad puede llamarse así.',
  'data.importOldEncoding':
    '{{name}} no es UTF-8. Se ha leído como un archivo de texto antiguo de Windows: comprueba sus acentos.',
  'data.importBrokenLetters':
    'Algunas letras de {{name}} no se han podido leer y aparecen como \uFFFD.',
  'data.importNoteFilesTooLarge': 'Los archivos de una nota no pueden superar {{limit}} en total.',
  'data.importPropertyDefFailed': 'No se ha podido restaurar la propiedad “{{key}}”: {{reason}}',
  'data.importTagFailed': 'No se ha podido restaurar la etiqueta “{{name}}”: {{reason}}',
  'data.importResultUpdated_one': '{{count}} página existente actualizada',
  'data.importResultUpdated_other': '{{count}} páginas existentes actualizadas',
  'data.importResultUpToDate_one': '{{count}} página existente ya estaba actualizada',
  'data.importResultUpToDate_other': '{{count}} páginas existentes ya estaban actualizadas',
  'data.importMergeTitle_one': '¿Actualizar una página existente?',
  'data.importMergeTitle_other': '¿Actualizar {{count}} páginas existentes?',
  'data.importMergeDescription_one':
    'Un archivo tiene el título de esta página, así que la importación la actualiza en su sitio: las líneas cambiadas actualizan sus bloques, las líneas nuevas añaden bloques y las líneas que faltan en el archivo van a la papelera. Desde el historial de la página se puede revertir la actualización.',
  'data.importMergeDescription_other':
    'Estos archivos tienen los títulos de páginas existentes, así que la importación actualiza cada una en su sitio: las líneas cambiadas actualizan sus bloques, las líneas nuevas añaden bloques y las líneas que faltan en un archivo van a la papelera. Desde el historial de una página se puede revertir su actualización.',
  'data.importMergeConfirm': 'Actualizar e importar',
  'data.importMergeSpace': 'En el espacio {{name}}:',
  'data.importVaultTitle_one': '¿Restaurar {{count}} espacio?',
  'data.importVaultTitle_other': '¿Restaurar {{count}} espacios?',
  'data.importVaultDescription':
    'Esta carpeta es una exportación de todos los espacios. Las notas y las definiciones de propiedades de cada espacio se importan en el espacio con su nombre, que se crea si no existe; el espacio activo se queda como está. No se restauran el historial, los ID de bloque ni la papelera.',
  'data.importVaultConfirm': 'Restaurar espacios',
  'data.importVaultExisting': '{{name}}: importado en el espacio existente',
  'data.importVaultNew': '{{name}}: creado',
  'data.importSpaceCreateFailed': 'no se ha podido crear el espacio: {{reason}}',
  'data.importMergeCheckFailed':
    'La importación no se ha ejecutado: no se han podido leer las páginas que actualizaría: {{reason}}',
  'data.importShowAll': 'Mostrar todo',
  'data.importShowLess': 'Mostrar menos',
  'data.importFileProgressLabel': 'Progreso de la importación de archivos',
  'data.importBlockProgressLabel': 'Progreso de la importación de bloques',
  'data.exportTitle': 'Exportar todas las páginas',
  'data.exportDesc': 'Descarga todas las páginas como un ZIP de archivos Markdown.',
  'data.exportButton': 'Exportar este espacio',
  'data.exportCurrentSpaceLabel': 'Espacio actual',
  'data.exportAllSpacesLabel': 'Todos los espacios',
  'data.exportSuccess': 'Exportado como {{fileName}}',
  'data.exportFailed': 'No se ha podido exportar',
  'data.exportNoSpace': 'No se ha podido exportar: no queda espacio en este dispositivo.',
  'data.exportPartial': 'La exportación ha terminado con algunos elementos omitidos: {{detail}}',
  'data.exportSkippedPages_one': '{{count}} página omitida',
  'data.exportSkippedPages_other': '{{count}} páginas omitidas',
  'data.exportSkippedAttachments_one': '{{count}} adjunto omitido',
  'data.exportSkippedAttachments_other': '{{count}} adjuntos omitidos',
  'data.exportAllSpacesDesc':
    'Descarga todos los espacios en un único ZIP, con una carpeta por espacio.',
  'data.exportAllSpacesButton': 'Exportar todos los espacios',
  'data.savedToDownloads': '{{fileName}} se ha guardado en Descargas',
  'data.snapshotTitle': 'Copia de seguridad',
  'data.snapshotLabel': 'Instantánea diaria',
  'data.snapshotDesc':
    'Agaric guarda una copia de tus notas cada día; al restaurar una, ocupa su lugar.',
  'data.snapshotLast': 'Última instantánea: {{time}}',
  'data.snapshotNone':
    'Aún no hay ninguna instantánea. La primera se toma poco después de que se inicie Agaric.',
  'data.snapshotUnreadable': 'No se ha podido leer la hora de la última instantánea.',
  'data.snapshotOpenFolder': 'Abrir carpeta',
  'data.snapshotOpenFolderFailed': 'No se ha podido abrir la carpeta de datos',
  'data.snapshotRestoreButton': 'Restaurar…',
  'data.snapshotRestoreTitle': '¿Restaurar una instantánea diaria?',
  'data.snapshotRestoreDesc':
    'Agaric se reinicia con tus notas tal como estaban cuando se tomó la instantánea. Los cambios y adjuntos posteriores solo vuelven desde un dispositivo vinculado que los tenga, en su próxima sincronización. Las notas que tienes ahora y los archivos adjuntados desde la instantánea se conservan junto a la base de datos durante 30 días y después se eliminan.',
  'data.snapshotRestoreSelectLabel': 'Instantánea',
  'data.snapshotRestoreConfirm': 'Restaurar y reiniciar',
  'data.snapshotRestoreListFailed': 'No se han podido listar las instantáneas',
  'data.snapshotRestoreFailed': 'No se ha restaurado la instantánea: {{reason}}',
  'data.mirrorTitle': 'Espejo Markdown',
  'data.mirrorDesc':
    'Mantiene cada página como un archivo .md en la carpeta que elijas y puede leer lo que cambies en ella.',
  'data.mirrorFolderLabel': 'Carpeta del espejo',
  'data.mirrorUnsupported':
    'Solo la aplicación de escritorio mantiene esta carpeta; las notas que escribas aquí llegan a ella al sincronizar.',
  'data.mirrorOff': 'Desactivado. No se ha elegido ninguna carpeta.',
  'data.mirrorChooseButton': 'Elegir carpeta…',
  'data.mirrorTurnOffButton': 'Desactivar',
  'data.mirrorAdoptLabel': 'Abrir una carpeta de notas',
  'data.mirrorAdoptDesc':
    'Importa una bóveda de Obsidian o una carpeta de archivos Markdown a un espacio nuevo y deja la carpeta donde está.',
  'data.mirrorAdoptInfo':
    'La carpeta pasa a ser la carpeta espejo del espacio nuevo, y no se reescribe ni se mueve ningún archivo. Un grafo de Logseq se importa en su lugar, como los archivos de Evernote y Org.',
  'data.mirrorAdoptButton': 'Abrir una carpeta de notas…',
  'data.mirrorAdoptImporting': 'Importando {{current}} de {{total}}…',
  'data.mirrorAdoptCancel': 'Cancelar',
  'data.mirrorAdoptLogseq':
    'Esa carpeta es un grafo de Logseq. Los grafos de Logseq se importan, no se abren donde están: usa Importar, más arriba.',
  'data.mirrorAdoptFailed': 'No se abrió la carpeta: {{reason}}',
  'data.mirrorAdoptTitle': '¿Conservar «{{name}}» tal como está?',
  'data.mirrorAdoptDescription':
    'Sus notas están en el espacio nuevo «{{name}}». Agaric no toca tus archivos hasta que cambies una nota aquí. Entonces reescribe las líneas cambiadas de esa nota.',
  'data.mirrorAdoptPages': 'Si renombras o borras una página aquí, lo mismo pasa con su archivo.',
  'data.mirrorAdoptPagesInfoLabel': 'Más sobre páginas renombradas y borradas',
  'data.mirrorAdoptPagesInfo':
    'El archivo de una página renombrada cambia de nombre en su carpeta, y solo se mueve si cambia la parte anterior a la última / del título. También cambian los enlaces a ella en tus otras notas. El archivo de una página borrada va a la papelera del sistema.',
  'data.mirrorAdoptConfirm': 'Conservarla donde está',
  'data.mirrorAdoptDecline': 'Ahora no',
  'data.mirrorAdoptChangesHeading_one':
    '{{count}} archivo tiene líneas que Agaric escribiría de otra forma',
  'data.mirrorAdoptChangesHeading_other':
    '{{count}} archivos tienen líneas que Agaric escribiría de otra forma',
  'data.mirrorAdoptNoChanges': 'Agaric lee cada nota tal como está escrita.',
  'data.mirrorAdoptLeftAloneHeading_one':
    '{{count}} archivo sin tocar: no es una nota que Agaric haya importado, o no está en UTF-8',
  'data.mirrorAdoptLeftAloneHeading_other':
    '{{count}} archivos sin tocar: no son notas que Agaric haya importado, o no están en UTF-8',
  'data.mirrorAdopted': 'Agaric mantiene «{{name}}» al día con su espacio.',
  'data.mirrorFailed': 'No se ha cambiado la carpeta del espejo: {{reason}}',
  'data.mirrorPaused': 'En pausa: {{reason}}',
  'data.mirrorPausedByFolderMissing': 'falta la carpeta {{folder}}',
  'data.mirrorPausedByOtherDevice':
    'el archivo .agaric-mirror de la carpeta nombra otro dispositivo: dos dispositivos no pueden usar la misma carpeta de espejo, así que elige una carpeta vacía para este',
  'data.mirrorPausedByMarkerMissing':
    'la carpeta no tiene el archivo .agaric-mirror, así que quizá ya no sea el espejo de este dispositivo: vuelve a ponerlo si se borró por error, o elige una carpeta vacía',
  'data.mirrorPausedByMarkerUnreadable':
    'no se puede leer el archivo .agaric-mirror de la carpeta: {{error}}',
  'data.mirrorPausedByEmptied':
    'la carpeta {{folder}} está vacía; vuelve a elegirla para escribir en ella todas las páginas',
  'data.mirrorPausedByEmptiedAdopted':
    'la carpeta {{folder}} está vacía; vuelve a poner sus archivos o desactiva el espejo',
  'data.mirrorPausedByRestored':
    'se restauró una instantánea diaria, y puede haber archivos en la carpeta más recientes que las notas; sincroniza con tus dispositivos emparejados y vuelve a elegir la carpeta para continuar. La lectura de los cambios se desactivó',
  'data.mirrorPausedByRestoredAdopted':
    'se restauró una instantánea diaria, y puede haber archivos en la carpeta más recientes que las notas; sincroniza con tus dispositivos emparejados, desactiva el espejo, lo que deja cada archivo como está, y vuelve a abrir la carpeta de notas, lo que la importa a un espacio nuevo',
  'data.mirrorPausedByBehind':
    'las notas son más antiguas que la carpeta, como tras restaurar una copia de seguridad o empezar de nuevo; vuelve a elegir la carpeta para escribir en ella las páginas, sin quitar ni sobrescribir ningún archivo, o elige otra',
  'data.mirrorPausedByBehindAdopted':
    'las notas son más antiguas que la carpeta, como tras restaurar una copia de seguridad o empezar de nuevo; desactiva el espejo, lo que deja cada archivo como está, y vuelve a abrir la carpeta de notas, lo que la importa a un espacio nuevo',
  'data.mirrorPausedByNotStarted': 'el espejo no se ha podido iniciar: {{error}}',
  'data.mirrorPausedFolderMissing': 'El espejo Markdown está en pausa: falta su carpeta',
  'data.mirrorPausedNotice': 'El espejo Markdown está en pausa',
  'data.mirrorDivergedHeading': 'Cambiado fuera de Agaric; aún no se ha leído',
  'data.mirrorDivergedNone': 'Ningún archivo ha cambiado fuera de Agaric.',
  'data.mirrorFailedHeading': 'No se ha podido escribir o leer',
  'data.mirrorIngestedWarnings_one': '{{path}} se ha leído con una advertencia: {{first}}',
  'data.mirrorIngestedWarnings_other': '{{path}} se ha leído con {{count}} advertencias: {{first}}',
  'data.mirrorIngestedWarningsFiles_one': '{{count}} archivo se ha leído con advertencias',
  'data.mirrorIngestedWarningsFiles_other': '{{count}} archivos se han leído con advertencias',
  'data.mirrorFailedItem': '{{path}}: {{message}}',
  'data.mirrorFailedByNoAccess': 'Agaric no tiene permiso para leerlo o escribirlo',
  'data.mirrorFailedByDiskFull': 'el disco está lleno',
  'data.mirrorFailedByDisk': 'no se ha podido leer o escribir: {{error}}',
  'data.mirrorFailedByNotUtf8': 'no es texto UTF-8; guárdalo como UTF-8',
  'data.mirrorFailedByEmpty': 'está vacío, así que su página conserva sus bloques',
  'data.mirrorFailedByTitleTaken': 'el espacio ya tiene una página titulada «{{title}}»',
  'data.mirrorFailedByOutsideSpaces':
    'solo se leen los archivos que están dentro de la carpeta de un espacio',
  'data.mirrorFailedByMovedOutsideSpaces':
    'se ha movido fuera de las carpetas de los espacios; vuelve a ponerlo en una',
  'data.mirrorFailedBySpaceNotMirrored':
    'se ha movido a un espacio que no está entre los reflejados',
  'data.mirrorFailedByLosesProperties':
    'ese espacio define sus propiedades de otra forma, así que moverlo quitaría valores; mueve la página en Agaric',
  'data.mirrorReadBackTrashed':
    '{{path}} se ha borrado de la carpeta del espejo, así que su página ha pasado a la Papelera',
  'data.mirrorReadBackRenamed':
    '{{path}} se ha renombrado o movido en la carpeta del espejo, y su página con él',
  'data.mirrorReadBackCreated':
    '{{path}} se ha añadido a la carpeta del espejo y ahora es una página',
  'data.mirrorReadBackSeveral': 'Por cambios en la carpeta del espejo: {{changes}}',
  'data.mirrorReadBackTrashedCount_one': '{{count}} página pasada a la Papelera',
  'data.mirrorReadBackTrashedCount_other': '{{count}} páginas pasadas a la Papelera',
  'data.mirrorReadBackRenamedCount_one': '{{count}} página renombrada o movida',
  'data.mirrorReadBackRenamedCount_other': '{{count}} páginas renombradas o movidas',
  'data.mirrorReadBackCreatedCount_one': '{{count}} página nueva',
  'data.mirrorReadBackCreatedCount_other': '{{count}} páginas nuevas',
  'data.mirrorReadBackLabel': 'Leer los cambios externos',
  'data.mirrorReadBackDesc':
    'Lo que cambies, añadas, renombres o borres en la carpeta cambia también en Agaric.',
  'data.mirrorReadBackInfo':
    'El historial de una página permite revertir un cambio leído. Un archivo borrado pasa su página a la Papelera, que la borra definitivamente a los 90 días. Si está desactivado, Agaric sigue escribiendo los archivos y nunca sobrescribe uno que se haya cambiado en otro lugar.',
  'data.mirrorReadBackFailed': 'No se ha cambiado la lectura de cambios externos: {{reason}}',
  'data.mirrorSpacesHeading': 'Espacios reflejados',
  'data.mirrorSpaceFailed': 'No se han cambiado los espacios reflejados: {{reason}}',
  'data.mirrorCopyFilesLabel': 'Copiar los adjuntos en la carpeta',
  'data.mirrorCopyFilesDesc':
    'Copia las imágenes y los archivos que enlazan tus páginas en una carpeta assets junto a ellas.',
  'data.mirrorCopyFilesFailed': 'No se ha cambiado la copia de adjuntos: {{reason}}',
  'data.mirrorAskMassChangeLabel': 'Preguntar antes de leer muchos cambios',
  'data.mirrorAskMassChangeDesc':
    'Cuando muchos archivos cambian o desaparecen a la vez, Agaric pregunta antes de leerlos.',
  'data.mirrorAskMassChangeInfo':
    'Así tus notas están protegidas si se borra una carpeta por error. Desactívalo si a menudo cambias muchos archivos a propósito, como al cambiar el nombre de una nota a la que enlazan muchas otras.',
  'data.mirrorAskMassChangeFailed':
    'No se ha cambiado la opción de preguntar antes de leer muchos cambios: {{reason}}',
  'data.mirrorReadMassChangeDesc':
    'Muchos archivos de un espacio han cambiado o desaparecido a la vez fuera de Agaric, así que Agaric pregunta antes de leerlos. Al leerlos se aplican todos los cambios de la lista, y una página cuyo archivo se borró pasa a la Papelera.',
  'data.mirrorMassChangeTurnOff':
    'Si cambias muchos archivos a la vez a propósito, como al cambiar el nombre de una nota a la que enlazan muchas otras, puedes hacer que Agaric deje de preguntar.',
  'data.mirrorMassChangeShowSetting': 'Mostrar la opción',
  'data.mirrorMassChangeReview': 'Revisar…',
  'data.mirrorHeld':
    'Muchos archivos de {{spaces}} han cambiado o desaparecido a la vez fuera de Agaric, así que no se lee nada hasta que los revises',
  'data.mirrorReadPendingTitle': '¿Leer lo que ha cambiado?',
  'data.mirrorReadPendingDesc_one':
    'Este archivo ha cambiado fuera de Agaric y aún no se ha leído. Al activar la lectura de cambios externos, se lee.',
  'data.mirrorReadPendingDesc_other':
    'Estos {{count}} archivos han cambiado fuera de Agaric y aún no se han leído. Al activar la lectura de cambios externos, se leen.',
  'data.mirrorPendingEdited': 'Editados: se leen en sus páginas',
  'data.mirrorPendingNew':
    'Nuevos: cada uno pasa a ser una página, o es el nuevo lugar de un archivo movido',
  'data.mirrorPendingGone':
    'Desaparecidos: sus páginas pasan a la Papelera, salvo que el archivo se haya movido',
  'data.mirrorReadPendingConfirm': 'Leerlos',
  'data.mirrorReadPendingCancel': 'Mantenerla desactivada',
  'data.exportAllSpacesNoSpaces': 'No hay espacios que exportar',
}
