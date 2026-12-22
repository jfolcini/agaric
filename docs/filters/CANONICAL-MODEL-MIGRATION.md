# Canonical filter model — migration record

> **Status: closed — a record, not a live plan.** Only the **Graph** surface
> consumes the canonical model at runtime. The source of truth for its scope is
> the header comment of
> [`src/lib/filters/model.ts`](../../src/lib/filters/model.ts); this file keeps
> the vocabulary map below and the rule for extending the model.

## The four vocabularies

The same user concept — *filter by tag / status / priority / property / date /
block-type* — is implemented across **four independent type vocabularies** and
**two unrelated builder interaction models**:

| # | Surface | File(s) | Vocabulary (TS type) | Interaction model | Emits / consumes |
|---|---------|---------|----------------------|-------------------|------------------|
| 1 | **Backlink builder** | `src/components/backlink-filter/AddFilterRow.tsx` (+ `categories/*`) | `BacklinkFilter` (`src/lib/bindings.ts`) | `<Select>` picks a category → inline form swaps in → Apply | `BacklinkFilter[]` → backlink query IPC |
| 2 | **Pages browser / advanced query / search-compound** | `src/components/PageBrowser/AddFilterPopover.tsx` | `FilterPrimitive` / `FilterExpr` (`src/lib/bindings.ts`) | Categorised **Add-Filter popover**: boolean facets add on click, value facets open an inline editor inside the popover | `FilterPrimitive` chips → advanced-query / pages IPC |
| 3 | **Graph view** | `src/components/graph/GraphFilterBar.tsx` | `GraphFilter` (`src/lib/graph-filters.ts`) | Popover + `<Select>` dimension picker → multi-checkbox value list → Apply | `GraphFilter[]` → **client-side** `applyGraphFilters`, persisted to localStorage |
| 4 | **Search query-string** | `src/components/SearchPanel/searchFilterParams.ts` (+ `src/lib/search-query/`) | `AstFilterProjection` → `SearchFilterParams` | Query-string **AST** (typed in a text box, parsed to chips) | `SearchFilterParams` (loose IPC fields) → FTS search IPC |

### Per-category support matrix (which surface offers which category)

| Category | Backlink (1) | Pages (2) | Graph (3) | Search (4) |
|----------|:---:|:---:|:---:|:---:|
| Tag (by id) | ✅ `HasTag` | — | ✅ `tag` | — |
| Tag (by name) | — | ✅ `Tag` | — | ✅ `tag:` |
| Tag prefix | ✅ `HasTagPrefix` | — | — | — |
| Status / state | ✅ `TodoState` | ✅ `State` (multi) | ✅ `status` (multi) | ✅ `state:` / `not-state:` |
| Priority | ✅ `Priority` | ✅ `Priority` | ✅ `priority` (multi) | ✅ `priority:` / `not-priority:` |
| Property | ✅ `PropertyText/Num/Date/IsSet/IsEmpty` | ✅ `HasProperty` | — | ✅ `prop:` / `not-prop:` |
| Due date | ✅ `DueDate` | ✅ `DueDate` | ✅ `hasDueDate` (bool) | ✅ `due:` |
| Scheduled | — | ✅ `Scheduled` | ✅ `hasScheduledDate` (bool) | ✅ `scheduled:` |
| Created range | ✅ `CreatedInRange` | ✅ `Created` | — | — |
| Last edited | — | ✅ `LastEdited` | — | ✅ `edited:` |
| Block type | ✅ `BlockType` | ✅ `BlockType` (multi) | — | — |
| Path glob | — | ✅ `PathGlob` | — | ✅ `path:` / `not-path:` |
| Source page | ✅ `SourcePage` | — | — | — |
| Space | — | ✅ `Space` | — | — |
| Contains / text | ✅ `Contains` | — | — | (FTS query itself) |
| Regex / case / whole-word | — | ✅ (`Regex`/`CaseSensitive`/`WholeWord`) | — | — |
| Links-to / linked-from | — | ✅ | — | — |
| Has-backlinks (bool) | — | — | ✅ `hasBacklinks` | — |
| Orphan / Stub / No-inbound | — | ✅ | — | — |
| Exclude templates | — | — | ✅ `excludeTemplates` | — |
| Exclude journal pages | — | ✅ (`PathGlob` exclude) | ✅ `excludeJournal` | — |
| Compound And/Or/Not | ✅ (wire) | ✅ `FilterExpr` | — (list AND) | — (field AND) |

**Key observation:** `FilterPrimitive` (surface 2) is the de-facto *unified
backend vocabulary* — its own doc comments note that backlink leaves "route to"
its shapes, and it is the most complete of the four. The canonical model is
therefore largely a **frontend mirror** of `FilterPrimitive`, widened to also
absorb the backlink-only (`tagPrefix`, `sourcePage`, `contains`) and graph-only
(`hasBacklinks`, `excludeTemplates`, `excludeJournal`) categories.

### Shared pieces (build on these, don't re-invent)

- `src/components/filters/forms/` — `FilterValueSelect` (parametrised
  single-select) + `stateVocabulary.ts`, the *single* canonical task-state value
  set shared by search State and backlink Status.
- The pages popover's `add-filter/{editors,menu,vocab}` modules are the reusable
  categorised-popover building blocks.

## What survives

`src/lib/filters/model.ts` keeps `FilterPredicate`, a discriminated union keyed
on **`kind`** (not `type`, to stay distinct from the four wire shapes that all
use `type`), and the lossless graph converters `graphFilterToCanonical` /
`canonicalToGraphFilter` (and their list forms): the graph canonicalises its
`GraphFilter[]` and persists the canonical form. The search, Pages-browser and
backlink converters were removed because each surface converted its wire shape
to a `FilterPredicate` and straight back at the IPC boundary — the identity for
every value it produces.

Out of scope: converging the backlink builder's `<Select>` swap onto the shared
popover (a user-visible UX change), a canonical compound `FilterGroup` layer
(the unrelated `src/components/AdvancedQuery/FilterGroup.tsx` builds
`FilterExpr` trees directly), and the agenda filter vocabulary
(`src/lib/filter-dimension-metadata.ts` + `src/lib/agenda-filters.ts`).

## Extending it

A canonical model pays off only when a second consumer works in the canonical
vocabulary. Reintroduce a surface's converters **together with the consumer
that reads or manipulates `FilterPredicate` as working state**, never ahead of
it.
