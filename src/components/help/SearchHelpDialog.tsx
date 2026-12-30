/**
 * SearchHelpDialog — in-app reference for the search panel.
 *
 * Triggered by the `?` button in the search toolbar (wired up by the
 * panel itself; this component is a passive `open` / `onOpenChange`
 * sink so the parent owns trigger state).
 *
 * Three examples, then five sections: Filter syntax, Toggles, Regex
 * syntax, Boolean operators, and Tips. The prose is i18n'd via
 * t()/<Trans>, while monospace token identifiers (filter prefixes,
 * regex syntax) render verbatim as code.
 *
 * On a phone (`usePhoneLayout`) the dialog renders as a
 * bottom Sheet via `useDialogOrSheet('dialog')` — search is
 * reachable from the mobile search panel too. Both paths share the same
 * controlled `open` / `onOpenChange` API.
 */

import { CaseSensitive, Regex, WholeWord } from 'lucide-react'
import { Children } from 'react'
import { Trans, useTranslation } from 'react-i18next'

import { ShortcutKeys } from '@/components/common/ShortcutKeys'
import { DialogBody } from '@/components/ui/dialog'
import { Kbd } from '@/components/ui/kbd'
import { SectionHeading } from '@/components/ui/section-heading'
import { SheetBody } from '@/components/ui/sheet'
import { useDialogOrSheet } from '@/components/ui/use-dialog-or-sheet'
import { getShortcutKeys } from '@/lib/keyboard-config'

interface SearchHelpDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
}

/** Three searches to copy, and what each one finds. */
function Examples() {
  const { t } = useTranslation()
  return (
    <dl className="space-y-2 text-sm">
      <div>
        <dt className="font-mono">tag:#work state:TODO</dt>
        <dd className="text-muted-foreground">{t('search.help.examples.tagState')}</dd>
      </div>
      <div>
        <dt className="font-mono">"exact phrase"</dt>
        <dd className="text-muted-foreground">{t('search.help.examples.phrase')}</dd>
      </div>
      <div>
        <dt className="font-mono">state:none</dt>
        <dd className="text-muted-foreground">{t('search.help.examples.none')}</dd>
      </div>
    </dl>
  )
}

