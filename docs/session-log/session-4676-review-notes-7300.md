# Session 4676 — review notes from #7300

#7300's one non-blocking review note: `DonePanel`'s `const loading = isFetching` and `const hasMore = hasNextPage` were aliases left from the old `usePaginatedQuery` shape. Once #7300 removed the skeleton, `loading` fed only the Load more button. Both are inlined into the button's props, and the comment on why the button reads `isFetching` (busy during a load-more, which `isLoading` is not) moved to that prop.

Nothing tested the button's busy state, so a new test holds the next page's read open after a Load more click and expects the button busy under its *Loading more* name. It goes red with `loading={false}`. Breaking `hasMore` already reddens five tests.

Checks: typecheck, oxlint, and the 30 `DonePanel` tests.
