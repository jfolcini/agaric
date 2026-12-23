import type React from 'react'

import { useTheme } from '@/hooks/useTheme'
import { type EmptyScreen, LOOKS } from '@/lib/looks'
import { cn } from '@/lib/utils'

/**
 * Element used to render the message. Defaults to `h2`.
 *
 * Use a lower heading level (`h3`–`h6`) when the EmptyState is nested under an
 * existing heading, or a non-heading element (`p`) when the surface already owns
 * its heading and an additional heading would skip levels / flatten the outline.
 */
type EmptyStateHeadingLevel = 'h2' | 'h3' | 'h4' | 'h5' | 'h6' | 'p'

interface EmptyStateProps {
  icon?: React.ComponentType<Record<string, unknown>> | undefined
  /** The screen this fills: a look with a drawing for it shows that in place of the icon. */
  picture?: EmptyScreen | undefined
  message: string
  description?: string | undefined
  action?: React.ReactNode | undefined
  compact?: boolean | undefined
  /**
   * Element used to render the message. Defaults to `h2` to preserve existing
   * behavior. Pass a lower heading level or `p` to avoid heading-order
   * violations when the EmptyState sits under an existing heading.
   */
  headingLevel?: EmptyStateHeadingLevel | undefined
}

function EmptyStateIcon({
  icon: Icon,
  compact,
}: Pick<EmptyStateProps, 'icon' | 'compact'>): React.ReactElement | null {
  if (!Icon) return null
  return (
    <div
      className={cn(
        'mx-auto mb-3 flex items-center justify-center rounded-full bg-muted',
        compact ? 'size-10 [&>svg]:size-5' : 'size-12 [&>svg]:size-6',
      )}
    >
      <Icon />
    </div>
  )
}

function EmptyStatePicture({
  screen,
  ...icon
}: Pick<EmptyStateProps, 'icon' | 'compact'> & { screen: EmptyScreen }): React.ReactElement {
  const svg = LOOKS[useTheme().look].empty?.[screen]
  if (svg === undefined) return <EmptyStateIcon {...icon} />
  return (
    <div
      data-empty-picture={screen}
      className="mx-auto mb-3 w-44"
      // Our own file, not a user's.
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  )
}

export function EmptyState({
  icon,
  picture,
  message,
  description,
  action,
  compact,
  headingLevel = 'h2',
}: EmptyStateProps): React.ReactElement {
  const Heading = headingLevel
  return (
    <section
      aria-label={message}
      className={cn('text-center text-sm text-muted-foreground', compact ? 'p-6' : 'p-8')}
    >
      {picture ? (
        <EmptyStatePicture screen={picture} icon={icon} compact={compact} />
      ) : (
        <EmptyStateIcon icon={icon} compact={compact} />
      )}
      <Heading className="text-sm font-medium">{message}</Heading>
      {description && <p className="mt-1">{description}</p>}
      {action && (
        <div
          data-slot="empty-state-action"
          className="mt-3 flex flex-wrap items-center justify-center gap-2 text-foreground"
        >
          {action}
        </div>
      )}
    </section>
  )
}
