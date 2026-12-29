<!-- markdownlint-disable MD060 -->
# Agaric UX Baseline

Rules and conventions for building UI in this project.
Agent-targeted: every section answers "what do I need to know at point of edit?".
Self-contained.
Companion to `docs/UI-MAP.md` (vocabulary + surface tree) and `AGENTS.md § Frontend Development Guidelines` (architectural invariants).

## Quickstart

Three rules dominate everything below:

1. **Tokens, not literals.**
   Colours go through OKLCH semantic tokens in `src/index.css`.
   Durations and easings go through `--duration-*` / `--ease-*`.
   No `text-gray-500`, no `200ms`.
2. **i18n everything.**
   Every user-visible string passes through `t()` — including toast text, `aria-label`, empty states, and `announce()` calls.
   Keys live in `src/lib/i18n/{namespace}.ts`.
3. **44 px touch floor.**
   Every interactive element takes a 44 px target on a coarse pointer.
   A ghost or link icon button paints it: it fills only on hover, and the phone header and toolbars are laid out on its box.
   A text input, a framed icon button, every text button size, a select trigger and a segmented toggle paint one 36 px height on a coarse pointer, as on desktop by default, a switch a 24 px track, and a chip or a chip's × its desktop size, and each but the input gets the rest from `touch-hit-area`, an invisible 44 px box centred on it: a row of 44 px slabs around 14 px labels looked bloated, and buttons of three heights looked noisy (#7040, #7165).
   An input can carry no hit area, so on touch it gives up 8 px of tap height to line up with the buttons beside it.
   A hand-built control that paints its whole target takes `touch-target` (`min-height` and `min-width` of `--touch-target` on a coarse pointer), or `coarse:min-h-(--touch-target)` for the height alone.
   Neighbours narrower than 44 px keep 8 px apart, or their hit areas overlap and a tap at one's edge lands on the other; a crowded touch row gets a hit-test spec (`e2e/filter-bar-layout.spec.ts`, "each control takes the taps on its own face").
   On a fine pointer text buttons come in three heights, `xs` 28, `sm` 32 and `default` 36 px; a call site does not set its own.
   Enforced in `Button`, `Input`, `SelectTrigger`, `Switch` and `ToggleGroup`.
   The `max-sm:` divergence on inline indicators is documented in `docs/UI-MAP.md` § Mobile/a11y.
   Chips inside block text keep their drawn size, where a taller hit area would take taps and caret placement from the lines above and below; a tag chip in a list row reaches 44 px in height through `touch-hit-area`, laid under the row's own text and chips so that where the text wraps, a tap on another line reaches that line (#6532).
   The date chip and the calendar button under a task's title are the exception to the 44 px height, decided by the maintainer on 2026-12-22: 44 px wide, but 32 px tall and downwards only (`touch-hit-below`). Centred, or any taller, they took the taps on the title above or on the next row's.

Source layout:

| Where                          | What lives there                                                                                                |
| --- | --- |
| `src/components/ui/`           | shadcn-style primitives. Check here first before building anything new.                                         |
| `src/components/`              | Domain components.                                                                                              |
| `src/components/<Feature>/`    | Per-feature sub-component directories (e.g. `FormattingToolbar/`, `properties/PropertyRowEditor/`, `settings/SpacesTab/`).  |
| `src/editor/`                  | TipTap extensions, nodes, marks, plugins.                                                                       |
| `src/hooks/`                   | Reusable hooks. Slash-command logic lives under `src/components/block-tree/use-block-slash-commands/`.                             |
| `src/stores/`                  | Zustand stores, one per concern. Per-page stores use the factory + context pattern.                             |
| `src/lib/i18n/`                | One file per namespace; export `t` via `src/lib/i18n/index.ts`.                                                 |
| `src/lib/keyboard-config/`     | Shortcut catalog (`catalog.ts`), matcher (`match.ts`), storage (`storage.ts`), TipTap binding (`tiptap.ts`).    |
| `src/lib/announcer.ts`         | `aria-live` singleton.                                                                                          |
| `src/lib/notify.ts`            | Toast wrapper around sonner.                                                                                    |

