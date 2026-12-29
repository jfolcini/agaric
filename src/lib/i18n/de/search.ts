/**
 * i18n namespace: search — German (`de`).
 *
 * Mirrors `src/lib/i18n/search.ts` key for key, in the same order.
 */

export const search: Record<string, string> = {
  'findInPage.toolbarLabel': 'Auf der Seite suchen',
  'findInPage.inputPlaceholder': 'Auf der Seite suchen…',
  'findInPage.inputLabel': 'Auf der Seite suchen',
  'findInPage.previousMatch': 'Vorheriger Treffer',
  'findInPage.nextMatch': 'Nächster Treffer',
  'findInPage.close': 'Schließen',
  'findInPage.counter': '{{current}} von {{total}}',
  'findInPage.counterEmpty': '0 von 0',
  'findInPage.regexTooLong': 'Das Muster ist zu lang (max. 1 KB).',
  'findInPage.regexInvalid': 'Ungültiger regulärer Ausdruck: {{message}}',
  'findInPage.regexTooSlow': 'Das Muster ist zu langsam — versuche einen einfacheren Ausdruck.',
  'findInPage.skippedLongPassages_one': '{{count}} langer Abschnitt übersprungen',
  'findInPage.skippedLongPassages_other': '{{count}} lange Abschnitte übersprungen',
  'findInPage.toggleReplace': 'Ersetzen',
  'findInPage.replaceInputLabel': 'Ersetzen durch',
  'findInPage.replacePlaceholder': 'Ersetzen durch…',
  'findInPage.replaceOne': 'Ersetzen',
  'findInPage.replaceAll': 'Alle ersetzen',
  'findInPage.replacing': 'Wird ersetzt',
  'findInPage.replaceUnavailable': 'Ersetzen ist in dieser Ansicht nicht verfügbar',
  'findInPage.unreplaceable_one':
    '{{count}} Treffer liegt in einem Link, Tag oder Blockverweis und bleibt unverändert',
  'findInPage.unreplaceable_other':
    '{{count}} Treffer liegen in einem Link, Tag oder Blockverweis und bleiben unverändert',
  'findInPage.replaced_one': '{{count}} Treffer ersetzt',
  'findInPage.replaced_other': '{{count}} Treffer ersetzt',
  'findInPage.replaceSkipped_one': '{{count}} in einem Link, Tag oder Verweis unverändert gelassen',
  'findInPage.replaceSkipped_other': '{{count}} in Links, Tags oder Verweisen unverändert gelassen',
  'findInPage.replaceFailed_one':
    'Ein Speichervorgang ist fehlgeschlagen: nach {{count}} Ersetzung abgebrochen',
  'findInPage.replaceFailed_other':
    'Ein Speichervorgang ist fehlgeschlagen: nach {{count}} Ersetzungen abgebrochen',
  'headerSearch.label': 'Gehe zu…',
  'searchSheet.openButton': 'Suchen',
  'searchSheet.title': 'Suche',
  'searchSheet.dialogDescription':
    'Suche auf der aktuellen Seite oder auf allen Seiten. Wechsle den Suchumfang mit dem Segmentschalter.',
  'searchSheet.segmentInPage': 'Diese Seite',
  'searchSheet.segmentAllPages': 'Alle Seiten',
  'searchSheet.emptyInPage': 'Noch keine Seite geöffnet — versuche stattdessen "Alle Seiten".',
  'searchSheet.emptyInPageSwitchCta': 'Zu "Alle Seiten" wechseln',
  'searchSheet.escalateCtaHint': 'Vollständige Suche öffnen',
  'searchSheet.escalateCtaTitle': 'Filter & Regex',
  'searchSheet.escalateLabel': 'Vollständige Suche für Filter, Regex und Verlauf öffnen',
  'searchSheet.scopePinHint': 'Halte einen Suchumfang gedrückt, um ihn als Standard anzuheften',
  'searchSheet.scopePinnedBadge': 'Angehefteter Standard',
  'searchSheet.recentSearchesTitle': 'Letzte Suchen',
  'searchSheet.recentSearchesClear': 'Leeren',
  'searchSheet.recentSearchRunLabel': 'Erneut nach “{{term}}” suchen',
  'search.parentPage': 'Seite: {{title}}',
  'search.failed': 'Suche fehlgeschlagen',
  'search.loadResultsFailed': 'Suchergebnisse konnten nicht geladen werden',
  'search.noParentPage': 'Dieser Block hat keine übergeordnete Seite',
  'search.searchPlaceholder': 'Blöcke durchsuchen...',
  'search.searchPlaceholderRegex': 'Mit einem regulären Ausdruck suchen...',
  'search.searchLabel': 'Blöcke durchsuchen',
  'search.regexModeHint':
    'Freitext wird als regulärer Ausdruck abgeglichen. Filter wie tag: und path: gelten weiterhin.',
  'search.recentTitle': 'Zuletzt verwendet',
  'search.noResultsHeadline': 'Keine Ergebnisse',
  'search.noResultsFound':
    'Keine Ergebnisse gefunden. Versuche andere Suchbegriffe oder prüfe die Schreibweise.',
  'search.noResultsRegexScope':
    'Keine Treffer in den durchsuchten Blöcken. Die Regex-Suche durchsucht nur deine neuesten Blöcke, ältere Treffer werden also nicht berücksichtigt — füge einen Filter mit tag: oder path: hinzu, um die Suche einzugrenzen.',
  'search.regexScopeNotice':
    'Die Regex-Suche durchsucht nur deine neuesten Blöcke. Treffer in älteren Blöcken sind nicht enthalten — füge einen Filter mit tag: oder path: hinzu, um die Suche einzugrenzen.',
  'search.clearFilters': 'Filter entfernen',
  'search.loadingMessage': 'Wird geladen...',
  'search.loadMoreButton': 'Mehr laden',
  'search.resultsCount_one': '{{count}} Ergebnis gefunden',
  'search.resultsCount_other': '{{count}} Ergebnisse gefunden',
  'search.statusNoResults': 'Keine Ergebnisse',
  'search.statusCleared': 'Suche zurückgesetzt',
  'search.filtersActive': 'Filter aktiv',
  'search.filterCategory.tag': 'Tags',
  'search.filterCategory.pathInclude': 'Seitenpfad (einschließen)',
  'search.filterCategory.pathExclude': 'Seitenpfad (ausschließen)',
  'search.filterCategory.state': 'Status',
  'search.filterCategory.priority': 'Priorität',
  'search.filterCategory.due': 'Fälligkeitsdatum',
  'search.filterCategory.scheduled': 'Geplantes Datum',
  'search.filterCategory.lastEdited': 'Zuletzt bearbeitet',
  'search.filterCategory.prop': 'Eigenschaft',
  'search.filterCategoryTip':
    'Tippe `tag:` oder `path:` direkt ein, um dieses Menü zu überspringen',
  'search.removeFilter': 'Filter {{token}} entfernen',
  'search.autocompleteListLabel': 'Filtervorschläge',
  'search.invalidGlob': '{{message}}',
  'search.invalidFilter': 'Ungültiges Filtertoken',
  'search.invalidFilterWithError': 'Ungültiger Filter: {{label}} — {{error}}',
  'search.invalidFilterError': '{{label}}: {{error}}',
  'searchQuery.valueRequired': 'Wert für {{prefix}} erforderlich',
  'searchQuery.unknownState': "unbekannter Status: '{{value}}'",
  'searchQuery.unknownPriority': "unbekannte Priorität: '{{value}}'",
  'searchQuery.dateExpectedAfterOperator':
    "nach '{{op}}' wurde YYYY-MM-DD erwartet, erhalten: '{{rest}}'",
  'searchQuery.unknownDate': "unbekanntes Datum '{{value}}'",
  'searchQuery.unknownEdited':
    "unbekannter Wert '{{value}}': möglich sind today, this-week, this-month, older, eine Anzahl Tage (7d) oder ein Datum (2026-01-31, >=2026-01-01)",
  'searchQuery.propKeyValueRequired': '{{prefix}}: key=value erforderlich',
  'searchQuery.propExpectedKeyEqualsValue': "{{prefix}}: 'key=value' erwartet",
  'searchQuery.propKeyEmpty': '{{prefix}}: Der Schlüssel darf nicht leer sein',
  'searchQuery.propKeyParens': 'keine Eigenschaft heißt {{key}}',
  'searchQuery.tagBesideUnder':
    'tag: und #tag können nicht mit under: kombiniert werden; verwende under: für alle Tags',
  'searchQuery.unbalancedParen': 'diese Klammer hat kein Gegenstück',
  'searchQuery.orMissingSide': 'OR braucht auf jeder Seite einen Filter',
  'searchQuery.textBesideFilterOr':
    'Freitext kann nicht Teil eines OR von Filtern oder einer Gruppe davon sein; setze die Filter oder alle Wörter in eigene Klammern',
  'searchQuery.wordGroupNotAlone': 'Wörter in Klammern müssen alle Wörter der Abfrage sein',
  'searchQuery.notBeforeWords': 'NOT kann keine Wörter in Klammern negieren',
  'searchQuery.relatedNeedsQuery':
    "schreibe nach '{{word}}:' einen Filter in Klammern, etwa {{word}}:(tag:#client)",
  'searchQuery.wordsInRelated': "'{{words}}' ist kein Filter, und {{word}}:(…) nimmt nur Filter",
  'searchQuery.relatedNotInSearch':
    '{{word}}:(…) funktioniert in einem Abfrageblock, nicht im Suchfeld',
  'searchQuery.thisPageNotInSearch':
    'this-page funktioniert in einem Abfrageblock, nicht im Suchfeld',
  'searchQuery.unknownBlockType':
    "unbekannter Blocktyp '{{value}}': verwende content, page, tag oder todo",
  'searchQuery.pageExpected':
    "nach '{{prefix}}' wird eine Seite in [[doppelten Klammern]] erwartet",
  'searchQuery.orderedValueExpected':
    "'{{op}}' vergleicht Zahlen und Datumsangaben (YYYY-MM-DD), nicht '{{value}}'",
  'searchQuery.rangeInvalid':
    "'{{value}}' ist kein Bereich: schreibe zwei Zahlen oder zwei Datumsangaben, die kleinere zuerst",
  'searchQuery.emptyGroup': 'leere Klammern',
  'search.filterSyntaxIntro':
    'Filtere mit tag:#name oder path:2026-01-* oder verwende “Filter hinzufügen”.',
  'search.filterHelpKey': 'Drücke ? für Hilfe.',
  'search.searchTags': 'Tags suchen...',
  'search.searchPages': 'Seiten suchen...',
  'search.noTagsFound': 'Keine Tags gefunden',
  'search.moreTags': 'Es gibt weitere Tags. Gib mehr vom Namen ein, um sie zu finden.',
  'search.filterHelper.matchMode': 'Abgleichsmodus',
  'search.filterHelper.include': 'Einschließen',
  'search.filterHelper.exclude': 'Ausschließen',
  'search.filterHelper.stateValueLabel': 'Statuswert',
  'search.filterHelper.priorityValueLabel': 'Prioritätswert',
  'search.filterHelper.dateShapeLabel': 'Art des Datumsfilters',
  'search.filterHelper.dateShapeBucket': 'Benannter Zeitraum',
  'search.filterHelper.dateShapeOp': 'Vergleich',
  'search.filterHelper.dateBucketLabel': 'Benannter Datumszeitraum',
  'search.filterHelper.dateOpLabel': 'Vergleichsoperator',
  'search.filterHelper.dateValueLabel': 'Datum',
  'search.filterHelper.daysValueLabel': 'Anzahl der Tage',
  'search.filterHelper.daysInvalid': 'Gib eine ganze Zahl von Tagen ein, mindestens 1',
  'search.filterHelper.propKeyLabel': 'Eigenschaftsschlüssel',
  'search.filterHelper.propValueLabel': 'Eigenschaftswert',
  'search.filterHelper.propValuePlaceholder': 'Wert',
  'search.filterHelper.propValueInvalid': 'Der Wert darf keine Anführungszeichen enthalten',
  'search.filterHelper.pathValueInvalid': 'Ein Seitenpfad darf keine Anführungszeichen enthalten',
  'search.noPagesFound': 'Keine Seiten gefunden',
  'search.aliasMatch': 'über Alias: {{alias}}',
  'search.aliasMatchRegion': 'Alias-Treffer',
  'search.typing': 'Eingabe…',
  'search.searching': 'Suche läuft…',
  'search.searchButton': 'Suchen',
  'search.resultsRegionLabel': 'Suchergebnisse',
  'search.matchCount_one': '{{count}} Treffer auf {{pages}}',
  'search.matchCount_other': '{{count}} Treffer auf {{pages}}',
  'search.pageCount_one': '{{count}} Seite',
  'search.pageCount_other': '{{count}} Seiten',
  'search.matchCountInGroupSingular': '1 Treffer',
  'search.matchCountInGroupPlural': '{{count}} Treffer',
  'search.matchCountInGroupNameOnly': '1 Treffer (im Namen)',
  'search.helpButtonLabel': 'Suchhilfe',
  'search.help.description': 'Findet Text in deinen Blöcken und Seiten.',
  'search.help.examples.tagState': 'Offene Aufgaben mit dem Tag work.',
  'search.help.examples.phrase': 'Diese beiden Wörter nebeneinander.',
  'search.help.examples.none': 'Zeilen, die keine Aufgaben sind.',
  'search.help.section.filterSyntax': 'Filtersyntax',
  'search.help.section.toggles': 'Schalter',
  'search.help.section.regexSyntax': 'Regex-Syntax',
  'search.help.section.booleanOperators': 'AND, OR, NOT',
  'search.help.section.tips': 'Tipps',
  'search.toggle.caseSensitive': 'Groß-/Kleinschreibung beachten',
  'search.toggle.wholeWord': 'Ganzes Wort',
  'search.toggle.regex': 'Regulärer Ausdruck',
  'search.toggle.toolbarLabel': 'Suchmodi',
  'search.replace.toggle': 'Seitenübergreifend ersetzen',
  'search.replace.blocks_one': '{{count}} Block',
  'search.replace.blocks_other': '{{count}} Blöcken',
  'search.replace.pages_one': '{{count}} Seite',
  'search.replace.pages_other': '{{count}} Seiten',
  'search.replace.run': 'In {{blocks}} auf {{pages}} ersetzen',
  'search.replace.runIdle': 'Ersetzen',
  'search.replace.confirmTitle': 'In {{blocks}} auf {{pages}} ersetzen?',
  'search.replace.confirmBody': 'Jeder markierte Treffer von “{{find}}” wird zu “{{replacement}}”.',
  'search.replace.confirmDelete': 'Jeder markierte Treffer von “{{find}}” wird gelöscht.',
  'search.replace.confirm': 'Ersetzen',
  'search.replace.tickPage': 'In {{pageTitle}} ersetzen',
  'search.replace.loading': 'Alle Treffer werden gesucht…',
  'search.replace.none': 'Nichts zu ersetzen',
  'search.replace.noRegex':
    'Seitenübergreifendes Ersetzen unterstützt keine regulären Ausdrücke. Schalte den Regex-Modus aus.',
  'search.replace.noText': 'Gib den Text ein, der seitenübergreifend ersetzt werden soll.',
  'search.replace.tooMany':
    'Zu viele Blöcke stimmen überein, um sie auf einmal zu ersetzen. Grenze die Suche mit einem Filter oder einem längeren Text ein.',
  'search.replace.namesSkipped_one':
    '{{count}} Seitentitel oder Tag-Name stimmt überein und bleibt unverändert',
  'search.replace.namesSkipped_other':
    '{{count}} Seitentitel oder Tag-Namen stimmen überein und bleiben unverändert',
  'search.replace.done': 'In {{blocks}} auf {{pages}} ersetzt',
  'search.replace.changedSince_one':
    '{{count}} Block wurde seit der Suche geändert und blieb unverändert',
  'search.replace.changedSince_other':
    '{{count}} Blöcke wurden seit der Suche geändert und blieben unverändert',
  'search.replace.failed': 'Ersetzen fehlgeschlagen. Es wurde nichts geändert.',
  'search.replace.undoFailed': 'Das Ersetzen konnte nicht rückgängig gemacht werden',
  'search.history.title': 'Letzte Suchen',
  'search.history.empty': 'Keine letzten Suchen',
  'search.history.clear': 'Verlauf löschen',
  'search.history.entryLabel': 'Suche ausführen: {{query}}',
  'search.history.disable': 'Suchverlauf deaktivieren',
  'search.history.enable': 'Suchverlauf aktivieren',
  'search.history.disabledNotice': 'Der Suchverlauf ist ausgeschaltet',
  'search.filterGroupLabel': 'Filter: {{value}}',
  'search.invalidRegex': '{{message}}',
  'search.statusError': 'Suche fehlgeschlagen',
  'search.errorTitle': 'Suche fehlgeschlagen',
  'search.errorBody': 'Beim Ausführen deiner Suche ist etwas schiefgelaufen. Versuche es erneut.',
  'search.errorRetryButton': 'Erneut versuchen',
  'search.cappedNotice':
    'Die ersten Ergebnisse werden angezeigt — verfeinere deine Suche, um sie einzugrenzen.',
  'search.help.filter.intro':
    'Gib Filter in das Suchfeld ein oder füge sie über die Schaltfläche <mono>Filter hinzufügen</mono> hinzu. Ergebnisse passen zu deinen Wörtern und zu jedem Filter.',
  'search.help.filter.col.token': 'Du gibst ein',
  'search.help.filter.col.meaning': 'Es findet',
  'search.help.filter.cell.tagName':
    'Blöcke mit dem Tag `name` oder einem darunter (`name/sub`). Zweimal geschrieben: beide Tags.',
  'search.help.filter.cell.bareTag': 'Dasselbe wie tag:#name.',
  'search.help.filter.cell.underTag':
    'Dasselbe, dazu Blöcke, die den Tag von ihrer Seite oder einem übergeordneten Block bekommen.',
  'search.help.filter.cell.notTag':
    'Blöcke, die tag:#name nicht findet. Zweimal geschrieben: Blöcke ohne beide Tags.',
  'search.help.filter.cell.path':
    'Auf Seiten, deren Name passt, zum Beispiel Work/*. Mit Kommas zwischen den Namen: einer davon.',
  'search.help.filter.cell.notPath': 'Nicht auf diesen Seiten.',
  'search.help.filter.cell.state':
    'Aufgaben in einem Status: TODO, DOING, DONE, CANCELLED. none findet Zeilen, die keine Aufgaben sind. Zweimal geschrieben: einer der beiden.',
  'search.help.filter.cell.priority':
    'Eine Priorität: 1, 2 oder 3. none findet, was keine Priorität hat. Zweimal geschrieben: eine der beiden.',
  'search.help.filter.cell.due':
    'Dann fällig: today, this-week, overdue, …, ein Tag (2026-01-01), ab einem Tag (>=2026-01-01) oder zwischen zwei Tagen (2026-01-01..2026-01-31).',
  'search.help.filter.cell.scheduled': 'Dasselbe für den Tag, für den eine Aufgabe geplant ist.',
  'search.help.filter.cell.edited':
    'Blöcke, die dann zuletzt geändert wurden: today, this-week, this-month (die letzten 24 Stunden, 7 und 30 Tage), older (davor), 7d, ein Tag (2026-01-01) oder ab einem Tag (>=2026-01-01).',
  'search.help.filter.cell.created':
    'Dann erstellte Blöcke: ein Tag (2026-01-01), ab einem Tag (>=2026-01-01) oder zwischen zwei Tagen (2026-01-01..2026-01-31).',
  'search.help.filter.cell.prop':
    'Blöcke, deren Eigenschaft KEY den Wert VALUE hat. Ohne etwas nach dem =: jeder Wert.',
  'search.help.filter.cell.propCompare':
    'Der Wert im Vergleich: <, <=, >, >=, ~= (enthält) oder ^= (beginnt mit). prop:KEY=1..5 ist von 1 bis 5, prop:KEY=[[NAME]] eine Seite und prop:KEY=true ein angehaktes Kontrollkästchen.',
  'search.help.filter.cell.notProp': 'Blöcke, die prop: nicht findet.',
  'search.help.filter.cell.blockType': 'page (Seite), tag oder content (jeder andere Block).',
  'search.help.filter.cell.linksTo': 'Blöcke mit einem Link auf die Seite NAME.',
  'search.help.filter.cell.linkedFrom': 'Blöcke, auf die etwas auf der Seite NAME verlinkt.',
  'search.help.filter.cell.phrase': 'Genau diese Wörter in dieser Reihenfolge.',
  'search.help.filter.cell.boolean': 'Katzen OR Hunde, Meeting NOT abgesagt.',
  'search.help.filter.cell.booleanFilters':
    'Auch zwischen Filtern: tag:#a OR tag:#b, NOT due:overdue, NOT (state:DONE OR tag:#b).',
  'search.help.filter.datePredicates':
    '<strong>Daten</strong>: <mono>today</mono>, <mono>yesterday</mono>, <mono>overdue</mono>, <mono>this-week</mono>, <mono>this-month</mono>, <mono>next-week</mono>, <mono>older</mono>, <mono>none</mono>. Wochen beginnen an dem Tag, der in der Einstellung zum Wochenstart festgelegt ist.',
  'search.help.filter.propertyFilters':
    '<strong>Eigenschaften</strong>: <mono>prop:KEY=</mono> findet jeden Block, der die Eigenschaft hat. Beim Namen einer Eigenschaft <strong>zählt die Groß- und Kleinschreibung</strong>.',
  'search.help.filter.globs':
    '<strong>Seitennamen</strong>: Groß- und Kleinschreibung zählt nicht. <mono>path:Journal</mono> findet Journal irgendwo im Namen. Mit <mono>*</mono> (beliebige Zeichen), <mono>?</mono> (ein Zeichen) oder <mono>[...]</mono> (eines dieser Zeichen) muss der ganze Name passen. <mono>{{brace}}</mono> heißt das eine oder das andere.',
  'search.help.filter.examplesIntro': 'Weitere Beispiele:',
  'search.help.filter.example.todo':
    '<mono>TODO path:2026-01-* tag:#urgent</mono> — TODOs auf Journalseiten vom Januar 2026 mit dem Tag urgent.',
  'search.help.filter.example.meeting':
    '<mono>tag:#meeting not-path:Archive/**</mono> — Meetings außerhalb des Archivs.',
  'search.help.filter.example.brace':
    '<mono>path:{{brace}}/*</mono> — findet Seiten in Journal oder Notes.',
  'search.help.toggles.intro':
    'Drei Schaltflächen neben dem Suchfeld ändern, was als Treffer zählt. Deine Auswahl bleibt auf diesem Gerät gespeichert.',
  'search.help.toggles.col.icon': 'Symbol',
  'search.help.toggles.col.mode': 'Modus',
  'search.help.toggles.col.notes': 'Hinweise',
  'search.help.toggles.mode.caseSensitive': 'Groß-/Kleinschreibung beachten',
  'search.help.toggles.mode.wholeWord': 'Ganzes Wort',
  'search.help.toggles.mode.regex': 'Regulärer Ausdruck',
  'search.help.toggles.notes.caseSensitive': 'A und a gelten als verschieden.',
  'search.help.toggles.notes.wholeWord': 'Nur das Wort für sich: caf findet café nicht.',
  'search.help.toggles.notes.regex':
    'Suche nach Muster: langsamer. Filter wie tag: und path: gelten weiterhin.',
  'search.help.regex.intro': 'Muster schreibt man wie in der Programmiersprache Rust.',
  'search.help.regex.noLookaround':
    '<strong>Kein Lookaround</strong>: <m0/>, <m1/>, <m2/>, <m3/> werden nicht unterstützt.',
  'search.help.regex.noBackrefs':
    '<strong>Keine Rückverweise</strong>: <m0/>, <m1/> werden nicht unterstützt.',
  'search.help.regex.asciiBoundaries':
    '<strong>Standardmäßig ASCII-Grenzen</strong>: <m0/> greift nur zwischen ASCII-Wortzeichen. Verwende <m1/> für Unicode-Wortgrenzen.',
  'search.help.regex.inlineFlags':
    'Inline-Flags <mono>(?i)</mono> / <mono>(?m)</mono> / <mono>(?s)</mono> / <mono>(?x)</mono> werden unterstützt.',
  'search.help.regex.bypassesFts':
    'Ein Muster ist <strong>langsamer</strong> und durchsucht nur die neuesten Blöcke, die zu den Filtern daneben passen; ein Filter hilft also. Ebenso hilft die Stelle des Treffers: <mono>^foo</mono> (am Anfang), <mono>bar$</mono> (am Ende), <mono>\\bword\\b</mono> (ein Wort für sich).',
  'search.help.regex.seeAlso':
    'Alles dazu: <lnk>Rust-Regex-Syntax</lnk>. Die Suche auf der Seite (<mono>Ctrl+F</mono>) liest Muster wie JavaScript, daher funktionieren manche nur an einer der beiden Stellen.',
  'search.help.regex.seeAlsoLinkLabel': 'Dokumentation der Rust-Regex-Syntax',
  'search.help.boolean.intro': 'Schreibe sie zwischen Wörter, groß oder klein:',
  'search.help.boolean.and':
    '<mono>AND</mono> findet beide Wörter. Das ist dasselbe, wie nichts dazwischen zu schreiben.',
  'search.help.boolean.or':
    '<mono>OR</mono> findet eines der Wörter: <mono>Katzen OR Hunde</mono>.',
  'search.help.boolean.not':
    '<mono>NOT</mono> schließt das zweite Wort aus: <mono>Meeting NOT abgesagt</mono>.',
  'search.help.boolean.phrases':
    'In Anführungszeichen werden auch Wörter aus ein oder zwei Zeichen gefunden: <mono>"Plan B"</mono>.',
  'search.help.boolean.regexNote':
    'Bei eingeschaltetem Regex wirken sie nicht: Dann gehört alles zum Muster.',
  'search.help.tips.recall':
    '<strong>Letzte Abfragen abrufen mit</strong> <kbd>↑</kbd> / <kbd>↓</kbd>, wenn das Eingabefeld leer ist; <kbd>Delete</kbd> entfernt die abgerufene Abfrage aus dem Verlauf.',
  'search.help.tips.dedupe': 'Dieselbe Suche noch einmal rückt sie nach vorn.',
  'search.help.tips.perSpace': 'Jeder Bereich merkt sich seine eigenen Suchen.',
  'search.help.tips.dropdown':
    'Die Liste zeigt deine letzten 20 Suchen. Über die neueste hinaus wird das Feld geleert.',
  'search.help.tips.clear':
    'Die Schaltfläche unter der Liste löscht nur die Suchen dieses Bereichs.',
}
