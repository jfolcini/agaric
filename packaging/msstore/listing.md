# The Microsoft Store listing

The text of [Agaric's page](https://apps.microsoft.com/detail/9PNX580F5GPB). Each release sends it to the Store, except the captions, which are changed in Partner Center ([docs/BUILD.md § Microsoft Store](../../docs/BUILD.md#microsoft-store)). `scripts/msstore-listing.mjs` reads it by its headings, so keep those as they are. The Snap Store's (`packaging/snap/snapcraft.yaml`) and AppImageHub's (`packaging/appimagehub/`) tell the same story.

The fields are plain text: no Markdown, and no web addresses in the description.

The page is in English, German, French and Spanish. A change to the English text changes [its translations](#german) too, in the words the app uses ([docs/TRANSLATING.md](../../docs/TRANSLATING.md)).

## Short description

At most 270 characters show without a click.

```text
Notes, a daily journal and tasks in one place, kept on your own devices. Pair your PC with your phone and they sync directly, with no account and no cloud.
```

## Description

```text
Agaric is a note-taking app for one person and their own devices. Write in today's page, turn a line into a task, link it to another page, and find it again later. Everything is kept in a database on your PC. There is no account, no server and no cloud copy.

It is for someone who thinks in outlines, keeps a daily journal, tracks tasks beside their notes, and wants a phone and a computer to hold the same notes without a subscription.

WHAT YOU CAN DO

Journal: a page for each day, shown as a day, a week, a month or one continuous stream.

Outline: every paragraph, heading or task is a block that nests, folds and drags. Edit one block at a time, or the whole page as one document.

Tasks: give any block a state, a priority, a due date and a repeat rule. The Agenda gathers the tasks of every page.

Links and tags: link pages with [[page]] and tag with #tag. Renaming breaks nothing, every page lists what links to it, and a graph shows how your pages connect.

Search: find words in every note, and narrow the results by tag, task state or date.

Capture: press Ctrl+Alt+N in any app to write a note without leaving it.

Files: attach files, see images in place, record voice notes, and highlight PDFs. Windows' own voice can read a page aloud.

Make it yours: light and dark, a choice of looks and themes, or your own stylesheet.

SYNC WITHOUT A SERVER

Pair your devices once, by QR code or a four-word passphrase, and they sync directly over your own network while Agaric is open on both. For devices on different networks there is an optional relay, run by a third party, which cannot read your notes. It is off until you turn it on.

YOUR NOTES STAY YOURS

Import Markdown, Org, and exports from other note apps. Export everything as Markdown files at any time, or keep a folder of Markdown files in step with your notes. Agaric has no telemetry and no ads, and it is free software (GPL-3.0-or-later).

WHAT IT DOES NOT DO

No cloud copy, so keep a second paired device or an export as your backup. No iPhone or iPad app. No shared notes: it is made for one person.

Agaric also runs on Android, Linux and macOS.
```

## Product features

One field each.

```text
A daily journal: day, week, month or one continuous stream
An outline of blocks that nest, fold and drag
Tasks with priorities, due dates and repeats, gathered in an Agenda
Page links and tags that survive a rename
Search in every note, with filters
Quick Capture from any app with Ctrl+Alt+N
Direct sync between your own devices, with no server
Markdown import and export
No account, no ads, no telemetry
```

## What's new in 1.1.0

At most 1,500 characters. Write it for each release and put its version in the heading, in every language: a release the heading does not name goes out without one.

```text
Before you update: let your devices sync once, then update all of them. A device with 1.1.0 and one with 1.0.12 or older do not sync with each other. After the update, an older Agaric no longer opens your notes.

NEW
- Three new looks, each light and dark: Spore print (the new default), Fly agaric and Foxfire. For the old look, choose Settings > Appearance > Look > Plain.
- Pick a theme, an accent colour and a typeface for your notes.
- Give a page an emoji as its icon.
- Drag a task to another day.
- A wide week has seven columns with each day's tasks.
- Change the state, priority, date and tag of several blocks at once.
- Move blocks to another page, and start a page from a template.
- Focus mode (F11) hides everything but your notes.
- Search ignores accents and can filter by last change.
- Guides for the journal, tasks, projects and more, in Settings > About.

BETTER
- Tick a task in any list. In task lists, change its date or priority in the row.
- Undo names what it took back and offers Redo.

FIXED
- Many fixes to sync, undo and saving: editing the same page on two devices keeps both sides' text in many cases where one was lost.
```

## Screenshots

`just pictures stores` takes them, into `ui-review-out/stores/`. In this order, each with its caption:

| File | Caption |
| --- | --- |
| `day.png` | Today's page, with the tasks of every other page beside it |
| `page.png` | A page: headings, nested blocks, tasks with dates, a tip and a table |
| `week.png` | The week in seven columns, each day with its first words and its tasks |
| `agenda.png` | The Agenda gathers the open tasks of every page, day by day |
| `month.png` | The month, with the first words of each day |
| `search.png` | Search finds a word in every note, grouped by page |
| `graph.png` | The graph shows how pages link to each other |
| `looks.png` | Two of the looks in one picture: Fly agaric in light, Foxfire in dark |

The page shows `day.png`, `page.png`, `week.png` and `looks.png`, the same ones in every language, so only those have a translated caption.

## German

### Short description

```text
Notizen, ein tägliches Journal und Aufgaben an einem Ort, gespeichert auf deinen eigenen Geräten. Kopple deinen PC mit deinem Handy, und beide synchronisieren sich direkt, ohne Konto und ohne Cloud.
```

### Description

```text
Agaric ist eine Notiz-App für eine Person und ihre eigenen Geräte. Schreib auf die heutige Seite, mach aus einer Zeile eine Aufgabe, verlinke sie mit einer anderen Seite und finde sie später wieder. Alles liegt in einer Datenbank auf deinem PC. Es gibt kein Konto, keinen Server und keine Kopie in der Cloud.

Agaric ist das Richtige für dich, wenn du in Gliederungen denkst, ein tägliches Journal führst, deine Aufgaben neben deinen Notizen im Blick behältst und ohne Abo auf Handy und Computer dieselben Notizen haben willst.

WAS DU MACHEN KANNST

Journal: eine Seite für jeden Tag, angezeigt als Tag, Woche, Monat oder fortlaufend.

Gliederung: Jeder Absatz, jede Überschrift und jede Aufgabe ist ein Block, den du verschachteln, einklappen und verschieben kannst. Bearbeite jeweils einen Block oder die ganze Seite als ein Dokument.

Aufgaben: Gib jedem Block einen Status, eine Priorität, ein Fälligkeitsdatum und eine Wiederholungsregel. Die Agenda sammelt die Aufgaben aller Seiten.

Links und Tags: Verlinke Seiten mit [[Seite]] und vergib Tags mit #tag. Umbenennen macht nichts kaputt, jede Seite listet auf, was auf sie verlinkt, und ein Graph zeigt, wie deine Seiten zusammenhängen.

Suche: Finde Wörter in allen Notizen und grenze die Treffer nach Tags, Aufgabenstatus oder Datum ein.

Schnellerfassung: Drücke in einer beliebigen App Ctrl+Alt+N und schreib eine Notiz, ohne die App zu verlassen.

Dateien: Hänge Dateien an, sieh dir Bilder direkt auf der Seite an, nimm Sprachnotizen auf und hebe Text in PDFs hervor. Die Sprachausgabe von Windows kann dir eine Seite vorlesen.

Dein Stil: hell und dunkel, Looks und Designs zur Wahl oder dein eigenes Stylesheet.

SYNCHRONISIEREN OHNE SERVER

Kopple deine Geräte einmal, per QR-Code oder mit einer Passphrase aus vier Wörtern, und sie synchronisieren sich direkt über dein eigenes Netzwerk, solange Agaric auf beiden geöffnet ist. Für Geräte in verschiedenen Netzwerken gibt es optional einen Relay-Server, den ein Drittanbieter betreibt und der deine Notizen nicht lesen kann. Er ist ausgeschaltet, bis du ihn einschaltest.

DEINE NOTIZEN GEHÖREN DIR

Importiere Markdown, Org und Exporte aus anderen Notiz-Apps. Exportiere jederzeit alles als Markdown-Dateien, oder halte einen Ordner mit Markdown-Dateien auf dem Stand deiner Notizen. Agaric hat keine Telemetrie und keine Werbung und ist freie Software (GPL-3.0-or-later).

WAS AGARIC NICHT MACHT

Keine Kopie in der Cloud: Nutze also ein zweites gekoppeltes Gerät oder einen Export als Backup. Keine App für iPhone oder iPad. Keine gemeinsamen Notizen: Agaric ist für eine Person gemacht.

Agaric läuft auch unter Android, Linux und macOS.
```

### Product features

```text
Ein tägliches Journal: Tag, Woche, Monat oder fortlaufend
Eine Gliederung aus Blöcken, die du verschachteln, einklappen und verschieben kannst
Aufgaben mit Prioritäten, Fälligkeitsdaten und Wiederholungen, gesammelt in einer Agenda
Seitenlinks und Tags, die ein Umbenennen überstehen
Suche in allen Notizen, mit Filtern
Schnellerfassung aus jeder App mit Ctrl+Alt+N
Direkte Synchronisierung zwischen deinen eigenen Geräten, ohne Server
Import und Export von Markdown
Kein Konto, keine Werbung, keine Telemetrie
```

### What's new in 1.1.0

```text
Vor dem Update: Synchronisiere deine Geräte einmal und aktualisiere dann alle. Ein Gerät mit 1.1.0 und eines mit 1.0.12 oder älter synchronisieren sich nicht miteinander. Nach dem Update öffnet ein älteres Agaric deine Notizen nicht mehr.

NEU
- Drei neue Looks, jeweils hell und dunkel: Sporenabdruck (der neue Standard), Fliegenpilz und Leuchtpilz. Den alten Look findest du unter Einstellungen > Darstellung > Aussehen > Schlicht.
- Wähle ein Design, eine Akzentfarbe und eine Schriftart für deine Notizen.
- Gib einer Seite ein Emoji als Symbol.
- Zieh eine Aufgabe auf einen anderen Tag.
- Im breiten Fenster hat die Woche sieben Spalten mit den Aufgaben jedes Tages.
- Ändere Status, Priorität, Datum und Tags mehrerer Blöcke auf einmal.
- Verschiebe Blöcke auf eine andere Seite und beginne eine Seite mit einer Vorlage.
- Der Fokusmodus (F11) blendet alles außer deinen Notizen aus.
- Die Suche ignoriert Akzente und kann nach der letzten Änderung filtern.
- Anleitungen zu Journal, Aufgaben, Projekten und mehr (auf Englisch) unter Einstellungen > Über.

BESSER
- Aufgaben lassen sich in jeder Liste abhaken. In Aufgabenlisten änderst du Datum oder Priorität direkt in der Zeile.
- „Rückgängig“ nennt, was zurückgenommen wurde, und bietet „Wiederholen“ an.

BEHOBEN
- Viele Korrekturen beim Synchronisieren, Rückgängigmachen und Speichern: Bearbeitest du dieselbe Seite auf zwei Geräten, bleiben beide Texte in vielen Fällen erhalten, in denen früher einer verloren ging.
```

### Screenshots

| File | Caption |
| --- | --- |
| `day.png` | Die heutige Seite, daneben die Aufgaben aller anderen Seiten |
| `page.png` | Eine Seite: Überschriften, verschachtelte Blöcke, Aufgaben mit Datum, ein Tipp und eine Tabelle |
| `week.png` | Die Woche in sieben Spalten, jeder Tag mit den ersten Wörtern seiner Notizen und seinen Aufgaben |
| `looks.png` | Zwei Looks in einem Bild: Fliegenpilz in Hell, Leuchtpilz in Dunkel |

## French

### Short description

```text
Vos notes, un journal quotidien et vos tâches au même endroit, conservés sur vos propres appareils. Associez votre PC et votre téléphone : ils se synchronisent directement, sans compte ni cloud.
```

### Description

```text
Agaric est une application de notes pour une seule personne et ses propres appareils. Écrivez dans la page du jour, transformez une ligne en tâche, liez-la à une autre page et retrouvez-la plus tard. Tout est conservé dans une base de données sur votre PC. Il n’y a ni compte, ni serveur, ni copie dans le cloud.

Agaric est fait pour vous si vous organisez vos idées sous forme de plan, tenez un journal quotidien, suivez vos tâches à côté de vos notes et voulez retrouver les mêmes notes sur votre téléphone et votre ordinateur, sans abonnement.

CE QUE VOUS POUVEZ FAIRE

Journal : une page pour chaque jour, avec un affichage par jour, par semaine, par mois ou en flux continu.

Plan : chaque paragraphe, titre ou tâche est un bloc que vous pouvez imbriquer, réduire et faire glisser. Modifiez un bloc à la fois, ou la page entière comme un seul document.

Tâches : donnez à n’importe quel bloc un état, une priorité, une date d’échéance et une règle de répétition. L’Agenda rassemble les tâches de toutes les pages.

Liens et étiquettes : liez des pages avec [[page]] et ajoutez une étiquette avec #étiquette. Renommer ne casse rien, chaque page affiche les liens qui y mènent, et un graphe montre comment vos pages sont reliées.

Recherche : trouvez des mots dans toutes vos notes et affinez les résultats par étiquette, état de tâche ou date.

Capture rapide : dans n’importe quelle application, appuyez sur Ctrl+Alt+N pour écrire une note sans quitter ce que vous faites.

Fichiers : joignez des fichiers, voyez les images dans la page, enregistrez des notes vocales et surlignez des PDF. La synthèse vocale de Windows peut lire une page à voix haute.

À votre goût : clair ou sombre, des habillages et des thèmes au choix, ou votre propre feuille de style.

SYNCHRONISER SANS SERVEUR

Associez vos appareils une seule fois, avec un code QR ou une phrase secrète de quatre mots, et ils se synchronisent directement sur votre propre réseau tant qu’Agaric est ouvert sur les deux appareils. Pour des appareils sur des réseaux différents, il existe un relais facultatif, géré par un tiers, qui ne peut pas lire vos notes. Il reste désactivé tant que vous ne l’activez pas.

VOS NOTES RESTENT À VOUS

Importez du Markdown, de l’Org et des exports d’autres applications de notes. Exportez tout en fichiers Markdown à tout moment, ou gardez un dossier de fichiers Markdown à jour avec vos notes. Agaric n’a ni télémétrie ni publicité, et c’est un logiciel libre (GPL-3.0-or-later).

CE QU’AGARIC NE FAIT PAS

Pas de copie dans le cloud : gardez donc un deuxième appareil associé ou un export comme sauvegarde. Pas d’application pour iPhone ou iPad. Pas de notes partagées : Agaric est conçu pour une seule personne.

Agaric fonctionne aussi sous Android, Linux et macOS.
```

### Product features

```text
Un journal quotidien : jour, semaine, mois ou flux continu
Un plan fait de blocs à imbriquer, réduire et faire glisser
Des tâches avec priorités, dates d’échéance et répétitions, réunies dans l’Agenda
Des liens entre pages et des étiquettes qui survivent à un changement de nom
La recherche dans toutes vos notes, avec des filtres
La capture rapide depuis n’importe quelle application avec Ctrl+Alt+N
La synchronisation directe entre vos propres appareils, sans serveur
L’import et l’export en Markdown
Pas de compte, pas de publicité, pas de télémétrie
```

### What's new in 1.1.0

```text
Avant la mise à jour : laissez vos appareils se synchroniser une fois, puis mettez-les tous à jour. La version 1.1.0 ne se synchronise ni avec la 1.0.12 ni avec les précédentes. Après la mise à jour, une version plus ancienne d’Agaric n’ouvre plus vos notes.

NOUVEAU
- Trois nouveaux habillages, chacun en clair et en sombre : Sporée (désormais par défaut), Amanite tue-mouches et Feu follet. Pour retrouver l’ancien : Paramètres > Apparence > Habillage > Sobre.
- Choisissez un thème, une couleur d’accentuation et une police pour vos notes.
- Donnez à une page un emoji pour icône.
- Faites glisser une tâche vers un autre jour.
- Dans une fenêtre large, la semaine a sept colonnes, avec les tâches de chaque jour.
- Changez l’état, la priorité, la date et l’étiquette de plusieurs blocs à la fois.
- Déplacez des blocs vers une autre page et créez une page à partir d’un modèle.
- Le mode concentration (F11) masque tout sauf vos notes.
- La recherche ignore les accents et peut filtrer par dernière modification.
- Guides en anglais (journal, tâches, projets, etc.), dans Paramètres > À propos.

AMÉLIORÉ
- Cochez une tâche dans n’importe quelle liste. Dans les listes de tâches, changez sa date ou sa priorité sur la ligne.
- Annuler indique ce qui a été annulé et propose Rétablir.

CORRIGÉ
- Nombreuses corrections (synchronisation, annulation, enregistrement) : une page modifiée sur deux appareils conserve les deux textes dans bien des cas où l’un d’eux était perdu.
```

### Screenshots

| File | Caption |
| --- | --- |
| `day.png` | La page du jour, avec les tâches de toutes les autres pages à côté |
| `page.png` | Une page : des titres, des blocs imbriqués, des tâches datées, une astuce et un tableau |
| `week.png` | La semaine en sept colonnes, chaque jour avec ses premiers mots et ses tâches |
| `looks.png` | Deux des habillages sur une même image : Amanite tue-mouches en clair, Feu follet en sombre |

## Spanish

### Short description

```text
Notas, un diario y tareas en un solo lugar, y todo se guarda en tus propios dispositivos. Empareja tu PC con tu teléfono y se sincronizan directamente, sin cuenta ni nube.
```

### Description

```text
Agaric es una aplicación de notas para una sola persona y sus propios dispositivos. Escribe en la página de hoy, convierte una línea en tarea, enlázala con otra página y vuelve a encontrarla más tarde. Todo se guarda en una base de datos en tu PC. No hay cuenta, ni servidor, ni copia en la nube.

Es para ti si organizas tus ideas en esquemas, llevas un diario, gestionas tus tareas junto a tus notas y quieres tener las mismas notas en el teléfono y en el ordenador, sin suscripción.

QUÉ PUEDES HACER

Diario: una página para cada día, con vistas de día, semana, mes y flujo continuo.

Esquema: cada párrafo, encabezado o tarea es un bloque que puedes anidar, contraer y arrastrar. Edita un bloque cada vez o la página entera como un solo documento.

Tareas: asigna a cualquier bloque un estado, una prioridad, una fecha de vencimiento y una regla de repetición. La Agenda reúne las tareas de todas las páginas.

Enlaces y etiquetas: enlaza páginas con [[página]] y etiqueta con #etiqueta. Cambiar un nombre no rompe nada, cada página muestra qué enlaza con ella, y un grafo muestra cómo se conectan tus páginas.

Búsqueda: encuentra palabras en todas tus notas y acota los resultados por etiqueta, estado de la tarea o fecha.

Captura rápida: pulsa Ctrl+Alt+N en cualquier aplicación para escribir una nota sin salir de ella.

Archivos: adjunta archivos, mira las imágenes en la propia página, graba notas de voz y resalta texto en los PDF. La voz de Windows puede leerte una página en voz alta.

A tu gusto: claro y oscuro, varios aspectos y temas para elegir, o tu propia hoja de estilos.

SINCRONIZA SIN SERVIDOR

Empareja tus dispositivos una sola vez, con un código QR o una frase de contraseña de cuatro palabras, y se sincronizan directamente por tu propia red mientras Agaric esté abierto en ambos. Para dispositivos en redes distintas hay un servidor de retransmisión opcional, gestionado por un tercero, que no puede leer tus notas. Está desactivado hasta que lo actives.

TUS NOTAS SIGUEN SIENDO TUYAS

Importa Markdown, Org y exportaciones de otras aplicaciones de notas. Exporta todo como archivos Markdown cuando quieras, o mantén una carpeta de archivos Markdown al día con tus notas. Agaric no tiene telemetría ni anuncios, y es software libre (GPL-3.0-or-later).

LO QUE NO HACE

No hay copia en la nube, así que mantén un segundo dispositivo emparejado o guarda una exportación como copia de seguridad. No hay aplicación para iPhone ni iPad. No hay notas compartidas: Agaric está pensado para una sola persona.

Agaric también funciona en Android, Linux y macOS.
```

### Product features

```text
Un diario con vistas de día, semana, mes y flujo continuo
Un esquema de bloques que puedes anidar, contraer y arrastrar
Tareas con prioridades, fechas de vencimiento y repeticiones, reunidas en la Agenda
Etiquetas y enlaces entre páginas que no se rompen al cambiar un nombre
Búsqueda en todas las notas, con filtros
Captura rápida desde cualquier aplicación con Ctrl+Alt+N
Sincronización directa entre tus propios dispositivos, sin servidor
Importación y exportación en Markdown
Sin cuenta, sin anuncios, sin telemetría
```

### What's new in 1.1.0

```text
Antes de actualizar: deja que tus dispositivos se sincronicen una vez y después actualízalos todos. Un dispositivo con la 1.1.0 y otro con la 1.0.12 o anterior no se sincronizan entre sí. Después de la actualización, las versiones anteriores de Agaric ya no abrirán tus notas.

NUEVO
- Tres aspectos nuevos, cada uno en claro y oscuro: Esporada (el nuevo predeterminado), Matamoscas y Fuego fatuo. Para volver al anterior, elige Configuración > Apariencia > Aspecto > Sencillo.
- Elige un tema, un color de acento y un tipo de letra para tus notas.
- Ponle a una página un emoji como icono.
- Arrastra una tarea a otro día.
- En una ventana ancha, la semana tiene siete columnas con las tareas de cada día.
- Cambia el estado, la prioridad, la fecha y la etiqueta de varios bloques a la vez.
- Mueve bloques a otra página y empieza una página a partir de una plantilla.
- El modo de concentración (F11) oculta todo menos tus notas.
- La búsqueda ignora los acentos y permite filtrar por última edición.
- Guías sobre el diario, las tareas, los proyectos y más (en inglés), en Configuración > Acerca de.

MEJORADO
- Marca una tarea como hecha en cualquier lista. En las listas de tareas, cambia la fecha o la prioridad en la propia fila.
- Deshacer dice qué ha deshecho y ofrece Rehacer.

CORREGIDO
- Muchas correcciones al sincronizar, deshacer y guardar: al editar la misma página en dos dispositivos, se conservan ambos textos en muchos casos en los que antes se perdía uno.
```

### Screenshots

| File | Caption |
| --- | --- |
| `day.png` | La página de hoy, con las tareas de todas las demás páginas al lado |
| `page.png` | Una página: encabezados, bloques anidados, tareas con fecha, un consejo y una tabla |
| `week.png` | La semana en siete columnas, cada día con sus primeras palabras y sus tareas |
| `looks.png` | Dos de los aspectos en una sola imagen: Matamoscas en claro, Fuego fatuo en oscuro |
