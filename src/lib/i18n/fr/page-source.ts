/**
 * i18n namespace: page-source — French (`fr`).
 *
 * Mirrors `src/lib/i18n/page-source.ts` key for key, in the same order.
 */

export const pageSource: Record<string, string> = {
  'pageSource.edit': 'Modifier en Markdown',
  'pageSource.editorLabel': 'Source Markdown',
  'pageSource.blockMenuTip': 'Actions pour le bloc sous le curseur',
  'pageSource.hintTouch':
    'Une ligne vide sépare les blocs\u00A0; les éléments de liste n’en ont pas besoin. «\u00A0Nouvelle ligne\u00A0», dans la barre d’outils, commence une nouvelle ligne dans le même bloc. Supprimer les lignes d’un bloc le supprime, et joindre deux blocs supprime le second.',
  'pageSource.hint':
    'Une ligne vide sépare les blocs\u00A0; les éléments de liste n’en ont pas besoin. Enter commence un nouveau bloc et Shift+Enter une nouvelle ligne dans le même bloc. Chaque bloc garde son identifiant pendant que vous le modifiez, et un bloc coupé puis collé est déplacé. Supprimer les lignes d’un bloc le supprime, et joindre deux blocs supprime le second. Escape quitte l’éditeur, en demandant d’abord confirmation si vous l’avez modifié.',
  'pageSource.draftRestored': 'Vos modifications non enregistrées ont été restaurées.',
  'pageSource.ulidHint': 'Pointe vers {{title}}',
  'pageSource.ulidHintDeleted': 'Pointe vers {{title}}, supprimé ou introuvable',
  'pageSource.unresolvedTokens_one': '{{count}} référence ne pointe vers rien\u00A0: {{tokens}}',
  'pageSource.unresolvedTokens_other':
    '{{count}} références ne pointent vers rien\u00A0: {{tokens}}',
  'pageSource.legacyDraft':
    'Les modifications non enregistrées d’une version antérieure de Modifier en Markdown ne peuvent pas être ouvertes ici. Copiez-en ce dont vous avez besoin\u00A0: enregistrer, abandonner ou modifier le Markdown de cette page les remplace.',
  'pageSource.copyLegacyDraft': 'Copier les modifications antérieures',
  'pageSource.legacyDraftCopied': 'Modifications antérieures copiées',
  'pageSource.copyFailed': 'Impossible de copier les modifications antérieures',
  'pageSource.loadFailed': 'Impossible de charger la source Markdown',
  'pageSource.saveFailed': 'Impossible d’enregistrer la source Markdown',
  'pageSource.saved': 'Markdown enregistré',
  'pageSource.countDeleted_one': '{{count}} bloc supprimé',
  'pageSource.countDeleted_other': '{{count}} blocs supprimés',
  'pageSource.countCreated_one': '{{count}} créé',
  'pageSource.countCreated_other': '{{count}} créés',
  'pageSource.countEdited_one': '{{count}} modifié',
  'pageSource.countEdited_other': '{{count}} modifiés',
  'pageSource.countMoved_one': '{{count}} déplacé',
  'pageSource.countMoved_other': '{{count}} déplacés',
  'pageSource.reportCreated': 'Créées\u00A0:',
  'pageSource.reportWarnings': 'Enregistré différemment de ce qui était écrit\u00A0:',
  'pageSource.undoStale':
    'La page a changé après l’enregistrement, l’annulation n’est donc plus possible ici',
  'pageSource.discardTitle': 'Abandonner vos modifications\u00A0?',
  'pageSource.discardBody':
    'Vos modifications du Markdown ne sont pas enregistrées. Les abandonner laisse la page telle quelle.',
  'pageSource.discard': 'Abandonner',
  'pageSource.deleteAllTitle': 'Supprimer tous les blocs de cette page\u00A0?',
  'pageSource.deleteAllBody':
    'La source est vide, donc l’enregistrer supprime tous les blocs de cette page ainsi que ses propriétés, alias et étiquettes.',
  'pageSource.deleteAll': 'Tout supprimer',
  'pageSource.conflictTitle': 'Cette page a changé',
  'pageSource.conflictDescription':
    'Depuis que vous avez ouvert la source, ceci a changé ailleurs\u00A0:',
  'pageSource.onlyOrderChanged': 'Seul l’ordre des blocs a changé.',
  'pageSource.changeAdded': 'Ajouté\u00A0:',
  'pageSource.changeRemoved': 'Supprimé\u00A0:',
  'pageSource.changeChanged': 'Modifié\u00A0:',
  'pageSource.view': 'Afficher',
  'pageSource.modeEdit': 'Modifier',
  'pageMode.switchLabel': 'Mode d’édition',
  'pageMode.blocks': 'Blocs',
  'pageMode.page': 'Page',
  'pageMode.pageHint': 'Modifier toute la page comme un seul document',
  'pageMode.editAsPage': 'Modifier en mode page',
  'pageMode.editAsBlocks': 'Modifier en mode blocs',
  'pageMode.editorLabel': 'Texte de la page',

  'pageMode.todoToggleTip': 'Ajouter ou retirer TODO',
  'pageMode.saveFailed':
    'Certaines modifications de cette page n’ont pas encore pu être enregistrées. Votre texte est conservé et sera enregistré à nouveau lors de votre prochaine modification.',
  'pageMode.saveFailedCopyNow':
    'Certaines modifications de cette page n’ont pas pu être enregistrées, et aucune copie de sécurité de votre texte n’a pu être conservée. Copiez-le maintenant.',
  'pageMode.placeholder':
    'Tapez [[ pour lier, @ pour étiqueter, (( pour référencer un bloc · Shift+Enter pour un saut de ligne',
  'pageMode.footerHint.markdown': 'Prend en charge Markdown',
  'pageMode.footerHint.commands': 'Tapez / pour les commandes',
  'referenceSheet.markdown.title': 'Markdown',
  'referenceSheet.markdown.description': 'Ce que vous pouvez taper, et ce que cela devient.',
  'referenceSheet.markdown.filter': 'Filtrer le Markdown',
  'referenceSheet.commands.title': 'Commandes slash',
  'referenceSheet.commands.description': 'Tapez / dans le texte, puis le nom d’une commande.',
  'referenceSheet.commands.filter': 'Filtrer les commandes',
  'referenceSheet.noMatches': 'Aucun résultat pour “{{filter}}”',
  'pageMode.keptAsNew_one':
    'Un bloc que vous modifiiez a été supprimé ailleurs. Votre texte est conservé dans un nouveau bloc.',
  'pageMode.keptAsNew_other':
    '{{count}} blocs que vous modifiiez ont été supprimés ailleurs. Votre texte est conservé dans de nouveaux blocs.',
  'pageMode.switchedToBlocks': '{{reason}} Cette page est revenue en mode blocs.',
  'pageMode.linkActions': 'Actions du lien',
  'pageMode.codeActions': 'Actions du bloc de code',
  'pageMode.codeCopy': 'Copier le code',
  'pageMode.codeCopied': 'Code copié dans le presse-papiers',
  'pageMode.codeCopyFailed': 'Impossible de copier le code',
  'pageMode.blocked.overCap':
    'Le mode page ouvre les pages de {{cap}} blocs au maximum\u00A0; celle-ci en a {{blocks}}.',
  'pageMode.blockedInfo': 'Pourquoi le mode page n’est pas disponible',
  'pageSource.preview': 'Aperçu',
  'pageSource.changes': 'Modifications',
  'pageSource.saveChanges_one': 'Enregistrer ({{count}} modification)',
  'pageSource.saveChanges_other': 'Enregistrer ({{count}} modifications)',
  'pageSource.noChanges': 'Aucune modification du Markdown pour l’instant.',
  'pageSource.previewEmpty': 'Enregistrée ainsi, la page n’a aucun bloc.',
  'pageSource.unchangedLines_one': '{{count}} ligne inchangée',
  'pageSource.unchangedLines_other': '{{count}} lignes inchangées',
  'pageSource.keepEditing': 'Continuer à modifier',
  'pageSource.merge': 'Fusionner',
  'pageSource.mergeHint':
    'Fusionner enregistre votre texte en y intégrant les modifications faites ailleurs. Là où les deux côtés ont modifié un bloc différemment, les deux versions sont conservées.',
  'pageSource.overwrite': 'Écraser',
  'pageSource.overwriteWarning':
    'Écraser fait primer votre texte sur tout ce qui a changé ailleurs depuis que vous avez ouvert la source\u00A0: les modifications faites ailleurs sont annulées, les blocs ajoutés ailleurs sont supprimés, les blocs supprimés ailleurs reviennent sous forme de nouvelles copies, et une page renommée ailleurs est liée par son ancien nom, ce qui crée une nouvelle page.',
}
