/**
 * i18n namespace: integrity — Portuguese (`pt`).
 *
 * Mirrors `src/lib/i18n/integrity.ts` key for key, in the same order.
 */

export const integrity: Record<string, string> = {
  'integrity.title': 'Verificação de integridade',
  'integrity.description':
    'Verifica se as contagens, os links, as etiquetas e a agenda batem com as suas notas, sem alterá-las.',
  'integrity.runButton': 'Executar verificação',
  'integrity.resultLabel': 'Resultado da verificação de integridade',
  'integrity.runFailed': 'A verificação de integridade falhou',
  'integrity.cleanTitle': 'Está tudo em ordem',
  'integrity.cleanDetail_one': '{{count}} bloco verificado.',
  'integrity.cleanDetail_other': '{{count}} blocos verificados.',
  'integrity.divergedSummary_one':
    '{{count}} linha não corresponde a uma reconstrução nova ({{blocks}} blocos verificados, {{date}}).',
  'integrity.divergedSummary_other':
    '{{count}} linhas não correspondem a uma reconstrução nova ({{blocks}} blocos verificados, {{date}}).',
  'integrity.artefactLine_one': '{{count}} linha divergiu em {{artefact}}',
  'integrity.artefactLine_other': '{{count}} linhas divergiram em {{artefact}}',
  'integrity.sampleKeys': 'Exemplos: {{keys}}',
  'integrity.copyButton': 'Copiar para um relatório de bug',
  'integrity.copyGroupButton': 'Copiar estas linhas',
  'integrity.copied': 'Relatório de integridade copiado',
  'integrity.copyFailed': 'Não foi possível copiar o relatório de integridade',
  'integrity.reportTitle_one': 'Verificação de integridade: {{count}} divergência',
  'integrity.reportTitle_other': 'Verificação de integridade: {{count}} divergências',
  'integrity.summaryRebuildableOneTable_one':
    '{{count}} linha {{table}} está desatualizada (reconstruível).',
  'integrity.summaryRebuildableOneTable_other':
    '{{count}} linhas {{table}} estão desatualizadas (reconstruíveis).',
  'integrity.summaryRebuildable_one':
    '{{count}} linha em {{tables}} caches está desatualizada (reconstruível).',
  'integrity.summaryRebuildable_other':
    '{{count}} linhas em {{tables}} caches estão desatualizadas (reconstruíveis).',
  'integrity.summaryEngine_one': '{{count}} linha diverge do mecanismo de sincronização.',
  'integrity.summaryEngine_other': '{{count}} linhas divergem do mecanismo de sincronização.',
  'integrity.summaryScanned_one': '{{count}} bloco verificado em {{date}}.',
  'integrity.summaryScanned_other': '{{count}} blocos verificados em {{date}}.',
  'integrity.groupRebuildableTitle': 'Caches desatualizados (reconstruíveis)',
  'integrity.groupRebuildableDetail':
    'Estas tabelas são cópias que o aplicativo cria a partir das suas notas, e elas ficaram para trás, geralmente depois que uma atualização mudou a forma como são criadas. Reconstruí-las a partir das suas notas é seguro e não perde nada.',
  'integrity.groupRebuildableAction':
    'Copie o relatório primeiro se quiser relatar o problema e depois reconstrua.',
  'integrity.groupEngineTitle': 'Divergências com o mecanismo de sincronização',
  'integrity.groupEngineDetail':
    'O banco de dados das suas notas e o mecanismo de sincronização têm versões diferentes destas linhas. Uma reconstrução não corrige isso, e sincronizar pode espalhar qualquer uma das versões.',
  'integrity.groupEngineAction':
    'Copie o relatório e registre um bug antes de sincronizar novamente.',
  'integrity.summaryRecords_one':
    '{{count}} registro dos seus arquivos anexos ou espaços não corresponde às suas notas (uma reconstrução não corrige isso).',
  'integrity.summaryRecords_other':
    '{{count}} registros dos seus arquivos anexos ou espaços não correspondem às suas notas (uma reconstrução não corrige isso).',
  'integrity.groupRecordsTitle': 'Registros que uma reconstrução não reescreve',
  'integrity.groupRecordsDetail':
    'O aplicativo grava seu registro de arquivos anexos e sua lista de espaços enquanto você trabalha, em vez de construí-los a partir das suas notas, e estas linhas não correspondem mais às suas notas. Reconstruir os caches não as reescreve.',
  'integrity.groupRecordsAction': 'Copie o relatório e registre um bug.',
  'integrity.summaryIds_one':
    '{{count}} bloco tem um ID em formato não padrão (as ações em massa da lixeira o ignoram).',
  'integrity.summaryIds_other':
    '{{count}} blocos têm IDs em formato não padrão (as ações em massa da lixeira os ignoram).',
  'integrity.groupIdsTitle': 'Blocos com IDs em formato não padrão',
  'integrity.groupIdsDetail':
    'Estes blocos foram armazenados com um ID escrito de forma diferente do formato padrão, provavelmente por uma versão mais antiga. As ações em massa da lixeira, como Esvaziar Lixeira e Restaurar tudo, os ignoram. Uma reconstrução não altera IDs.',
  'integrity.groupIdsAction':
    'Copie o relatório e registre um bug para que o reparo possa ser decidido.',
  'integrity.problem.idForm': 'IDs em formato não padrão',
  'integrity.table.search': 'Índice de pesquisa',
  'integrity.table.pages': 'Lista de páginas',
  'integrity.table.pageLinks': 'Links entre páginas',
  'integrity.table.blockLinks': 'Links entre blocos',
  'integrity.table.unresolvedLinks': 'Links aguardando o destino',
  'integrity.table.inlineTags': 'Etiquetas embutidas',
  'integrity.table.inheritedTags': 'Etiquetas herdadas',
  'integrity.table.tags': 'Lista de etiquetas',
  'integrity.table.agenda': 'Agenda',
  'integrity.table.projectedAgenda': 'Tarefas recorrentes na agenda',
  'integrity.table.attachmentFiles': 'Arquivos de anexos',
  'integrity.table.blockPlacement': 'Página e espaço de cada bloco',
  'integrity.table.spaces': 'Lista de espaços',
  'integrity.table.blocks': 'Blocos',
  'integrity.table.attachments': 'Anexos',
  'integrity.table.blockTags': 'Etiquetas nos blocos',
  'integrity.table.pageAliases': 'Aliases de páginas',
  'integrity.table.properties': 'Propriedades',
  'integrity.table.propertyDefinitions': 'Definições de propriedades',
  'integrity.tableInline.search': 'no índice de pesquisa',
  'integrity.tableInline.pages': 'na lista de páginas',
  'integrity.tableInline.pageLinks': 'nos links entre páginas',
  'integrity.tableInline.blockLinks': 'nos links entre blocos',
  'integrity.tableInline.unresolvedLinks': 'nos links aguardando o destino',
  'integrity.tableInline.inlineTags': 'nas etiquetas embutidas',
  'integrity.tableInline.inheritedTags': 'nas etiquetas herdadas',
  'integrity.tableInline.tags': 'na lista de etiquetas',
  'integrity.tableInline.agenda': 'na agenda',
  'integrity.tableInline.projectedAgenda': 'nas tarefas recorrentes da agenda',
  'integrity.tableInline.attachmentFiles': 'nos arquivos de anexos',
  'integrity.tableInline.blockPlacement': 'na página e no espaço de cada bloco',
  'integrity.tableInline.spaces': 'na lista de espaços',
  'integrity.problem.olderStrip': 'texto indexado com uma regra mais antiga',
  'integrity.problem.duplicate': 'blocos indexados mais de uma vez',
  'integrity.problem.rows': 'linhas ausentes ou remanescentes',
  'integrity.problem.counts': 'contagens desatualizadas',
  'integrity.problem.sortKey': 'ordem de classificação desatualizada',
  'integrity.problem.values': 'valores desatualizados',
  'integrity.problem.engineRows': 'linhas que só um dos lados tem',
  'integrity.problem.engineValues': 'valores que diferem do mecanismo de sincronização',
  'integrity.problem.engineCopies': 'blocos que o mecanismo de sincronização tem mais de uma vez',
  'integrity.sampleExpected': 'Esperado: {{value}}',
  'integrity.sampleActual': 'Encontrado: {{value}}',
  'integrity.sampleIdForm': 'Encontrado: {{found}} (esperado {{expected}})',
  'integrity.sampleKeysMore_one': 'Exemplos: {{keys}} e mais {{count}}',
  'integrity.sampleKeysMore_other': 'Exemplos: {{keys}} e mais {{count}}',
  'integrity.rebuildButton': 'Reconstruir caches',
  'integrity.rebuilt': 'Caches reconstruídos',
  'integrity.rebuildFailed': 'Não foi possível reconstruir os caches',
}
