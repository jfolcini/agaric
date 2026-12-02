import { memo } from 'react'

import type { CardData } from './scene'

// The card body both engines render. In the app this is RichContentRenderer for
// the static cards and the roving TipTap editor for the focused one.
export const CardBody = memo(({ data }: { data: CardData }) => (
  <>
    <div className="flex items-start gap-2">
      {data.todo && (
        <span
          className={
            data.todo === 'DONE'
              ? 'mt-0.5 shrink-0 rounded px-1.5 text-[11px] font-semibold bg-status-done text-status-done-foreground'
              : 'mt-0.5 shrink-0 rounded px-1.5 text-[11px] font-semibold bg-status-pending text-status-pending-foreground'
          }
        >
          {data.todo}
        </span>
      )}
      <h3 className="card-title text-sm font-semibold leading-snug">{data.title}</h3>
    </div>
    <p className="card-detail mt-1 text-[13px] leading-relaxed text-muted-foreground">
      {data.body}{' '}
      {data.link && (
        <span className="text-foreground underline decoration-dotted underline-offset-2">
          {data.link}
        </span>
      )}
    </p>
    {data.tags.length > 0 && (
      <div className="card-detail mt-2 flex flex-wrap gap-1">
        {data.tags.map((t) => (
          <span
            key={t}
            className="rounded-full bg-secondary px-2 py-0.5 text-[11px] text-secondary-foreground"
          >
            #{t}
          </span>
        ))}
      </div>
    )}
  </>
))
