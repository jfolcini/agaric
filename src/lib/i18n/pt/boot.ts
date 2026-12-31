/**
 * i18n namespace: boot — Portuguese (`pt`).
 *
 * Mirrors `src/lib/i18n/boot.ts` key for key, in the same order.
 */

export const boot: Record<string, string> = {
  'boot.starting': 'Iniciando o Agaric…',
  'boot.failedToStart': 'O Agaric não conseguiu abrir suas notas',
  'boot.failedToStartHint':
    'Elas podem estar intactas. Tente de novo ou volte para um instantâneo diário.',
  'boot.failedToStartHintPhone':
    'Elas podem estar intactas. Remova o Agaric dos apps recentes e abra-o de novo.',
  'boot.preparingNotes':
    'Preparando as suas notas… Depois de uma atualização, isso pode levar alguns minutos. Mantenha o Agaric aberto.',
  'boot.recoveredDrafts_one': '{{count}} rascunho não salvo recuperado',
  'boot.recoveredDrafts_other': '{{count}} rascunhos não salvos recuperados',
  'boot.showDetailsButton': 'Mostrar detalhes',
  'boot.hideDetailsButton': 'Ocultar detalhes',
  'boot.copyDiagnosticsLabel': 'Copiar diagnóstico',
  'boot.copiedLabel': 'Copiado!',
  'boot.recoveryDegradedBody':
    'Suas notas estão seguras, mas edições recentes podem faltar até você reiniciar.',
  'boot.syncQuarantinedBody_one':
    '{{count}} alteração de outro dispositivo não pôde ser aplicada. Ela foi mantida, não perdida.',
  'boot.syncQuarantinedBody_other':
    '{{count}} alterações de outro dispositivo não puderam ser aplicadas. Elas foram mantidas, não perdidas.',
  'boot.restoreGivenUp':
    'O instantâneo não foi restaurado, e as suas notas estão como estavam. O que impediu: {{reason}}. O instantâneo: {{snapshot}}',
  'boot.spacesLoadFailed': 'O Agaric não conseguiu ler seus espaços. Feche-o e abra-o de novo.',
  'welcome.title': 'Boas-vindas ao Agaric',
  'welcome.description':
    'Notas, um diário e tarefas em um só lugar. Tudo fica nos seus dispositivos.',
  'welcome.getStarted': 'Começar a escrever',
  'welcome.examplePage': 'Explorar uma página de exemplo',
  'welcome.examplePageDesc': 'Links, etiquetas e tarefas para experimentar.',
  'welcome.importNotes': 'Trazer minhas notas',
  'welcome.importNotesDesc':
    'Do Obsidian, Logseq, Notion, Evernote, Joplin ou de arquivos Markdown.',
  'welcome.pairDevice': 'Conectar meu outro dispositivo',
  'welcome.pairComputer': 'Conectar ao meu computador',
  'welcome.pairDesc': 'Mantenha os dois em dia.',
  'welcome.examplePageFailed': 'Não foi possível criar a página de exemplo',
  'welcome.examplePageTitle': 'Comece aqui',
  'welcome.exampleIdeasTitle': 'Ideias',
  'welcome.exampleIdeasLine': 'As linhas com link para cá aparecem mais abaixo.',
  'welcome.exampleTagName': 'exemplo',
  'welcome.exampleBlock': 'Esta linha é um bloco. Pressione Enter para criar outro.',
  'welcome.exampleTask': 'Marque esta caixa.',
  'welcome.exampleDue': 'Esta vence hoje. Clique na data para alterá-la.',
  'welcome.exampleDueTouch': 'Esta vence hoje. Toque na data para alterá-la.',
  'welcome.exampleUnder': 'Linhas podem ficar embaixo de outras linhas.',
  'welcome.exampleIndent': 'Shift+Tab move esta linha para fora, Tab a traz de volta para dentro.',
  'welcome.exampleIndentTouch':
    'Deslize para a esquerda para mover esta linha para fora e para a direita para trazê-la de volta.',
  'welcome.exampleSlash':
    'Em uma nova linha, digite / para adicionar qualquer coisa: um título, uma tabela, uma foto.',
  'welcome.exampleLink': 'Isto é um link: {{ideas}}. Digite [[ para criar o seu.',
  'welcome.exampleTags': 'Etiquetas reúnem linhas de toda parte: {{tag}}.',
  'welcome.exampleUndo': 'Excluiu algo? Desfazer traz de volta, e a lixeira também guarda.',
  'welcome.exampleUndoTouch':
    'Excluiu algo? Desfazer está no ⋯ da barra de ferramentas, e a lixeira também guarda.',
  'welcome.exampleDone':
    'Terminou? Mova esta página e Ideias para a Lixeira, cada uma pelo seu menu ⋮.',

  'gestures.coachmark.title': 'Dois gestos que vale a pena conhecer',
  'gestures.coachmark.dismiss': 'Entendi',
  'gestures.swipe.title': 'Deslize uma linha',
  'gestures.swipe.desc':
    'Deslize para a direita para mover uma linha para dentro e para a esquerda para movê-la para fora. Continue para a esquerda para excluí-la.',
  'gestures.longPress.title': 'Mantenha uma linha pressionada',
  'gestures.longPress.desc':
    'Mantenha uma linha pressionada e arraste para movê-la, ou solte para abrir o menu dela.',
  'help.referenceTitle': 'Atalhos e sintaxe',
  'help.referenceDescription':
    'Todos os atalhos de teclado e o que você pode digitar em uma linha.',
  'help.guideTitle': 'Guia de escrita',
  'help.guideDescription': 'O que você pode digitar em uma linha e no que se transforma.',
  'help.referenceButton': 'Abrir',
  'help.referenceButtonLabel': 'Abrir {{name}}',
  'help.howToTitle': 'Guias',
  'help.howToDescription':
    'Como manter um diário, ligar suas notas ou planejar suas tarefas, passo a passo. Abrem no navegador, em inglês.',
  'help.reportBugTitle': 'Relatar um bug',
  'help.reportBugDescription':
    'Envie para nós o que aconteceu e, se quiser, os registros recentes deste dispositivo.',
  'help.reportBugButton': 'Relatar um bug',
  'help.updateTitle': 'Atualizações',
  'help.updateDescription':
    'O Agaric verifica automaticamente se há atualizações ao iniciar. Você também pode verificar manualmente.',
  'help.updateCheckNowButton': 'Verificar atualizações agora',
  'help.updateCheckingLabel': 'Verificando...',
  'help.updateLastCheckedLabel': 'Última verificação {{ago}}',
  'help.updateLastCheckedNever': 'Nunca verificado',
  'help.updateUpToDateLabel': 'Atualizado (v{{version}})',
  'help.updateUpToDateLabelNoVersion': 'Atualizado',
  'help.updateAvailableStatus': 'Atualização disponível: v{{version}}',
  'help.updateCheckFailedLabel': 'Não foi possível verificar atualizações. Você está online?',
  'help.updateTryAgain': 'Tentar de novo',
  'help.version': 'Versão {{version}}',
  'help.copyVersion': 'Copiar versão',
  'help.versionCopied': 'Versão copiada',
  'help.versionCopyFailed': 'Não foi possível copiar a versão',
  'help.updateAvailableToast': 'O Agaric {{version}} está disponível',
  'help.updateInstallActionLabel': 'Instalar e reiniciar',
  'help.updateLaterActionLabel': 'Mais tarde',
  'help.updateNoneFoundToast': 'Você está usando a versão mais recente',
  'help.updateInstallFailedToast': 'Não foi possível instalar a atualização',
  'help.updateInstallFailedReason': 'Não foi possível instalar a atualização: {{reason}}',
  'help.updateMobileHint':
    'Uma vez por dia, o Agaric procura uma versão mais nova; instale-a pela página de versões no GitHub.',
  'help.updateOpenReleasesButton': 'Abrir página de versões',
  'help.updatePackageManagedHint':
    'O Agaric é atualizado pela loja de aplicativos ou pelo gerenciador de pacotes usado para instalá-lo.',
}
