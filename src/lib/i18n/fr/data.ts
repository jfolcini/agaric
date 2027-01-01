/**
 * i18n namespace: data — French (`fr`).
 *
 * Mirrors `src/lib/i18n/data.ts` key for key, in the same order.
 */

export const data: Record<string, string> = {
  'data.importTitle': 'Importer',
  'data.importDesc':
    'Importez des fichiers Markdown, texte et Org, des graphes Logseq, des coffres Obsidian, des exports Notion, ainsi que des notes Evernote et Joplin, sous forme de pages.',
  'data.importButton': 'Choisir des fichiers',
  'data.importFolderButton': 'Importer un dossier',
  'data.importObsidianButton': 'Importer un coffre Obsidian',
  'data.importEnexButton': 'Importer depuis Evernote (.enex)',
  'data.importEnexParseFailed':
    'Impossible de lire {{name}}\u00A0: ce n’est pas un export Evernote valide.',
  'data.importJexButton': 'Importer depuis Joplin (.jex)',
  'data.importJexParseFailed':
    'Impossible de lire {{name}}\u00A0: ce n’est pas un export Joplin valide.',
  'data.importEnexNoteLinks_one':
    '{{count}} lien de note Evernote reste un lien Evernote\u00A0: son texte ne nomme aucune note de son fichier.',
  'data.importEnexNoteLinks_other':
    '{{count}} liens de note Evernote restent des liens Evernote\u00A0: leur texte ne nomme aucune note de leur fichier.',
  'data.importJexSkipped_one': '{{count}} élément illisible ou chiffré ignoré.',
  'data.importJexSkipped_other': '{{count}} éléments illisibles ou chiffrés ignorés.',
  'data.importFolderSkipped_one':
    '{{count}} fichier ignoré, car ce n’est ni une note, ni une image, ni un PDF.',
  'data.importFolderSkipped_other':
    '{{count}} fichiers ignorés, car ce ne sont ni des notes, ni des images, ni des PDF.',
  'data.importZipSkipped_one':
    'Ce dossier contient un fichier .zip qui n’a pas été lu. Décompressez-le, puis choisissez le dossier qu’il contient.',
  'data.importZipSkipped_other':
    'Ce dossier contient {{count}} fichiers .zip qui n’ont pas été lus. Décompressez-les, puis choisissez le dossier qu’ils contiennent.',
  'data.importLogseqQueriesKept_one':
    '{{count}} requête Logseq n’a pas d’équivalent ici et a été conservée sous forme de bloc de code à reconstruire.',
  'data.importLogseqQueriesKept_other':
    '{{count}} requêtes Logseq n’ont pas d’équivalent ici et ont été conservées sous forme de blocs de code à reconstruire.',
  'data.importNotionDatabases_one':
    '{{count}} table de base de données Notion (.csv) ignorée\u00A0; ses lignes sont importées comme pages.',
  'data.importNotionDatabases_other':
    '{{count}} tables de base de données Notion (.csv) ignorées\u00A0; leurs lignes sont importées comme pages.',
  'data.importBibliographyButton': 'Importer une bibliographie (.bib/.json)',
  'data.importFilesLabel': 'Fichiers Markdown, texte ou Org',
  'data.importFolderLabel': 'Dossier (graphe Logseq, export Notion ou tout dossier Markdown)',
  'data.importObsidianLabel': 'Coffre Obsidian',
  'data.importEnexLabel': 'Evernote',
  'data.importJexLabel': 'Joplin',
  'data.importBibliographyLabel': 'Bibliographie',
  'data.importBibliographyResult_one':
    '{{count}} page de référence importée (ignorées\u00A0: {{skipped}})',
  'data.importBibliographyResult_other':
    '{{count}} pages de référence importées (ignorées\u00A0: {{skipped}})',
  'data.importBibliographyUnsupported':
    'Impossible d’importer {{name}}\u00A0: seuls les fichiers de bibliographie .bib et .json sont pris en charge.',
  'data.importBibliographyEmpty': 'Impossible d’importer {{name}}\u00A0: le fichier est vide.',
  'data.importCancelButton': 'Annuler',
  'data.importStopping': 'Arrêt en cours...',
  'data.importCancelled_one': 'Import annulé — {{count}} fichier importé.',
  'data.importCancelled_other': 'Import annulé — {{count}} fichiers importés.',
  'data.importTargetSpace': 'Import dans\u00A0: {{name}}',
  'data.importViewAction': 'Afficher',
  'data.importingMessage': 'Import en cours...',
  'data.importSpaceNotReady': 'Sélectionnez un espace avant d’importer.',
  'data.importAlreadyRunning':
    'Un autre import est encore en cours. Attendez qu’il se termine ou annulez-le d’abord.',
  'data.importingProgress': 'Import du fichier {{index}} sur {{total}}\u00A0: {{name}}',
  'data.importingProgressDetail': '{{blocks}} blocs · {{bytes}} traités',
  'data.importingBlocks': 'Bloc {{done}} sur {{total}}',
  'data.importedBlocks_one': '{{count}} bloc',
  'data.importedBlocks_other': '{{count}} blocs',
  'data.importedMessage_one': 'Importé\u00A0: {{blocks}} depuis {{count}} fichier',
  'data.importedMessage_other': 'Importé\u00A0: {{blocks}} depuis {{count}} fichiers',
  'data.importedNotesMessage_one': 'Importé\u00A0: {{blocks}} depuis {{count}} note',
  'data.importedNotesMessage_other': 'Importé\u00A0: {{blocks}} depuis {{count}} notes',
  'data.importResultSummary_one': 'Import de “{{title}}”\u00A0: {{count}} bloc',
  'data.importResultSummary_other': 'Import de “{{title}}”\u00A0: {{count}} blocs',
  'data.importResultProperties_one': '{{count}} propriété',
  'data.importResultProperties_other': '{{count}} propriétés',
  'data.importResultPages_one': 'Import de {{count}} page',
  'data.importResultPages_other': 'Import de {{count}} pages',
  'data.importResultBlocks_one': '{{count}} bloc',
  'data.importResultBlocks_other': '{{count}} blocs',
  'data.importNoContent': 'Aucun contenu n’a été importé.',
  'data.importUpToDate': 'Déjà à jour',
  'data.importAllFailed_one': 'Échec de l’import de {{count}} fichier.',
  'data.importAllFailed_other': 'Échec de l’import des {{count}} fichiers.',
  'data.importFailuresHeading_one': 'Échec de l’import de {{count}} fichier',
  'data.importFailuresHeading_other': 'Échec de l’import de {{count}} fichiers',
  'data.importWarningsHeading_one': '{{count}} avertissement',
  'data.importWarningsHeading_other': '{{count}} avertissements',
  'data.importFailedFile': 'Échec de l’import de {{name}}',
  'data.importFailedFileDetail': 'Échec de l’import de {{name}}\u00A0: {{reason}}',
  'data.importLinkingFailed':
    'Les liens entre les notes importées n’ont pas pu être finalisés\u00A0: {{reason}}',
  'data.importSpaceFileFailed':
    'Le fichier .agaric/space.json de l’export n’a pas pu être restauré\u00A0: {{reason}}',
  'data.importTimeDropped':
    '{{name}}\u00A0: «\u00A0{{line}}\u00A0» a été lu comme un jour, sans l’heure.',
  'data.importNameKeptAsText':
    '{{name}}\u00A0: «\u00A0{{line}}\u00A0» est resté en texte\u00A0: aucune propriété ne peut porter ce nom.',
  'data.importOldEncoding':
    '{{name}} n’est pas en UTF-8. Le fichier a été lu comme un ancien fichier texte Windows\u00A0: vérifiez ses accents.',
  'data.importBrokenLetters':
    'Certaines lettres de {{name}} n’ont pas pu être lues et s’affichent comme \uFFFD.',
  'data.importNoteFilesTooLarge':
    'Les fichiers d’une note ne peuvent pas dépasser {{limit}} au total.',
  'data.importPropertyDefFailed':
    'La propriété “{{key}}” n’a pas pu être restaurée\u00A0: {{reason}}',
  'data.importTagFailed': 'L’étiquette “{{name}}” n’a pas pu être restaurée\u00A0: {{reason}}',
  'data.importResultUpdated_one': '{{count}} page existante mise à jour',
  'data.importResultUpdated_other': '{{count}} pages existantes mises à jour',
  'data.importResultUpToDate_one': '{{count}} page existante déjà à jour',
  'data.importResultUpToDate_other': '{{count}} pages existantes déjà à jour',
  'data.importMergeTitle_one': 'Mettre à jour une page existante\u00A0?',
  'data.importMergeTitle_other': 'Mettre à jour {{count}} pages existantes\u00A0?',
  'data.importMergeDescription_one':
    'Un fichier porte le titre de cette page, l’import la met donc à jour sur place\u00A0: les lignes modifiées mettent à jour leurs blocs, les nouvelles lignes ajoutent des blocs et les lignes absentes du fichier vont dans la corbeille. L’historique de la page permet d’annuler la mise à jour.',
  'data.importMergeDescription_other':
    'Ces fichiers portent les titres de pages existantes, l’import met donc chacune à jour sur place\u00A0: les lignes modifiées mettent à jour leurs blocs, les nouvelles lignes ajoutent des blocs et les lignes absentes d’un fichier vont dans la corbeille. L’historique d’une page permet d’annuler sa mise à jour.',
  'data.importMergeConfirm': 'Mettre à jour et importer',
  'data.importMergeSpace': 'Dans l’espace {{name}}\u00A0:',
  'data.importVaultTitle_one': 'Restaurer {{count}} espace\u00A0?',
  'data.importVaultTitle_other': 'Restaurer {{count}} espaces\u00A0?',
  'data.importVaultDescription':
    'Ce dossier est un export de tous les espaces. Les notes et les définitions de propriétés de chaque espace sont importées dans l’espace du même nom, qui est créé s’il n’existe pas\u00A0; l’espace actif reste inchangé. L’historique, les identifiants de blocs et la corbeille ne sont pas restaurés.',
  'data.importVaultConfirm': 'Restaurer les espaces',
  'data.importVaultExisting': '{{name}}\u00A0: importé dans l’espace existant',
  'data.importVaultNew': '{{name}}\u00A0: créé',
  'data.importSpaceCreateFailed': 'l’espace n’a pas pu être créé\u00A0: {{reason}}',
  'data.importMergeCheckFailed':
    'L’import n’a pas été lancé\u00A0: les pages qu’il mettrait à jour n’ont pas pu être lues\u00A0: {{reason}}',
  'data.importShowAll': 'Tout afficher',
  'data.importShowLess': 'Afficher moins',
  'data.importFileProgressLabel': 'Progression de l’import des fichiers',
  'data.importBlockProgressLabel': 'Progression de l’import des blocs',
  'data.exportTitle': 'Exporter toutes les pages',
  'data.exportDesc': 'Téléchargez toutes les pages dans une archive ZIP de fichiers Markdown.',
  'data.exportButton': 'Exporter cet espace',
  'data.exportCurrentSpaceLabel': 'Espace actuel',
  'data.exportAllSpacesLabel': 'Tous les espaces',
  'data.exportSuccess': 'Exporté sous le nom {{fileName}}',
  'data.exportFailed': 'Échec de l’export',
  'data.exportNoSpace': 'Export impossible\u00A0: il n’y a plus d’espace sur cet appareil.',
  'data.exportPartial': 'Export terminé, mais certains éléments ont été ignorés\u00A0: {{detail}}',
  'data.exportSkippedPages_one': '{{count}} page ignorée',
  'data.exportSkippedPages_other': '{{count}} pages ignorées',
  'data.exportSkippedAttachments_one': '{{count}} pièce jointe ignorée',
  'data.exportSkippedAttachments_other': '{{count}} pièces jointes ignorées',
  'data.exportAllSpacesDesc':
    'Téléchargez tous les espaces dans une seule archive ZIP, avec un dossier par espace.',
  'data.exportAllSpacesButton': 'Exporter tous les espaces',
  'data.savedToDownloads': '{{fileName}} enregistré dans Téléchargements',
  'data.snapshotTitle': 'Sauvegarde',
  'data.snapshotLabel': 'Instantané quotidien',
  'data.snapshotDesc':
    'Agaric enregistre chaque jour une copie de vos notes\u00A0; en restaurer une la met à leur place.',
  'data.snapshotLast': 'Dernier instantané\u00A0: {{time}}',
  'data.snapshotNone':
    'Aucun instantané pour l’instant. Le premier est pris peu après le démarrage d’Agaric.',
  'data.snapshotUnreadable': 'L’heure du dernier instantané n’a pas pu être lue.',
  'data.snapshotOpenFolder': 'Ouvrir le dossier',
  'data.snapshotOpenFolderFailed': 'Impossible d’ouvrir le dossier des données',
  'data.snapshotRestoreButton': 'Restaurer…',
  'data.snapshotRestoreTitle': 'Restaurer un instantané quotidien\u00A0?',
  'data.snapshotRestoreDesc':
    'Agaric redémarre avec vos notes telles qu’elles étaient lors de l’instantané. Les modifications et pièces jointes faites depuis ne reviennent que d’un appareil associé qui les a, à sa prochaine synchronisation. Vos notes actuelles et les fichiers joints depuis l’instantané sont conservés à côté de la base de données pendant 30\u00A0jours, puis supprimés.',
  'data.snapshotRestoreSelectLabel': 'Instantané',
  'data.snapshotRestoreConfirm': 'Restaurer et redémarrer',
  'data.snapshotRestoreListFailed': 'Impossible de lister les instantanés',
  'data.snapshotRestoreFailed': 'L’instantané n’a pas été restauré\u00A0: {{reason}}',
  'data.mirrorTitle': 'Miroir Markdown',
  'data.mirrorDesc':
    'Garde chaque page dans un fichier .md, dans le dossier de votre choix, et peut relire vos modifications.',
  'data.mirrorFolderLabel': 'Dossier miroir',
  'data.mirrorUnsupported':
    'Seule l’application de bureau tient ce dossier\u00A0; les notes écrites ici le rejoignent par synchronisation.',
  'data.mirrorOff': 'Désactivé. Aucun dossier choisi.',
  'data.mirrorChooseButton': 'Choisir un dossier…',
  'data.mirrorTurnOffButton': 'Désactiver',
  'data.mirrorAdoptLabel': 'Ouvrir un dossier de notes',
  'data.mirrorAdoptDesc':
    'Importe un coffre Obsidian ou un dossier de fichiers Markdown dans un nouvel espace et laisse le dossier à sa place.',
  'data.mirrorAdoptInfo':
    'Le dossier devient le dossier miroir du nouvel espace, et aucun fichier n’est réécrit ni déplacé. Un graphe Logseq est importé à la place, comme les fichiers Evernote et Org.',
  'data.mirrorAdoptButton': 'Ouvrir un dossier de notes…',
  'data.mirrorAdoptImporting': 'Importation de {{current}} sur {{total}}…',
  'data.mirrorAdoptCancel': 'Annuler',
  'data.mirrorAdoptLogseq':
    'Ce dossier est un graphe Logseq. Les graphes Logseq sont importés, pas ouverts sur place : utilisez Importer, plus haut.',
  'data.mirrorAdoptFailed': "Le dossier n'a pas été ouvert : {{reason}}",
  'data.mirrorAdoptTitle': 'Garder « {{name}} » tel quel ?',
  'data.mirrorAdoptDescription':
    'Ses notes sont dans le nouvel espace « {{name}} ». Agaric laisse vos fichiers tels quels jusqu’à ce que vous modifiiez une note ici. Il réécrit alors les lignes modifiées de cette note.',
  'data.mirrorAdoptPages':
    'Si vous renommez ou supprimez une page ici, il en va de même pour son fichier.',
  'data.mirrorAdoptPagesInfoLabel': 'En savoir plus sur les pages renommées et supprimées',
  'data.mirrorAdoptPagesInfo':
    'Le fichier d’une page renommée change de nom dans son dossier, et n’est déplacé que si la partie avant le dernier / du titre change. Les liens vers elle dans vos autres notes changent aussi. Le fichier d’une page supprimée va à la corbeille du système.',
  'data.mirrorAdoptConfirm': 'Le garder sur place',
  'data.mirrorAdoptDecline': 'Pas maintenant',
  'data.mirrorAdoptChangesHeading_one':
    '{{count}} fichier a des lignes qu’Agaric écrirait autrement',
  'data.mirrorAdoptChangesHeading_other':
    '{{count}} fichiers ont des lignes qu’Agaric écrirait autrement',
  'data.mirrorAdoptNoChanges': "Agaric lit chaque note telle qu'elle est écrite.",
  'data.mirrorAdoptLeftAloneHeading_one':
    '{{count}} fichier laissé tel quel\u00A0: pas une note qu’Agaric a importée, ou pas en UTF-8',
  'data.mirrorAdoptLeftAloneHeading_other':
    '{{count}} fichiers laissés tels quels\u00A0: pas des notes qu’Agaric a importées, ou pas en UTF-8',
  'data.mirrorAdopted': 'Agaric tient « {{name}} » à jour avec son espace.',
  'data.mirrorFailed': 'Le dossier miroir n’a pas été modifié\u00A0: {{reason}}',
  'data.mirrorPaused': 'En pause\u00A0: {{reason}}',
  'data.mirrorPausedByFolderMissing': 'le dossier {{folder}} est introuvable',
  'data.mirrorPausedByOtherDevice':
    'le fichier .agaric-mirror du dossier désigne un autre appareil\u00A0: deux appareils ne peuvent pas partager un dossier miroir, choisissez donc un dossier vide pour celui-ci',
  'data.mirrorPausedByMarkerMissing':
    'le dossier n’a pas de fichier .agaric-mirror, il n’est donc peut-être plus le miroir de cet appareil\u00A0: remettez ce fichier s’il a été supprimé par erreur, ou choisissez un dossier vide',
  'data.mirrorPausedByMarkerUnreadable':
    'le fichier .agaric-mirror du dossier est illisible\u00A0: {{error}}',
  'data.mirrorPausedByEmptied':
    'le dossier {{folder}} est vide\u00A0; choisissez-le de nouveau pour y écrire toutes les pages',
  'data.mirrorPausedByEmptiedAdopted':
    'le dossier {{folder}} est vide\u00A0; remettez-y ses fichiers ou désactivez le miroir',
  'data.mirrorPausedByRestored':
    'un instantané quotidien a été restauré, et des fichiers du dossier peuvent être plus récents que les notes\u00A0; synchronisez avec vos appareils associés, puis choisissez de nouveau le dossier pour reprendre. La relecture des modifications a été désactivée',
  'data.mirrorPausedByRestoredAdopted':
    'un instantané quotidien a été restauré, et des fichiers du dossier peuvent être plus récents que les notes\u00A0; synchronisez avec vos appareils associés, puis désactivez le miroir, ce qui laisse chaque fichier tel quel, et ouvrez de nouveau le dossier de notes, ce qui l’importe dans un nouvel espace',
  'data.mirrorPausedByBehind':
    'les notes sont plus anciennes que le dossier, comme après la restauration d’une sauvegarde ou un nouveau départ\u00A0; choisissez de nouveau le dossier pour y écrire les pages, sans supprimer ni écraser de fichier, ou choisissez un autre dossier',
  'data.mirrorPausedByBehindAdopted':
    'les notes sont plus anciennes que le dossier, comme après la restauration d’une sauvegarde ou un nouveau départ\u00A0; désactivez le miroir, ce qui laisse chaque fichier tel quel, et ouvrez de nouveau le dossier de notes, ce qui l’importe dans un nouvel espace',
  'data.mirrorPausedByNotStarted': 'le miroir n’a pas pu démarrer\u00A0: {{error}}',
  'data.mirrorPausedFolderMissing':
    'Le miroir Markdown est en pause\u00A0: son dossier est introuvable',
  'data.mirrorPausedNotice': 'Le miroir Markdown est en pause',
  'data.mirrorDivergedHeading': 'Modifiés hors d’Agaric\u00A0; pas encore réintégrés',
  'data.mirrorDivergedNone': 'Aucun fichier n’a été modifié hors d’Agaric.',
  'data.mirrorFailedHeading': 'Écriture ou lecture impossible',
  'data.mirrorIngestedWarnings_one':
    '{{path}} a été réintégré avec un avertissement\u00A0: {{first}}',
  'data.mirrorIngestedWarnings_other':
    '{{path}} a été réintégré avec {{count}} avertissements\u00A0: {{first}}',
  'data.mirrorIngestedWarningsFiles_one':
    '{{count}} fichier a été réintégré avec des avertissements',
  'data.mirrorIngestedWarningsFiles_other':
    '{{count}} fichiers ont été réintégrés avec des avertissements',
  'data.mirrorFailedItem': '{{path}}\u00A0: {{message}}',
  'data.mirrorFailedByNoAccess': 'Agaric n’a pas le droit de le lire ou de l’écrire',
  'data.mirrorFailedByDiskFull': 'le disque est plein',
  'data.mirrorFailedByDisk': 'il n’a pas pu être lu ou écrit\u00A0: {{error}}',
  'data.mirrorFailedByNotUtf8': 'ce n’est pas du texte UTF-8\u00A0; enregistrez-le en UTF-8',
  'data.mirrorFailedByEmpty': 'il est vide, sa page garde donc ses blocs',
  'data.mirrorFailedByTitleTaken': 'l’espace a déjà une page intitulée «\u00A0{{title}}\u00A0»',
  'data.mirrorFailedByOutsideSpaces':
    'seuls les fichiers placés dans le dossier d’un espace sont lus',
  'data.mirrorFailedByMovedOutsideSpaces':
    'il a été déplacé hors des dossiers des espaces\u00A0; remettez-le dans l’un d’eux',
  'data.mirrorFailedBySpaceNotMirrored': 'il a été déplacé dans un espace qui n’est pas en miroir',
  'data.mirrorFailedByLosesProperties':
    'cet espace définit ses propriétés autrement, l’y déplacer supprimerait donc des valeurs\u00A0; déplacez la page dans Agaric',
  'data.mirrorReadBackTrashed':
    '{{path}} a été supprimé du dossier miroir, sa page est donc partie à la Corbeille',
  'data.mirrorReadBackRenamed':
    '{{path}} a été renommé ou déplacé dans le dossier miroir, et sa page avec lui',
  'data.mirrorReadBackCreated': '{{path}} a été ajouté au dossier miroir et est désormais une page',
  'data.mirrorReadBackSeveral': 'Suite à des changements dans le dossier miroir\u00A0: {{changes}}',
  'data.mirrorReadBackTrashedCount_one': '{{count}}\u00A0page partie à la Corbeille',
  'data.mirrorReadBackTrashedCount_other': '{{count}}\u00A0pages parties à la Corbeille',
  'data.mirrorReadBackRenamedCount_one': '{{count}}\u00A0page renommée ou déplacée',
  'data.mirrorReadBackRenamedCount_other': '{{count}}\u00A0pages renommées ou déplacées',
  'data.mirrorReadBackCreatedCount_one': '{{count}}\u00A0nouvelle page',
  'data.mirrorReadBackCreatedCount_other': '{{count}}\u00A0nouvelles pages',
  'data.mirrorReadBackLabel': 'Réintégrer les modifications',
  'data.mirrorReadBackDesc':
    'Ce que vous modifiez, ajoutez, renommez ou supprimez dans le dossier change aussi dans Agaric.',
  'data.mirrorReadBackInfo':
    'L’historique d’une page permet de revenir sur une modification relue. Un fichier supprimé envoie sa page à la Corbeille, qui la supprime définitivement au bout de 90\u00A0jours. Si l’option est désactivée, Agaric écrit toujours les fichiers et n’écrase jamais un fichier modifié ailleurs.',
  'data.mirrorReadBackFailed':
    'Le réglage de réintégration des modifications n’a pas été changé\u00A0: {{reason}}',
  'data.mirrorSpacesHeading': 'Espaces mis en miroir',
  'data.mirrorSpaceFailed': 'Les espaces mis en miroir n’ont pas été modifiés\u00A0: {{reason}}',
  'data.mirrorCopyFilesLabel': 'Copier les pièces jointes dans le dossier',
  'data.mirrorCopyFilesDesc':
    'Copie les images et les fichiers liés par vos pages dans un dossier assets à côté d’elles.',
  'data.mirrorCopyFilesFailed':
    'Le réglage de copie des pièces jointes n’a pas été changé\u00A0: {{reason}}',
  'data.mirrorAskMassChangeLabel': 'Demander avant de réintégrer de nombreuses modifications',
  'data.mirrorAskMassChangeDesc':
    'Quand de nombreux fichiers changent ou disparaissent d’un coup, Agaric demande avant de les relire.',
  'data.mirrorAskMassChangeInfo':
    'Vos notes sont ainsi protégées si un dossier est supprimé par erreur. Désactivez cette option si vous modifiez souvent de nombreux fichiers volontairement, par exemple en renommant une note vers laquelle beaucoup d’autres pointent.',
  'data.mirrorAskMassChangeFailed':
    'Le réglage de demande avant de réintégrer de nombreuses modifications n’a pas été changé\u00A0: {{reason}}',
  'data.mirrorReadMassChangeDesc':
    'De nombreux fichiers d’un espace ont changé ou disparu d’un coup hors d’Agaric\u00A0: Agaric demande donc avant de les réintégrer. Les réintégrer applique chaque modification listée, et une page dont le fichier a été supprimé part à la Corbeille.',
  'data.mirrorMassChangeTurnOff':
    'Si vous modifiez volontairement de nombreux fichiers d’un coup, par exemple en renommant une note vers laquelle beaucoup d’autres pointent, vous pouvez empêcher Agaric de demander.',
  'data.mirrorMassChangeShowSetting': 'Afficher le réglage',
  'data.mirrorMassChangeReview': 'Examiner…',
  'data.mirrorHeld':
    'De nombreux fichiers de {{spaces}} ont changé ou disparu d’un coup hors d’Agaric\u00A0: rien n’est réintégré tant que vous ne les avez pas examinés',
  'data.mirrorReadPendingTitle': 'Réintégrer ce qui a changé\u00A0?',
  'data.mirrorReadPendingDesc_one':
    'Ce fichier a été modifié hors d’Agaric et n’a pas encore été réintégré. Activer la réintégration le réintègre.',
  'data.mirrorReadPendingDesc_other':
    'Ces {{count}} fichiers ont été modifiés hors d’Agaric et n’ont pas encore été réintégrés. Activer la réintégration les réintègre.',
  'data.mirrorPendingEdited': 'Modifiés\u00A0: réintégrés dans leurs pages',
  'data.mirrorPendingNew':
    'Nouveaux\u00A0: chacun devient une page, ou est le nouvel emplacement d’un fichier déplacé',
  'data.mirrorPendingGone':
    'Disparus\u00A0: leurs pages partent à la Corbeille, sauf si le fichier a été déplacé',
  'data.mirrorReadPendingConfirm': 'Les réintégrer',
  'data.mirrorReadPendingCancel': 'Laisser désactivé',
  'data.exportAllSpacesNoSpaces': 'Aucun espace à exporter',
}
