import { ExternalLink } from 'lucide-react'
import type React from 'react'
import { useTranslation } from 'react-i18next'

import { UnfitValueMark } from '@/components/properties/UnfitValueMark'
import { badgeVariants } from '@/components/ui/badge'
import { IconButton } from '@/components/ui/icon-button'
import { TruncatedText } from '@/components/ui/truncated-text'
import { openUrl } from '@/lib/open-url'
import { BUILTIN_PROPERTY_ICONS, formatPropertyName } from '@/lib/property-utils'
import { isLinkablePropertyUrl } from '@/lib/url-validation'
import { cn } from '@/lib/utils'

/**
 * Cuts a text to its box sideways only: at the chip's line height of 1, the
 * `overflow: hidden` of `truncate` would cut the descenders too.
 */
const CUT_CLASS = 'block overflow-x-clip overflow-y-visible'

interface PropertyChipProps {
  propKey: string
  value: string
  /** The value button's name when it does more than edit the value (a ref chip opens its target). */
  valueAriaLabel?: string | undefined
  className?: string
  onClick?: (() => void) | undefined
  onKeyClick?: (() => void) | undefined
  /** The value doesn't fit its key's definition: the chip carries a mark. */
  unfit?: boolean | undefined
}

/**
 * PropertyChip renders a pill with two independent interactive zones:
 *   - the key label (e.g. "Effort:") — opens the property-key rename flow
 *   - the value (e.g. "2h")         — opens the property-value edit flow
 *
 * The pill itself is a non-interactive `<div role="group">` wrapper. Each
 * zone is a real `<button>` sibling so both keep native keyboard semantics
 * Without producing a `<button>` nested inside a `<button>`.
 *
 * Event isolation: the wrapper has no click handler. Clicking the key
 * button fires `onKeyClick` only; clicking the value button fires
 * `onClick` only. Nothing bubbles between the two.
 *
 * Focus ring: the wrapper carries a `focus-within` ring so tabbing into
 * either inner button lights up the whole pill instead of two overlapping
 * rings.
 *
 * URL values: a value that parses as http/https/mailto gets a trailing
 * open-link control. The decision is made on the VALUE, not on the key's
 * declared `url` type — a chip carries no property definition, and fetching
 * one per chip would cost an IPC per rendered property. The value zone itself
 * stays the edit trigger, so a URL property is still editable from the chip.
 *
 * A value that doesn't fit: the caller, which holds the space's definitions,
 * passes `unfit`. The chip then wears the warning tone, its group
 * name says the value doesn't fit, and an `UnfitValueMark` after the value
 * opens the key's values that don't fit in Settings.
 *
 * Width: the chip stays in its column and under 28rem. A longer name or value
 * is cut, with the whole of it on hover; the mark and the open button keep theirs.
 *
 * Chrome: Badge's `property` tone via `badgeVariants()`: an
 * outline around `key: value`, no fill, so a property never reads as a tag;
 * the tighter gap is the chip's own.
 */
export function PropertyChip({
  propKey,
  value,
  valueAriaLabel,
  className,
  onClick,
  onKeyClick,
  unfit = false,
}: PropertyChipProps): React.ReactElement {
  const { t } = useTranslation()
  const Icon = BUILTIN_PROPERTY_ICONS[propKey]
  const displayName = formatPropertyName(propKey, t)
  const chipLabel = t('property.selectValue', { key: displayName, value })
  const groupLabel = unfit ? t('property.unfitChipLabel', { key: displayName, value }) : chipLabel

  const icon = Icon && (
    <Icon className="size-[calc(var(--agaric-font-size,1rem)*0.625)] shrink-0 coarse:size-[calc(var(--agaric-font-size,1rem)*0.75)]" />
  )
  const keyText = <TruncatedText className={CUT_CLASS}>{`${displayName}:`}</TruncatedText>
  const valueText = <TruncatedText className={CUT_CLASS}>{value}</TruncatedText>
  // The key is set apart from the value by weight: a fade (`opacity-60`) fails AA contrast.
  const keyLabel = onKeyClick ? (
    <button
      type="button"
      className={cn(
        'property-key-label max-w-48 shrink-0 font-normal hover:underline cursor-pointer rounded-sm',
        'focus-ring-visible',
        Icon && 'inline-flex items-center gap-0.5',
      )}
      // The chip lives outside the contenteditable, so a plain press
      // would blur the block's editor and end the edit. preventDefault on
      // mousedown keeps the editor focused, so the edit-key flow opens with the
      // caret where it was.
      onMouseDown={(e) => e.preventDefault()}
      onClick={onKeyClick}
      aria-label={t('property.editKeyLabel', { key: displayName })}
    >
      {icon}
      {keyText}
    </button>
  ) : (
    <span
      className={cn(
        'property-key-label max-w-48 shrink-0 font-normal',
        Icon && 'inline-flex items-center gap-0.5',
      )}
    >
      {icon}
      {keyText}
    </span>
  )

  const valueNode = onClick ? (
    <button
      type="button"
      className={cn(
        'property-chip-value min-w-0 cursor-pointer hover:underline rounded-sm touch-hit-area',
        'focus-ring-visible',
      )}
      // Keep the editor focused through the click, so the value-edit
      // flow opens with the caret where it was (see the key-label note above).
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      aria-label={valueAriaLabel ?? chipLabel}
    >
      {valueText}
    </button>
  ) : (
    <span className="property-chip-value min-w-0">{valueText}</span>
  )

  const openLinkLabel = t('pageProperty.openLinkLabel', { url: value })
  const openLink = isLinkablePropertyUrl(value) ? (
    <IconButton
      className="shrink-0"
      size="icon-xs"
      variant="ghost"
      tooltip={openLinkLabel}
      ariaLabel={openLinkLabel}
      // Keep editor focus on click (see the key-label note above).
      onMouseDown={(e) => e.preventDefault()}
      onClick={(e) => {
        // `StaticBlock.handleOuterClick` focuses the block on any bubbled
        // click; opening a link must not move the roving editor there.
        e.stopPropagation()
        // The predicate tolerates surrounding whitespace (the URL parser strips
        // it); the opener plugin's URL scope does not.
        void openUrl(value.trim())
      }}
    >
      <ExternalLink aria-hidden="true" />
    </IconButton>
  ) : null

  return (
    <div
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- one property chip (its key, value and buttons) styled as a Badge, not a group of form controls, so <fieldset> does not fit
      role="group"
      aria-label={groupLabel}
      className={cn(
        badgeVariants({ tone: 'property' }),
        'property-chip min-w-0 max-w-[min(100%,28rem)] h-(--block-chip-height) py-0 gap-0.5 text-block-chip leading-none select-none',
        unfit && 'border-alert-warning-border bg-alert-warning text-alert-warning-foreground',
        'focus-within:ring-[3px] focus-within:ring-ring',
        onClick &&
          (unfit
            ? 'hover:bg-alert-warning/80 transition-colors'
            : 'hover:bg-accent/50 active:bg-accent/70 transition-colors'),
        className,
      )}
      data-testid="property-chip"
      data-property-chip={propKey}
    >
      {keyLabel}
      {valueNode}
      {unfit && <UnfitValueMark propKey={propKey} value={value} />}
      {openLink}
    </div>
  )
}
