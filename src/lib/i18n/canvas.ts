/**
 * i18n namespace: canvas
 *
 * Flat dotted keys merged into the `en.translation` resource
 * by `src/lib/i18n/index.ts`. Do not import this file directly
 * from app code; use `t('namespace.key')` via the index.
 */

export const canvas: Record<string, string> = {
  // Translators: Canvas page, a page shown as a board of cards that pans and zooms. "Canvas" is the
  // option of the "Editing mode" switch that shows the board, beside Blocks and Page. "Cards of
  // {{title}}" is the board's screen-reader name (aria-label), {{title}} the page's title, and
  // "canvas" the kind of thing it is (aria-roledescription), read out after the name. "No cards
  // yet" and its hint show on a canvas page with no blocks; on a phone, which cannot add cards,
  // the second hint shows, where "Blocks" is the switch option, so use the same word. "Add
  // card" names the button that adds a card in the middle of the view. "Zoom to 100%" names the
  // button and the shortcut that show the cards at their real size; a key follows it in
  // parentheses, so it has none of its own. "View as canvas" is the same option as a "Page
  // actions" menu item on phones. The rest are error toasts: the cards the user moved, resized,
  // connected or added were not saved, {{reason}} the error's own sentence; the page was not made a
  // canvas, or not turned back from one; and a move that was not started because more than {{max}}
  // cards (a number) were selected. "Page is now a canvas" and "Page is no longer a canvas" are
  // screen-reader announcements once the page has been turned into a canvas, or back.
  'pageMode.canvas': 'Canvas',
  'pageMode.viewAsCanvas': 'View as canvas',
  'canvas.label': 'Cards of {{title}}',
  'canvas.roleDescription': 'canvas',
  'canvas.empty': 'No cards yet',
  'canvas.zoomActual': 'Zoom to 100%',
  'canvas.emptyHint': 'Double-click anywhere to add a card.',
  'canvas.emptyHintTouch':
    'Each top-level block of this page is a card. Add one in the Blocks view.',
  'canvas.addCard': 'Add card',
  // Translators: tooltip on the small dot at the middle of each side of a hovered or selected
  // canvas card.
  'canvas.dotHint': 'Click to add a connected card · Drag to connect',
  'canvas.moveFailed': 'The cards were not moved: {{reason}}',
  'canvas.resizeFailed': 'The card was not resized: {{reason}}',
  'canvas.connectFailed': 'The cards were not connected: {{reason}}',
  'canvas.createFailed': 'The card was not added: {{reason}}',
  'canvas.turnOnFailed': 'The page was not made a canvas: {{reason}}',
  'canvas.turnOffFailed': 'The page is still a canvas: {{reason}}',
  'canvas.turnedOn': 'Page is now a canvas',
  'canvas.turnedOff': 'Page is no longer a canvas',
  'canvas.moveTooMany': 'Too many cards to move at once: select {{max}} or fewer.',

  // Translators: Canvas page toolbar, which floats over the selected cards. "Card style" is the
  // toolbar's screen-reader name; "Card shape" and "Card color" name its two groups of choices,
  // the shapes being Rectangle, Ellipse and Diamond; "No color" is a button that takes a card's
  // color off. "More actions" names the button that opens a menu with "Edit text" (opens the
  // card's text for editing), "Open in Blocks view" (shows the page as its list of blocks, the
  // view its Canvas | Blocks | Page switch calls Blocks, at this card's block) and "Delete", whose
  // hint line says what else it takes to the Trash. "Connect to…" opens, in the menu's place, a
  // search ("Search cards", "No cards found") of the page's other cards, joining this card to the
  // one chosen with a connector; "Connected" marks a card this card already has a connector to.
  // "Connections" lists this card's connectors, each named by the card at its other end: "To
  // {{name}}" runs from this card to {{name}}, "From {{name}}" from {{name}} to this card; "No
  // connections" when it has none. On a phone the toolbar holds one button instead, "Edit in Blocks
  // view", which shows the page as its list of blocks with this card's block open for editing.
  // Then two error toasts: the shape or color the user picked went back because it could not be
  // saved, {{reason}} the error's own sentence; and more cards were selected than one change of
  // shape or color can take, {{max}} a number. Last, a card's screen-reader description: its
  // shape, its color (a color name, or "no color", lowercase as it sits mid-sentence) and how many
  // connectors (lines to other cards) it has, {{count}} a number.
  'canvas.toolbarLabel': 'Card style',
  'canvas.shapeLabel': 'Card shape',
  'canvas.shape.rectangle': 'Rectangle',
  'canvas.shape.ellipse': 'Ellipse',
  'canvas.shape.diamond': 'Diamond',
  'canvas.colorLabel': 'Card color',
  'canvas.clearColor': 'No color',
  'canvas.moreActions': 'More actions',
  'canvas.editText': 'Edit text',
  'canvas.connectTo': 'Connect to…',
  'canvas.connections': 'Connections',
  'canvas.searchCards': 'Search cards',
  'canvas.noCardsFound': 'No cards found',
  'canvas.alreadyConnected': 'Connected',
  'canvas.connectionTo': 'To {{name}}',
  'canvas.connectionFrom': 'From {{name}}',
  'canvas.noConnections': 'No connections',
  'canvas.openInOutline': 'Open in Blocks view',
  'canvas.editInOutline': 'Edit in Blocks view',
  // Translators: a row of a card's menu on a touch screen, then the message it shows: from here each
  // tap on a card adds it to the selection.
  'canvas.selectMore': 'Select more',
  'canvas.selectMoreHint': 'Tap cards to add them. Tap empty canvas to finish.',
  'canvas.deleteHint': 'Moves the selected cards to the Trash, with any blocks nested under them',
  // Translators: "+2 nested" is a chip in a card's corner: how many blocks lie under its block in
  // the page. "Deleted with" is a toast after a card was deleted, those blocks along with it.
  'canvas.nested_one': '+{{count}} nested',
  'canvas.nested_other': '+{{count}} nested',
  'canvas.nestedDeleted_one': 'Deleted with {{count}} nested block',
  'canvas.nestedDeleted_other': 'Deleted with {{count}} nested blocks',
  'canvas.styleFailed': 'The cards were not restyled: {{reason}}',
  'canvas.styleTooMany': 'Too many cards to restyle at once: select {{max}} or fewer.',
  'canvas.colorNone': 'no color',
  'canvas.cardDescription_one': '{{shape}}, {{color}}, {{count}} connection',
  'canvas.cardDescription_other': '{{shape}}, {{color}}, {{count}} connections',

  // Translators: Canvas page toolbar for a selected connector (a line drawn from one card to
  // another). "Connector style" is the toolbar's screen-reader name. "Line" names the choice of
  // Solid, Dashed or Dotted; "Arrowheads" the choice of no arrows, an arrow at the end the line
  // points to, or arrows at both ends; "Connector color" its colors (the color names and "No color"
  // are shared with the card toolbar). "Label" is a button that opens a text field, named
  // "Connector label", for a short caption shown on the line. "Delete connector" removes the line,
  // not the cards. Then three error toasts: the look the user picked, the label they typed, or the
  // connector they deleted, came back because the change could not be saved; {{reason}} is the
  // error's own sentence.
  'canvas.connectorToolbarLabel': 'Connector style',
  'canvas.lineLabel': 'Line',
  'canvas.line.solid': 'Solid',
  'canvas.line.dashed': 'Dashed',
  'canvas.line.dotted': 'Dotted',
  'canvas.endsLabel': 'Arrowheads',
  'canvas.ends.none': 'No arrows',
  'canvas.ends.end': 'Arrow at the end',
  'canvas.ends.both': 'Arrows at both ends',
  'canvas.connectorColorLabel': 'Connector color',
  'canvas.labelConnector': 'Label',
  'canvas.connectorLabelField': 'Connector label',
  'canvas.deleteConnector': 'Delete connector',
  'canvas.connectorStyleFailed': 'The connector was not restyled: {{reason}}',
  'canvas.connectorLabelFailed': 'The connector label was not saved: {{reason}}',
  'canvas.disconnectFailed': 'The connector was not deleted: {{reason}}',

  // Translators: Canvas page, for a screen reader. "Empty card" names a card with no text (a
  // card's name is otherwise its first line). The rest are spoken after an action: {{name}} is a
  // card's name, {{count}} a number of cards, {{source}} and {{target}} the names of the cards a
  // connector (a line between two cards) runs from and to. "Moved", "resized" and "deleted" say
  // the change was made; a deleted card went to the Trash.
  'canvas.emptyCard': 'Empty card',
  'canvas.cardSelected': '{{name}} selected',
  'canvas.cardsSelected_one': '{{count}} card selected',
  'canvas.cardsSelected_other': '{{count}} cards selected',
  'canvas.cardsMoved_one': '{{count}} card moved',
  'canvas.cardsMoved_other': '{{count}} cards moved',
  'canvas.cardResized': '{{name}} resized',
  'canvas.cardsDeleted_one': '{{count}} card deleted',
  'canvas.cardsDeleted_other': '{{count}} cards deleted',
  'canvas.connectorSelected': 'Connector from {{source}} to {{target}} selected',
  'canvas.connectorDeleted': 'Connector from {{source}} to {{target}} deleted',
  'canvas.connectorAdded': 'Connector from {{source}} to {{target}} added',
}
