/**
 * i18n namespace: templates — French (`fr`).
 *
 * Mirrors `src/lib/i18n/templates.ts` key for key, in the same order.
 */

export const templates: Record<string, string> = {
  'templates.description':
    'Un modèle est une page dont vous pouvez partir pour créer une nouvelle page, ou que vous pouvez copier dans n’importe quelle autre page avec /template. Les espaces réservés ci-dessous sont remplis lors de son utilisation.',
  'templates.empty': 'Aucun modèle pour l’instant. Marquez une page comme modèle pour la voir ici.',
  'templates.search': 'Rechercher des modèles…',
  'templates.journalIndicator': 'Modèle de journal',
  'templates.pageIndicator': 'Modèle de page',
  'templates.pageTooltip':
    'Un modèle de page — l’insérer ajoute les blocs de ce contenu à la page courante.',
  'templates.scopeInfoLabel': 'À propos du type de modèle de {{name}}',
  'templates.openView': 'Ouvrir Modèles',
  'templates.navigateLabel': 'Ouvrir le modèle {{name}}',
  'templates.removeTemplateLabel': 'Ne plus utiliser {{name}} comme modèle',
  'templates.noSearchResults': 'Aucun modèle ne correspond à votre recherche.',
  'templates.noSearchResultsWithTotal':
    'Aucun modèle ne correspond à votre recherche ({{total}} modèles au total).',
  'templates.create': 'Créer un modèle',
  'templates.newTemplatePlaceholder': 'Nom du nouveau modèle...',
  'templates.newTemplateInputLabel': 'Nom du nouveau modèle',
  'templates.createFailed': 'Impossible de créer le modèle',
  'templates.titleTaken': 'Une page intitulée "{{name}}" existe déjà dans cet espace',
  'templates.variablesHintLabel': 'Espaces réservés\u00A0:',
  'templates.variablesHintIntro':
    'Saisissez-les n’importe où dans un modèle\u00A0; chacun est remplacé lors de l’insertion du modèle.',
  'templates.variablesHintInfoLabel': 'À propos des espaces réservés',
  'templates.variableToday': 'Date du jour (YYYY-MM-DD)',
  'templates.variableTime': 'Heure actuelle (HH:MM)',
  'templates.variableDatetime': 'Date et heure actuelles',
  'templates.variablePageTitle': 'Titre de la page où le modèle est inséré',
  'templates.variableTodayFormat': 'Date avec un format personnalisé (aussi time:/datetime:)',
  'templates.variableDateMath': 'Aujourd’hui ± N jours (p. ex. date+7, date-1)',
  'templates.variableWeekday': 'Nom du jour actuel (p. ex. lundi)',
  'templates.variableMonth': 'Nom du mois actuel (p. ex. juin)',
  'templates.variableIsoweek': 'Numéro de semaine ISO',
  'templates.variableCursor': 'Où commence le curseur, dans le jour ou la page que crée le modèle',
  'templates.variableRecording':
    'Sur un bloc à part, là où une nouvelle réunion place son enregistrement\u00A0; les autres insertions l’omettent',
  'templates.variablesMore': '+{{n}} autres',

  'templates.removeTemplateFailed': 'Impossible de retirer le statut de modèle',
  'templates.templateRemoved': 'Statut de modèle retiré de {{name}}',
  'templates.journalTooltip':
    'Ce modèle est appliqué automatiquement lors de la création de nouvelles entrées de journal',
  'templates.removeConfirmTitle': 'Ne plus utiliser «\u00A0{{name}}\u00A0» comme modèle\u00A0?',
  'templates.removeConfirmDesc': 'La page reste.',
  'templates.removeConfirmDescJournal': 'La page reste. Les nouveaux jours commencent vides.',
  'templates.removeConfirmAction': 'Ne plus utiliser',
}
