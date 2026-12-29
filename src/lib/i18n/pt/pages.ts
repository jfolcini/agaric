/**
 * i18n namespace: pages — Portuguese (`pt`).
 *
 * Mirrors `src/lib/i18n/pages.ts` key for key, in the same order.
 */

export const pages: Record<string, string> = {
  'pageTree.createUnder': 'Criar página em {{path}}',
  'pageEditor.empty.message': 'Nenhuma página aberta',
  'pageEditor.empty.description':
    'Este espaço ainda não tem uma página aberta. Vá ao Diário para começar a escrever ou navegue pelas suas páginas.',
  'pageEditor.empty.goToJournal': 'Ir para o Diário',
  'newPageDialog.title': 'Nova página',
  'newPageDialog.inputLabel': 'Título da nova página',
  'newPageDialog.placeholder': 'Sem título',
  'newPageDialog.startFrom': 'Começar com',
  'newPageDialog.emptyPage': 'Página vazia',
  'newPageDialog.parentPath': 'Dentro de {{path}}',
  'newPageDialog.similarHeading': 'Páginas parecidas: abrir uma delas?',
  'newPageDialog.exists': 'Já existe uma página chamada “{{title}}”.',
  'newPageDialog.aliasExists': '“{{alias}}” é um alias de “{{title}}”.',
  'newPageDialog.aliasOf': 'alias: {{alias}}',
  'newPageDialog.open': 'Abrir',
  'newPageDialog.openPage': 'Abrir {{title}}',
  'newPageDialog.openExisting': 'Abri-la',
  'newPageDialog.create': 'Criar',
  'newPageDialog.cancel': 'Cancelar',
  'pages.nameTieRenamed_one':
    'A página “{{from}}” foi renomeada para “{{to}}”: outra página neste espaço já tinha esse nome.',
  'pages.nameTieRenamed_other':
    '{{count}} páginas cujos nomes já eram usados por outra página do mesmo espaço foram renomeadas. O Histórico lista cada renomeação.',
  'pageTree.pagesIn': 'Páginas em {{path}}',
  'pagesTree.title': 'Árvore de páginas',
  'pagesTree.empty': 'Nenhuma página filha.',
  'pagesTree.ariaLabel': 'Páginas filhas de {{title}}',
}
