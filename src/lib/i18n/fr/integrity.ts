/**
 * i18n namespace: integrity — French (`fr`).
 *
 * Mirrors `src/lib/i18n/integrity.ts` key for key, in the same order.
 */

export const integrity: Record<string, string> = {
  'integrity.title': 'Vérification de l’intégrité',
  'integrity.description':
    'Vérifie que les compteurs, les liens, les étiquettes et l’agenda correspondent à vos notes, sans les modifier.',
  'integrity.runButton': 'Lancer la vérification',
  'integrity.resultLabel': 'Résultat de la vérification de l’intégrité',
  'integrity.runFailed': 'Échec de la vérification de l’intégrité',
  'integrity.cleanTitle': 'Tout est en ordre',
  'integrity.cleanDetail_one': '{{count}} bloc vérifié.',
  'integrity.cleanDetail_other': '{{count}} blocs vérifiés.',
  'integrity.divergedSummary_one':
    '{{count}} ligne ne correspond pas à une reconstruction à neuf ({{blocks}} blocs vérifiés, {{date}}).',
  'integrity.divergedSummary_other':
    '{{count}} lignes ne correspondent pas à une reconstruction à neuf ({{blocks}} blocs vérifiés, {{date}}).',
  'integrity.artefactLine_one': '{{count}} ligne divergente dans {{artefact}}',
  'integrity.artefactLine_other': '{{count}} lignes divergentes dans {{artefact}}',
  'integrity.sampleKeys': 'Exemples\u00A0: {{keys}}',
  'integrity.copyButton': 'Copier pour un rapport de bug',
  'integrity.copyGroupButton': 'Copier ces lignes',
  'integrity.copied': 'Rapport d’intégrité copié',
  'integrity.copyFailed': 'Impossible de copier le rapport d’intégrité',
  'integrity.reportTitle_one': 'Vérification de l’intégrité\u00A0: {{count}} divergence',
  'integrity.reportTitle_other': 'Vérification de l’intégrité\u00A0: {{count}} divergences',
  'integrity.summaryRebuildableOneTable_one':
    '{{count}} ligne dans {{table}} n’est plus à jour (reconstructible).',
  'integrity.summaryRebuildableOneTable_other':
    '{{count}} lignes dans {{table}} ne sont plus à jour (reconstructibles).',
  'integrity.summaryRebuildable_one':
    '{{count}} ligne dans {{tables}} caches n’est plus à jour (reconstructible).',
  'integrity.summaryRebuildable_other':
    '{{count}} lignes dans {{tables}} caches ne sont plus à jour (reconstructibles).',
  'integrity.summaryEngine_one': '{{count}} ligne diverge du moteur de synchronisation.',
  'integrity.summaryEngine_other': '{{count}} lignes divergent du moteur de synchronisation.',
  'integrity.summaryScanned_one': '{{count}} bloc vérifié le {{date}}.',
  'integrity.summaryScanned_other': '{{count}} blocs vérifiés le {{date}}.',
  'integrity.groupRebuildableTitle': 'Caches obsolètes (reconstructibles)',
  'integrity.groupRebuildableDetail':
    'Ces tables sont des copies que l’application construit à partir de vos notes, et elles ont pris du retard, généralement après une mise à jour qui a changé leur mode de construction. Les reconstruire à partir de vos notes est sans risque et ne fait rien perdre.',
  'integrity.groupRebuildableAction':
    'Copiez d’abord le rapport si vous souhaitez le signaler, puis lancez la reconstruction.',
  'integrity.groupEngineTitle': 'Divergences avec le moteur de synchronisation',
  'integrity.groupEngineDetail':
    'La base de données de vos notes et le moteur de synchronisation contiennent des versions différentes de ces lignes. Une reconstruction ne corrige pas ce problème, et la synchronisation peut propager l’une ou l’autre version.',
  'integrity.groupEngineAction':
    'Copiez le rapport et signalez un bug avant de synchroniser à nouveau.',
  'integrity.summaryRecords_one':
    '{{count}} enregistrement de vos fichiers joints ou de vos espaces ne correspond pas à vos notes (une reconstruction ne corrige pas ce problème).',
  'integrity.summaryRecords_other':
    '{{count}} enregistrements de vos fichiers joints ou de vos espaces ne correspondent pas à vos notes (une reconstruction ne corrige pas ce problème).',
  'integrity.groupRecordsTitle': 'Enregistrements qu’une reconstruction ne réécrit pas',
  'integrity.groupRecordsDetail':
    'L’application écrit son registre des fichiers joints et sa liste des espaces au fil de votre travail, au lieu de les construire à partir de vos notes, et ces lignes ne correspondent plus à vos notes. Reconstruire les caches ne les réécrit pas.',
  'integrity.groupRecordsAction': 'Copiez le rapport et signalez un bug.',
  'integrity.summaryIds_one':
    '{{count}} bloc a un identifiant dans un format non standard (les actions groupées de la corbeille l’ignorent).',
  'integrity.summaryIds_other':
    '{{count}} blocs ont des identifiants dans un format non standard (les actions groupées de la corbeille les ignorent).',
  'integrity.groupIdsTitle': 'Blocs avec des identifiants dans un format non standard',
  'integrity.groupIdsDetail':
    'Ces blocs ont été enregistrés sous un identifiant écrit différemment du format standard, probablement par une ancienne version. Les actions groupées de la corbeille, comme Vider la corbeille et Tout restaurer, les ignorent. Une reconstruction ne modifie pas les identifiants.',
  'integrity.groupIdsAction':
    'Copiez le rapport et signalez un bug pour que la réparation puisse être décidée.',
  'integrity.problem.idForm': 'identifiants dans un format non standard',
  'integrity.table.search': 'Index de recherche',
  'integrity.table.pages': 'Liste des pages',
  'integrity.table.pageLinks': 'Liens entre les pages',
  'integrity.table.blockLinks': 'Liens entre les blocs',
  'integrity.table.unresolvedLinks': 'Liens en attente de leur cible',
  'integrity.table.inlineTags': 'Étiquettes en ligne',
  'integrity.table.inheritedTags': 'Étiquettes héritées',
  'integrity.table.tags': 'Liste des étiquettes',
  'integrity.table.agenda': 'Agenda',
  'integrity.table.projectedAgenda': 'Tâches récurrentes dans l’agenda',
  'integrity.table.attachmentFiles': 'Fichiers des pièces jointes',
  'integrity.table.blockPlacement': 'Page et espace de chaque bloc',
  'integrity.table.spaces': 'Liste des espaces',
  'integrity.table.blocks': 'Blocs',
  'integrity.table.attachments': 'Pièces jointes',
  'integrity.table.blockTags': 'Étiquettes des blocs',
  'integrity.table.pageAliases': 'Alias des pages',
  'integrity.table.properties': 'Propriétés',
  'integrity.table.propertyDefinitions': 'Définitions des propriétés',
  'integrity.tableInline.search': 'l’index de recherche',
  'integrity.tableInline.pages': 'la liste des pages',
  'integrity.tableInline.pageLinks': 'les liens entre les pages',
  'integrity.tableInline.blockLinks': 'les liens entre les blocs',
  'integrity.tableInline.unresolvedLinks': 'les liens en attente de leur cible',
  'integrity.tableInline.inlineTags': 'les étiquettes en ligne',
  'integrity.tableInline.inheritedTags': 'les étiquettes héritées',
  'integrity.tableInline.tags': 'la liste des étiquettes',
  'integrity.tableInline.agenda': 'l’agenda',
  'integrity.tableInline.projectedAgenda': 'les tâches récurrentes de l’agenda',
  'integrity.tableInline.attachmentFiles': 'les fichiers des pièces jointes',
  'integrity.tableInline.blockPlacement': 'la page et l’espace de chaque bloc',
  'integrity.tableInline.spaces': 'la liste des espaces',
  'integrity.problem.olderStrip': 'texte indexé avec une ancienne règle',
  'integrity.problem.duplicate': 'blocs indexés plusieurs fois',
  'integrity.problem.rows': 'lignes manquantes ou restées en trop',
  'integrity.problem.counts': 'compteurs obsolètes',
  'integrity.problem.sortKey': 'ordre de tri obsolète',
  'integrity.problem.values': 'valeurs obsolètes',
  'integrity.problem.engineRows': 'lignes présentes d’un seul côté',
  'integrity.problem.engineValues': 'valeurs différentes de celles du moteur de synchronisation',
  'integrity.problem.engineCopies':
    'blocs que le moteur de synchronisation contient plusieurs fois',
  'integrity.sampleExpected': 'Attendu\u00A0: {{value}}',
  'integrity.sampleActual': 'Trouvé\u00A0: {{value}}',
  'integrity.sampleIdForm': 'Trouvé\u00A0: {{found}} (au lieu de {{expected}})',
  'integrity.sampleKeysMore_one': 'Exemples\u00A0: {{keys}} et {{count}} autre',
  'integrity.sampleKeysMore_other': 'Exemples\u00A0: {{keys}} et {{count}} autres',
  'integrity.rebuildButton': 'Reconstruire les caches',
  'integrity.rebuilt': 'Caches reconstruits',
  'integrity.rebuildFailed': 'Impossible de reconstruire les caches',
}
