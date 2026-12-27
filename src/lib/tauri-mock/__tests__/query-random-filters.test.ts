/**
 * The mock answers the generated filters of `query_random_filters.json` as the
 * backend does (#7855). `run_advanced_query` steps are waived for the mock in
 * `conformance.test.ts` because it does not sort, group or rank; which blocks a
 * filter finds it does work out, so this compares the sets.
 */
import { expect, it } from 'vitest'

import fixtureJson from '../../../../conformance/fixtures/query_random_filters.json'
import { runQuerySteps } from './conformance-query'
import type { Fixture } from './conformance-replay'
import { canonicalOrder, replayFixtureInSpace } from './conformance-replay'
import { canonicalLabelMap } from './conformance-snapshot'

const fixture = fixtureJson as unknown as Fixture

it('finds the blocks the backend finds, for each generated filter', async () => {
  replayFixtureInSpace(fixture)
  const steps = fixture.queries ?? []
  const answers = await runQuerySteps(steps, canonicalLabelMap(canonicalOrder(fixture)))
  const found = (results: typeof answers) =>
    results.map(({ name, rows, total_count }) => ({ name, rows: rows.toSorted(), total_count }))

  expect(found(answers)).toEqual(found(fixture.expected_queries ?? []))
  expect(answers.filter(({ rows }) => rows.length > 0).length).toBeGreaterThan(50)
})
