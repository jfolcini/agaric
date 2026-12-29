/**
 * i18n namespace: tags — French (`fr`).
 *
 * Mirrors `src/lib/i18n/tags.ts` key for key, in the same order.
 */

export const tags: Record<string, string> = {
  'tags.loadFailed': 'Impossible de charger vos étiquettes',
  'tags.nameTooLong': 'Le nom de l’étiquette doit faire moins de 100 caractères',
  'tags.duplicateName': 'Une étiquette portant ce nom existe déjà.',
  'tags.nameHasWhitespace':
    'Un nom d’étiquette ne peut pas contenir d’espaces. Utilisez plutôt -, comme dans travail-profond.',
  'tags.renameSuccess': 'Étiquette renommée.',
  'tags.renameFailed': 'Impossible de renommer l’étiquette',
  'tags.renameTitle': 'Renommer l’étiquette',
  'tags.renameDescription': 'Saisissez un nouveau nom pour cette étiquette.',
  'tags.renamePlaceholder': 'Nom de l’étiquette',
  'tags.deleteTitle': 'Supprimer l’étiquette «\u00A0{{name}}\u00A0»\u00A0?',
  'tags.deleteDescription_one':
    'Elle est retirée de {{count}} bloc. Cette action est irréversible.',
  'tags.deleteDescription_other':
    'Elle est retirée de {{count}} blocs. Cette action est irréversible.',
  'tags.deleteConfirm': 'Supprimer l’étiquette',
  'tagList.empty': 'Aucune étiquette pour l’instant. Saisissez un nom ci-dessus pour en créer une.',
  'taggedItems.title': 'Titre',
  'taggedItems.includeNested': 'Inclure les étiquettes imbriquées',
  'taggedItems.alsoTagged': 'Aussi étiquetés {{n}}',
  'taggedItems.new': 'Nouvelle',
  'taggedItems.newPage': 'Nouvelle page avec #{{name}}',
  'taggedItems.pageTagged': '{{title}} existait déjà et a maintenant #{{name}}',
  'taggedItems.pageHadTag': '{{title}} a déjà #{{name}}',
  'taggedItems.tagFailed': '{{title}} n’a pas reçu #{{name}}. La page existe sans l’étiquette.',
  'taggedItems.pages': 'Pages',
  'taggedItems.blocks': 'Blocs',
  'taggedItems.blocksIn': 'Blocs dans {{title}}',
  'taggedItems.nothing':
    'Rien ne porte encore cette étiquette. Écrivez {{tag}} dans une note pour l’utiliser.',
  'taggedItems.loadFailed': 'Impossible de charger les éléments qui portent cette étiquette.',
  'taggedItems.tableSaveFailed': 'Impossible d’enregistrer le tableau.',
  'taggedItems.columnsOfTag': 'Colonnes comme l’étiquette les liste',
  'taggedItems.noChildren': 'Aucun bloc enfant.',
  'taggedItems.moreChildren_one': '{{count}} bloc de plus — ouvrez le bloc pour le voir',
  'taggedItems.moreChildren_other': '{{count}} blocs de plus — ouvrez le bloc pour les voir',
  'taggedItems.searchUnder': 'Rechercher tout ce qui se trouve sous #{{name}}',
  'tagNotes.title': 'Notes',
  'tagNotes.add': 'Ajouter des notes sur cette étiquette',
  'tagNotes.createFailed': 'Impossible de créer les notes de cette étiquette',
  'tagNotes.loadFailed': 'Impossible de charger les notes de cette étiquette',
  'tagNotes.openTag': 'Notes de l’étiquette #{{name}}',
  'tags.pageTitleReserved':
    'Les pages sous « Tag/ » appartiennent à leurs étiquettes. Créez ou renommez plutôt l’étiquette.',
  'tags.linkPageDashed': '{{title}} lié : un nom d’étiquette ne contient pas d’espace',
  'tags.pageTitleTaken':
    'Une étiquette et sa page de notes sont renommées ensemble, et une autre page ou étiquette porte déjà ce nom. Renommez-la ou supprimez-la d’abord.',
  'tags.addFailed': 'Impossible d’ajouter l’étiquette',
  'tags.deleteFailed': 'Impossible de supprimer l’étiquette',
  'tags.purgeFailed':
    'L’étiquette est dans la corbeille : impossible de la supprimer définitivement',
  'tags.createFailed': 'Impossible de créer l’étiquette',
  'tagList.deleteTagLabel': 'Supprimer l’étiquette',
  'tagList.renameTagLabel': 'Renommer l’étiquette',
  'tagList.renameInputLabel': 'Nouveau nom de l’étiquette',
  'tagList.tagActions': 'Actions pour {{name}}',
  'tagList.colorTagLabel': 'Définir la couleur de l’étiquette',
  'tagList.colorPaletteLabel': 'Palette de couleurs',
  'tagList.color.emerald': 'Émeraude',
  'tagList.color.blue': 'Bleu',
  'tagList.color.violet': 'Violet',
  'tagList.color.amber': 'Ambre',
  'tagList.color.rose': 'Rose',
  'tagList.color.slate': 'Ardoise',
  'tagList.color.orange': 'Orange',
  'tagList.customColorLabel': 'Couleur personnalisée',
  'tagList.hexColorLabel': 'Couleur hexadécimale',
  'tagList.hexColorInvalid': 'Tapez une couleur hexadécimale, comme #3b82f6',
  'tagList.clearColor': 'Effacer la couleur',
  'tagList.fieldLabel': 'Rechercher ou créer une étiquette',
  'tagList.sortMostUsed': 'Les plus utilisées',
}