/** Filter syntax section body. */
function FilterSyntaxBody() {
  const { t } = useTranslation()
  const mono = <span className="font-mono" />
  return (
    <div className="text-muted-foreground text-sm space-y-2">
      <p>
        <Trans i18nKey="search.help.filter.intro" components={{ mono }} />
      </p>
      <table className="w-full text-sm [&_td]:py-1 [&_td]:align-top">
        <thead>
          <tr className="text-left">
            <th className="pr-3">{t('search.help.filter.col.token')}</th>
            <th>{t('search.help.filter.col.meaning')}</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td className="pr-3 font-mono">tag:#name</td>
            <td>{t('search.help.filter.cell.tagName')}</td>
          </tr>
          <tr>
            <td className="pr-3 font-mono">#name</td>
            <td>{t('search.help.filter.cell.bareTag')}</td>
          </tr>
          <tr>
            <td className="pr-3 font-mono">under:#name</td>
            <td>{t('search.help.filter.cell.underTag')}</td>
          </tr>
          <tr>
            <td className="pr-3 font-mono">not-tag:#name</td>
            <td>{t('search.help.filter.cell.notTag')}</td>
          </tr>
          <tr>
            <td className="pr-3 font-mono">path:GLOB</td>
            <td>{t('search.help.filter.cell.path')}</td>
          </tr>
          <tr>
            <td className="pr-3 font-mono">not-path:GLOB</td>
            <td>{t('search.help.filter.cell.notPath')}</td>
          </tr>
          <tr>
            <td className="pr-3 font-mono">state:VALUE</td>
            <td>{t('search.help.filter.cell.state')}</td>
          </tr>
          <tr>
            <td className="pr-3 font-mono">priority:VALUE</td>
            <td>{t('search.help.filter.cell.priority')}</td>
          </tr>
          <tr>
            <td className="pr-3 font-mono">due:RANGE</td>
            <td>{t('search.help.filter.cell.due')}</td>
          </tr>
          <tr>
            <td className="pr-3 font-mono">scheduled:RANGE</td>
            <td>{t('search.help.filter.cell.scheduled')}</td>
          </tr>
          <tr>
            <td className="pr-3 font-mono">edited:RANGE</td>
            <td>{t('search.help.filter.cell.edited')}</td>
          </tr>
          <tr>
            <td className="pr-3 font-mono">created:RANGE</td>
            <td>{t('search.help.filter.cell.created')}</td>
          </tr>
          <tr>
            <td className="pr-3 font-mono">prop:KEY=VALUE</td>
            <td>{t('search.help.filter.cell.prop')}</td>
          </tr>
          <tr>
            <td className="pr-3 font-mono">prop:KEY&gt;=VALUE</td>
            <td>{t('search.help.filter.cell.propCompare')}</td>
          </tr>
          <tr>
            <td className="pr-3 font-mono">not-prop:KEY=VALUE</td>
            <td>{t('search.help.filter.cell.notProp')}</td>
          </tr>
          <tr>
            <td className="pr-3 font-mono">block-type:VALUE</td>
            <td>{t('search.help.filter.cell.blockType')}</td>
          </tr>
          <tr>
            <td className="pr-3 font-mono">links-to:[[NAME]]</td>
            <td>{t('search.help.filter.cell.linksTo')}</td>
          </tr>
          <tr>
            <td className="pr-3 font-mono">linked-from:[[NAME]]</td>
            <td>{t('search.help.filter.cell.linkedFrom')}</td>
          </tr>
          <tr>
            <td className="pr-3 font-mono">"phrase"</td>
            <td>{t('search.help.filter.cell.phrase')}</td>
          </tr>
          <tr>
            <td className="pr-3 font-mono">AND / OR / NOT</td>
            <td>{t('search.help.filter.cell.boolean')}</td>
          </tr>
          <tr>
            <td className="pr-3 font-mono">OR / NOT / ( )</td>
            <td>{t('search.help.filter.cell.booleanFilters')}</td>
          </tr>
        </tbody>
      </table>
      <p>
        <Trans
          i18nKey="search.help.filter.datePredicates"
          components={{ mono, strong: <strong /> }}
        />
      </p>
      <p>
        <Trans
          i18nKey="search.help.filter.propertyFilters"
          components={{ mono, strong: <strong /> }}
        />
      </p>
      <p>
        <Trans
          i18nKey="search.help.filter.globs"
          components={{ mono, strong: <strong /> }}
          values={{ brace: '{a,b}' }}
        />
      </p>
      <p>{t('search.help.filter.examplesIntro')}</p>
      <ul className="list-disc pl-5">
        <li>
          <Trans i18nKey="search.help.filter.example.todo" components={{ mono }} />
        </li>
        <li>
          <Trans i18nKey="search.help.filter.example.meeting" components={{ mono }} />
        </li>
        <li>
          <Trans
            i18nKey="search.help.filter.example.brace"
            components={{ mono }}
            values={{ brace: '{Journal,Notes}' }}
          />
        </li>
      </ul>
    </div>
  )
}

