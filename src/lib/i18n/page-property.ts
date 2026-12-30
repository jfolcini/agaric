/**
 * i18n namespace: page-property
 *
 * Flat dotted keys merged into the `en.translation` resource
 * by `src/lib/i18n/index.ts`. Do not import this file directly
 * from app code; use `t('namespace.key')` via the index.
 */

export const pageProperty: Record<string, string> = {
  // Translators: Properties of a page (and of a block, in the BlockPropertyDrawer side sheet):
  // error toasts. "Toggle properties" is the screen-reader name of the button that shows or hides
  // them.
  'pageProperty.loadFailed': 'Failed to load properties',
  'pageProperty.saveFailed': 'Failed to save property',
  'pageProperty.deleteFailed': 'Failed to delete property',
  'pageProperty.addFailed': 'Failed to add property',

  // Translators: "Properties" chip in the tags row under the page title (followed by the count),
  // also the title of the dialog it opens, and that dialog's description; the "Add property" picker: button and its aria-label (also the picker's title
  // on phones), the picker's screen-reader name, its search box, which also
  // takes a new name, and a button creating a property named {{name}} (the typed name).
  // addPropertyDisabledInfo = screen-reader label of the (i) button beside a disabled "Add
  // property" button that says why.
  'pageProperty.propertiesButton': 'Properties',
  'pageProperty.dialogDescription': 'The properties set on this page.',
  'pageProperty.addPropertyLabel': 'Add property',
  'pageProperty.addPropertyButton': 'Add property',
  'pageProperty.addPropertyDisabledInfo': 'Why properties cannot be added yet',
  'pageProperty.pickerLabel': 'Property picker',
  'pageProperty.searchPlaceholder': 'Find or create a property…',
  'pageProperty.searchLabel': 'Find or create a property',
  'pageProperty.createButton': 'Create "{{name}}"',

  // Translators: Add property picker, creating a new property: the "Value type" dropdown and its
  // options, lowercase as shown: text, number, date, choice (one of a list of options),
  // page (a link to another page), yes/no, url (web address). Then the button that
  // creates the property.
  'pageProperty.valueTypeLabel': 'Value type',
  'pageProperty.textType': 'text',
  'pageProperty.numberType': 'number',
  'pageProperty.dateType': 'date',
  'pageProperty.datetimeType': 'date and time',
  'pageProperty.selectType': 'choice',
  'pageProperty.refType': 'page',
  'pageProperty.booleanType': 'yes/no',
  'pageProperty.urlType': 'url',
  'pageProperty.createDefinitionButton': 'Create property',

  // Translators: Property row editors (page properties, BlockPropertyDrawer, query result tables):
  // mostly screen-reader labels of fields and buttons. {{key}} = a property name, {{url}} = a web
  // address, {{option}} = one option of a select property. "—" (a dash) is the "no value" option of
  // a select; options are edited in a popover with a new-option input, an add button and
  // "Save options". The last string is a toast when the page list for a page-link property cannot
  // load.
  'pageProperty.updateOptionsFailed': 'Failed to update options',
  'pageProperty.valueLabel': '{{key}} value',
  'pageProperty.openLinkLabel': 'Open {{url}}',
  'pageProperty.emptyOption': '\u2014',
  'pageProperty.editOptionsLabel': 'Edit options for {{key}}',
  'pageProperty.removeOptionLabel': 'Remove option {{option}}',
  'pageProperty.newOptionPlaceholder': 'New option...',
  'pageProperty.newOptionLabel': 'New option value',
  'pageProperty.addOptionLabel': 'Add option',
  'pageProperty.saveOptionsButton': 'Save options',
  'pageProperty.deletePropertyLabel': 'Delete property {{key}}',
  'pageProperty.loadPagesFailed': 'Failed to load pages',

  // Translators: Error message shown in place of the page's property table when it fails to
  // display.
  'pageProperty.tableErrorBoundary': 'Failed to load properties.',
}
