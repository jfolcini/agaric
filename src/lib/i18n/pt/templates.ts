/**
 * i18n namespace: templates — Portuguese (`pt`).
 *
 * Mirrors `src/lib/i18n/templates.ts` key for key, in the same order.
 */

export const templates: Record<string, string> = {
  'templates.description':
    'Um modelo é uma página com a qual você pode começar uma página nova, ou que pode copiar para qualquer outra página com /template. Os marcadores abaixo são preenchidos quando ele é usado.',
  'templates.empty': 'Nenhum modelo ainda. Marque uma página como modelo para vê-la aqui.',
  'templates.search': 'Pesquisar modelos…',
  'templates.journalIndicator': 'Modelo de diário',
  'templates.pageIndicator': 'Modelo de página',
  'templates.pageTooltip':
    'Um modelo de página — inseri-lo adiciona os blocos deste conteúdo à página atual.',
  'templates.scopeInfoLabel': 'Sobre o tipo de modelo de {{name}}',
  'templates.openView': 'Abrir Modelos',
  'templates.navigateLabel': 'Abrir modelo {{name}}',
  'templates.removeTemplateLabel': 'Parar de usar {{name}} como modelo',
  'templates.noSearchResults': 'Nenhum modelo corresponde à sua pesquisa.',
  'templates.noSearchResultsWithTotal':
    'Nenhum modelo corresponde à sua pesquisa ({{total}} modelos no total).',
  'templates.create': 'Criar modelo',
  'templates.newTemplatePlaceholder': 'Nome do novo modelo...',
  'templates.newTemplateInputLabel': 'Nome do novo modelo',
  'templates.createFailed': 'Não foi possível criar o modelo',
  'templates.titleTaken': 'Já existe uma página chamada "{{name}}" neste espaço',
  'templates.variablesHintLabel': 'Marcadores:',
  'templates.variablesHintIntro':
    'Digite-os em qualquer lugar de um modelo; cada um é preenchido quando o modelo é inserido.',
  'templates.variablesHintInfoLabel': 'Sobre os marcadores',
  'templates.variableToday': 'Data atual (YYYY-MM-DD)',
  'templates.variableTime': 'Hora atual (HH:MM)',
  'templates.variableDatetime': 'Data e hora atuais',
  'templates.variablePageTitle': 'Título da página em que o modelo é inserido',
  'templates.variableTodayFormat': 'Data com formato personalizado (também time:/datetime:)',
  'templates.variableDateMath': 'Hoje ± N dias (ex.: date+7, date-1)',
  'templates.variableWeekday': 'Nome do dia atual (ex.: segunda-feira)',
  'templates.variableMonth': 'Nome do mês atual (ex.: junho)',
  'templates.variableIsoweek': 'Número da semana ISO',
  'templates.variableCursor': 'Onde o cursor começa, no dia ou na página que o modelo cria',
  'templates.variableRecording':
    'Em um bloco próprio, onde uma nova reunião coloca sua gravação; outras inserções o omitem',
  'templates.variablesMore': '+{{n}} mais',

  'templates.removeTemplateFailed': 'Não foi possível remover o status de modelo',
  'templates.templateRemoved': 'Status de modelo removido de {{name}}',
  'templates.journalTooltip':
    'Este modelo é aplicado automaticamente ao criar novas entradas do diário',
  'templates.removeConfirmTitle': 'Parar de usar “{{name}}” como modelo?',
  'templates.removeConfirmDesc': 'A página fica.',
  'templates.removeConfirmDescJournal': 'A página fica. Os dias novos começam vazios.',
  'templates.removeConfirmAction': 'Parar de usar',
}