## Topics

Each topic has its own file:

- [Design tokens](ux/design-tokens.md)
- [Accessibility](ux/accessibility.md)
- [Keyboard model](ux/keyboard-model.md)
- [State, undo, optimism, multi-select](ux/state.md)
- [Editor architecture](ux/editor.md)
- [UI primitives & shared components](ux/components.md)
- [Conventional patterns](ux/patterns.md)
- [App-specific features](ux/app-features.md)
- [i18n](ux/i18n.md)

## Touch & responsive

See [ux/touch.md](ux/touch.md).

## Quality checklist

Before shipping any UI change:

1. **Touch** — all interactive elements ≥ 44 px on coarse pointers.
2. **Keyboard** — every action reachable, focus visible, Escape closes overlays.
3. **ARIA** — roles + labels + states on every custom interactive component.
4. **Screen reader** — `announce()` on state changes not visible to AT.
5. **Focus restore** — auto-focus on overlay open, restore on close.
6. **Hover + active** — both states on every enabled element.
7. **Pointer events** — `onPointerDown`, never `onMouse*`.
8. **Reduced motion** — JS-driven animations call `shouldReduceMotion()` manually.
9. **High contrast** — respect `prefers-contrast: more`.
10. **Dark mode** — every colour uses a semantic token.
11. **Responsive** — test mobile breakpoint + safe-area + virtual keyboard.
12. **Error feedback** — no silent catches, specific toast messages, inline validation.
13. **Empty state** — meaningful CTA, context-aware.
14. **Loading state** — skeleton or spinner, `aria-busy`.
15. **Semantic HTML** — `<button>`, `<ul>/<li>`, `<label>` for forms.
16. **Tokens only** — no `text-gray-500`, no `200ms`.
17. **`data-editor-portal`** — every new overlay anchored from inside the editor sets it.
18. **i18n** — every visible string passes through `t()`.
19. **`axe(container)` audit** — new component tests include the axe call.

## Pitfalls

The non-obvious ones — duplicates of rules stated above are intentionally omitted.

- **`outline-hidden`, not `outline-none`.**
  The latter conflicts with `focus-visible:outline-1`.
- **Hover-only affordances** don't work on touch.
  Use always-visible or long-press / context menu.
- **Hover-reveal buttons block clicks underneath** when `opacity-0` — toggle `pointer-events-{none,auto}` on every visibility trigger.
- **Map merge order.**
  `new Map([...stale, ...fresh])` — fresh must spread last so it wins on conflict.
- **Property type initialisation must be type-aware.**
  Use `buildInitParams()` in `property-save-utils.ts`.
  It returns `null` for every definition `opensDraftRow()` names (text / select / url / ref, and any definition that holds several values), which have no valid empty initializer, so the caller opens a draft row instead of sending `valueText: ''`, a null ref or a scalar where a list belongs, which the backend refuses.
- **A filter picker searches by name and emits what its surface's filter takes.**
  Some filters take a name, others an id (the Pages and backlinks tag filters take the tag's id, via `TagSearchList`); the user never types or sees a ULID.
- **SVG interactive elements need explicit keyboard support.**
  `tabindex="0"`, `role="button"`, `keydown` handlers for Enter / Space.
  For touch, add an invisible larger hit area.
- **Dynamic `aria-label` on toggle buttons.**
  Expand/collapse icons change meaning; the label must reflect the current state.
- **Stale `selectedBlockIds`.**
  `remove()` clears the deleted block, `load()` clears all selections on page nav.
  Filter descendants before batch delete.
- **`setState` after unmount in React 18+ is silent**, not a defect.
  Don't add `isMountedRef` guards just to suppress something that doesn't happen.
  Only flag if the dropped update would leave incorrect *visible* state.

**Closing principle:** consistency over cleverness, mobile-first, accessible by default, never silently fail, tokens not literals, guard concurrency across every async gap.