/** Toggles section body. */
function TogglesBody() {
  const { t } = useTranslation()
  return (
    <div className="text-muted-foreground text-sm space-y-2">
      <p>{t('search.help.toggles.intro')}</p>
      <table className="w-full text-sm [&_td]:py-1 [&_td]:align-top">
        <thead>
          <tr className="text-left">
            <th className="pr-3">{t('search.help.toggles.col.icon')}</th>
            <th className="pr-3">{t('search.help.toggles.col.mode')}</th>
            <th>{t('search.help.toggles.col.notes')}</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td className="pr-3">
              <CaseSensitive className="h-4 w-4" aria-hidden="true" />
            </td>
            <td className="pr-3">{t('search.help.toggles.mode.caseSensitive')}</td>
            <td>{t('search.help.toggles.notes.caseSensitive')}</td>
          </tr>
          <tr>
            <td className="pr-3">
              <WholeWord className="h-4 w-4" aria-hidden="true" />
            </td>
            <td className="pr-3">{t('search.help.toggles.mode.wholeWord')}</td>
            <td>{t('search.help.toggles.notes.wholeWord')}</td>
          </tr>
          <tr>
            <td className="pr-3">
              <Regex className="h-4 w-4" aria-hidden="true" />
            </td>
            <td className="pr-3">{t('search.help.toggles.mode.regex')}</td>
            <td>{t('search.help.toggles.notes.regex')}</td>
          </tr>
        </tbody>
      </table>
    </div>
  )
}

/** Regex syntax section body. */
function RegexSyntaxBody() {
  const { t } = useTranslation()
  const mono = <span className="font-mono" />
  return (
    <div className="text-muted-foreground text-sm space-y-2">
      <p>
        <Trans i18nKey="search.help.regex.intro" components={{ mono }} />
      </p>
      <ul className="list-disc pl-5">
        <li>
          {/* Code tokens with angle brackets supplied verbatim so the Trans parser leaves them intact. */}
          <Trans
            i18nKey="search.help.regex.noLookaround"
            components={{
              strong: <strong />,
              m0: <span className="font-mono">(?=…)</span>,
              m1: <span className="font-mono">(?!…)</span>,
              m2: <span className="font-mono">(?&lt;=…)</span>,
              m3: <span className="font-mono">(?&lt;!…)</span>,
            }}
          />
        </li>
        <li>
          <Trans
            i18nKey="search.help.regex.noBackrefs"
            components={{
              strong: <strong />,
              m0: <span className="font-mono">\1</span>,
              m1: <span className="font-mono">\k&lt;name&gt;</span>,
            }}
          />
        </li>
        <li>
          <Trans
            i18nKey="search.help.regex.asciiBoundaries"
            components={{
              strong: <strong />,
              m0: <span className="font-mono">\b</span>,
              m1: <span className="font-mono">(?u:\b)</span>,
            }}
          />
        </li>
        <li>
          <Trans i18nKey="search.help.regex.inlineFlags" components={{ mono }} />
        </li>
      </ul>
      <p>
        <Trans i18nKey="search.help.regex.bypassesFts" components={{ mono, strong: <strong /> }} />
      </p>
      <p>
        <Trans
          i18nKey="search.help.regex.seeAlso"
          components={{
            keys: <ShortcutKeys keys={getShortcutKeys('findInPage')} />,
            // `lnk`, not `link`: `<link>` is a void element the Trans parser self-closes.
            lnk: (
              <a
                className="underline"
                href="https://docs.rs/regex/latest/regex/#syntax"
                target="_blank"
                rel="noreferrer"
                aria-label={t('search.help.regex.seeAlsoLinkLabel')}
              />
            ),
          }}
        />
      </p>
    </div>
  )
}

/** Boolean operators section body. */
function BooleanOperatorsBody() {
  const { t } = useTranslation()
  const mono = <span className="font-mono" />
  return (
    <div className="text-muted-foreground text-sm space-y-2">
      <p>{t('search.help.boolean.intro')}</p>
      <ul className="list-disc pl-5">
        <li>
          <Trans i18nKey="search.help.boolean.and" components={{ mono }} />
        </li>
        <li>
          <Trans i18nKey="search.help.boolean.or" components={{ mono }} />
        </li>
        <li>
          <Trans i18nKey="search.help.boolean.not" components={{ mono }} />
        </li>
      </ul>
      <p>
        <Trans i18nKey="search.help.boolean.phrases" components={{ mono }} />
      </p>
      <p>{t('search.help.boolean.regexNote')}</p>
    </div>
  )
}

