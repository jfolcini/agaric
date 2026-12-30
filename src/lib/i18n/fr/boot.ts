/**
 * i18n namespace: boot — French (`fr`).
 *
 * Mirrors `src/lib/i18n/boot.ts` key for key, in the same order.
 */

export const boot: Record<string, string> = {
  'boot.starting': 'Démarrage d’Agaric…',
  'boot.failedToStart': 'Agaric n’a pas pu ouvrir vos notes',
  'boot.failedToStartHint':
    'Elles sont peut-être intactes. Réessayez, ou revenez à un instantané quotidien.',
  'boot.failedToStartHintPhone':
    'Elles sont peut-être intactes. Retirez Agaric des applications récentes, puis rouvrez-le.',
  'boot.preparingNotes':
    'Préparation de vos notes… Après une mise à jour, cela peut prendre quelques minutes. Gardez Agaric ouvert.',
  'boot.recoveredDrafts_one': '{{count}} brouillon non enregistré récupéré',
  'boot.recoveredDrafts_other': '{{count}} brouillons non enregistrés récupérés',
  'boot.showDetailsButton': 'Afficher les détails',
  'boot.hideDetailsButton': 'Masquer les détails',
  'boot.copyDiagnosticsLabel': 'Copier les diagnostics',
  'boot.copiedLabel': 'Copié\u00A0!',
  'boot.recoveryDegradedBody':
    'Vos notes sont en sécurité, mais des modifications récentes peuvent manquer jusqu’au redémarrage.',
  'boot.syncQuarantinedBody_one':
    '{{count}} modification provenant d’un autre appareil n’a pas pu être appliquée. Elle a été conservée, pas perdue.',
  'boot.syncQuarantinedBody_other':
    '{{count}} modifications provenant d’un autre appareil n’ont pas pu être appliquées. Elles ont été conservées, pas perdues.',
  'boot.restoreGivenUp':
    'L’instantané n’a pas été restauré, et vos notes sont telles qu’elles étaient. Ce qui l’a empêché\u00A0: {{reason}}. L’instantané\u00A0: {{snapshot}}',
  'boot.spacesLoadFailed': 'Agaric n’a pas pu lire vos espaces. Fermez-le et rouvrez-le.',
  'welcome.title': 'Bienvenue dans Agaric',
  'welcome.description':
    'Vos notes, un journal quotidien et vos tâches au même endroit. Tout reste sur vos appareils.',
  'welcome.getStarted': 'Commencer à écrire',
  'welcome.examplePage': 'Découvrir une page d’exemple',
  'welcome.examplePageDesc': 'Des liens, des étiquettes et des tâches à essayer.',
  'welcome.importNotes': 'Apporter mes notes',
  'welcome.importNotesDesc':
    'Depuis Obsidian, Logseq, Notion, Evernote, Joplin ou des fichiers Markdown.',
  'welcome.pairDevice': 'Connecter mon autre appareil',
  'welcome.pairComputer': 'Connecter mon ordinateur',
  'welcome.pairDesc': 'Gardez les deux à jour.',
  'welcome.examplePageFailed': 'Échec de la création de la page d’exemple',
  'welcome.examplePageTitle': 'Commencez ici',
  'welcome.exampleIdeasTitle': 'Idées',
  'welcome.exampleIdeasLine': 'Les lignes qui mènent ici sont listées plus bas.',
  'welcome.exampleTagName': 'exemple',
  'welcome.exampleBlock': 'Cette ligne est un bloc. Appuyez sur Entrée pour en créer un autre.',
  'welcome.exampleTask': 'Cochez cette case.',
  'welcome.exampleDue': 'Celle-ci est à faire aujourd’hui. Cliquez sur la date pour la changer.',
  'welcome.exampleDueTouch': 'Celle-ci est à faire aujourd’hui. Touchez la date pour la changer.',
  'welcome.exampleUnder': 'Des lignes peuvent se placer sous d’autres lignes.',
  'welcome.exampleIndent':
    'Maj+Tab décale cette ligne vers l’extérieur, Tab la ramène vers l’intérieur.',
  'welcome.exampleIndentTouch':
    'Balayez vers la gauche pour décaler cette ligne vers l’extérieur, vers la droite pour la ramener.',
  'welcome.exampleSlash':
    'Sur une nouvelle ligne, tapez / pour ajouter ce que vous voulez\u00A0: un titre, un tableau, une photo.',
  'welcome.exampleLink': 'Voici un lien\u00A0: {{ideas}}. Tapez [[ pour créer le vôtre.',
  'welcome.exampleTags': 'Les étiquettes rassemblent des lignes de partout\u00A0: {{tag}}.',
  'welcome.exampleUndo':
    'Vous avez supprimé quelque chose\u00A0? Annuler le ramène, et la corbeille le garde aussi.',
  'welcome.exampleUndoTouch':
    'Vous avez supprimé quelque chose\u00A0? Annuler se trouve dans le ⋯ de la barre d’outils, et la corbeille le garde aussi.',
  'welcome.exampleDone':
    'Terminé\u00A0? Mettez cette page et Idées à la corbeille, chacune depuis son menu ⋮.',

  'gestures.coachmark.title': 'Deux gestes à connaître',
  'gestures.coachmark.dismiss': 'Compris',
  'gestures.swipe.title': 'Balayer une ligne',
  'gestures.swipe.desc':
    'Balayez vers la droite pour décaler une ligne vers l’intérieur, vers la gauche pour la décaler vers l’extérieur. Continuez vers la gauche pour la supprimer.',
  'gestures.longPress.title': 'Maintenir une ligne',
  'gestures.longPress.desc':
    'Maintenez une ligne appuyée, puis faites-la glisser pour la déplacer, ou relâchez pour ouvrir son menu.',
  'help.referenceTitle': 'Raccourcis et syntaxe',
  'help.referenceDescription':
    'Tous les raccourcis clavier, et ce que vous pouvez taper dans une ligne.',
  'help.guideTitle': 'Guide d’écriture',
  'help.guideDescription': 'Ce que vous pouvez taper dans une ligne, et ce que cela devient.',
  'help.referenceButton': 'Ouvrir',
  'help.referenceButtonLabel': 'Ouvrir {{name}}',
  'help.howToTitle': 'Guides',
  'help.howToDescription':
    'Comment tenir un journal, relier vos notes ou planifier vos tâches, pas à pas. Ils s’ouvrent dans votre navigateur, en anglais.',
  'help.reportBugTitle': 'Signaler un bug',
  'help.reportBugDescription':
    'Envoyez-nous ce qui s’est passé et, si vous le souhaitez, les journaux d’activité récents de cet appareil.',
  'help.reportBugButton': 'Signaler un bug',
  'help.updateTitle': 'Mises à jour',
  'help.updateDescription':
    'Agaric recherche automatiquement les mises à jour au démarrage. Vous pouvez aussi vérifier manuellement.',
  'help.updateCheckNowButton': 'Rechercher des mises à jour maintenant',
  'help.updateCheckingLabel': 'Vérification...',
  'help.updateLastCheckedLabel': 'Dernière vérification {{ago}}',
  'help.updateLastCheckedNever': 'Jamais vérifié',
  'help.updateUpToDateLabel': 'À jour (v{{version}})',
  'help.updateUpToDateLabelNoVersion': 'À jour',
  'help.updateAvailableStatus': 'Mise à jour disponible\u00A0: v{{version}}',
  'help.updateCheckFailedLabel':
    'Impossible de rechercher des mises à jour. Êtes-vous en ligne\u00A0?',
  'help.updateTryAgain': 'Réessayer',
  'help.version': 'Version {{version}}',
  'help.copyVersion': 'Copier la version',
  'help.versionCopied': 'Version copiée',
  'help.versionCopyFailed': 'Impossible de copier la version',
  'help.updateAvailableToast': 'Agaric {{version}} est disponible',
  'help.updateInstallActionLabel': 'Installer et redémarrer',
  'help.updateLaterActionLabel': 'Plus tard',
  'help.updateNoneFoundToast': 'Vous avez la dernière version',
  'help.updateInstallFailedToast': 'Échec de l’installation de la mise à jour',
  'help.updateInstallFailedReason': 'Échec de l’installation de la mise à jour\u00A0: {{reason}}',
  'help.updateMobileHint':
    'Une fois par jour, Agaric recherche une version plus récente\u00A0; installez-la depuis la page des versions sur GitHub.',
  'help.updateOpenReleasesButton': 'Ouvrir la page des versions',
  'help.updatePackageManagedHint':
    'Agaric est mis à jour par la boutique d’applications ou le gestionnaire de paquets qui a servi à l’installer.',
}
