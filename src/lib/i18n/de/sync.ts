/**
 * i18n namespace: sync — German (`de`).
 *
 * Mirrors `src/lib/i18n/sync.ts` key for key, in the same order.
 */

export const sync: Record<string, string> = {
  'device.thisDevice': 'Dieses Gerät',
  'device.unpairConfirmTitle': '„{{deviceName}}“ entkoppeln?',
  'device.unpairConfirmDescription':
    'Es wird nicht mehr synchronisiert. Deine Notizen bleiben auf beiden Geräten.',
  'pairing.cancelFailed': 'Die Kopplung konnte nicht abgebrochen werden',
  'pairing.mutationTimedOut': 'das Gerät reagiert nicht mehr',
  'pairing.startFailed': 'Die Kopplung konnte nicht gestartet werden: {{message}}',
  'pairing.pairFailed': 'Kopplung fehlgeschlagen: {{message}}',
  'pairing.unpairFailed': 'Das Gerät konnte nicht entkoppelt werden: {{message}}',
  'pairing.awaitingPeerMessage': 'Warte auf das andere Gerät…',
  'pairing.waitingDescription': 'Lass Agaric auf beiden Geräten geöffnet, bis sie sich verbinden.',
  'pairing.noAnswerHint':
    'Noch immer keine Antwort vom anderen Gerät. Ein VPN oder eine Firewall auf einem der beiden Geräte blockiert möglicherweise die Verbindung. Versuche es andersherum: Brich ab, öffne die Kopplung auf diesem Gerät erneut und gib den angezeigten Code auf dem anderen ein.',
  'pairing.noAnswerTrying': 'Verbindungsversuch mit {{address}}.',
  'pairing.noAnswerFirewallPort':
    'Falls das andere Gerät eine Firewall hat, erlaube dort UDP-Port {{port}} aus deinem lokalen Netzwerk.',
  'pairing.internetFallbackOffer':
    'Wenn die beiden Geräte nicht im selben Netzwerk sind, kann die Ausweichverbindung über das Internet sie verbinden. Schalte sie hier und auf dem anderen Gerät ein, starte Agaric auf beiden neu und kopple sie dann erneut.',
  'pairing.internetFallbackTurnOn': 'Ausweichverbindung über das Internet einschalten',
  'pairing.internetFallbackTurnedOn':
    'Die Ausweichverbindung über das Internet ist eingeschaltet. Schalte sie auch auf dem anderen Gerät ein, starte Agaric auf beiden neu und kopple sie dann erneut.',
  'pairing.pairSuccessMessage': 'Gerät erfolgreich gekoppelt',
  'pairing.proofRejectedError':
    'Die Passphrase stimmte nicht überein. Prüfe sie und versuche es erneut.',
  'pairing.hostStoppedPairingError':
    'Das andere Gerät koppelt nicht mehr: Sein Code ist abgelaufen oder sein Kopplungsbildschirm wurde geschlossen. Öffne dort die Kopplung erneut und verwende den neuen Code.',
  'pairing.waitTimedOut':
    'Keine Antwort vom anderen Gerät. Der Code ist vielleicht abgelaufen, oder ein VPN, eine Firewall oder ein Gastnetzwerk blockiert die Verbindung. Versuche es andersherum: Zeige den Code auf diesem Gerät an und gib ihn auf dem anderen ein.',
  'pairing.osNetworkBlocked':
    'Dieses Gerät hat den Netzwerkzugriff der App pausiert. Lass den Bildschirm an und diese App geöffnet, während du koppelst.',
  'pairing.qrScannedMessage': 'QR-Code gescannt – prüfe und tippe auf Koppeln',
  'pairing.closeDialogLabel': 'Kopplungsdialog schließen',
  'pairing.dialogTitle': 'Gerät koppeln',
  'pairing.switchToJoinerLink': 'Hast du einen Code vom anderen Gerät?',
  'pairing.switchToHostLink': 'Stattdessen meinen Code anzeigen',
  'pairing.startingMessage': 'Kopplung wird gestartet...',
  'pairing.qrCodeLabel': 'QR-Code zur Gerätekopplung',
  'pairing.passphraseLabel': 'Passphrase:',
  'pairing.scanOrEnterInstruction':
    'Scanne den QR-Code oder gib die Passphrase auf dem anderen Gerät ein.',
  'pairing.sessionExpiresIn': 'Sitzung läuft ab in',
  'pairing.sessionExpired': 'Sitzung abgelaufen',
  'pairing.retryButton': 'Erneut versuchen',
  'pairing.orSeparator': 'ODER',
  'pairing.typePassphraseButton': 'Passphrase eingeben',
  'pairing.scanQrCodeButton': 'QR-Code scannen',
  'pairing.recommendedBadge': 'Empfohlen',
  'pairing.entryModeLabel': 'Code eingeben',
  'pairing.wordLabel': 'Wort {{num}} der Passphrase',
  'pairing.entryFormWord': '{{ordinal}} Wort',
  'pairing.ordinal.first': '1.',
  'pairing.ordinal.second': '2.',
  'pairing.ordinal.third': '3.',
  'pairing.ordinal.fourth': '4.',
  'pairing.loadingScannerMessage': 'Scanner wird geladen...',
  'pairing.cancelButton': 'Abbrechen',
  'pairing.pairButton': 'Koppeln',
  'pairing.pairedDevicesTitle': 'Gekoppelte Geräte',
  'pairing.confirmCloseTitle': 'Kopplung beenden?',
  'pairing.confirmCloseDescription': 'Für einen neuen Versuch brauchst du einen neuen Code.',
  'pairing.confirmCloseAction': 'Beenden',
  'pairing.confirmCloseKeep': 'Weiter koppeln',
  'pairing.srCountdownMinutes_one': 'Sitzung läuft in {{count}} Minute ab',
  'pairing.srCountdownMinutes_other': 'Sitzung läuft in {{count}} Minuten ab',
  'pairing.srCountdownSeconds_one': 'Sitzung läuft in {{count}} Sekunde ab',
  'pairing.srCountdownSeconds_other': 'Sitzung läuft in {{count}} Sekunden ab',
  'pairing.copyPassphraseAriaLabel': 'Passphrase kopieren',
  'pairing.passphraseCopied': 'Passphrase kopiert',
  'pairing.passphraseCopyFailed': 'Die Passphrase konnte nicht kopiert werden',
  'pairing.copyPairingCodeButton': 'Kopplungscode kopieren',
  'pairing.pairingCodeCopied':
    'Kopplungscode kopiert. Füge ihn auf dem anderen Gerät in das erste Wortfeld ein.',
  'pairing.pairingCodeCopyFailed': 'Der Kopplungscode konnte nicht kopiert werden',
  'pairing.pasteCodeHint':
    'Keine Kamera? Füge den Kopplungscode des anderen Geräts in das erste Feld ein.',
  'device.localDeviceIdLabel': 'ID dieses Geräts',
  'device.localAddressLabel': 'Adresse dieses Geräts',
  'device.localAddressDescription':
    'Gib sie auf dem anderen Gerät als manuelle Adresse ein, wenn sich die beiden nicht finden.',
  'device.localAddressNoNetwork':
    'Kein lokales Netzwerk. Andere Geräte können dieses erst erreichen, wenn es mit einem Netzwerk verbunden ist.',
  'device.deviceIdCopied': 'Geräte-ID kopiert',
  'device.copyFailed': 'Kopieren in die Zwischenablage fehlgeschlagen',
  'device.copyDeviceIdLabel': 'Geräte-ID in die Zwischenablage kopieren',
  'device.pairNewDeviceButton': 'Neues Gerät koppeln',
  'device.pairedDevicesTitle': 'Gekoppelte Geräte',
  'device.syncAllLabel': 'Mit allen gekoppelten Geräten synchronisieren',
  'device.syncAllButton': 'Alle synchronisieren',
  'device.noPairedDevices':
    'Noch keine gekoppelten Geräte. Verwende "Neues Gerät koppeln", um eins hinzuzufügen.',
  'device.mdnsDisabledHint':
    'Automatische Erkennung nicht verfügbar: {{reason}}. Kopple ein neues Gerät, indem du seinen QR-Code scannst; bereits gekoppelte Geräte können möglicherweise weiterhin synchronisieren.',
  'device.internetFacingBindHint':
    'Die Synchronisierung lauscht auf {{address}}, UDP-Port {{port}} – außerhalb der privaten Netzwerkbereiche, daher ist sie möglicherweise auch von außerhalb deines lokalen Netzwerks erreichbar. Das ist zu erwarten, wenn dein Router öffentliche Adressen vergibt. Blockiere auf einem VPS oder einem anderen öffentlichen Host eingehenden UDP-Verkehr zu diesem Gerät oder schalte die Synchronisierung aus. Der Port bleibt über Neustarts hinweg gleich.',
  'device.internetFacingBindAck': 'Verstanden',
  'device.internetFacingBindAckLabel':
    'Diese Synchronisierungsadresse bestätigen; der Hinweis erscheint wieder, wenn sich die Adresse ändert',
  'device.internetRelayLabel': 'Lokales Netzwerk, mit Ausweichverbindung über das Internet',
  'device.internetRelayDescription':
    'Ab dem nächsten Start verbinden sich Geräte, die einander nicht erreichen, über einen Server im Internet.',
  'device.internetRelayInfo':
    'Der Server wird von n0 betrieben, den Entwicklern der Netzwerkbibliothek iroh. Deine Notizen bleiben verschlüsselt, sodass er sie nicht lesen kann, aber er sieht, welche deiner Geräte miteinander kommunizieren und wie viele Daten übertragen werden. Schalte dies auf beiden Geräten ein.',
  'device.internetRelayLoadFailed':
    'Die Einstellung für die Ausweichverbindung über das Internet konnte nicht geladen werden',
  'device.internetRelaySaveFailed':
    'Die Einstellung für die Ausweichverbindung über das Internet konnte nicht gespeichert werden',
  'device.noAddress': 'Keine Adresse',
  'device.editAddressLabel': 'Adresse für {{name}} bearbeiten',
  'device.renameDeviceLabel': 'Gerät {{name}} umbenennen',
  'device.syncNowLabel': 'Jetzt mit Gerät {{name}} synchronisieren',
  'device.syncNowButton': 'Jetzt synchronisieren',
  'device.pairAgainLabel': 'Erneut koppeln mit {{name}}',
  'device.pairAgainButton': 'Erneut koppeln',
  'device.cancelSyncLabel':
    'Synchronisierung abbrechen: beendet jede auf diesem Gerät laufende Synchronisierung',
  'device.cancelSyncButton': 'Synchronisierung abbrechen',
  'device.cancelSyncFailed': 'Die Synchronisierung konnte nicht abgebrochen werden',
  'device.unpairDeviceLabel': 'Gerät {{name}} entkoppeln',
  'device.unpairButton': 'Entkoppeln',
  'device.loadingMessage': 'Geräteinformationen werden geladen...',
  'device.syncingMessage': 'Synchronisiere mit Gerät {{name}}...',
  'device.syncingAllMessage': 'Synchronisiere mit allen gekoppelten Geräten...',
  'device.syncProgressOps':
    'Synchronisierung: {{sent}} Nachrichten gesendet, {{received}} empfangen',
  'device.syncProgressSending':
    'Anhänge werden gesendet: {{filesDone}} von {{filesTotal}} Dateien, {{bytesDone}} von {{bytesTotal}}',
  'device.syncProgressReceiving':
    'Anhänge werden empfangen: {{filesDone}} von {{filesTotal}} Dateien, {{bytesDone}} von {{bytesTotal}}',
  'device.syncProgressBarLabel': 'Anhangsübertragung mit {{name}}',
  'device.syncErrorMessage': 'Synchronisierungsfehler: {{error}}',
  'device.retryButton': 'Erneut versuchen',
  'device.dismissErrorLabel': 'Fehler ausblenden',
  'device.loadFailed': 'Die Geräteinformationen konnten nicht geladen werden',
  'device.unpairFailed': 'Das Gerät konnte nicht entkoppelt werden',
  'device.syncTimedOut':
    'Die Synchronisierung hat zu lange gedauert – prüfe deine Verbindung und versuche es erneut',
  'device.syncFailedForList': 'Synchronisierung fehlgeschlagen für: {{devices}}',
  'device.renameFailed': 'Umbenennen fehlgeschlagen',
  'device.receivedAt': 'Erhalten {{time}}',
  'device.receivedNever': 'Noch nichts erhalten',
  'device.sentAt': 'Gesendet {{time}}',
  'device.sentNever': 'Noch nichts gesendet',
  'device.receivedAndSentAt': 'Erhalten und gesendet {{time}}',
  'device.lastSyncFailed': 'Letzte Synchronisierung fehlgeschlagen',
  'device.waiting': 'Wartet auf dieses Gerät',
  'device.unpairedByPeerBadge': 'Kopplung verloren',
  'device.unpairedByPeerDescription':
    'Das andere Gerät hat die Kopplung mit diesem aufgehoben. Kopple erneut, um die Synchronisierung fortzusetzen.',
  'device.unpairedByPeerSince': 'Synchronisierung {{time}} gestoppt',
  'device.resetCount_one': '{{count}} Zurücksetzung',
  'device.resetCount_other': '{{count}} Zurücksetzungen',
  'qrScanner.viewportLabel': 'Sichtbereich des QR-Code-Scanners',
  'qrScanner.retryCameraButton': 'Kamera erneut versuchen',
  'qrScanner.scanningMessage': 'Wird gescannt...',
  'qrScanner.cameraError':
    'Kamerazugriff fehlgeschlagen. Prüfe die Kameraberechtigungen und versuche es erneut.',
  'qrScanner.cameraUnavailable':
    'Hier ist keine Kamera verfügbar. Verwende stattdessen die Passphrase aus 4 Wörtern zum Koppeln.',
  'qrScanner.cameraDenied':
    'Kameraberechtigung verweigert. Erlaube Agaric den Kamerazugriff in den Geräteeinstellungen und versuche es dann erneut.',
  'qrScanner.cameraNotFound': 'Auf diesem Gerät wurde keine Kamera gefunden.',
  'device.syncComplete': 'Synchronisierung abgeschlossen',
  'device.syncFailed': 'Synchronisierung fehlgeschlagen',
  'sync.failedForDevice': 'Synchronisierung mit {{name}} fehlgeschlagen',
  'sync.alreadySyncing': 'Synchronisierung mit {{name}} läuft bereits',
  'sync.notFoundForDevice': '{{name}} wurde in diesem Netzwerk nicht gefunden',
  'sync.failed': 'Synchronisierung fehlgeschlagen: {{message}}',
  'sync.localTextKept_one':
    'Ein anderes Gerät hat “{{title}}” gelöscht oder verschoben. Die Blöcke, die du hier darunter hinzugefügt oder geändert hast und die noch nicht synchronisiert waren, liegen im Papierkorb.',
  'sync.localTextKept_other':
    'Ein anderes Gerät hat {{count}} Seiten gelöscht oder verschoben. Die Blöcke, die du hier darunter hinzugefügt oder geändert hast und die noch nicht synchronisiert waren, liegen im Papierkorb.',
  'sync.versionMismatchUpdatePeer':
    '{{peer}} verwendet eine ältere Version von Agaric. Aktualisiere Agaric auf {{peer}} und synchronisiere dann erneut.',
  'sync.versionMismatchUpdatePeerUnnamed':
    'Das andere Gerät verwendet eine ältere Version von Agaric. Aktualisiere Agaric dort und synchronisiere dann erneut.',
  'sync.versionMismatchUpdateThisDevice':
    '{{peer}} verwendet eine neuere Version von Agaric. Aktualisiere Agaric auf diesem Gerät und synchronisiere dann erneut.',
  'sync.versionMismatchUpdateThisDeviceUnnamed':
    'Das andere Gerät verwendet eine neuere Version von Agaric. Aktualisiere Agaric auf diesem Gerät und synchronisiere dann erneut.',
  'sync.handshakeUnanswered':
    'Die Synchronisierung mit {{peer}} konnte nicht starten. Falls das wiederholt passiert, prüfe, ob auf beiden Geräten dieselbe Version von Agaric läuft.',
  'sync.handshakeUnansweredUnnamed':
    'Die Synchronisierung konnte nicht starten. Falls das wiederholt passiert, prüfe, ob auf beiden Geräten dieselbe Version von Agaric läuft.',
  'sync.waitingForPeer': 'Warte auf {{peer}}, zuletzt synchronisiert {{time}}',
  'sync.waitingForPeerNeverSynced': 'Warte auf {{peer}}',
  'sync.ownHistoryFork':
    '{{peer}} enthält Änderungen, die dieses Gerät gemacht hat und nicht mehr besitzt, etwa nachdem hier ein älteres Backup wiederhergestellt wurde. Daher lassen sich die beiden nicht zusammenführen. Exportiere die Notizen von diesem Gerät, richte Agaric darauf neu ein, kopple es erneut und importiere sie dann.',
  'sync.ownHistoryForkUnnamed':
    'Das andere Gerät enthält Änderungen, die dieses Gerät gemacht hat und nicht mehr besitzt, etwa nachdem hier ein älteres Backup wiederhergestellt wurde. Daher lassen sich die beiden nicht zusammenführen. Exportiere die Notizen von diesem Gerät, richte Agaric darauf neu ein, kopple es erneut und importiere sie dann.',
  'sync.peerHistoryFork':
    'Dieses Gerät enthält Änderungen, die {{peer}} gemacht hat und nicht mehr besitzt, etwa nachdem auf {{peer}} ein älteres Backup wiederhergestellt wurde. Daher lassen sich die beiden nicht zusammenführen. Exportiere die Notizen von {{peer}}, richte Agaric dort neu ein, kopple das Gerät erneut und importiere sie dann.',
  'sync.peerHistoryForkUnnamed':
    'Dieses Gerät enthält Änderungen, die das andere Gerät gemacht hat und nicht mehr besitzt, etwa nachdem dort ein älteres Backup wiederhergestellt wurde. Daher lassen sich die beiden nicht zusammenführen. Exportiere die Notizen vom anderen Gerät, richte Agaric dort neu ein, kopple das Gerät erneut und importiere sie dann.',
  'sync.retryAction': 'Synchronisierung wiederholen',
  'sync.noPeersTitle': 'Keine Geräte gekoppelt',
  'sync.noPeersBody':
    'Für die Synchronisierung ist mindestens ein gekoppeltes Gerät nötig. Kopple jetzt eins, um mit der Synchronisierung zu beginnen.',
  'sync.noPeersCta': 'Gerät koppeln',
  'sync.noPeersCancel': 'Abbrechen',
  'sync.quarantineTitle_one': '{{count}} Synchronisierungsänderung konnte nicht übernommen werden',
  'sync.quarantineTitle_other':
    '{{count}} Synchronisierungsänderungen konnten nicht übernommen werden',
  'sync.quarantineBody':
    'Diese Änderungen kamen von einem anderen Gerät, aber Agaric konnte sie nach mehreren Neustarts nicht zusammenführen und hat die Versuche eingestellt. Sie bleiben auf diesem Gerät gespeichert; ihr Inhalt ist nicht in deinen Notizen. Mit "Erneut versuchen" wird eine davon beim nächsten Start von Agaric noch einmal versucht.',
  'sync.quarantineListLabel': 'Synchronisierungsänderungen, die nicht übernommen werden konnten',
  'sync.quarantineRowMeta': 'Erstmals empfangen {{when}} · {{size}}',
  'sync.quarantineLoadFailed':
    'Nicht übernommene Synchronisierungsänderungen konnten nicht geprüft werden',
  'sync.quarantineRetry': 'Erneut versuchen',
  'sync.quarantineRetryLabel':
    'Synchronisierungsänderung, erstmals empfangen {{when}}, erneut versuchen',
  'sync.quarantineRetried': 'Wird beim nächsten Start von Agaric erneut versucht',
  'sync.quarantineRestartNow': 'Jetzt neu starten',
  'sync.quarantineRetryFailed': 'Die Synchronisierungsänderung konnte nicht erneut versucht werden',
  'device.deviceNameLabel': 'Gerätename',
  'pairing.inProgress': 'Kopplung läuft...',
  'device.editAddressTitle': 'Adresse des Geräts',
  'device.editAddressPopoverLabel': 'Adresse des Geräts bearbeiten',
  'device.addressInputLabel': 'Adresse (IP:port)',
  'device.addressHint': 'Format: IP:port (z. B. 192.168.1.100:5000)',
  'device.addressFormatInvalid': 'Das Format muss IP:port sein (z. B. 192.168.1.100:5000)',
  'device.addressPortInvalid': 'Der Port muss zwischen 1 und 65535 liegen',
  'device.saveAddressButton': 'Speichern',
  'device.cancelAddressButton': 'Abbrechen',
}
