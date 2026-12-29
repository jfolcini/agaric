/**
 * i18n namespace: search — Portuguese (`pt`).
 *
 * Mirrors `src/lib/i18n/search.ts` key for key, in the same order.
 */

export const search: Record<string, string> = {
  'findInPage.toolbarLabel': 'Localizar na página',
  'findInPage.inputPlaceholder': 'Localizar na página…',
  'findInPage.inputLabel': 'Localizar na página',
  'findInPage.previousMatch': 'Resultado anterior',
  'findInPage.nextMatch': 'Próximo resultado',
  'findInPage.close': 'Fechar',
  'findInPage.counter': '{{current}} de {{total}}',
  'findInPage.counterEmpty': '0 de 0',
  'findInPage.regexTooLong': 'O padrão é longo demais (máx. 1 KB).',
  'findInPage.regexInvalid': 'Regex inválida: {{message}}',
  'findInPage.regexTooSlow': 'O padrão é lento demais — tente uma expressão mais simples.',
  'findInPage.skippedLongPassages_one': '{{count}} trecho longo ignorado',
  'findInPage.skippedLongPassages_other': '{{count}} trechos longos ignorados',
  'findInPage.toggleReplace': 'Substituir',
  'findInPage.replaceInputLabel': 'Substituir por',
  'findInPage.replacePlaceholder': 'Substituir por…',
  'findInPage.replaceOne': 'Substituir',
  'findInPage.replaceAll': 'Substituir tudo',
  'findInPage.replacing': 'Substituindo',
  'findInPage.replaceUnavailable': 'A substituição não está disponível nesta visualização',
  'findInPage.unreplaceable_one':
    '{{count}} resultado está em um link, etiqueta ou referência de bloco e será mantido como está',
  'findInPage.unreplaceable_other':
    '{{count}} resultados estão em um link, etiqueta ou referência de bloco e serão mantidos como estão',
  'findInPage.replaced_one': '{{count}} resultado substituído',
  'findInPage.replaced_other': '{{count}} resultados substituídos',
  'findInPage.replaceSkipped_one': '{{count}} em um link, etiqueta ou referência mantido como está',
  'findInPage.replaceSkipped_other':
    '{{count}} em links, etiquetas ou referências mantidos como estão',
  'findInPage.replaceFailed_one': 'Falha ao salvar: interrompido após {{count}} substituição',
  'findInPage.replaceFailed_other': 'Falha ao salvar: interrompido após {{count}} substituições',
  'headerSearch.label': 'Ir para…',
  'searchSheet.openButton': 'Pesquisar',
  'searchSheet.title': 'Pesquisa',
  'searchSheet.dialogDescription':
    'Pesquise na página atual ou em todas as páginas. Use o seletor de segmento para mudar o escopo.',
  'searchSheet.segmentInPage': 'Esta página',
  'searchSheet.segmentAllPages': 'Todas as páginas',
  'searchSheet.emptyInPage': 'Nenhuma página aberta ainda — tente Todas as páginas.',
  'searchSheet.emptyInPageSwitchCta': 'Mudar para Todas as páginas',
  'searchSheet.escalateCtaHint': 'Abrir pesquisa completa',
  'searchSheet.escalateCtaTitle': 'Filtros e regex',
  'searchSheet.escalateLabel': 'Abrir a pesquisa completa para filtros, regex e histórico',
  'searchSheet.scopePinHint': 'Mantenha um escopo pressionado para fixá-lo como padrão',
  'searchSheet.scopePinnedBadge': 'Padrão fixado',
  'searchSheet.recentSearchesTitle': 'Pesquisas recentes',
  'searchSheet.recentSearchesClear': 'Limpar',
  'searchSheet.recentSearchRunLabel': 'Pesquisar novamente por “{{term}}”',
  'search.parentPage': 'em: {{title}}',
  'search.failed': 'A pesquisa falhou',
  'search.loadResultsFailed': 'Não foi possível carregar os resultados da pesquisa',
  'search.noParentPage': 'Este bloco não tem página pai',
  'search.searchPlaceholder': 'Pesquisar blocos...',
  'search.searchPlaceholderRegex': 'Pesquisar com uma expressão regular...',
  'search.searchLabel': 'Pesquisar blocos',
  'search.regexModeHint':
    'O texto livre é tratado como uma expressão regular. Filtros como tag: e path: continuam valendo.',
  'search.recentTitle': 'Recentes',
  'search.noResultsHeadline': 'Nenhum resultado',
  'search.noResultsFound':
    'Nenhum resultado encontrado. Tente outras palavras-chave ou verifique a ortografia.',
  'search.noResultsRegexScope':
    'Nenhuma ocorrência no intervalo verificado. A pesquisa por regex verifica apenas seus blocos mais recentes, então ocorrências mais antigas não são consideradas — adicione um filtro tag: ou path: para restringir a verificação.',
  'search.regexScopeNotice':
    'A pesquisa por regex verifica apenas seus blocos mais recentes. Ocorrências em blocos mais antigos não são incluídas — adicione um filtro tag: ou path: para restringir a verificação.',
  'search.clearFilters': 'Limpar filtros',
  'search.loadingMessage': 'Carregando...',
  'search.loadMoreButton': 'Carregar mais',
  'search.resultsCount_one': '{{count}} resultado encontrado',
  'search.resultsCount_other': '{{count}} resultados encontrados',
  'search.statusNoResults': 'Nenhum resultado',
  'search.statusCleared': 'Pesquisa limpa',
  'search.filtersActive': 'Filtros ativos',
  'search.filterCategory.tag': 'Etiqueta',
  'search.filterCategory.pathInclude': 'Caminho da página (incluir)',
  'search.filterCategory.pathExclude': 'Caminho da página (excluir)',
  'search.filterCategory.state': 'Estado',
  'search.filterCategory.priority': 'Prioridade',
  'search.filterCategory.due': 'Data de vencimento',
  'search.filterCategory.scheduled': 'Data agendada',
  'search.filterCategory.lastEdited': 'Última edição',
  'search.filterCategory.prop': 'Propriedade',
  'search.filterCategoryTip': 'Digite `tag:` ou `path:` diretamente para pular este menu',
  'search.removeFilter': 'Remover filtro {{token}}',
  'search.autocompleteListLabel': 'Sugestões de filtro',
  'search.invalidGlob': '{{message}}',
  'search.invalidFilter': 'Termo de filtro inválido',
  'search.invalidFilterWithError': 'Filtro inválido: {{label}} — {{error}}',
  'search.invalidFilterError': '{{label}}: {{error}}',
  'searchQuery.valueRequired': '{{prefix}} requer um valor',
  'searchQuery.unknownState': "estado desconhecido: '{{value}}'",
  'searchQuery.unknownPriority': "prioridade desconhecida: '{{value}}'",
  'searchQuery.dateExpectedAfterOperator': "esperado YYYY-MM-DD após '{{op}}', recebido '{{rest}}'",
  'searchQuery.unknownDate': "data desconhecida '{{value}}'",
  'searchQuery.unknownEdited':
    "valor desconhecido '{{value}}': use today, this-week, this-month, older, um número de dias (7d) ou uma data (2026-01-31, >=2026-01-01)",
  'searchQuery.propKeyValueRequired': '{{prefix}}: requer key=value',
  'searchQuery.propExpectedKeyEqualsValue': "{{prefix}}: esperado 'key=value'",
  'searchQuery.propKeyEmpty': '{{prefix}}: a chave não pode ficar vazia',
  'searchQuery.propKeyParens': 'nenhuma propriedade se chama {{key}}',
  'searchQuery.tagBesideUnder':
    'tag: e #tag não podem ser combinados com under:; use under: para todas as etiquetas',
  'searchQuery.unbalancedParen': 'este parêntese não tem par',
  'searchQuery.orMissingSide': 'OR precisa de um filtro de cada lado',
  'searchQuery.textBesideFilterOr':
    'texto livre não pode fazer parte de um OR de filtros nem de um grupo deles; coloque os filtros, ou todas as palavras, entre parênteses próprios',
  'searchQuery.wordGroupNotAlone':
    'as palavras entre parênteses devem ser todas as palavras da consulta',
  'searchQuery.notBeforeWords': 'NOT não pode negar palavras entre parênteses',
  'searchQuery.relatedNeedsQuery':
    "escreva um filtro entre parênteses depois de '{{word}}:', como {{word}}:(tag:#client)",
  'searchQuery.wordsInRelated': "'{{words}}' não é um filtro, e {{word}}:(…) aceita apenas filtros",
  'searchQuery.relatedNotInSearch':
    '{{word}}:(…) funciona em um bloco de consulta, não na caixa de pesquisa',
  'searchQuery.thisPageNotInSearch':
    'this-page funciona em um bloco de consulta, não na caixa de pesquisa',
  'searchQuery.unknownBlockType':
    "tipo de bloco desconhecido '{{value}}': use content, page, tag ou todo",
  'searchQuery.pageExpected':
    "esperada uma página entre [[colchetes duplos]] depois de '{{prefix}}'",
  'searchQuery.orderedValueExpected':
    "'{{op}}' compara números e datas YYYY-MM-DD, não '{{value}}'",
  'searchQuery.rangeInvalid':
    "'{{value}}' não é um intervalo: escreva dois números ou duas datas, o menor primeiro",
  'searchQuery.emptyGroup': 'parênteses vazios',
  'search.filterSyntaxIntro': 'Filtre com tag:#name ou path:2026-01-*, ou use Adicionar filtro.',
  'search.filterHelpKey': 'Pressione ? para ver a ajuda.',
  'search.searchTags': 'Pesquisar etiquetas...',
  'search.searchPages': 'Pesquisar páginas...',
  'search.noTagsFound': 'Nenhuma etiqueta encontrada',
  'search.moreTags': 'Há mais etiquetas. Digite mais do nome para encontrá-las.',
  'search.filterHelper.matchMode': 'Modo de correspondência',
  'search.filterHelper.include': 'Incluir',
  'search.filterHelper.exclude': 'Excluir',
  'search.filterHelper.stateValueLabel': 'Valor do estado',
  'search.filterHelper.priorityValueLabel': 'Valor da prioridade',
  'search.filterHelper.dateShapeLabel': 'Formato do filtro de data',
  'search.filterHelper.dateShapeBucket': 'Intervalo nomeado',
  'search.filterHelper.dateShapeOp': 'Comparação',
  'search.filterHelper.dateBucketLabel': 'Intervalo de datas nomeado',
  'search.filterHelper.dateOpLabel': 'Operador de comparação',
  'search.filterHelper.dateValueLabel': 'Data',
  'search.filterHelper.daysValueLabel': 'Número de dias',
  'search.filterHelper.daysInvalid': 'Digite um número inteiro de dias, a partir de 1',
  'search.filterHelper.propKeyLabel': 'Chave da propriedade',
  'search.filterHelper.propValueLabel': 'Valor da propriedade',
  'search.filterHelper.propValuePlaceholder': 'valor',
  'search.filterHelper.propValueInvalid': 'O valor não pode conter aspas',
  'search.filterHelper.pathValueInvalid': 'Um caminho de página não pode conter aspas',
  'search.noPagesFound': 'Nenhuma página encontrada',
  'search.aliasMatch': 'pelo alias: {{alias}}',
  'search.aliasMatchRegion': 'Correspondência de alias',
  'search.typing': 'Digitando…',
  'search.searching': 'Pesquisando…',
  'search.searchButton': 'Pesquisar',
  'search.resultsRegionLabel': 'Resultados da pesquisa',
  'search.matchCount_one': '{{count}} ocorrência em {{pages}}',
  'search.matchCount_other': '{{count}} ocorrências em {{pages}}',
  'search.pageCount_one': '{{count}} página',
  'search.pageCount_other': '{{count}} páginas',
  'search.matchCountInGroupSingular': '1 ocorrência',
  'search.matchCountInGroupPlural': '{{count}} ocorrências',
  'search.matchCountInGroupNameOnly': '1 ocorrência (no nome)',
  'search.helpButtonLabel': 'Ajuda da pesquisa',
  'search.help.description': 'Encontra texto nos seus blocos e páginas.',
  'search.help.examples.tagState': 'Tarefas a fazer com a etiqueta work.',
  'search.help.examples.phrase': 'Estas duas palavras, lado a lado.',
  'search.help.examples.none': 'Linhas que não são tarefas.',
  'search.help.section.filterSyntax': 'Sintaxe de filtros',
  'search.help.section.toggles': 'Botões de modo',
  'search.help.section.regexSyntax': 'Sintaxe de regex',
  'search.help.section.booleanOperators': 'AND, OR, NOT',
  'search.help.section.tips': 'Dicas',
  'search.toggle.caseSensitive': 'Diferenciar maiúsculas e minúsculas',
  'search.toggle.wholeWord': 'Palavra inteira',
  'search.toggle.regex': 'Regex',
  'search.toggle.toolbarLabel': 'Modos de pesquisa',
  'search.replace.toggle': 'Substituir em várias páginas',
  'search.replace.blocks_one': '{{count}} bloco',
  'search.replace.blocks_other': '{{count}} blocos',
  'search.replace.pages_one': '{{count}} página',
  'search.replace.pages_other': '{{count}} páginas',
  'search.replace.run': 'Substituir em {{blocks}} de {{pages}}',
  'search.replace.runIdle': 'Substituir',
  'search.replace.confirmTitle': 'Substituir em {{blocks}} de {{pages}}?',
  'search.replace.confirmBody':
    'Cada ocorrência marcada de “{{find}}” passa a ser “{{replacement}}”.',
  'search.replace.confirmDelete': 'Cada ocorrência marcada de “{{find}}” será excluída.',
  'search.replace.confirm': 'Substituir',
  'search.replace.tickPage': 'Substituir em {{pageTitle}}',
  'search.replace.loading': 'Localizando todas as ocorrências…',
  'search.replace.none': 'Nada para substituir',
  'search.replace.noRegex':
    'A substituição em várias páginas não aceita regex. Desative o modo regex.',
  'search.replace.noText': 'Digite o texto a ser substituído nas páginas.',
  'search.replace.tooMany':
    'Há blocos demais correspondendo para substituir de uma só vez. Restrinja a pesquisa com um filtro ou um texto mais longo.',
  'search.replace.namesSkipped_one':
    '{{count}} título de página ou nome de etiqueta corresponde e será mantido como está',
  'search.replace.namesSkipped_other':
    '{{count}} títulos de página ou nomes de etiqueta correspondem e serão mantidos como estão',
  'search.replace.done': 'Substituído em {{blocks}} de {{pages}}',
  'search.replace.changedSince_one':
    '{{count}} bloco foi alterado desde a pesquisa e foi mantido como estava',
  'search.replace.changedSince_other':
    '{{count}} blocos foram alterados desde a pesquisa e foram mantidos como estavam',
  'search.replace.failed': 'A substituição falhou. Nada foi alterado.',
  'search.replace.undoFailed': 'Não foi possível desfazer a substituição',
  'search.history.title': 'Pesquisas recentes',
  'search.history.empty': 'Nenhuma pesquisa recente',
  'search.history.clear': 'Limpar histórico',
  'search.history.entryLabel': 'Executar pesquisa: {{query}}',
  'search.history.disable': 'Desativar o histórico de pesquisa',
  'search.history.enable': 'Ativar o histórico de pesquisa',
  'search.history.disabledNotice': 'O histórico de pesquisa está desativado',
  'search.filterGroupLabel': 'Filtro: {{value}}',
  'search.invalidRegex': '{{message}}',
  'search.statusError': 'A pesquisa falhou',
  'search.errorTitle': 'A pesquisa falhou',
  'search.errorBody': 'Algo deu errado ao executar sua pesquisa. Tente novamente.',
  'search.errorRetryButton': 'Tentar novamente',
  'search.cappedNotice': 'Mostrando os primeiros resultados — refine sua pesquisa para reduzi-los.',
  'search.help.filter.intro':
    'Digite filtros no campo de pesquisa ou adicione-os pelo botão <mono>Adicionar filtro</mono>. Os resultados atendem às suas palavras e a todos os filtros.',
  'search.help.filter.col.token': 'Você digita',
  'search.help.filter.col.meaning': 'Encontra',
  'search.help.filter.cell.tagName':
    'Blocos com a etiqueta `name` ou uma aninhada nela (`name/sub`). Escrito duas vezes, as duas etiquetas.',
  'search.help.filter.cell.bareTag': 'O mesmo que tag:#name.',
  'search.help.filter.cell.underTag':
    'O mesmo, e também blocos que recebem a etiqueta da página ou de um bloco pai.',
  'search.help.filter.cell.notTag':
    'Blocos que tag:#name não encontra. Escrito duas vezes, os que não têm nenhuma das duas.',
  'search.help.filter.cell.path':
    'Em páginas cujo nome corresponde, como Work/*. Com vírgulas entre os nomes, qualquer um deles.',
  'search.help.filter.cell.notPath': 'Não nessas páginas.',
  'search.help.filter.cell.state':
    'Tarefas em um estado: TODO, DOING, DONE, CANCELLED. none encontra linhas que não são tarefas. Escrito duas vezes, qualquer um dos dois.',
  'search.help.filter.cell.priority':
    'Uma prioridade: 1, 2 ou 3. none encontra o que não tem prioridade. Escrito duas vezes, qualquer uma das duas.',
  'search.help.filter.cell.due':
    'Vence nessa data: today, this-week, overdue, …, um dia (2026-01-01), a partir de um dia (>=2026-01-01) ou entre dois dias (2026-01-01..2026-01-31).',
  'search.help.filter.cell.scheduled': 'O mesmo, para o dia em que a tarefa está agendada.',
  'search.help.filter.cell.edited':
    'Blocos alterados pela última vez nessa data: today, this-week, this-month (as últimas 24 horas, 7 e 30 dias), older (antes disso), 7d, um dia (2026-01-01) ou a partir de um dia (>=2026-01-01).',
  'search.help.filter.cell.created':
    'Blocos criados nessa data: um dia (2026-01-01), a partir de um dia (>=2026-01-01) ou entre dois dias (2026-01-01..2026-01-31).',
  'search.help.filter.cell.prop':
    'Blocos cuja propriedade KEY é VALUE. Sem nada depois do =, qualquer valor.',
  'search.help.filter.cell.propCompare':
    'O valor comparado: <, <=, >, >=, ~= (contém) ou ^= (começa com). prop:KEY=1..5 vai de 1 a 5, prop:KEY=[[NAME]] é uma página e prop:KEY=true uma caixa marcada.',
  'search.help.filter.cell.notProp': 'Blocos que prop: não encontra.',
  'search.help.filter.cell.blockType':
    'page (página), tag (etiqueta) ou content (qualquer outro bloco).',
  'search.help.filter.cell.linksTo': 'Blocos com um link para a página NAME.',
  'search.help.filter.cell.linkedFrom': 'Blocos para os quais algo na página NAME tem um link.',
  'search.help.filter.cell.phrase': 'Exatamente estas palavras, nesta ordem.',
  'search.help.filter.cell.boolean': 'gatos OR cachorros, reunião NOT cancelada.',
  'search.help.filter.cell.booleanFilters':
    'Também entre filtros: tag:#a OR tag:#b, NOT due:overdue, NOT (state:DONE OR tag:#b).',
  'search.help.filter.datePredicates':
    '<strong>Datas</strong>: <mono>today</mono>, <mono>yesterday</mono>, <mono>overdue</mono>, <mono>this-week</mono>, <mono>this-month</mono>, <mono>next-week</mono>, <mono>older</mono>, <mono>none</mono>. As semanas começam no dia definido nas configurações de início da semana.',
  'search.help.filter.propertyFilters':
    '<strong>Propriedades</strong>: <mono>prop:KEY=</mono> encontra todos os blocos que têm a propriedade. No nome de uma propriedade, <strong>maiúsculas contam</strong>.',
  'search.help.filter.globs':
    '<strong>Nomes de página</strong>: maiúsculas não contam. <mono>path:Journal</mono> encontra Journal em qualquer parte do nome. Com <mono>*</mono> (qualquer texto), <mono>?</mono> (um caractere) ou <mono>[...]</mono> (um destes caracteres), o nome inteiro precisa corresponder. <mono>{{brace}}</mono> significa um ou outro.',
  'search.help.filter.examplesIntro': 'Mais exemplos:',
  'search.help.filter.example.todo':
    '<mono>TODO path:2026-01-* tag:#urgent</mono> — TODOs em páginas do diário de janeiro de 2026 com a etiqueta #urgent.',
  'search.help.filter.example.meeting':
    '<mono>tag:#meeting not-path:Archive/**</mono> — reuniões fora de Archive.',
  'search.help.filter.example.brace':
    '<mono>path:{{brace}}/*</mono> — corresponde a páginas em Journal ou em Notes.',
  'search.help.toggles.intro':
    'Três botões ao lado do campo de pesquisa mudam como a busca é feita. Sua escolha fica salva neste dispositivo.',
  'search.help.toggles.col.icon': 'Ícone',
  'search.help.toggles.col.mode': 'Modo',
  'search.help.toggles.col.notes': 'Observações',
  'search.help.toggles.mode.caseSensitive': 'Diferenciar maiúsculas e minúsculas',
  'search.help.toggles.mode.wholeWord': 'Palavra inteira',
  'search.help.toggles.mode.regex': 'Regex',
  'search.help.toggles.notes.caseSensitive': 'A e a contam como diferentes.',
  'search.help.toggles.notes.wholeWord': 'Só a palavra isolada: caf não encontra café.',
  'search.help.toggles.notes.regex':
    'Busca por padrão: mais lento. Filtros como tag: e path: continuam valendo.',
  'search.help.regex.intro': 'Os padrões são escritos como na linguagem de programação Rust.',
  'search.help.regex.noLookaround':
    '<strong>Sem lookaround</strong>: <m0/>, <m1/>, <m2/>, <m3/> não são suportados.',
  'search.help.regex.noBackrefs':
    '<strong>Sem retrorreferências</strong>: <m0/>, <m1/> não são suportadas.',
  'search.help.regex.asciiBoundaries':
    '<strong>Limites ASCII por padrão</strong>: <m0/> só reconhece limites entre caracteres de palavra ASCII. Use <m1/> para limites de palavra Unicode.',
  'search.help.regex.inlineFlags':
    'As flags embutidas <mono>(?i)</mono> / <mono>(?m)</mono> / <mono>(?s)</mono> / <mono>(?x)</mono> são suportadas.',
  'search.help.regex.bypassesFts':
    'Um padrão é <strong>mais lento</strong> e só procura nos blocos mais recentes que passam pelos filtros, então um filtro ajuda. Também ajuda dizer onde fica a ocorrência: <mono>^foo</mono> (no começo), <mono>bar$</mono> (no fim), <mono>\\bword\\b</mono> (uma palavra isolada).',
  'search.help.regex.seeAlso':
    'Tudo sobre isso: <lnk>sintaxe de regex do Rust</lnk>. A localização na página (<mono>Ctrl+F</mono>) lê os padrões como o JavaScript, então alguns só funcionam em um dos dois lugares.',
  'search.help.regex.seeAlsoLinkLabel': 'Documentação da sintaxe de regex do Rust',
  'search.help.boolean.intro': 'Coloque entre palavras, em maiúsculas ou não:',
  'search.help.boolean.and':
    '<mono>AND</mono> encontra as duas palavras. É o mesmo que não escrever nada entre elas.',
  'search.help.boolean.or':
    '<mono>OR</mono> encontra uma das palavras: <mono>gatos OR cachorros</mono>.',
  'search.help.boolean.not':
    '<mono>NOT</mono> exclui a segunda palavra: <mono>reunião NOT cancelada</mono>.',
  'search.help.boolean.phrases':
    'Entre aspas, palavras de uma ou duas letras também são encontradas: <mono>"plano B"</mono>.',
  'search.help.boolean.regexNote': 'Eles não funcionam com Regex ativado: aí tudo é o padrão.',
  'search.help.tips.recall':
    '<strong>Recupere pesquisas recentes com</strong> <kbd>↑</kbd> / <kbd>↓</kbd> quando o campo estiver vazio; <kbd>Delete</kbd> remove do histórico a pesquisa recuperada.',
  'search.help.tips.dedupe': 'Repetir uma pesquisa a move para o início.',
  'search.help.tips.perSpace': 'Cada espaço guarda as próprias pesquisas.',
  'search.help.tips.dropdown':
    'A lista mostra suas últimas 20 pesquisas. Passar da mais recente esvazia o campo.',
  'search.help.tips.clear': 'O botão abaixo da lista limpa só as pesquisas deste espaço.',
}
