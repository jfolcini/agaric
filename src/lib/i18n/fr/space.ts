/**
 * i18n namespace: space — French (`fr`).
 *
 * Mirrors `src/lib/i18n/space.ts` key for key, in the same order.
 */

export const space: Record<string, string> = {
  'space.switch': 'Changer d’espace',
  'space.manage': 'Gérer les espaces…',
  'space.moveTo': 'Déplacer vers un espace',
  'space.movedToast': 'Page déplacée vers {{space}}',
  'space.moveFailed': 'Échec du déplacement de la page',
  'spaceMove.lossTitle': 'Déplacer et retirer les propriétés\u00A0?',
  'spaceMove.lossDescription':
    '{{space}} ne définit pas ces propriétés de la même manière, le déplacement retire donc leurs valeurs. L’historique d’une page permet de les rétablir.',
  'spaceMove.lossConfirm': 'Déplacer et retirer',
  'spaceMove.lossChanged':
    'Quelque chose a changé depuis votre confirmation. Vérifiez de nouveau la liste.',
  'spaceMove.lossListLabel': 'Propriétés retirées par le déplacement',
  'spaceMove.valueCount_one': '{{count}} valeur',
  'spaceMove.valueCount_other': '{{count}} valeurs',
  'spaceMove.inTrash': 'Dans la corbeille',
  'spaceMove.valuesFailed': 'Impossible de charger les valeurs',
  'space.notReady': 'Chargement des espaces…',
  'space.activeDeletedNotification':
    'Votre espace actif a été supprimé sur un autre appareil. Passage à {{space}}.',
  'space.renameLabel': 'Renommer l’espace',
  'space.accentColorLabel': 'Couleur d’accentuation',
  'space.deleteSpaceLabel': 'Supprimer l’espace',
  'space.deleteSpaceTooltipDisabled':
    'Supprimez d’abord toutes les pages de cet espace — un espace ne peut être supprimé que s’il est vide.',
  'space.deleteSpaceInlineHint':
    'Déplacez ou supprimez d’abord les pages de cet espace pour pouvoir le supprimer.',
  'space.deleteLastTooltipDisabled':
    'Vous devez conserver au moins un espace — la suppression est désactivée pour le dernier espace restant.',
  'space.deleteDisabledInfo': 'Pourquoi cet espace ne peut pas être supprimé',
  'space.deleteConfirmTitle': 'Supprimer l’espace «\u00A0{{name}}\u00A0»\u00A0?',
  'space.deleteConfirmDescription': 'Il est vide. Cette action est irréversible.',
  'space.deleteConfirmTrashDescription_one':
    '{{count}} élément de sa corbeille est supprimé avec lui. Cette action est irréversible.',
  'space.deleteConfirmTrashDescription_other':
    '{{count}} éléments de sa corbeille sont supprimés avec lui. Cette action est irréversible.',
  'space.deleteConfirmViewsDescription_one':
    'Il n’a aucune page. {{count}} vue enregistrée est supprimée avec lui. Cette action est irréversible.',
  'space.deleteConfirmViewsDescription_other':
    'Il n’a aucune page. {{count}} vues enregistrées sont supprimées avec lui. Cette action est irréversible.',
  'space.deleteConfirmViewsTrashDescription_one':
    '{{count}} vue enregistrée est supprimée avec lui. {{trash}}',
  'space.deleteConfirmViewsTrashDescription_other':
    '{{count}} vues enregistrées sont supprimées avec lui. {{trash}}',
  'space.deleteFailed': 'Échec de la suppression de l’espace',
  'space.renameFailed': 'Échec du renommage de l’espace',
  'space.accentFailed': 'Échec de la mise à jour de la couleur d’accentuation',
  'space.createSpaceLabel': 'Créer un espace',
  'space.createSpaceCta': 'Créer',
  'space.createSpaceFailed': 'Échec de la création de l’espace',
  'space.newSpacePlaceholder': 'Nom du nouvel espace',
  'space.cancelLabel': 'Annuler',
  'space.accentBadge': 'Espace {{name}} — cliquez pour changer',

  'spaceSwitcher.shortcutHint': 'Astuce\u00A0: Alt+1–9 pour changer d’espace',
  'spaceSwitcher.createAnotherHint': 'Créer un autre espace…',
}
