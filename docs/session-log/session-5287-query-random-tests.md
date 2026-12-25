# Session 5287 — random filters against a reference answer

The query engine is now held to a plain evaluator over the same rows (#7855):
`agaric-store/src/query/random_tests/`, a model of a small vault, generators
for the vault, filters, sorts, group keys and summaries, and an evaluator
written from docs/architecture/filters.md. A new primitive, sort column or
group key does not compile until the evaluator gives it a meaning.

- **It found six wrong answers in 1.1.0**, fixed on their own branch
  (session 5286). On those fixes the two agree on 300 vaults from a new seed in
  each of three time zones (UTC, New York, Kolkata).
- **The independent review** ran more vaults and found the sixth (a number kept
  as text under a datetime key was summed) and one place where the reference
  was wrong: a day kept as text under a datetime key does not fit the key, so a
  day does not find it; an existing test pins that. It also named cases no
  vault drew: a pattern with nothing in it, a link in a page's title, a
  built-in key, and enough values that do not fit their key. They are drawn
  now, and breaking the engine on each of the first three goes red.
- **A deleted tag** leaves the texts that name it, since deleting a block
  rebuilds the inline tag index; the vault kept it. The mock's fixture on the
  next branch showed that.
- **Laws:** a filter and its negation split the space, a double negation
  changes nothing, children commute, De Morgan holds. The split leaves out
  filters that ask for templates by name: they also decide what "everything"
  is. Each law was seen red with `compile_expr` broken: NOT without its
  COALESCE, NOT with an unknown read as true, a third child dropped, an empty
  OR read as true.
- **What the reference takes from the recorded design, not from the engine:** a
  State or Priority set with nothing in it filters nothing, an empty Block type
  set finds nothing, a grouping by tag has no group for untagged rows, and a
  tag inside a query block does not tag it for `Tag` but does for `TagOrRef`.
- **Shrinking stops after 20 s**, since nextest ends a test at 60. The seed is
  fixed; `QUERY_TEST_VAULTS=2000` draws that many vaults from a new one.
