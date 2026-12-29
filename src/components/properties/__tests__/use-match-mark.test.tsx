import { fireEvent, render, screen } from '@testing-library/react'
import { useLayoutEffect, useState } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { useMatchMark } from '@/components/properties/use-match-mark'

const PAGES = ['Team notes', 'Team', 'Steam']
const onTake = vi.fn()
/** What each commit shows as marked. */
let commits: (string | null)[] = []

function Search() {
  const [search, setSearch] = useState('')
  const matches = PAGES.filter((page) => page.toLowerCase().includes(search))
  const whole = matches.findIndex((page) => page.toLowerCase() === search)
  const { rowProps, fieldProps } = useMatchMark({
    search,
    itemCount: matches.length,
    start: search === '' ? -1 : Math.max(whole, 0),
    onTake: (index) => onTake(matches[index]),
  })
  useLayoutEffect(() => {
    commits.push(document.querySelector('[data-highlighted]')?.textContent ?? null)
  })
  return (
    <>
      <input
        aria-label="Search"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        {...fieldProps}
      />
      {matches.map((page, index) => (
        <p key={page} {...rowProps(index)}>
          {page}
        </p>
      ))}
    </>
  )
}

const type = (value: string) => fireEvent.change(screen.getByRole('textbox'), { target: { value } })
const press = (key: string) => fireEvent.keyDown(screen.getByRole('textbox'), { key })
const marked = () => document.querySelector('[data-highlighted]')?.textContent ?? null

describe('useMatchMark', () => {
  beforeEach(() => {
    onTake.mockClear()
    commits = []
    render(<Search />)
  })

  it('shows a match and its mark in one commit, for the Enter that follows at once', () => {
    type('tea')
    commits = []
    type('team')
    expect(new Set(commits)).toEqual(new Set(['Team']))
    press('Enter')
    expect(onTake).toHaveBeenCalledExactlyOnceWith('Team')
  })

  it('marks nothing for an empty search, until an arrow does', () => {
    expect(marked()).toBeNull()
    press('Enter')
    expect(onTake).toHaveBeenCalledExactlyOnceWith(undefined)
    press('ArrowDown')
    expect(marked()).toBe('Team notes')
    press('ArrowUp')
    expect(marked()).toBe('Steam')
  })

  it('a new search moves the mark back to its first match', () => {
    type('t')
    press('ArrowDown')
    expect(marked()).toBe('Team')
    type('te')
    expect(marked()).toBe('Team notes')
  })

  it('leaves a space, and the Enter that ends an input-method word, to the field', () => {
    type('t')
    expect(press(' ')).toBe(true)
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter', isComposing: true })
    expect(onTake).not.toHaveBeenCalled()
  })

  it('has no a11y violations with a match marked', async () => {
    type('tea')
    expect(await axe(document.body, { rules: { region: { enabled: false } } })).toHaveNoViolations()
  })
})
