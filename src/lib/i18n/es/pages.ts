/**
 * i18n namespace: pages — Spanish (`es`).
 *
 * Mirrors `src/lib/i18n/pages.ts` key for key, in the same order.
 */

export const pages: Record<string, string> = {
  'pageTree.createUnder': 'Crear página dentro de {{path}}',
  'pageEditor.empty.message': 'No hay ninguna página abierta',
  'pageEditor.empty.description':
    'Este espacio aún no tiene ninguna página abierta. Ve al diario para empezar a escribir o explora tus páginas.',
  'pageEditor.empty.goToJournal': 'Ir al diario',
  'newPageDialog.title': 'Nueva página',
  'newPageDialog.inputLabel': 'Título de la nueva página',
  'newPageDialog.placeholder': 'Sin título',
  'newPageDialog.startFrom': 'Empezar desde',
  'newPageDialog.emptyPage': 'Página vacía',
  'newPageDialog.parentPath': 'Dentro de {{path}}',
  'newPageDialog.similarHeading': 'Páginas parecidas: ¿prefieres abrir una?',
  'newPageDialog.exists': 'Ya existe una página llamada “{{title}}”.',
  'newPageDialog.aliasExists': '“{{alias}}” es un alias de “{{title}}”.',
  'newPageDialog.aliasOf': 'alias: {{alias}}',
  'newPageDialog.open': 'Abrir',
  'newPageDialog.openPage': 'Abrir {{title}}',
  'newPageDialog.openExisting': 'Abrirla',
  'newPageDialog.create': 'Crear',
  'newPageDialog.cancel': 'Cancelar',
  'pages.nameTieRenamed_one':
    'Se ha renombrado “{{from}}” como “{{to}}”: otra página de este espacio ya tenía ese nombre.',
  'pages.nameTieRenamed_other':
    'Se han renombrado {{count}} páginas cuyo nombre ya tenía otra página de su espacio. El historial muestra cada cambio de nombre.',
  'pageTree.pagesIn': 'Páginas en {{path}}',
  'pagesTree.title': 'Árbol de páginas',
  'pagesTree.empty': 'No hay páginas hijas.',
  'pagesTree.ariaLabel': 'Páginas hijas de {{title}}',
}
