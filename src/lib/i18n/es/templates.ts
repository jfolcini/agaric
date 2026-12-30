/**
 * i18n namespace: templates — Spanish (`es`).
 *
 * Mirrors `src/lib/i18n/templates.ts` key for key, in the same order.
 */

export const templates: Record<string, string> = {
  'templates.description':
    'Una plantilla es una página desde la que puedes empezar una página nueva, o que puedes copiar en cualquier otra con /template. Los marcadores de abajo se rellenan al usarla.',
  'templates.empty': 'Aún no hay plantillas. Marca una página como plantilla para verla aquí.',
  'templates.search': 'Buscar plantillas…',
  'templates.journalIndicator': 'Plantilla del diario',
  'templates.pageIndicator': 'Plantilla de página',
  'templates.pageTooltip':
    'Una plantilla de página — al insertarla se añaden los bloques de este contenido a la página actual.',
  'templates.scopeInfoLabel': 'Acerca del tipo de plantilla de {{name}}',
  'templates.openView': 'Abrir Plantillas',
  'templates.navigateLabel': 'Abrir la plantilla {{name}}',
  'templates.removeTemplateLabel': 'Dejar de usar {{name}} como plantilla',
  'templates.noSearchResults': 'Ninguna plantilla coincide con tu búsqueda.',
  'templates.noSearchResultsWithTotal':
    'Ninguna plantilla coincide con tu búsqueda ({{total}} plantillas en total).',
  'templates.create': 'Crear plantilla',
  'templates.newTemplatePlaceholder': 'Nombre de la nueva plantilla...',
  'templates.newTemplateInputLabel': 'Nombre de la nueva plantilla',
  'templates.createFailed': 'No se ha podido crear la plantilla',
  'templates.titleTaken': 'Ya existe una página titulada "{{name}}" en este espacio',
  'templates.variablesHintLabel': 'Marcadores:',
  'templates.variablesHintIntro':
    'Escríbelos en cualquier parte de una plantilla; cada uno se rellena al insertarla.',
  'templates.variablesHintInfoLabel': 'Acerca de los marcadores',
  'templates.variableToday': 'Fecha actual (YYYY-MM-DD)',
  'templates.variableTime': 'Hora actual (HH:MM)',
  'templates.variableDatetime': 'Fecha y hora actuales',
  'templates.variablePageTitle': 'Título de la página en la que insertas',
  'templates.variableTodayFormat': 'Fecha con un formato personalizado (también time:/datetime:)',
  'templates.variableDateMath': 'Hoy ± N días (p. ej., date+7, date-1)',
  'templates.variableWeekday': 'Nombre del día actual (p. ej., lunes)',
  'templates.variableMonth': 'Nombre del mes actual (p. ej., junio)',
  'templates.variableIsoweek': 'Número de semana ISO',
  'templates.variableCursor': 'Dónde empieza el cursor en el día o la página que crea la plantilla',
  'templates.variableRecording':
    'En un bloque propio, donde una reunión nueva coloca su grabación; las demás inserciones lo omiten',
  'templates.variablesMore': '+{{n}} más',

  'templates.removeTemplateFailed': 'No se ha podido quitar el estado de plantilla',
  'templates.templateRemoved': 'Se ha quitado el estado de plantilla de {{name}}',
  'templates.journalTooltip':
    'Esta plantilla se aplica automáticamente al crear nuevas entradas del diario',
  'templates.removeConfirmTitle': '¿Dejar de usar «{{name}}» como plantilla?',
  'templates.removeConfirmDesc': 'La página se queda.',
  'templates.removeConfirmDescJournal': 'La página se queda. Los días nuevos empiezan vacíos.',
  'templates.removeConfirmAction': 'Dejar de usar',
}
