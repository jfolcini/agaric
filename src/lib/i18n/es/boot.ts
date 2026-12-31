/**
 * i18n namespace: boot — Spanish (`es`).
 *
 * Mirrors `src/lib/i18n/boot.ts` key for key, in the same order.
 */

export const boot: Record<string, string> = {
  'boot.starting': 'Iniciando Agaric…',
  'boot.failedToStart': 'Agaric no ha podido abrir tus notas',
  'boot.failedToStartHint':
    'Puede que sigan intactas. Vuelve a intentarlo o vuelve a una instantánea diaria.',
  'boot.failedToStartHintPhone':
    'Puede que sigan intactas. Quita Agaric de las aplicaciones recientes y vuelve a abrirlo.',
  'boot.preparingNotes':
    'Preparando tus notas… Tras una actualización puede tardar unos minutos. Mantén Agaric abierto.',
  'boot.recoveredDrafts_one': 'Se ha recuperado {{count}} borrador sin guardar',
  'boot.recoveredDrafts_other': 'Se han recuperado {{count}} borradores sin guardar',
  'boot.showDetailsButton': 'Mostrar detalles',
  'boot.hideDetailsButton': 'Ocultar detalles',
  'boot.copyDiagnosticsLabel': 'Copiar diagnóstico',
  'boot.copiedLabel': '¡Copiado!',
  'boot.recoveryDegradedBody':
    'Tus notas están a salvo, pero puede que falten los cambios recientes hasta que reinicies.',
  'boot.syncQuarantinedBody_one':
    'No se ha podido aplicar {{count}} cambio de otro dispositivo. Se ha conservado, no se ha perdido.',
  'boot.syncQuarantinedBody_other':
    'No se han podido aplicar {{count}} cambios de otro dispositivo. Se han conservado, no se han perdido.',
  'boot.restoreGivenUp':
    'La instantánea no se ha restaurado y tus notas están como estaban. Lo que lo ha impedido: {{reason}}. La instantánea: {{snapshot}}',
  'boot.spacesLoadFailed': 'Agaric no ha podido leer tus espacios. Ciérralo y vuelve a abrirlo.',
  'welcome.title': 'Te damos la bienvenida a Agaric',
  'welcome.description':
    'Notas, un diario y tareas en un solo lugar. Todo se queda en tus dispositivos.',
  'welcome.getStarted': 'Empezar a escribir',
  'welcome.examplePage': 'Echar un vistazo a una página de ejemplo',
  'welcome.examplePageDesc': 'Enlaces, etiquetas y tareas que puedes probar.',
  'welcome.importNotes': 'Traer mis notas',
  'welcome.importNotesDesc': 'De Obsidian, Logseq, Notion, Evernote, Joplin o archivos Markdown.',
  'welcome.pairDevice': 'Conectar mi otro dispositivo',
  'welcome.pairComputer': 'Conectar con mi equipo',
  'welcome.pairDesc': 'Mantén ambos al día.',
  'welcome.examplePageFailed': 'No se ha podido crear la página de ejemplo',
  'welcome.examplePageTitle': 'Empieza aquí',
  'welcome.exampleIdeasTitle': 'Ideas',
  'welcome.exampleIdeasLine': 'Las líneas que enlazan aquí aparecen más abajo.',
  'welcome.exampleTagName': 'ejemplo',
  'welcome.exampleBlock': 'Esta línea es un bloque. Pulsa Intro para crear otro.',
  'welcome.exampleTask': 'Marca esta casilla.',
  'welcome.exampleDue': 'Esta vence hoy. Haz clic en la fecha para cambiarla.',
  'welcome.exampleDueTouch': 'Esta vence hoy. Toca la fecha para cambiarla.',
  'welcome.exampleUnder': 'Unas líneas pueden ir debajo de otras.',
  'welcome.exampleIndent': 'Mayús+Tab mueve esta línea hacia fuera, Tab la devuelve hacia dentro.',
  'welcome.exampleIndentTouch':
    'Desliza a la izquierda para mover esta línea hacia fuera y a la derecha para devolverla.',
  'welcome.exampleSlash':
    'En una línea nueva, escribe / para añadir cualquier cosa: un encabezado, una tabla, una foto.',
  'welcome.exampleLink': 'Esto es un enlace: {{ideas}}. Escribe [[ para crear el tuyo.',
  'welcome.exampleTags': 'Las etiquetas reúnen líneas de todas partes: {{tag}}.',
  'welcome.exampleUndo':
    '¿Has eliminado algo? Deshacer lo recupera, y la papelera también lo guarda.',
  'welcome.exampleUndoTouch':
    '¿Has eliminado algo? Deshacer está en el ⋯ de la barra de herramientas, y la papelera también lo guarda.',
  'welcome.exampleDone':
    '¿Has terminado? Mueve esta página e Ideas a la papelera, cada una desde su menú ⋮.',

  'gestures.coachmark.title': 'Dos gestos que conviene conocer',
  'gestures.coachmark.dismiss': 'Entendido',
  'gestures.swipe.title': 'Desliza una línea',
  'gestures.swipe.desc':
    'Desliza a la derecha para mover una línea hacia dentro y a la izquierda para moverla hacia fuera. Sigue hacia la izquierda para eliminarla.',
  'gestures.longPress.title': 'Mantén pulsada una línea',
  'gestures.longPress.desc':
    'Mantén pulsada una línea y arrástrala para moverla, o suéltala para abrir su menú.',
  'help.referenceTitle': 'Atajos y sintaxis',
  'help.referenceDescription': 'Todos los atajos de teclado y lo que puedes escribir en una línea.',
  'help.guideTitle': 'Guía de escritura',
  'help.guideDescription': 'Lo que puedes escribir en una línea y en qué se convierte.',
  'help.referenceButton': 'Abrir',
  'help.referenceButtonLabel': 'Abrir {{name}}',
  'help.howToTitle': 'Guías',
  'help.howToDescription':
    'Cómo llevar un diario, enlazar tus notas o planificar tus tareas, paso a paso. Se abren en el navegador, en inglés.',
  'help.reportBugTitle': 'Informar de un error',
  'help.reportBugDescription':
    'Cuéntanos qué ha pasado y, si quieres, envíanos los registros recientes de este dispositivo.',
  'help.reportBugButton': 'Informar de un error',
  'help.updateTitle': 'Actualizaciones',
  'help.updateDescription':
    'Agaric busca actualizaciones automáticamente al iniciarse. También puedes buscarlas manualmente.',
  'help.updateCheckNowButton': 'Buscar actualizaciones ahora',
  'help.updateCheckingLabel': 'Comprobando...',
  'help.updateLastCheckedLabel': 'Última comprobación: {{ago}}',
  'help.updateLastCheckedNever': 'Nunca comprobado',
  'help.updateUpToDateLabel': 'Actualizado (v{{version}})',
  'help.updateUpToDateLabelNoVersion': 'Actualizado',
  'help.updateAvailableStatus': 'Actualización disponible: v{{version}}',
  'help.updateCheckFailedLabel': 'No se ha podido buscar actualizaciones. ¿Tienes conexión?',
  'help.updateTryAgain': 'Reintentar',
  'help.version': 'Versión {{version}}',
  'help.copyVersion': 'Copiar versión',
  'help.versionCopied': 'Versión copiada',
  'help.versionCopyFailed': 'No se ha podido copiar la versión',
  'help.updateAvailableToast': 'Agaric {{version}} está disponible',
  'help.updateInstallActionLabel': 'Instalar y reiniciar',
  'help.updateLaterActionLabel': 'Más tarde',
  'help.updateNoneFoundToast': 'Tienes la última versión',
  'help.updateInstallFailedToast': 'No se ha podido instalar la actualización',
  'help.updateInstallFailedReason': 'No se ha podido instalar la actualización: {{reason}}',
  'help.updateMobileHint':
    'Una vez al día, Agaric busca una versión más reciente; instálala desde la página de versiones en GitHub.',
  'help.updateOpenReleasesButton': 'Abrir página de versiones',
  'help.updatePackageManagedHint':
    'Agaric se actualiza desde la tienda de aplicaciones o el gestor de paquetes con el que lo instalaste.',
}
