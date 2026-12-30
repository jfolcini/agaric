/**
 * i18n namespace: page-source — Portuguese (`pt`).
 *
 * Mirrors `src/lib/i18n/page-source.ts` key for key, in the same order.
 */

export const pageSource: Record<string, string> = {
  'pageSource.edit': 'Editar como Markdown',
  'pageSource.editorLabel': 'Código-fonte Markdown',
  'pageSource.blockMenuTip': 'Ações para o bloco no cursor',
  'pageSource.hintTouch':
    'Uma linha em branco separa os blocos; itens de lista não precisam dela. “Nova linha”, na barra de ferramentas, inicia uma nova linha no mesmo bloco. Apagar as linhas de um bloco o exclui, e juntar dois blocos exclui o segundo.',
  'pageSource.hint':
    'Uma linha em branco separa os blocos; itens de lista não precisam dela. Enter inicia um novo bloco e Shift+Enter uma nova linha no mesmo bloco. Cada bloco mantém seu id enquanto você o edita, e um bloco que você recorta e cola é movido. Apagar as linhas de um bloco o exclui, e juntar dois blocos exclui o segundo. Escape sai do editor, perguntando antes se você fez alterações.',
  'pageSource.draftRestored': 'Suas edições não salvas foram restauradas.',
  'pageSource.ulidHint': 'Aponta para {{title}}',
  'pageSource.ulidHintDeleted': 'Aponta para {{title}}, excluído ou ausente',
  'pageSource.unresolvedTokens_one': '{{count}} referência não aponta para nada: {{tokens}}',
  'pageSource.unresolvedTokens_other': '{{count}} referências não apontam para nada: {{tokens}}',
  'pageSource.legacyDraft':
    'Edições não salvas de uma versão anterior do Editar como Markdown não podem ser abertas aqui. Copie o que precisar delas: salvar, descartar ou editar o Markdown desta página as substitui.',
  'pageSource.copyLegacyDraft': 'Copiar edições anteriores',
  'pageSource.legacyDraftCopied': 'Edições anteriores copiadas',
  'pageSource.copyFailed': 'Não foi possível copiar as edições anteriores',
  'pageSource.loadFailed': 'Não foi possível carregar o código-fonte Markdown',
  'pageSource.saveFailed': 'Não foi possível salvar o código-fonte Markdown',
  'pageSource.saved': 'Markdown salvo',
  'pageSource.countDeleted_one': '{{count}} bloco excluído',
  'pageSource.countDeleted_other': '{{count}} blocos excluídos',
  'pageSource.countCreated_one': '{{count}} criado',
  'pageSource.countCreated_other': '{{count}} criados',
  'pageSource.countEdited_one': '{{count}} editado',
  'pageSource.countEdited_other': '{{count}} editados',
  'pageSource.countMoved_one': '{{count}} movido',
  'pageSource.countMoved_other': '{{count}} movidos',
  'pageSource.reportCreated': 'Criados:',
  'pageSource.reportWarnings': 'Salvo de forma diferente do que foi escrito:',
  'pageSource.undoStale':
    'A página mudou depois de salvar, então isso não pode mais ser desfeito aqui',
  'pageSource.discardTitle': 'Descartar suas alterações?',
  'pageSource.discardBody':
    'Suas alterações no Markdown não foram salvas. Descartá-las deixa a página como está.',
  'pageSource.discard': 'Descartar',
  'pageSource.deleteAllTitle': 'Excluir todos os blocos desta página?',
  'pageSource.deleteAllBody':
    'O código-fonte está vazio, então salvá-lo exclui todos os blocos desta página e as propriedades, os aliases e as etiquetas da página.',
  'pageSource.deleteAll': 'Excluir tudo',
  'pageSource.conflictTitle': 'Esta página mudou',
  'pageSource.conflictDescription':
    'Desde que você abriu o código-fonte, isto mudou em outro lugar:',
  'pageSource.onlyOrderChanged': 'Só a ordem dos blocos mudou.',
  'pageSource.changeAdded': 'Adicionado:',
  'pageSource.changeRemoved': 'Removido:',
  'pageSource.changeChanged': 'Alterado:',
  'pageSource.view': 'Exibir',
  'pageSource.modeEdit': 'Editar',
  'pageMode.switchLabel': 'Modo de edição',
  'pageMode.blocks': 'Blocos',
  'pageMode.page': 'Página',
  'pageMode.pageHint': 'Edite a página inteira como um único documento',
  'pageMode.editAsPage': 'Editar como página',
  'pageMode.editAsBlocks': 'Editar como blocos',
  'pageMode.editorLabel': 'Texto da página',

  'pageMode.todoToggleTip': 'Definir ou limpar TODO',
  'pageMode.saveFailed':
    'Algumas alterações desta página ainda não puderam ser salvas. Seu texto foi mantido e será salvo novamente na sua próxima edição.',
  'pageMode.saveFailedCopyNow':
    'Algumas alterações desta página não puderam ser salvas, e não foi possível guardar uma cópia de segurança do seu texto. Copie-o agora.',
  'pageMode.placeholder':
    'Digite [[ para vincular, @ para etiquetar, (( para referenciar um bloco · Shift+Enter para quebrar a linha',
  'pageMode.footerHint.markdown': 'Suporta Markdown',
  'pageMode.footerHint.commands': 'Digite / para comandos',
  'referenceSheet.markdown.title': 'Markdown',
  'referenceSheet.markdown.description': 'O que você pode digitar e no que isso se transforma.',
  'referenceSheet.markdown.filter': 'Filtrar Markdown',
  'referenceSheet.commands.title': 'Comandos de barra',
  'referenceSheet.commands.description': 'Digite / no texto e depois o nome de um comando.',
  'referenceSheet.commands.filter': 'Filtrar comandos',
  'referenceSheet.noMatches': 'Nada corresponde a “{{filter}}”',
  'pageMode.keptAsNew_one':
    'Um bloco que você estava editando foi excluído em outro lugar. Seu texto foi mantido como um novo bloco.',
  'pageMode.keptAsNew_other':
    '{{count}} blocos que você estava editando foram excluídos em outro lugar. Seu texto foi mantido como novos blocos.',
  'pageMode.switchedToBlocks': '{{reason}} Esta página voltou ao modo blocos.',
  'pageMode.linkActions': 'Ações do link',
  'pageMode.codeActions': 'Ações do bloco de código',
  'pageMode.codeCopy': 'Copiar código',
  'pageMode.codeCopied': 'Código copiado para a área de transferência',
  'pageMode.codeCopyFailed': 'Não foi possível copiar o código',
  'pageMode.blocked.overCap':
    'O modo página abre páginas de até {{cap}} blocos; esta tem {{blocks}}.',
  'pageMode.blockedInfo': 'Por que o modo página não está disponível',
  'pageSource.preview': 'Pré-visualização',
  'pageSource.changes': 'Alterações',
  'pageSource.saveChanges_one': 'Salvar ({{count}} alteração)',
  'pageSource.saveChanges_other': 'Salvar ({{count}} alterações)',
  'pageSource.noChanges': 'Nenhuma alteração no Markdown ainda.',
  'pageSource.previewEmpty': 'Se for salva assim, a página não terá blocos.',
  'pageSource.unchangedLines_one': '{{count}} linha inalterada',
  'pageSource.unchangedLines_other': '{{count}} linhas inalteradas',
  'pageSource.keepEditing': 'Continuar editando',
  'pageSource.merge': 'Mesclar',
  'pageSource.mergeHint':
    'Mesclar salva seu texto integrando as alterações feitas em outro lugar. Onde os dois lados alteraram um bloco de forma diferente, as duas versões são mantidas.',
  'pageSource.overwrite': 'Sobrescrever',
  'pageSource.overwriteWarning':
    'Sobrescrever mantém seu texto por cima de tudo o que mudou em outro lugar desde que você o abriu: as edições feitas lá são revertidas, os blocos adicionados lá são excluídos, os blocos excluídos lá voltam como novas cópias e uma página renomeada lá é vinculada pelo nome antigo, o que cria uma nova página.',
}