/** A Trans `<kbd>` slot: the key the translation names, drawn by `Kbd`. */
function TransKbd({ children }: { children?: React.ReactNode }) {
  const keys = Children.toArray(children)
    .filter((child): child is string => typeof child === 'string')
    .join('')
  return <Kbd keys={keys} size="md" />
}

/** Tips section body. */
function TipsBody() {
  const { t } = useTranslation()
  // A standalone help key inside descriptive prose (not an interactive row),
  // so it stays readable to assistive tech; no blanket `aria-hidden`.
  const kbd = <TransKbd />
  return (
    <div className="text-muted-foreground text-sm space-y-2">
      <p>
        <Trans i18nKey="search.help.tips.recall" components={{ kbd, strong: <strong /> }} />
      </p>
      <ul className="list-disc pl-5">
        <li>{t('search.help.tips.dedupe')}</li>
        <li>{t('search.help.tips.perSpace')}</li>
        <li>{t('search.help.tips.dropdown')}</li>
        <li>{t('search.help.tips.clear')}</li>
      </ul>
    </div>
  )
}

export function SearchHelpDialog({ open, onOpenChange }: SearchHelpDialogProps) {
  const { t } = useTranslation()

  const parts = useDialogOrSheet('dialog')
  const { Root, Content, Header, Title, Description } = parts
  // Mobile bottom-sheet path uses the Sheet body primitive so
  // padding/scroll behaviour comes from the Sheet scaffolding rather than
  // Dialog's — matches QuickCaptureDialog / BugReportDialog.
  const Body = parts.isMobile ? SheetBody : DialogBody

  return (
    <Root open={open} onOpenChange={onOpenChange}>
      {/* Radix `Dialog.Title` owns the label id: it renders the `<h2>` with
          its own generated `titleId` and points `Content`'s `aria-labelledby`
          at it automatically. Passing an explicit `id` to `DialogTitle`
          OVERRODE that generated id, so Radix's own labelling broke and its
          `TitleWarning` (which looks up the generated id via
          `getElementById`) fired a "DialogContent requires a DialogTitle"
          console.error. Let Radix wire it — no manual id / aria-labelledby. */}
      <Content data-testid="search-help-dialog">
        <Header>
          <Title>{t('search.helpButtonLabel')}</Title>
          <Description>{t('search.help.description')}</Description>
        </Header>
        <Body>
          <Examples />
          {/* Filter syntax section (populated). */}
          <section aria-labelledby="search-help-filter-syntax">
            <SectionHeading level={3} id="search-help-filter-syntax" size="section">
              {t('search.help.section.filterSyntax')}
            </SectionHeading>
            <FilterSyntaxBody />
          </section>
          {/* Toggles. */}
          <section aria-labelledby="search-help-toggles">
            <SectionHeading level={3} id="search-help-toggles" size="section">
              {t('search.help.section.toggles')}
            </SectionHeading>
            <TogglesBody />
          </section>
          {/* Regex syntax. */}
          <section aria-labelledby="search-help-regex-syntax">
            <SectionHeading level={3} id="search-help-regex-syntax" size="section">
              {t('search.help.section.regexSyntax')}
            </SectionHeading>
            <RegexSyntaxBody />
          </section>
          {/* Boolean operators. */}
          <section aria-labelledby="search-help-boolean-operators">
            <SectionHeading level={3} id="search-help-boolean-operators" size="section">
              {t('search.help.section.booleanOperators')}
            </SectionHeading>
            <BooleanOperatorsBody />
          </section>
          {/* Tips. */}
          <section aria-labelledby="search-help-tips">
            <SectionHeading level={3} id="search-help-tips" size="section">
              {t('search.help.section.tips')}
            </SectionHeading>
            <TipsBody />
          </section>
        </Body>
      </Content>
    </Root>
  )
}
