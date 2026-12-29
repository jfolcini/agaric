/**
 * i18n namespace: search — Spanish (`es`).
 *
 * Mirrors `src/lib/i18n/search.ts` key for key, in the same order.
 */

export const search: Record<string, string> = {
  'findInPage.toolbarLabel': 'Buscar en la página',
  'findInPage.inputPlaceholder': 'Buscar en la página…',
  'findInPage.inputLabel': 'Buscar en la página',
  'findInPage.previousMatch': 'Coincidencia anterior',
  'findInPage.nextMatch': 'Coincidencia siguiente',
  'findInPage.close': 'Cerrar',
  'findInPage.counter': '{{current}} de {{total}}',
  'findInPage.counterEmpty': '0 de 0',
  'findInPage.regexTooLong': 'El patrón es demasiado largo (máx. 1 KB).',
  'findInPage.regexInvalid': 'Expresión regular no válida: {{message}}',
  'findInPage.regexTooSlow': 'El patrón es demasiado lento — prueba una expresión más sencilla.',
  'findInPage.skippedLongPassages_one': '{{count}} pasaje largo omitido',
  'findInPage.skippedLongPassages_other': '{{count}} pasajes largos omitidos',
  'findInPage.toggleReplace': 'Reemplazar',
  'findInPage.replaceInputLabel': 'Reemplazar por',
  'findInPage.replacePlaceholder': 'Reemplazar por…',
  'findInPage.replaceOne': 'Reemplazar',
  'findInPage.replaceAll': 'Reemplazar todo',
  'findInPage.replacing': 'Reemplazando',
  'findInPage.replaceUnavailable': 'Reemplazar no está disponible en esta vista',
  'findInPage.unreplaceable_one':
    '{{count}} coincidencia está en un enlace, una etiqueta o una referencia a bloque y se dejará como está',
  'findInPage.unreplaceable_other':
    '{{count}} coincidencias están en un enlace, una etiqueta o una referencia a bloque y se dejarán como están',
  'findInPage.replaced_one': 'Se ha reemplazado {{count}} coincidencia',
  'findInPage.replaced_other': 'Se han reemplazado {{count}} coincidencias',
  'findInPage.replaceSkipped_one':
    '{{count}} en un enlace, una etiqueta o una referencia se ha dejado como está',
  'findInPage.replaceSkipped_other':
    '{{count}} en enlaces, etiquetas o referencias se han dejado como están',
  'findInPage.replaceFailed_one':
    'No se ha podido guardar: se ha detenido tras {{count}} reemplazo',
  'findInPage.replaceFailed_other':
    'No se ha podido guardar: se ha detenido tras {{count}} reemplazos',
  'headerSearch.label': 'Ir a…',
  'searchSheet.openButton': 'Buscar',
  'searchSheet.title': 'Buscar',
  'searchSheet.dialogDescription':
    'Busca en la página actual o en todas las páginas. Usa el selector de segmentos para cambiar el ámbito.',
  'searchSheet.segmentInPage': 'Esta página',
  'searchSheet.segmentAllPages': 'Todas las páginas',
  'searchSheet.emptyInPage': 'Aún no hay ninguna página abierta — prueba con Todas las páginas.',
  'searchSheet.emptyInPageSwitchCta': 'Cambiar a Todas las páginas',
  'searchSheet.escalateCtaHint': 'Abrir la búsqueda completa',
  'searchSheet.escalateCtaTitle': 'Filtros y regex',
  'searchSheet.escalateLabel': 'Abrir la búsqueda completa para filtros, regex e historial',
  'searchSheet.scopePinHint': 'Mantén pulsado un ámbito para fijarlo como predeterminado',
  'searchSheet.scopePinnedBadge': 'Predeterminado fijado',
  'searchSheet.recentSearchesTitle': 'Búsquedas recientes',
  'searchSheet.recentSearchesClear': 'Borrar',
  'searchSheet.recentSearchRunLabel': 'Volver a buscar “{{term}}”',
  'search.parentPage': 'en: {{title}}',
  'search.failed': 'No se ha podido buscar',
  'search.loadResultsFailed': 'No se han podido cargar los resultados de búsqueda',
  'search.noParentPage': 'Este bloque no pertenece a ninguna página',
  'search.searchPlaceholder': 'Buscar bloques...',
  'search.searchPlaceholderRegex': 'Buscar con una expresión regular...',
  'search.searchLabel': 'Buscar bloques',
  'search.regexModeHint':
    'El texto libre se compara como expresión regular. Los filtros como tag: y path: se siguen aplicando.',
  'search.recentTitle': 'Recientes',
  'search.noResultsHeadline': 'Sin resultados',
  'search.noResultsFound':
    'No se han encontrado resultados. Prueba con otras palabras clave o revisa la ortografía.',
  'search.noResultsRegexScope':
    'No hay coincidencias en el rango analizado. La búsqueda con expresiones regulares solo analiza tus bloques más recientes, así que las coincidencias más antiguas no se revisan — añade un filtro tag: o path: para acotar el análisis.',
  'search.regexScopeNotice':
    'La búsqueda con expresiones regulares solo analiza tus bloques más recientes. No se incluyen las coincidencias de bloques más antiguos — añade un filtro tag: o path: para acotar el análisis.',
  'search.clearFilters': 'Quitar filtros',
  'search.loadingMessage': 'Cargando...',
  'search.loadMoreButton': 'Cargar más',
  'search.resultsCount_one': 'Se ha encontrado {{count}} resultado',
  'search.resultsCount_other': 'Se han encontrado {{count}} resultados',
  'search.statusNoResults': 'Sin resultados',
  'search.statusCleared': 'Búsqueda borrada',
  'search.filtersActive': 'Filtros activos',
  'search.filterCategory.tag': 'Etiqueta',
  'search.filterCategory.pathInclude': 'Ruta de página (incluir)',
  'search.filterCategory.pathExclude': 'Ruta de página (excluir)',
  'search.filterCategory.state': 'Estado',
  'search.filterCategory.priority': 'Prioridad',
  'search.filterCategory.due': 'Fecha de vencimiento',
  'search.filterCategory.scheduled': 'Fecha programada',
  'search.filterCategory.lastEdited': 'Última edición',
  'search.filterCategory.prop': 'Propiedad',
  'search.filterCategoryTip': 'Escribe `tag:` o `path:` directamente para saltarte este menú',
  'search.removeFilter': 'Quitar el filtro {{token}}',
  'search.autocompleteListLabel': 'Sugerencias de filtros',
  'search.invalidGlob': '{{message}}',
  'search.invalidFilter': 'Filtro no válido',
  'search.invalidFilterWithError': 'Filtro no válido: {{label}} — {{error}}',
  'search.invalidFilterError': '{{label}}: {{error}}',
  'searchQuery.valueRequired': '{{prefix}} necesita un valor',
  'searchQuery.unknownState': "estado desconocido: '{{value}}'",
  'searchQuery.unknownPriority': "prioridad desconocida: '{{value}}'",
  'searchQuery.dateExpectedAfterOperator':
    "se esperaba YYYY-MM-DD tras '{{op}}', pero se ha recibido '{{rest}}'",
  'searchQuery.unknownDate': "fecha desconocida: '{{value}}'",
  'searchQuery.unknownEdited':
    "valor desconocido: '{{value}}'; usa today, this-week, this-month, older, un número de días (7d) o una fecha (2026-01-31, >=2026-01-01)",
  'searchQuery.propKeyValueRequired': '{{prefix}}: se necesita key=value',
  'searchQuery.propExpectedKeyEqualsValue': "{{prefix}}: se esperaba 'key=value'",
  'searchQuery.propKeyEmpty': '{{prefix}}: la clave no puede estar vacía',
  'searchQuery.propKeyParens': 'ninguna propiedad se llama {{key}}',
  'searchQuery.tagBesideUnder':
    'tag: y #tag no se pueden combinar con under:; usa under: para todas las etiquetas',
  'searchQuery.unbalancedParen': 'a este paréntesis le falta su pareja',
  'searchQuery.orMissingSide': 'OR necesita un filtro a cada lado',
  'searchQuery.textBesideFilterOr':
    'el texto libre no puede formar parte de un OR de filtros ni de un grupo de ellos; pon los filtros, o todas las palabras, entre sus propios paréntesis',
  'searchQuery.wordGroupNotAlone':
    'las palabras entre paréntesis deben ser todas las palabras de la consulta',
  'searchQuery.notBeforeWords': 'NOT no puede negar palabras entre paréntesis',
  'searchQuery.relatedNeedsQuery':
    "escribe un filtro entre paréntesis después de '{{word}}:', como {{word}}:(tag:#client)",
  'searchQuery.wordsInRelated': "'{{words}}' no es un filtro, y {{word}}:(…) solo admite filtros",
  'searchQuery.relatedNotInSearch':
    '{{word}}:(…) funciona en un bloque de consulta, no en el cuadro de búsqueda',
  'searchQuery.thisPageNotInSearch':
    'this-page funciona en un bloque de consulta, no en el cuadro de búsqueda',
  'searchQuery.unknownBlockType':
    "tipo de bloque desconocido '{{value}}': usa content, page, tag o todo",
  'searchQuery.pageExpected':
    "se esperaba una página entre [[corchetes dobles]] después de '{{prefix}}'",
  'searchQuery.orderedValueExpected':
    "'{{op}}' compara números y fechas YYYY-MM-DD, no '{{value}}'",
  'searchQuery.rangeInvalid':
    "'{{value}}' no es un intervalo: escribe dos números o dos fechas, primero el menor",
  'searchQuery.emptyGroup': 'paréntesis vacíos',
  'search.filterSyntaxIntro': 'Filtra con tag:#name o path:2026-01-*, o usa Añadir filtro.',
  'search.filterHelpKey': 'Pulsa ? para ver la ayuda.',
  'search.searchTags': 'Buscar etiquetas...',
  'search.searchPages': 'Buscar páginas...',
  'search.noTagsFound': 'No se han encontrado etiquetas',
  'search.moreTags': 'Hay más etiquetas. Escribe más del nombre para encontrarlas.',
  'search.filterHelper.matchMode': 'Modo de coincidencia',
  'search.filterHelper.include': 'Incluir',
  'search.filterHelper.exclude': 'Excluir',
  'search.filterHelper.stateValueLabel': 'Valor de estado',
  'search.filterHelper.priorityValueLabel': 'Valor de prioridad',
  'search.filterHelper.dateShapeLabel': 'Tipo de filtro de fecha',
  'search.filterHelper.dateShapeBucket': 'Rango con nombre',
  'search.filterHelper.dateShapeOp': 'Comparación',
  'search.filterHelper.dateBucketLabel': 'Rango de fechas con nombre',
  'search.filterHelper.dateOpLabel': 'Operador de comparación',
  'search.filterHelper.dateValueLabel': 'Fecha',
  'search.filterHelper.daysValueLabel': 'Número de días',
  'search.filterHelper.daysInvalid': 'Introduce un número entero de días, desde 1',
  'search.filterHelper.propKeyLabel': 'Clave de propiedad',
  'search.filterHelper.propValueLabel': 'Valor de propiedad',
  'search.filterHelper.propValuePlaceholder': 'valor',
  'search.filterHelper.propValueInvalid': 'El valor no puede contener comillas',
  'search.filterHelper.pathValueInvalid': 'Una ruta de página no puede contener comillas',
  'search.noPagesFound': 'No se han encontrado páginas',
  'search.aliasMatch': 'mediante el alias: {{alias}}',
  'search.aliasMatchRegion': 'Coincidencia de alias',
  'search.typing': 'Escribiendo…',
  'search.searching': 'Buscando…',
  'search.searchButton': 'Buscar',
  'search.resultsRegionLabel': 'Resultados de búsqueda',
  'search.matchCount_one': '{{count}} coincidencia en {{pages}}',
  'search.matchCount_other': '{{count}} coincidencias en {{pages}}',
  'search.pageCount_one': '{{count}} página',
  'search.pageCount_other': '{{count}} páginas',
  'search.matchCountInGroupSingular': '1 coincidencia',
  'search.matchCountInGroupPlural': '{{count}} coincidencias',
  'search.matchCountInGroupNameOnly': '1 coincidencia (en el nombre)',
  'search.helpButtonLabel': 'Ayuda de la búsqueda',
  'search.help.description': 'Encuentra texto en tus bloques y páginas.',
  'search.help.examples.tagState': 'Tareas pendientes con la etiqueta work.',
  'search.help.examples.phrase': 'Estas dos palabras, una junto a otra.',
  'search.help.examples.none': 'Líneas que no son tareas.',
  'search.help.section.filterSyntax': 'Sintaxis de filtros',
  'search.help.section.toggles': 'Botones de modo',
  'search.help.section.regexSyntax': 'Sintaxis de expresiones regulares',
  'search.help.section.booleanOperators': 'AND, OR, NOT',
  'search.help.section.tips': 'Consejos',
  'search.toggle.caseSensitive': 'Distinguir mayúsculas y minúsculas',
  'search.toggle.wholeWord': 'Palabra completa',
  'search.toggle.regex': 'Expresión regular',
  'search.toggle.toolbarLabel': 'Modos de búsqueda',
  'search.replace.toggle': 'Reemplazar en todas las páginas',
  'search.replace.blocks_one': '{{count}} bloque',
  'search.replace.blocks_other': '{{count}} bloques',
  'search.replace.pages_one': '{{count}} página',
  'search.replace.pages_other': '{{count}} páginas',
  'search.replace.run': 'Reemplazar en {{blocks}} de {{pages}}',
  'search.replace.runIdle': 'Reemplazar',
  'search.replace.confirmTitle': '¿Reemplazar en {{blocks}} de {{pages}}?',
  'search.replace.confirmBody':
    'Cada coincidencia marcada de “{{find}}” pasará a ser “{{replacement}}”.',
  'search.replace.confirmDelete': 'Cada coincidencia marcada de “{{find}}” se eliminará.',
  'search.replace.confirm': 'Reemplazar',
  'search.replace.tickPage': 'Reemplazar en {{pageTitle}}',
  'search.replace.loading': 'Buscando todas las coincidencias…',
  'search.replace.none': 'No hay nada que reemplazar',
  'search.replace.noRegex':
    'Reemplazar en todas las páginas no admite expresiones regulares. Desactiva el modo de expresión regular.',
  'search.replace.noText': 'Escribe el texto que quieres reemplazar en todas las páginas.',
  'search.replace.tooMany':
    'Coinciden demasiados bloques para reemplazarlos a la vez. Acota la búsqueda con un filtro o un texto más largo.',
  'search.replace.namesSkipped_one':
    '{{count}} título de página o nombre de etiqueta coincide y se dejará como está',
  'search.replace.namesSkipped_other':
    '{{count}} títulos de página o nombres de etiqueta coinciden y se dejarán como están',
  'search.replace.done': 'Se ha reemplazado en {{blocks}} de {{pages}}',
  'search.replace.changedSince_one':
    '{{count}} bloque ha cambiado desde la búsqueda y se ha dejado como estaba',
  'search.replace.changedSince_other':
    '{{count}} bloques han cambiado desde la búsqueda y se han dejado como estaban',
  'search.replace.failed': 'No se ha podido reemplazar. No se ha cambiado nada.',
  'search.replace.undoFailed': 'No se ha podido deshacer el reemplazo',
  'search.history.title': 'Búsquedas recientes',
  'search.history.empty': 'No hay búsquedas recientes',
  'search.history.clear': 'Borrar el historial',
  'search.history.entryLabel': 'Ejecutar búsqueda: {{query}}',
  'search.history.disable': 'Desactivar el historial de búsqueda',
  'search.history.enable': 'Activar el historial de búsqueda',
  'search.history.disabledNotice': 'El historial de búsqueda está desactivado',
  'search.filterGroupLabel': 'Filtro: {{value}}',
  'search.invalidRegex': '{{message}}',
  'search.statusError': 'La búsqueda ha fallado',
  'search.errorTitle': 'La búsqueda ha fallado',
  'search.errorBody': 'Algo ha salido mal al ejecutar la búsqueda. Inténtalo de nuevo.',
  'search.errorRetryButton': 'Reintentar',
  'search.cappedNotice': 'Se muestran los primeros resultados — afina la búsqueda para acotarlos.',
  'search.help.filter.intro':
    'Escribe filtros en el campo de búsqueda o añádelos con el botón <mono>Añadir filtro</mono>. Los resultados cumplen tus palabras y todos los filtros.',
  'search.help.filter.col.token': 'Escribes',
  'search.help.filter.col.meaning': 'Encuentra',
  'search.help.filter.cell.tagName':
    'Bloques con la etiqueta `name` o una anidada en ella (`name/sub`). Si la escribes dos veces, ambas etiquetas.',
  'search.help.filter.cell.bareTag': 'Lo mismo que tag:#name.',
  'search.help.filter.cell.underTag':
    'Lo mismo, y también los bloques que reciben la etiqueta de su página o de un bloque padre.',
  'search.help.filter.cell.notTag':
    'Los bloques que tag:#name no encuentra. Si lo escribes dos veces, los que no tienen ninguna de las dos.',
  'search.help.filter.cell.path':
    'En páginas cuyo nombre coincide, como Work/*. Con comas entre nombres, cualquiera de ellos.',
  'search.help.filter.cell.notPath': 'No en esas páginas.',
  'search.help.filter.cell.state':
    'Tareas en un estado: TODO, DOING, DONE, CANCELLED. none encuentra líneas que no son tareas. Si lo escribes dos veces, cualquiera de los dos.',
  'search.help.filter.cell.priority':
    'Una prioridad: 1, 2 o 3. none encuentra lo que no tiene prioridad. Si la escribes dos veces, cualquiera de las dos.',
  'search.help.filter.cell.due':
    'Vence entonces: today, this-week, overdue, …, un día (2026-01-01), a partir de un día (>=2026-01-01) o entre dos días (2026-01-01..2026-01-31).',
  'search.help.filter.cell.scheduled': 'Lo mismo, para el día en que está programada la tarea.',
  'search.help.filter.cell.edited':
    'Bloques cambiados por última vez entonces: today, this-week, this-month (las últimas 24 horas, 7 y 30 días), older (antes de eso), 7d, un día (2026-01-01) o a partir de un día (>=2026-01-01).',
  'search.help.filter.cell.created':
    'Bloques creados entonces: un día (2026-01-01), a partir de un día (>=2026-01-01) o entre dos días (2026-01-01..2026-01-31).',
  'search.help.filter.cell.prop':
    'Bloques cuya propiedad KEY es VALUE. Sin nada después del =, cualquier valor.',
  'search.help.filter.cell.propCompare':
    'El valor comparado: <, <=, >, >=, ~= (contiene) o ^= (empieza por). prop:KEY=1..5 es de 1 a 5, prop:KEY=[[NAME]] una página y prop:KEY=true una casilla marcada.',
  'search.help.filter.cell.notProp': 'Los bloques que prop: no encuentra.',
  'search.help.filter.cell.blockType':
    'page (página), tag (etiqueta) o content (cualquier otro bloque).',
  'search.help.filter.cell.linksTo': 'Bloques con un enlace a la página NAME.',
  'search.help.filter.cell.linkedFrom': 'Bloques a los que enlaza algo de la página NAME.',
  'search.help.filter.cell.phrase': 'Estas palabras exactas, en este orden.',
  'search.help.filter.cell.boolean': 'gatos OR perros, reunión NOT cancelada.',
  'search.help.filter.cell.booleanFilters':
    'También entre filtros: tag:#a OR tag:#b, NOT due:overdue, NOT (state:DONE OR tag:#b).',
  'search.help.filter.datePredicates':
    '<strong>Fechas</strong>: <mono>today</mono>, <mono>yesterday</mono>, <mono>overdue</mono>, <mono>this-week</mono>, <mono>this-month</mono>, <mono>next-week</mono>, <mono>older</mono> y <mono>none</mono>. Las semanas empiezan el día definido en el ajuste de inicio de semana.',
  'search.help.filter.propertyFilters':
    '<strong>Propiedades</strong>: <mono>prop:KEY=</mono> encuentra todos los bloques que tienen la propiedad. En el nombre de una propiedad <strong>cuentan las mayúsculas</strong>.',
  'search.help.filter.globs':
    '<strong>Nombres de página</strong>: las mayúsculas no cuentan. <mono>path:Journal</mono> encuentra Journal en cualquier parte del nombre. Con <mono>*</mono> (cualquier texto), <mono>?</mono> (un carácter) o <mono>[...]</mono> (uno de estos caracteres) tiene que coincidir el nombre entero. <mono>{{brace}}</mono> significa uno u otro.',
  'search.help.filter.examplesIntro': 'Más ejemplos:',
  'search.help.filter.example.todo':
    '<mono>TODO path:2026-01-* tag:#urgent</mono> — tareas TODO en páginas del diario de enero de 2026 con la etiqueta urgent.',
  'search.help.filter.example.meeting':
    '<mono>tag:#meeting not-path:Archive/**</mono> — reuniones fuera del archivo.',
  'search.help.filter.example.brace':
    '<mono>path:{{brace}}/*</mono> — coincide con páginas de Journal o de Notes.',
  'search.help.toggles.intro':
    'Tres botones junto al campo de búsqueda cambian cómo se busca. Tu elección se recuerda en este dispositivo.',
  'search.help.toggles.col.icon': 'Icono',
  'search.help.toggles.col.mode': 'Modo',
  'search.help.toggles.col.notes': 'Notas',
  'search.help.toggles.mode.caseSensitive': 'Distinguir mayúsculas y minúsculas',
  'search.help.toggles.mode.wholeWord': 'Palabra completa',
  'search.help.toggles.mode.regex': 'Expresión regular',
  'search.help.toggles.notes.caseSensitive': 'A y a cuentan como distintas.',
  'search.help.toggles.notes.wholeWord': 'Solo la palabra suelta: caf no encuentra café.',
  'search.help.toggles.notes.regex':
    'Busca por patrón: más lento. Los filtros como tag: y path: se siguen aplicando.',
  'search.help.regex.intro': 'Los patrones se escriben como en el lenguaje de programación Rust.',
  'search.help.regex.noLookaround':
    '<strong>Sin lookaround</strong>: no se admiten <m0/>, <m1/>, <m2/> ni <m3/>.',
  'search.help.regex.noBackrefs':
    '<strong>Sin referencias inversas</strong>: no se admiten <m0/> ni <m1/>.',
  'search.help.regex.asciiBoundaries':
    '<strong>Límites ASCII por defecto</strong>: <m0/> solo actúa entre caracteres de palabra ASCII. Usa <m1/> para límites de palabra Unicode.',
  'search.help.regex.inlineFlags':
    'Se admiten los modificadores en línea <mono>(?i)</mono> / <mono>(?m)</mono> / <mono>(?s)</mono> / <mono>(?x)</mono>.',
  'search.help.regex.bypassesFts':
    'Un patrón es <strong>más lento</strong> y solo busca en los bloques más recientes que cumplen los filtros, así que añadir un filtro ayuda. También ayuda decir dónde está la coincidencia: <mono>^foo</mono> (al principio), <mono>bar$</mono> (al final), <mono>\\bword\\b</mono> (una palabra suelta).',
  'search.help.regex.seeAlso':
    'Todo lo demás: <lnk>la sintaxis de regex de Rust</lnk>. La búsqueda en la página (<mono>Ctrl+F</mono>) lee los patrones como JavaScript, así que algunos solo funcionan en uno de los dos sitios.',
  'search.help.regex.seeAlsoLinkLabel': 'Documentación de la sintaxis de regex de Rust',
  'search.help.boolean.intro': 'Ponlos entre palabras, en mayúsculas o no:',
  'search.help.boolean.and':
    '<mono>AND</mono> encuentra ambas palabras. Es lo mismo que no escribir nada entre ellas.',
  'search.help.boolean.or':
    '<mono>OR</mono> encuentra una de las palabras: <mono>gatos OR perros</mono>.',
  'search.help.boolean.not':
    '<mono>NOT</mono> excluye la segunda palabra: <mono>reunión NOT cancelada</mono>.',
  'search.help.boolean.phrases':
    'Entre comillas también se encuentran palabras de una o dos letras: <mono>"plan B"</mono>.',
  'search.help.boolean.regexNote': 'No funcionan con Regex activado: entonces todo es el patrón.',
  'search.help.tips.recall':
    '<strong>Recupera consultas recientes con</strong> <kbd>↑</kbd> / <kbd>↓</kbd> cuando el campo está vacío; <kbd>Delete</kbd> quita del historial la consulta recuperada.',
  'search.help.tips.dedupe': 'Repetir una búsqueda la mueve al principio.',
  'search.help.tips.perSpace': 'Cada espacio recuerda sus propias búsquedas.',
  'search.help.tips.dropdown':
    'La lista muestra tus últimas 20 búsquedas. Si pasas de la más reciente, el campo se vacía.',
  'search.help.tips.clear':
    'El botón de debajo de la lista borra solo las búsquedas de este espacio.',
}
