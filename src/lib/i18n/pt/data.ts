/**
 * i18n namespace: data — Portuguese (`pt`).
 *
 * Mirrors `src/lib/i18n/data.ts` key for key, in the same order.
 */

export const data: Record<string, string> = {
  'data.importTitle': 'Importar',
  'data.importDesc':
    'Importe arquivos Markdown, de texto e Org, grafos do Logseq, cofres do Obsidian, exportações do Notion e notas do Evernote e do Joplin como páginas.',
  'data.importButton': 'Escolher arquivos',
  'data.importFolderButton': 'Importar pasta',
  'data.importObsidianButton': 'Importar cofre do Obsidian',
  'data.importEnexButton': 'Importar do Evernote (.enex)',
  'data.importEnexParseFailed':
    'Não foi possível ler {{name}}: não é uma exportação válida do Evernote.',
  'data.importJexButton': 'Importar do Joplin (.jex)',
  'data.importJexParseFailed':
    'Não foi possível ler {{name}}: não é uma exportação válida do Joplin.',
  'data.importEnexNoteLinks_one':
    '{{count}} link de nota do Evernote continua sendo um link do Evernote: o texto dele não corresponde ao nome de nenhuma nota do arquivo.',
  'data.importEnexNoteLinks_other':
    '{{count}} links de notas do Evernote continuam sendo links do Evernote: o texto deles não corresponde ao nome de nenhuma nota do arquivo.',
  'data.importJexSkipped_one': '{{count}} item ilegível ou criptografado foi ignorado.',
  'data.importJexSkipped_other': '{{count}} itens ilegíveis ou criptografados foram ignorados.',
  'data.importFolderSkipped_one':
    '{{count}} arquivo que não é uma nota, uma imagem ou um PDF foi ignorado.',
  'data.importFolderSkipped_other':
    '{{count}} arquivos que não são notas, imagens ou PDFs foram ignorados.',
  'data.importZipSkipped_one':
    'Esta pasta contém um arquivo .zip que não foi lido. Descompacte-o e escolha a pasta que ele contém.',
  'data.importZipSkipped_other':
    'Esta pasta contém {{count}} arquivos .zip que não foram lidos. Descompacte-os e escolha a pasta que eles contêm.',
  'data.importLogseqQueriesKept_one':
    '{{count}} consulta do Logseq não tem equivalente aqui e foi mantida como bloco de código para ser refeita.',
  'data.importLogseqQueriesKept_other':
    '{{count}} consultas do Logseq não têm equivalente aqui e foram mantidas como blocos de código para serem refeitas.',
  'data.importNotionDatabases_one':
    '{{count}} tabela de banco de dados do Notion (.csv) foi ignorada; suas linhas são importadas como páginas.',
  'data.importNotionDatabases_other':
    '{{count}} tabelas de banco de dados do Notion (.csv) foram ignoradas; suas linhas são importadas como páginas.',
  'data.importBibliographyButton': 'Importar bibliografia (.bib/.json)',
  'data.importFilesLabel': 'Arquivos Markdown, de texto ou Org',
  'data.importFolderLabel':
    'Pasta (grafo do Logseq, exportação do Notion ou qualquer pasta Markdown)',
  'data.importObsidianLabel': 'Cofre do Obsidian',
  'data.importEnexLabel': 'Evernote',
  'data.importJexLabel': 'Joplin',
  'data.importBibliographyLabel': 'Bibliografia',
  'data.importBibliographyResult_one':
    '{{count}} página de referência importada (ignoradas: {{skipped}})',
  'data.importBibliographyResult_other':
    '{{count}} páginas de referência importadas (ignoradas: {{skipped}})',
  'data.importBibliographyUnsupported':
    'Não é possível importar {{name}}: apenas arquivos de bibliografia .bib e .json são compatíveis.',
  'data.importBibliographyEmpty': 'Não é possível importar {{name}}: o arquivo está vazio.',
  'data.importCancelButton': 'Cancelar',
  'data.importStopping': 'Parando...',
  'data.importCancelled_one': 'Importação cancelada — {{count}} arquivo importado.',
  'data.importCancelled_other': 'Importação cancelada — {{count}} arquivos importados.',
  'data.importTargetSpace': 'Importando para: {{name}}',
  'data.importViewAction': 'Ver',
  'data.importingMessage': 'Importando...',
  'data.importSpaceNotReady': 'Selecione um espaço antes de importar.',
  'data.importAlreadyRunning':
    'Outra importação ainda está em andamento. Aguarde o fim ou cancele-a primeiro.',
  'data.importingProgress': 'Importando arquivo {{index}} de {{total}}: {{name}}',
  'data.importingProgressDetail': '{{blocks}} blocos · {{bytes}} processados',
  'data.importingBlocks': 'Bloco {{done}} de {{total}}',
  'data.importedBlocks_one': '{{count}} bloco',
  'data.importedBlocks_other': '{{count}} blocos',
  'data.importedMessage_one': 'Importado: {{blocks}} de {{count}} arquivo',
  'data.importedMessage_other': 'Importado: {{blocks}} de {{count}} arquivos',
  'data.importedNotesMessage_one': 'Importado: {{blocks}} de {{count}} nota',
  'data.importedNotesMessage_other': 'Importado: {{blocks}} de {{count}} notas',
  'data.importResultSummary_one': 'Importação de “{{title}}”: {{count}} bloco',
  'data.importResultSummary_other': 'Importação de “{{title}}”: {{count}} blocos',
  'data.importResultProperties_one': '{{count}} propriedade',
  'data.importResultProperties_other': '{{count}} propriedades',
  'data.importResultPages_one': 'Importação de {{count}} página',
  'data.importResultPages_other': 'Importação de {{count}} páginas',
  'data.importResultBlocks_one': '{{count}} bloco',
  'data.importResultBlocks_other': '{{count}} blocos',
  'data.importNoContent': 'Nenhum conteúdo foi importado.',
  'data.importUpToDate': 'Já está atualizado',
  'data.importAllFailed_one': 'Não foi possível importar {{count}} arquivo.',
  'data.importAllFailed_other': 'Não foi possível importar nenhum dos {{count}} arquivos.',
  'data.importFailuresHeading_one': '{{count}} arquivo não pôde ser importado',
  'data.importFailuresHeading_other': '{{count}} arquivos não puderam ser importados',
  'data.importWarningsHeading_one': '{{count}} aviso',
  'data.importWarningsHeading_other': '{{count}} avisos',
  'data.importFailedFile': 'Não foi possível importar {{name}}',
  'data.importFailedFileDetail': 'Não foi possível importar {{name}}: {{reason}}',
  'data.importLinkingFailed':
    'Não foi possível concluir os links entre as notas importadas: {{reason}}',
  'data.importSpaceFileFailed':
    'Não foi possível restaurar o .agaric/space.json da exportação: {{reason}}',
  'data.importTimeDropped': '{{name}}: “{{line}}” foi lido como um dia, sem a hora.',
  'data.importNameKeptAsText':
    '{{name}}: “{{line}}” ficou como texto: nenhuma propriedade pode ter esse nome.',
  'data.importOldEncoding':
    '{{name}} não é UTF-8. Foi lido como um arquivo de texto antigo do Windows: verifique os acentos.',
  'data.importBrokenLetters':
    'Não foi possível ler algumas letras de {{name}}, que aparecem como \uFFFD.',
  'data.importNoteFilesTooLarge': 'Os arquivos de uma nota não podem passar de {{limit}} no total.',
  'data.importPropertyDefFailed': 'Não foi possível restaurar a propriedade “{{key}}”: {{reason}}',
  'data.importTagFailed': 'Não foi possível restaurar a etiqueta “{{name}}”: {{reason}}',
  'data.importResultUpdated_one': '{{count}} página existente atualizada',
  'data.importResultUpdated_other': '{{count}} páginas existentes atualizadas',
  'data.importResultUpToDate_one': '{{count}} página existente já está atualizada',
  'data.importResultUpToDate_other': '{{count}} páginas existentes já estão atualizadas',
  'data.importMergeTitle_one': 'Atualizar uma página existente?',
  'data.importMergeTitle_other': 'Atualizar {{count}} páginas existentes?',
  'data.importMergeDescription_one':
    'Um arquivo tem o título desta página, então a importação a atualiza no lugar: linhas alteradas atualizam seus blocos, linhas novas adicionam blocos e linhas ausentes do arquivo vão para a lixeira. O histórico da página permite reverter a atualização.',
  'data.importMergeDescription_other':
    'Estes arquivos têm os títulos de páginas existentes, então a importação atualiza cada uma no lugar: linhas alteradas atualizam seus blocos, linhas novas adicionam blocos e linhas ausentes de um arquivo vão para a lixeira. O histórico de uma página permite reverter a atualização dela.',
  'data.importMergeConfirm': 'Atualizar e importar',
  'data.importMergeSpace': 'No espaço {{name}}:',
  'data.importVaultTitle_one': 'Restaurar {{count}} espaço?',
  'data.importVaultTitle_other': 'Restaurar {{count}} espaços?',
  'data.importVaultDescription':
    'Esta pasta é uma exportação de todos os espaços. As notas e as definições de propriedades de cada espaço são importadas para o espaço com o mesmo nome, que é criado se não existir; o espaço ativo continua como está. O histórico, os IDs dos blocos e a lixeira não são restaurados.',
  'data.importVaultConfirm': 'Restaurar espaços',
  'data.importVaultExisting': '{{name}}: importado para o espaço existente',
  'data.importVaultNew': '{{name}}: criado',
  'data.importSpaceCreateFailed': 'não foi possível criar o espaço: {{reason}}',
  'data.importMergeCheckFailed':
    'A importação não foi executada: não foi possível ler as páginas que ela atualizaria: {{reason}}',
  'data.importShowAll': 'Mostrar tudo',
  'data.importShowLess': 'Mostrar menos',
  'data.importFileProgressLabel': 'Progresso da importação de arquivos',
  'data.importBlockProgressLabel': 'Progresso da importação de blocos',
  'data.exportTitle': 'Exportar todas as páginas',
  'data.exportDesc': 'Baixe todas as páginas como um ZIP de arquivos Markdown.',
  'data.exportButton': 'Exportar este espaço',
  'data.exportCurrentSpaceLabel': 'Espaço atual',
  'data.exportAllSpacesLabel': 'Todos os espaços',
  'data.exportSuccess': 'Exportado como {{fileName}}',
  'data.exportFailed': 'Não foi possível exportar',
  'data.exportNoSpace': 'Não foi possível exportar: não há mais espaço neste dispositivo.',
  'data.exportPartial': 'Exportação concluída com alguns itens ignorados: {{detail}}',
  'data.exportSkippedPages_one': '{{count}} página ignorada',
  'data.exportSkippedPages_other': '{{count}} páginas ignoradas',
  'data.exportSkippedAttachments_one': '{{count}} anexo ignorado',
  'data.exportSkippedAttachments_other': '{{count}} anexos ignorados',
  'data.exportAllSpacesDesc': 'Baixe todos os espaços em um único ZIP, com uma pasta por espaço.',
  'data.exportAllSpacesButton': 'Exportar todos os espaços',
  'data.savedToDownloads': '{{fileName}} salvo em Downloads',
  'data.snapshotTitle': 'Cópia de segurança',
  'data.snapshotLabel': 'Instantâneo diário',
  'data.snapshotDesc':
    'O Agaric salva uma cópia das suas notas todo dia; restaurar uma a coloca no lugar delas.',
  'data.snapshotLast': 'Último instantâneo: {{time}}',
  'data.snapshotNone':
    'Nenhum instantâneo ainda. O primeiro é feito pouco depois de o Agaric iniciar.',
  'data.snapshotUnreadable': 'Não foi possível ler o horário do último instantâneo.',
  'data.snapshotOpenFolder': 'Abrir pasta',
  'data.snapshotOpenFolderFailed': 'Não foi possível abrir a pasta de dados',
  'data.snapshotRestoreButton': 'Restaurar…',
  'data.snapshotRestoreTitle': 'Restaurar um instantâneo diário?',
  'data.snapshotRestoreDesc':
    'O Agaric reinicia com as suas notas como estavam quando o instantâneo foi feito. Edições e anexos feitos depois disso só voltam de um dispositivo pareado que os tenha, na próxima sincronização dele. As notas que você tem agora e os arquivos anexados desde o instantâneo ficam guardados ao lado do banco de dados por 30 dias e depois são excluídos.',
  'data.snapshotRestoreSelectLabel': 'Instantâneo',
  'data.snapshotRestoreConfirm': 'Restaurar e reiniciar',
  'data.snapshotRestoreListFailed': 'Não foi possível listar os instantâneos',
  'data.snapshotRestoreFailed': 'O instantâneo não foi restaurado: {{reason}}',
  'data.mirrorTitle': 'Espelho Markdown',
  'data.mirrorDesc':
    'Mantém cada página como um arquivo .md em uma pasta que você escolhe e pode ler de volta o que você mudar.',
  'data.mirrorFolderLabel': 'Pasta do espelho',
  'data.mirrorUnsupported':
    'Só o aplicativo para desktop mantém esta pasta; as notas escritas aqui chegam a ela pela sincronização.',
  'data.mirrorOff': 'Desativado. Nenhuma pasta escolhida.',
  'data.mirrorChooseButton': 'Escolher pasta…',
  'data.mirrorTurnOffButton': 'Desativar',
  'data.mirrorAdoptLabel': 'Abrir uma pasta de notas',
  'data.mirrorAdoptDesc':
    'Importa um cofre do Obsidian ou uma pasta de arquivos Markdown para um novo espaço e deixa a pasta onde está.',
  'data.mirrorAdoptInfo':
    'A pasta passa a ser a pasta espelho do novo espaço, e nenhum arquivo é reescrito nem movido. Um grafo do Logseq é importado em vez disso, como os arquivos do Evernote e do Org.',
  'data.mirrorAdoptButton': 'Abrir uma pasta de notas…',
  'data.mirrorAdoptImporting': 'Importando {{current}} de {{total}}…',
  'data.mirrorAdoptCancel': 'Cancelar',
  'data.mirrorAdoptLogseq':
    'Essa pasta é um grafo do Logseq. Grafos do Logseq são importados, não abertos onde estão: use Importar, acima.',
  'data.mirrorAdoptFailed': 'A pasta não foi aberta: {{reason}}',
  'data.mirrorAdoptTitle': 'Manter “{{name}}” como está?',
  'data.mirrorAdoptDescription':
    'As notas dela estão no novo espaço “{{name}}”. O Agaric não mexe nos seus arquivos até você mudar uma nota aqui. Então ele regrava as linhas alteradas dessa nota.',
  'data.mirrorAdoptPages': 'Renomear ou excluir uma página aqui faz o mesmo com o arquivo dela.',
  'data.mirrorAdoptPagesInfoLabel': 'Mais sobre páginas renomeadas e excluídas',
  'data.mirrorAdoptPagesInfo':
    'O arquivo de uma página renomeada muda de nome na pasta dele, e só é movido se mudar a parte antes da última / do título. Os links para ela nas suas outras notas também mudam. O arquivo de uma página excluída vai para a lixeira do sistema.',
  'data.mirrorAdoptConfirm': 'Manter onde está',
  'data.mirrorAdoptDecline': 'Agora não',
  'data.mirrorAdoptChangesHeading_one':
    '{{count}} arquivo tem linhas que o Agaric gravaria de outra forma',
  'data.mirrorAdoptChangesHeading_other':
    '{{count}} arquivos têm linhas que o Agaric gravaria de outra forma',
  'data.mirrorAdoptNoChanges': 'O Agaric lê cada nota exatamente como está escrita.',
  'data.mirrorAdoptLeftAloneHeading_one':
    '{{count}} arquivo deixado como está: não é uma nota que o Agaric importou, ou não está em UTF-8',
  'data.mirrorAdoptLeftAloneHeading_other':
    '{{count}} arquivos deixados como estão: não são notas que o Agaric importou, ou não estão em UTF-8',
  'data.mirrorAdopted': 'O Agaric mantém “{{name}}” em dia com o espaço dela.',
  'data.mirrorFailed': 'A pasta do espelho não foi alterada: {{reason}}',
  'data.mirrorPaused': 'Pausado: {{reason}}',
  'data.mirrorPausedByFolderMissing': 'a pasta {{folder}} não foi encontrada',
  'data.mirrorPausedByOtherDevice':
    'o arquivo .agaric-mirror da pasta indica outro dispositivo: dois dispositivos não podem usar a mesma pasta de espelho, então escolha uma pasta vazia para este',
  'data.mirrorPausedByMarkerMissing':
    'a pasta não tem o arquivo .agaric-mirror, então talvez não seja mais o espelho deste dispositivo: coloque o arquivo de volta se foi excluído por engano, ou escolha uma pasta vazia',
  'data.mirrorPausedByMarkerUnreadable':
    'não foi possível ler o arquivo .agaric-mirror da pasta: {{error}}',
  'data.mirrorPausedByEmptied':
    'a pasta {{folder}} está vazia; escolha-a de novo para gravar nela todas as páginas',
  'data.mirrorPausedByEmptiedAdopted':
    'a pasta {{folder}} está vazia; coloque os arquivos de volta ou desative o espelho',
  'data.mirrorPausedByRestored':
    'um instantâneo diário foi restaurado, e pode haver arquivos na pasta mais recentes que as notas; sincronize com seus dispositivos pareados e escolha a pasta de novo para continuar. A leitura das alterações foi desativada',
  'data.mirrorPausedByRestoredAdopted':
    'um instantâneo diário foi restaurado, e pode haver arquivos na pasta mais recentes que as notas; sincronize com seus dispositivos pareados, desative o espelho, o que deixa cada arquivo como está, e abra a pasta de notas de novo, o que a importa para um novo espaço',
  'data.mirrorPausedByBehind':
    'as notas são mais antigas que a pasta, como depois de restaurar um backup ou começar de novo; escolha a pasta de novo para gravar as páginas nela, sem remover nem sobrescrever nenhum arquivo, ou escolha outra pasta',
  'data.mirrorPausedByBehindAdopted':
    'as notas são mais antigas que a pasta, como depois de restaurar um backup ou começar de novo; desative o espelho, o que deixa cada arquivo como está, e abra a pasta de notas de novo, o que a importa para um novo espaço',
  'data.mirrorPausedByNotStarted': 'não foi possível iniciar o espelho: {{error}}',
  'data.mirrorPausedFolderMissing':
    'O espelho Markdown está pausado: a pasta dele não foi encontrada',
  'data.mirrorPausedNotice': 'O espelho Markdown está pausado',
  'data.mirrorDivergedHeading': 'Alterados fora do Agaric; ainda não lidos',
  'data.mirrorDivergedNone': 'Nenhum arquivo foi alterado fora do Agaric.',
  'data.mirrorFailedHeading': 'Não foi possível gravar nem ler',
  'data.mirrorIngestedWarnings_one': '{{path}} foi lido com um aviso: {{first}}',
  'data.mirrorIngestedWarnings_other': '{{path}} foi lido com {{count}} avisos: {{first}}',
  'data.mirrorIngestedWarningsFiles_one': '{{count}} arquivo foi lido com avisos',
  'data.mirrorIngestedWarningsFiles_other': '{{count}} arquivos foram lidos com avisos',
  'data.mirrorFailedItem': '{{path}}: {{message}}',
  'data.mirrorFailedByNoAccess': 'o Agaric não tem permissão para lê-lo ou gravá-lo',
  'data.mirrorFailedByDiskFull': 'o disco está cheio',
  'data.mirrorFailedByDisk': 'não foi possível lê-lo ou gravá-lo: {{error}}',
  'data.mirrorFailedByNotUtf8': 'não é texto em UTF-8; salve-o em UTF-8',
  'data.mirrorFailedByEmpty': 'está vazio, por isso a página dele mantém os blocos',
  'data.mirrorFailedByTitleTaken': 'o espaço já tem uma página com o título “{{title}}”',
  'data.mirrorFailedByOutsideSpaces': 'só são lidos os arquivos dentro da pasta de um espaço',
  'data.mirrorFailedByMovedOutsideSpaces':
    'foi movido para fora das pastas dos espaços; coloque-o de volta em uma delas',
  'data.mirrorFailedBySpaceNotMirrored': 'foi movido para um espaço que não é espelhado',
  'data.mirrorFailedByLosesProperties':
    'esse espaço define as propriedades de outra forma, então movê-lo removeria valores; mova a página no Agaric',
  'data.mirrorReadBackTrashed':
    '{{path}} foi excluído da pasta do espelho, então a página dele foi para a Lixeira',
  'data.mirrorReadBackRenamed':
    '{{path}} foi renomeado ou movido na pasta do espelho, e a página dele junto',
  'data.mirrorReadBackCreated': '{{path}} foi adicionado à pasta do espelho e agora é uma página',
  'data.mirrorReadBackSeveral': 'Por alterações na pasta do espelho: {{changes}}',
  'data.mirrorReadBackTrashedCount_one': '{{count}} página foi para a Lixeira',
  'data.mirrorReadBackTrashedCount_other': '{{count}} páginas foram para a Lixeira',
  'data.mirrorReadBackRenamedCount_one': '{{count}} página renomeada ou movida',
  'data.mirrorReadBackRenamedCount_other': '{{count}} páginas renomeadas ou movidas',
  'data.mirrorReadBackCreatedCount_one': '{{count}} página nova',
  'data.mirrorReadBackCreatedCount_other': '{{count}} páginas novas',
  'data.mirrorReadBackLabel': 'Ler alterações de volta',
  'data.mirrorReadBackDesc':
    'O que você muda, adiciona, renomeia ou exclui na pasta muda também no Agaric.',
  'data.mirrorReadBackInfo':
    'O histórico de uma página permite reverter uma mudança lida de volta. Um arquivo excluído manda a página dele para a Lixeira, que a exclui de vez após 90 dias. Com esta opção desativada, o Agaric continua gravando os arquivos e nunca sobrescreve um que foi alterado em outro lugar.',
  'data.mirrorReadBackFailed':
    'A configuração de leitura de alterações não foi modificada: {{reason}}',
  'data.mirrorSpacesHeading': 'Espaços espelhados',
  'data.mirrorSpaceFailed': 'A seleção de espaços espelhados não foi alterada: {{reason}}',
  'data.mirrorCopyFilesLabel': 'Copiar anexos para a pasta',
  'data.mirrorCopyFilesDesc':
    'Copia as imagens e os arquivos vinculados nas suas páginas para uma pasta assets ao lado delas.',
  'data.mirrorCopyFilesFailed': 'A configuração de cópia de anexos não foi modificada: {{reason}}',
  'data.mirrorAskMassChangeLabel': 'Perguntar antes de ler muitas alterações',
  'data.mirrorAskMassChangeDesc':
    'Quando muitos arquivos mudam ou somem de uma vez, o Agaric pergunta antes de lê-los.',
  'data.mirrorAskMassChangeInfo':
    'Isso protege suas notas quando uma pasta é excluída por engano. Desative se você costuma alterar muitos arquivos de propósito, como ao renomear uma nota para a qual muitas outras apontam.',
  'data.mirrorAskMassChangeFailed':
    'A configuração de perguntar antes de ler muitas alterações não foi modificada: {{reason}}',
  'data.mirrorReadMassChangeDesc':
    'Muitos arquivos de um espaço mudaram ou sumiram de uma vez fora do Agaric, por isso o Agaric pergunta antes de lê-los. Lê-los aplica cada alteração da lista, e uma página cujo arquivo foi excluído vai para a Lixeira.',
  'data.mirrorMassChangeTurnOff':
    'Se você altera muitos arquivos de uma vez de propósito, como ao renomear uma nota para a qual muitas outras apontam, pode fazer o Agaric parar de perguntar.',
  'data.mirrorMassChangeShowSetting': 'Mostrar a configuração',
  'data.mirrorMassChangeReview': 'Revisar…',
  'data.mirrorHeld':
    'Muitos arquivos de {{spaces}} mudaram ou sumiram de uma vez fora do Agaric, por isso nada é lido até que você os revise',
  'data.mirrorReadPendingTitle': 'Ler o que mudou?',
  'data.mirrorReadPendingDesc_one':
    'Este arquivo mudou fora do Agaric e ainda não foi lido. Ativar a leitura de volta faz a leitura dele.',
  'data.mirrorReadPendingDesc_other':
    'Estes {{count}} arquivos mudaram fora do Agaric e ainda não foram lidos. Ativar a leitura de volta faz a leitura deles.',
  'data.mirrorPendingEdited': 'Editados: lidos para as páginas deles',
  'data.mirrorPendingNew': 'Novos: cada um vira uma página, ou é o novo lugar de um arquivo movido',
  'data.mirrorPendingGone':
    'Sumidos: as páginas deles vão para a Lixeira, a menos que o arquivo tenha sido movido',
  'data.mirrorReadPendingConfirm': 'Ler agora',
  'data.mirrorReadPendingCancel': 'Manter desativado',
  'data.exportAllSpacesNoSpaces': 'Nenhum espaço para exportar',
}
