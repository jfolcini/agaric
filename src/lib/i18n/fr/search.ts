/**
 * i18n namespace: search — French (`fr`).
 *
 * Mirrors `src/lib/i18n/search.ts` key for key, in the same order.
 */

export const search: Record<string, string> = {
  'findInPage.toolbarLabel': 'Rechercher dans la page',
  'findInPage.inputPlaceholder': 'Rechercher dans la page…',
  'findInPage.inputLabel': 'Rechercher dans la page',
  'findInPage.previousMatch': 'Occurrence précédente',
  'findInPage.nextMatch': 'Occurrence suivante',
  'findInPage.close': 'Fermer',
  'findInPage.counter': '{{current}} sur {{total}}',
  'findInPage.counterEmpty': '0 sur 0',
  'findInPage.regexTooLong': 'Le motif est trop long (1 Ko maximum).',
  'findInPage.regexInvalid': 'Expression régulière non valide\u00A0: {{message}}',
  'findInPage.regexTooSlow': 'Le motif est trop lent — essayez une expression plus simple.',
  'findInPage.skippedLongPassages_one': '{{count}} long passage ignoré',
  'findInPage.skippedLongPassages_other': '{{count}} longs passages ignorés',
  'findInPage.toggleReplace': 'Remplacer',
  'findInPage.replaceInputLabel': 'Remplacer par',
  'findInPage.replacePlaceholder': 'Remplacer par…',
  'findInPage.replaceOne': 'Remplacer',
  'findInPage.replaceAll': 'Tout remplacer',
  'findInPage.replacing': 'Remplacement',
  'findInPage.replaceUnavailable': 'Le remplacement n’est pas disponible dans cette vue',
  'findInPage.unreplaceable_one':
    '{{count}} occurrence se trouve dans un lien, une étiquette ou une référence de bloc et sera laissée telle quelle',
  'findInPage.unreplaceable_other':
    '{{count}} occurrences se trouvent dans un lien, une étiquette ou une référence de bloc et seront laissées telles quelles',
  'findInPage.replaced_one': '{{count}} occurrence remplacée',
  'findInPage.replaced_other': '{{count}} occurrences remplacées',
  'findInPage.replaceSkipped_one':
    '{{count}} dans un lien, une étiquette ou une référence, laissée telle quelle',
  'findInPage.replaceSkipped_other':
    '{{count}} dans des liens, des étiquettes ou des références, laissées telles quelles',
  'findInPage.replaceFailed_one':
    'Échec d’un enregistrement\u00A0: arrêt après {{count}} remplacement',
  'findInPage.replaceFailed_other':
    'Échec d’un enregistrement\u00A0: arrêt après {{count}} remplacements',
  'headerSearch.label': 'Aller à…',
  'searchSheet.openButton': 'Rechercher',
  'searchSheet.title': 'Recherche',
  'searchSheet.dialogDescription':
    'Recherchez dans la page actuelle ou dans toutes les pages. Utilisez le sélecteur de segment pour changer la portée.',
  'searchSheet.segmentInPage': 'Cette page',
  'searchSheet.segmentAllPages': 'Toutes les pages',
  'searchSheet.emptyInPage':
    'Aucune page ouverte pour l’instant — essayez plutôt Toutes les pages.',
  'searchSheet.emptyInPageSwitchCta': 'Passer à Toutes les pages',
  'searchSheet.escalateCtaHint': 'Ouvrir la recherche complète',
  'searchSheet.escalateCtaTitle': 'Filtres et regex',
  'searchSheet.escalateLabel':
    'Ouvrir la recherche complète pour les filtres, les regex et l’historique',
  'searchSheet.scopePinHint': 'Appuyez longuement sur une portée pour l’épingler par défaut',
  'searchSheet.scopePinnedBadge': 'Épinglé par défaut',
  'searchSheet.recentSearchesTitle': 'Recherches récentes',
  'searchSheet.recentSearchesClear': 'Effacer',
  'searchSheet.recentSearchRunLabel': 'Rechercher à nouveau “{{term}}”',
  'search.parentPage': 'dans\u00A0: {{title}}',
  'search.failed': 'Échec de la recherche',
  'search.loadResultsFailed': 'Échec du chargement des résultats de recherche',
  'search.noParentPage': 'Ce bloc n’a pas de page parente',
  'search.searchPlaceholder': 'Rechercher des blocs...',
  'search.searchPlaceholderRegex': 'Rechercher avec une expression régulière...',
  'search.searchLabel': 'Rechercher des blocs',
  'search.regexModeHint':
    'Le texte libre est interprété comme une expression régulière. Les filtres comme tag: et path: s’appliquent toujours.',
  'search.recentTitle': 'Récents',
  'search.noResultsHeadline': 'Aucun résultat',
  'search.noResultsFound': 'Aucun résultat. Essayez d’autres mots-clés ou vérifiez l’orthographe.',
  'search.noResultsRegexScope':
    'Aucune correspondance dans la plage analysée. La recherche par regex n’analyse que vos blocs les plus récents, les correspondances plus anciennes ne sont donc pas examinées — ajoutez un filtre tag: ou path: pour restreindre l’analyse.',
  'search.regexScopeNotice':
    'La recherche par regex n’analyse que vos blocs les plus récents. Les correspondances dans les blocs plus anciens ne sont pas incluses — ajoutez un filtre tag: ou path: pour restreindre l’analyse.',
  'search.clearFilters': 'Effacer les filtres',
  'search.loadingMessage': 'Chargement...',
  'search.loadMoreButton': 'Charger plus',
  'search.resultsCount_one': '{{count}} résultat trouvé',
  'search.resultsCount_other': '{{count}} résultats trouvés',
  'search.statusNoResults': 'Aucun résultat',
  'search.statusCleared': 'Recherche effacée',
  'search.filtersActive': 'Filtres actifs',
  'search.filterCategory.tag': 'Étiquette',
  'search.filterCategory.pathInclude': 'Chemin de page (inclure)',
  'search.filterCategory.pathExclude': 'Chemin de page (exclure)',
  'search.filterCategory.state': 'État',
  'search.filterCategory.priority': 'Priorité',
  'search.filterCategory.due': 'Date d’échéance',
  'search.filterCategory.scheduled': 'Date planifiée',
  'search.filterCategory.lastEdited': 'Dernière modification',
  'search.filterCategory.prop': 'Propriété',
  'search.filterCategoryTip': 'Tapez `tag:` ou `path:` directement pour ignorer ce menu',
  'search.removeFilter': 'Retirer le filtre {{token}}',
  'search.autocompleteListLabel': 'Suggestions de filtres',
  'search.invalidGlob': '{{message}}',
  'search.invalidFilter': 'Filtre non valide',
  'search.invalidFilterWithError': 'Filtre non valide\u00A0: {{label}} — {{error}}',
  'search.invalidFilterError': '{{label}}\u00A0: {{error}}',
  'searchQuery.valueRequired': 'valeur requise pour {{prefix}}',
  'searchQuery.unknownState': "état inconnu\u00A0: '{{value}}'",
  'searchQuery.unknownPriority': "priorité inconnue\u00A0: '{{value}}'",
  'searchQuery.dateExpectedAfterOperator': "YYYY-MM-DD attendu après '{{op}}', reçu '{{rest}}'",
  'searchQuery.unknownDate': "date inconnue\u00A0: '{{value}}'",
  'searchQuery.unknownEdited':
    "valeur inconnue\u00A0: '{{value}}'. Utilisez today, this-week, this-month, older, un nombre de jours (7d) ou une date (2026-01-31, >=2026-01-01)",
  'searchQuery.propKeyValueRequired': '{{prefix}}\u00A0: forme key=value requise',
  'searchQuery.propExpectedKeyEqualsValue': "{{prefix}}\u00A0: 'key=value' attendu",
  'searchQuery.propKeyEmpty': '{{prefix}}\u00A0: la clé ne peut pas être vide',
  'searchQuery.propKeyParens': 'aucune propriété ne s’appelle {{key}}',
  'searchQuery.tagBesideUnder':
    'tag: et #tag ne peuvent pas être combinés avec under:\u00A0; utilisez under: pour chaque étiquette',
  'searchQuery.unbalancedParen': 'cette parenthèse n’a pas de parenthèse correspondante',
  'searchQuery.orMissingSide': 'OR nécessite un filtre de chaque côté',
  'searchQuery.textBesideFilterOr':
    'le texte libre ne peut pas faire partie d’un OR de filtres ni d’un groupe de filtres\u00A0; mettez les filtres, ou tous les mots, entre des parenthèses distinctes',
  'searchQuery.wordGroupNotAlone':
    'les mots entre parenthèses doivent être tous les mots de la requête',
  'searchQuery.notBeforeWords': 'NOT ne peut pas inverser des mots entre parenthèses',
  'searchQuery.relatedNeedsQuery':
    "écrivez un filtre entre parenthèses après '{{word}}:', comme {{word}}:(tag:#client)",
  'searchQuery.wordsInRelated':
    "'{{words}}' n’est pas un filtre, et {{word}}:(…) n’accepte que des filtres",
  'searchQuery.relatedNotInSearch':
    '{{word}}:(…) fonctionne dans un bloc de requête, pas dans la recherche',
  'searchQuery.thisPageNotInSearch':
    'this-page fonctionne dans un bloc de requête, pas dans le champ de recherche',
  'searchQuery.unknownBlockType':
    "type de bloc inconnu '{{value}}'\u00A0: utilisez content, page, tag ou todo",
  'searchQuery.pageExpected': "une page entre [[doubles crochets]] est attendue après '{{prefix}}'",
  'searchQuery.orderedValueExpected':
    "'{{op}}' compare des nombres et des dates YYYY-MM-DD, pas '{{value}}'",
  'searchQuery.rangeInvalid':
    "'{{value}}' n’est pas un intervalle\u00A0: écrivez deux nombres ou deux dates, le plus petit d’abord",
  'searchQuery.emptyGroup': 'parenthèses vides',
  'search.filterSyntaxIntro':
    'Filtrez avec tag:#name ou path:2026-01-*, ou utilisez Ajouter un filtre.',
  'search.filterHelpKey': 'Appuyez sur ? pour obtenir de l’aide.',
  'search.searchTags': 'Rechercher des étiquettes...',
  'search.searchPages': 'Rechercher des pages...',
  'search.noTagsFound': 'Aucune étiquette trouvée',
  'search.moreTags': 'Il y a d’autres étiquettes. Saisissez davantage du nom pour les trouver.',
  'search.filterHelper.matchMode': 'Mode de correspondance',
  'search.filterHelper.include': 'Inclure',
  'search.filterHelper.exclude': 'Exclure',
  'search.filterHelper.stateValueLabel': 'Valeur de l’état',
  'search.filterHelper.priorityValueLabel': 'Valeur de priorité',
  'search.filterHelper.dateShapeLabel': 'Forme du filtre de date',
  'search.filterHelper.dateShapeBucket': 'Plage nommée',
  'search.filterHelper.dateShapeOp': 'Comparaison',
  'search.filterHelper.dateBucketLabel': 'Plage de dates nommée',
  'search.filterHelper.dateOpLabel': 'Opérateur de comparaison',
  'search.filterHelper.dateValueLabel': 'Date',
  'search.filterHelper.daysValueLabel': 'Nombre de jours',
  'search.filterHelper.daysInvalid': 'Saisissez un nombre entier de jours, à partir de 1',
  'search.filterHelper.propKeyLabel': 'Clé de propriété',
  'search.filterHelper.propValueLabel': 'Valeur de la propriété',
  'search.filterHelper.propValuePlaceholder': 'valeur',
  'search.filterHelper.propValueInvalid': 'La valeur ne peut pas contenir de guillemets',
  'search.filterHelper.pathValueInvalid': 'Un chemin de page ne peut pas contenir de guillemets',
  'search.noPagesFound': 'Aucune page trouvée',
  'search.aliasMatch': 'via l’alias\u00A0: {{alias}}',
  'search.aliasMatchRegion': 'Correspondance d’alias',
  'search.typing': 'Saisie…',
  'search.searching': 'Recherche…',
  'search.searchButton': 'Rechercher',
  'search.resultsRegionLabel': 'Résultats de recherche',
  'search.matchCount_one': '{{count}} correspondance dans {{pages}}',
  'search.matchCount_other': '{{count}} correspondances dans {{pages}}',
  'search.pageCount_one': '{{count}} page',
  'search.pageCount_other': '{{count}} pages',
  'search.matchCountInGroupSingular': '1 correspondance',
  'search.matchCountInGroupPlural': '{{count}} correspondances',
  'search.matchCountInGroupNameOnly': '1 correspondance (dans le nom)',
  'search.helpButtonLabel': 'Aide sur la recherche',
  'search.help.description': 'Trouve du texte dans vos blocs et vos pages.',
  'search.help.examples.tagState': 'Les tâches à faire avec l’étiquette work.',
  'search.help.examples.phrase': 'Ces deux mots, côte à côte.',
  'search.help.examples.none': 'Les lignes qui ne sont pas des tâches.',
  'search.help.section.filterSyntax': 'Syntaxe des filtres',
  'search.help.section.toggles': 'Boutons de mode',
  'search.help.section.regexSyntax': 'Syntaxe des regex',
  'search.help.section.booleanOperators': 'AND, OR, NOT',
  'search.help.section.tips': 'Astuces',
  'search.toggle.caseSensitive': 'Respecter la casse',
  'search.toggle.wholeWord': 'Mot entier',
  'search.toggle.regex': 'Expression régulière',
  'search.toggle.toolbarLabel': 'Modes de recherche',
  'search.replace.toggle': 'Remplacer dans les pages',
  'search.replace.blocks_one': '{{count}} bloc',
  'search.replace.blocks_other': '{{count}} blocs',
  'search.replace.pages_one': '{{count}} page',
  'search.replace.pages_other': '{{count}} pages',
  'search.replace.run': 'Remplacer dans {{blocks}} de {{pages}}',
  'search.replace.runIdle': 'Remplacer',
  'search.replace.confirmTitle': 'Remplacer dans {{blocks}} de {{pages}}\u00A0?',
  'search.replace.confirmBody':
    'Chaque correspondance cochée de “{{find}}” sera remplacée par “{{replacement}}”.',
  'search.replace.confirmDelete': 'Chaque correspondance cochée de “{{find}}” sera supprimée.',
  'search.replace.confirm': 'Remplacer',
  'search.replace.tickPage': 'Remplacer dans {{pageTitle}}',
  'search.replace.loading': 'Recherche de toutes les correspondances…',
  'search.replace.none': 'Rien à remplacer',
  'search.replace.noRegex':
    'Le remplacement dans les pages ne prend pas en charge les regex. Désactivez le mode regex.',
  'search.replace.noText': 'Saisissez le texte à remplacer dans les pages.',
  'search.replace.tooMany':
    'Trop de blocs correspondent pour les remplacer en une seule fois. Affinez la recherche avec un filtre ou un texte plus long.',
  'search.replace.namesSkipped_one':
    '{{count}} titre de page ou nom d’étiquette correspond et sera laissé tel quel',
  'search.replace.namesSkipped_other':
    '{{count}} titres de page ou noms d’étiquette correspondent et seront laissés tels quels',
  'search.replace.done': 'Remplacement effectué dans {{blocks}} de {{pages}}',
  'search.replace.changedSince_one':
    '{{count}} bloc a été modifié depuis la recherche et a été laissé tel quel',
  'search.replace.changedSince_other':
    '{{count}} blocs ont été modifiés depuis la recherche et ont été laissés tels quels',
  'search.replace.failed': 'Échec du remplacement. Rien n’a été modifié.',
  'search.replace.undoFailed': 'Impossible d’annuler le remplacement',
  'search.history.title': 'Recherches récentes',
  'search.history.empty': 'Aucune recherche récente',
  'search.history.clear': 'Effacer l’historique',
  'search.history.entryLabel': 'Lancer la recherche\u00A0: {{query}}',
  'search.history.disable': 'Désactiver l’historique de recherche',
  'search.history.enable': 'Activer l’historique de recherche',
  'search.history.disabledNotice': 'L’historique de recherche est désactivé',
  'search.filterGroupLabel': 'Filtre\u00A0: {{value}}',
  'search.invalidRegex': '{{message}}',
  'search.statusError': 'Échec de la recherche',
  'search.errorTitle': 'Échec de la recherche',
  'search.errorBody': 'Un problème est survenu lors de la recherche. Réessayez.',
  'search.errorRetryButton': 'Réessayer',
  'search.cappedNotice':
    'Seuls les premiers résultats sont affichés — affinez votre recherche pour en réduire le nombre.',
  'search.help.filter.intro':
    'Tapez des filtres dans le champ de recherche ou ajoutez-les avec le bouton <mono>Ajouter un filtre</mono>. Les résultats correspondent à vos mots et à tous les filtres.',
  'search.help.filter.col.token': 'Vous tapez',
  'search.help.filter.col.meaning': 'Trouve',
  'search.help.filter.cell.tagName':
    'Les blocs avec l’étiquette `name` ou une étiquette imbriquée (`name/sub`). Écrit deux fois, les deux étiquettes.',
  'search.help.filter.cell.bareTag': 'La même chose que tag:#name.',
  'search.help.filter.cell.underTag':
    'La même chose, plus les blocs qui reçoivent l’étiquette de leur page ou d’un bloc parent.',
  'search.help.filter.cell.notTag':
    'Les blocs que tag:#name ne trouve pas. Écrit deux fois, ceux qui n’ont aucune des deux.',
  'search.help.filter.cell.path':
    'Sur les pages dont le nom correspond, comme Work/*. Avec des virgules entre les noms, l’un d’eux.',
  'search.help.filter.cell.notPath': 'Pas sur ces pages.',
  'search.help.filter.cell.state':
    'Les tâches dans un état\u00A0: TODO, DOING, DONE, CANCELLED. none trouve les lignes qui ne sont pas des tâches. Écrit deux fois, l’un ou l’autre.',
  'search.help.filter.cell.priority':
    'Une priorité\u00A0: 1, 2 ou 3. none trouve ce qui n’a pas de priorité. Écrit deux fois, l’une ou l’autre.',
  'search.help.filter.cell.due':
    'À échéance à ce moment\u00A0: today, this-week, overdue, …, un jour (2026-01-01), à partir d’un jour (>=2026-01-01) ou entre deux jours (2026-01-01..2026-01-31).',
  'search.help.filter.cell.scheduled': 'La même chose, pour le jour où la tâche est planifiée.',
  'search.help.filter.cell.edited':
    'Les blocs modifiés pour la dernière fois à ce moment\u00A0: today, this-week, this-month (les dernières 24 heures, 7 et 30 jours), older (avant cela), 7d, un jour (2026-01-01) ou à partir d’un jour (>=2026-01-01).',
  'search.help.filter.cell.created':
    'Les blocs créés à ce moment\u00A0: un jour (2026-01-01), à partir d’un jour (>=2026-01-01) ou entre deux jours (2026-01-01..2026-01-31).',
  'search.help.filter.cell.prop':
    'Les blocs dont la propriété KEY vaut VALUE. Sans rien après le =, n’importe quelle valeur.',
  'search.help.filter.cell.propCompare':
    'La valeur comparée\u00A0: <, <=, >, >=, ~= (contient) ou ^= (commence par). prop:KEY=1..5 va de 1 à 5, prop:KEY=[[NAME]] est une page et prop:KEY=true une case cochée.',
  'search.help.filter.cell.notProp': 'Les blocs que prop: ne trouve pas.',
  'search.help.filter.cell.blockType': 'page, tag (étiquette) ou content (tout autre bloc).',
  'search.help.filter.cell.linksTo': 'Les blocs avec un lien vers la page NAME.',
  'search.help.filter.cell.linkedFrom': 'Les blocs vers lesquels un lien de la page NAME mène.',
  'search.help.filter.cell.phrase': 'Ces mots exacts, dans cet ordre.',
  'search.help.filter.cell.boolean': 'chats OR chiens, réunion NOT annulée.',
  'search.help.filter.cell.booleanFilters':
    'Aussi entre filtres\u00A0: tag:#a OR tag:#b, NOT due:overdue, NOT (state:DONE OR tag:#b).',
  'search.help.filter.datePredicates':
    '<strong>Dates</strong>\u00A0: <mono>today</mono>, <mono>yesterday</mono>, <mono>overdue</mono>, <mono>this-week</mono>, <mono>this-month</mono>, <mono>next-week</mono>, <mono>older</mono>, <mono>none</mono>. Les semaines commencent le jour défini dans Réglages › Premier jour de la semaine.',
  'search.help.filter.propertyFilters':
    '<strong>Propriétés</strong>\u00A0: <mono>prop:KEY=</mono> trouve tous les blocs qui ont la propriété. Dans le nom d’une propriété, <strong>les majuscules comptent</strong>.',
  'search.help.filter.globs':
    '<strong>Noms de page</strong>\u00A0: les majuscules ne comptent pas. <mono>path:Journal</mono> trouve Journal n’importe où dans le nom. Avec <mono>*</mono> (n’importe quel texte), <mono>?</mono> (un caractère) ou <mono>[...]</mono> (l’un de ces caractères), le nom entier doit correspondre. <mono>{{brace}}</mono> signifie l’un ou l’autre.',
  'search.help.filter.examplesIntro': 'D’autres exemples\u00A0:',
  'search.help.filter.example.todo':
    '<mono>TODO path:2026-01-* tag:#urgent</mono> — les TODO étiquetés urgent dans les pages du journal de janvier 2026.',
  'search.help.filter.example.meeting':
    '<mono>tag:#meeting not-path:Archive/**</mono> — les réunions en dehors de l’archive.',
  'search.help.filter.example.brace':
    '<mono>path:{{brace}}/*</mono> — les pages situées dans Journal ou dans Notes.',
  'search.help.toggles.intro':
    'Trois boutons à côté du champ de recherche changent la façon de chercher. Votre choix est mémorisé sur cet appareil.',
  'search.help.toggles.col.icon': 'Icône',
  'search.help.toggles.col.mode': 'Mode',
  'search.help.toggles.col.notes': 'Remarques',
  'search.help.toggles.mode.caseSensitive': 'Respecter la casse',
  'search.help.toggles.mode.wholeWord': 'Mot entier',
  'search.help.toggles.mode.regex': 'Expression régulière',
  'search.help.toggles.notes.caseSensitive': 'A et a comptent comme différents.',
  'search.help.toggles.notes.wholeWord': 'Seulement le mot seul\u00A0: caf ne trouve pas café.',
  'search.help.toggles.notes.regex':
    'Recherche par motif\u00A0: plus lent. Les filtres comme tag: et path: s’appliquent toujours.',
  'search.help.regex.intro': 'Les motifs s’écrivent comme dans le langage de programmation Rust.',
  'search.help.regex.noLookaround':
    '<strong>Pas d’assertions avant ou arrière</strong>\u00A0: <m0/>, <m1/>, <m2/>, <m3/> ne sont pas pris en charge.',
  'search.help.regex.noBackrefs':
    '<strong>Pas de références arrière</strong>\u00A0: <m0/>, <m1/> ne sont pas pris en charge.',
  'search.help.regex.asciiBoundaries':
    '<strong>Limites ASCII par défaut</strong>\u00A0: <m0/> ne s’applique qu’entre caractères de mot ASCII. Utilisez <m1/> pour les limites de mot Unicode.',
  'search.help.regex.inlineFlags':
    'Les indicateurs en ligne <mono>(?i)</mono> / <mono>(?m)</mono> / <mono>(?s)</mono> / <mono>(?x)</mono> sont pris en charge.',
  'search.help.regex.bypassesFts':
    'Un motif est <strong>plus lent</strong> et ne parcourt que les blocs les plus récents qui passent les filtres\u00A0; ajouter un filtre aide donc, tout comme dire où se trouve la correspondance\u00A0: <mono>^foo</mono> (au début), <mono>bar$</mono> (à la fin), <mono>\\bword\\b</mono> (un mot seul).',
  'search.help.regex.seeAlso':
    'Tout le reste\u00A0: <lnk>syntaxe regex de Rust</lnk>. La recherche dans la page (<mono>Ctrl+F</mono>) lit les motifs comme JavaScript, donc certains ne fonctionnent qu’à l’un des deux endroits.',
  'search.help.regex.seeAlsoLinkLabel': 'Documentation de la syntaxe regex de Rust',
  'search.help.boolean.intro': 'Placez-les entre des mots, en majuscules ou non\u00A0:',
  'search.help.boolean.and':
    '<mono>AND</mono> trouve les deux mots. C’est la même chose que de ne rien écrire entre eux.',
  'search.help.boolean.or':
    '<mono>OR</mono> trouve l’un des mots\u00A0: <mono>chats OR chiens</mono>.',
  'search.help.boolean.not':
    '<mono>NOT</mono> exclut le second mot\u00A0: <mono>réunion NOT annulée</mono>.',
  'search.help.boolean.phrases':
    'Entre guillemets, les mots d’une ou deux lettres sont aussi trouvés\u00A0: <mono>"plan B"</mono>.',
  'search.help.boolean.regexNote':
    'Ils ne fonctionnent pas quand Regex est activé\u00A0: tout fait alors partie du motif.',
  'search.help.tips.recall':
    '<strong>Rappelez les requêtes récentes avec</strong> <kbd>↑</kbd> / <kbd>↓</kbd> lorsque le champ est vide\u00A0; <kbd>Delete</kbd> retire de l’historique la requête rappelée.',
  'search.help.tips.dedupe': 'Refaire la même recherche la place en tête.',
  'search.help.tips.perSpace': 'Chaque espace garde ses propres recherches.',
  'search.help.tips.dropdown':
    'La liste montre vos 20 dernières recherches. Aller au-delà de la plus récente vide le champ.',
  'search.help.tips.clear':
    'Le bouton sous la liste efface seulement les recherches de cet espace.',
}
