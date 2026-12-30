/**
 * i18n namespace: templates — German (`de`).
 *
 * Mirrors `src/lib/i18n/templates.ts` key for key, in the same order.
 */

export const templates: Record<string, string> = {
  'templates.description':
    'Eine Vorlage ist eine Seite, mit der du eine neue Seite beginnen oder die du mit /template in jede andere Seite kopieren kannst. Die Platzhalter unten werden dabei ausgefüllt.',
  'templates.empty':
    'Noch keine Vorlagen. Markiere eine Seite als Vorlage, damit sie hier erscheint.',
  'templates.search': 'Vorlagen durchsuchen…',
  'templates.journalIndicator': 'Journalvorlage',
  'templates.pageIndicator': 'Seitenvorlage',
  'templates.pageTooltip':
    'Eine Seitenvorlage – beim Einfügen werden die Blöcke dieses Inhalts zur aktuellen Seite hinzugefügt.',
  'templates.scopeInfoLabel': 'Über den Vorlagentyp von {{name}}',
  'templates.openView': 'Vorlagen öffnen',
  'templates.navigateLabel': 'Vorlage {{name}} öffnen',
  'templates.removeTemplateLabel': '{{name}} nicht mehr als Vorlage verwenden',
  'templates.noSearchResults': 'Keine Vorlagen entsprechen deiner Suche.',
  'templates.noSearchResultsWithTotal':
    'Keine Vorlagen entsprechen deiner Suche ({{total}} Vorlagen insgesamt).',
  'templates.create': 'Vorlage erstellen',
  'templates.newTemplatePlaceholder': 'Name der neuen Vorlage...',
  'templates.newTemplateInputLabel': 'Name der neuen Vorlage',
  'templates.createFailed': 'Vorlage konnte nicht erstellt werden',
  'templates.titleTaken': 'In diesem Bereich gibt es bereits eine Seite namens "{{name}}"',
  'templates.variablesHintLabel': 'Platzhalter:',
  'templates.variablesHintIntro':
    'Schreibe diese an beliebiger Stelle in eine Vorlage; jeder wird beim Einfügen der Vorlage ausgefüllt.',
  'templates.variablesHintInfoLabel': 'Über Platzhalter',
  'templates.variableToday': 'Aktuelles Datum (YYYY-MM-DD)',
  'templates.variableTime': 'Aktuelle Uhrzeit (HH:MM)',
  'templates.variableDatetime': 'Aktuelles Datum und Uhrzeit',
  'templates.variablePageTitle': 'Titel der Seite, in die du einfügst',
  'templates.variableTodayFormat': 'Datum in eigenem Format (auch time:/datetime:)',
  'templates.variableDateMath': 'Heute ± N Tage (z. B. date+7, date-1)',
  'templates.variableWeekday': 'Name des aktuellen Wochentags (z. B. Montag)',
  'templates.variableMonth': 'Name des aktuellen Monats (z. B. Juni)',
  'templates.variableIsoweek': 'ISO-Kalenderwoche',
  'templates.variableCursor':
    'Wo die Schreibmarke beginnt, auf dem Tag oder der Seite aus der Vorlage',
  'templates.variableRecording':
    'Allein in einem Block: Dort fügt ein neues Meeting seine Aufnahme ein; beim sonstigen Einfügen wird er weggelassen',
  'templates.variablesMore': '+{{n}} weitere',

  'templates.removeTemplateFailed': 'Vorlagenstatus konnte nicht entfernt werden',
  'templates.templateRemoved': 'Vorlagenstatus von {{name}} entfernt',
  'templates.journalTooltip':
    'Diese Vorlage wird beim Erstellen neuer Journaleinträge automatisch angewendet',
  'templates.removeConfirmTitle': '„{{name}}“ nicht mehr als Vorlage verwenden?',
  'templates.removeConfirmDesc': 'Die Seite bleibt.',
  'templates.removeConfirmDescJournal': 'Die Seite bleibt. Neue Tage beginnen leer.',
  'templates.removeConfirmAction': 'Nicht mehr verwenden',
}
