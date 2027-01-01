import { fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createRef, type RefObject } from 'react'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { PageTitleEditor } from '@/components/pages/PageTitleEditor'

vi.mock('lucide-react', async (original) => ({
  ...(await original<typeof import('lucide-react')>()),
  AlertTriangle: () => <svg data-testid="alert-triangle-icon" />,
  ArrowLeft: () => <svg data-testid="arrow-left-icon" />,
  Info: () => <svg data-testid="info-icon" />,
  Lightbulb: () => <svg data-testid="lightbulb-icon" />,
  MoreVertical: () => <svg data-testid="more-vertical-icon" />,
  Pencil: (props: Record<string, unknown>) => <svg data-testid="pencil-icon" {...props} />,
  Plus: () => <svg data-testid="plus-icon" />,
  Redo2: () => <svg data-testid="redo2-icon" />,
  StickyNote: () => <svg data-testid="sticky-note-icon" />,
  Undo2: () => <svg data-testid="undo2-icon" />,
  X: () => <svg data-testid="x-icon" />,
  XCircle: () => <svg data-testid="x-circle-icon" />,
}))

const defaultProps = {
  title: 'My Page',
  editableTitle: 'My Page',
  invalid: false,
  titleRef: createRef<HTMLDivElement>() as RefObject<HTMLDivElement | null>,
  onInput: vi.fn(),
  onBlur: vi.fn(),
  onKeyDown: vi.fn(),
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('a paste in the title', () => {
  const execCommand = vi.fn()

  function paste(text: string): boolean {
    Object.assign(document, { execCommand })
    render(<PageTitleEditor {...defaultProps} />)
    return fireEvent.paste(screen.getByRole('textbox'), {
      clipboardData: { getData: (type: string) => (type === 'text/plain' ? text : '<h1>x</h1>') },
    })
  }

  it.each([
    ['lines', 'Meeting notes\r\n\r\nNovember  review\n', 'Meeting notes November review'],
    ['cells', 'Bread\t2\nMilk\t1\n', 'Bread 2 Milk 1'],
    ['a word with a space before it', ' today', ' today'],
  ])('puts %s in as one line of plain text', (_, text, line) => {
    expect(paste(text)).toBe(false)
    expect(execCommand).toHaveBeenCalledExactlyOnceWith('insertText', false, line)
  })

  it('leaves the title as it is when a picture is copied', () => {
    expect(paste('')).toBe(false)
    expect(execCommand).not.toHaveBeenCalled()
  })
})

describe('what an on-screen keyboard commits in the title', () => {
  const execCommand = vi.fn()

  function commit(data: string): boolean {
    Object.assign(document, { execCommand })
    render(<PageTitleEditor {...defaultProps} />)
    // React's `beforeInput` is the web view's `textInput`.
    const event = new Event('textInput', { bubbles: true, cancelable: true })
    return fireEvent(screen.getByRole('textbox'), Object.assign(event, { data }))
  }

  it('is one line of plain text where it is the lines of its clipboard', () => {
    expect(commit('Meeting notes\nNovember')).toBe(false)
    expect(execCommand).toHaveBeenCalledExactlyOnceWith(
      'insertText',
      false,
      'Meeting notes November',
    )
  })

  it('is left to the web view where it is a word', () => {
    expect(commit('November')).toBe(true)
    expect(execCommand).not.toHaveBeenCalled()
  })
})

describe('PageTitleEditor rendering', () => {
  it('renders the title in a textbox', () => {
    render(<PageTitleEditor {...defaultProps} />)

    const el = screen.getByRole('textbox', { name: /page title/i })
    expect(el).toBeInTheDocument()
    expect(el).toHaveTextContent('My Page')
  })

  it('is contentEditable', () => {
    render(<PageTitleEditor {...defaultProps} />)

    const el = screen.getByRole('textbox', { name: /page title/i })
    expect(el).toHaveAttribute('contenteditable', 'true')
  })

  it('says Untitled while it is empty, which is no part of its text', () => {
    const { rerender } = render(<PageTitleEditor {...defaultProps} title="" editableTitle="" />)
    const el = screen.getByRole('textbox', { name: /page title/i })
    expect(el).toHaveAttribute('data-placeholder', 'Untitled')
    expect(el).toHaveTextContent('')
    rerender(<PageTitleEditor {...defaultProps} title="" editableTitle="A" />)
    expect(el).not.toHaveAttribute('data-placeholder')
  })

  it('sets the ref on the div element', () => {
    const ref = createRef<HTMLDivElement>()
    render(<PageTitleEditor {...defaultProps} titleRef={ref as RefObject<HTMLDivElement | null>} />)

    expect(ref.current).toBeInstanceOf(HTMLDivElement)
    expect(ref.current?.textContent).toBe('My Page')
  })

  it.each(['My Page', 'Hello [[01HXXXXXXX]] world'])(
    'heads the page with the text box of %j',
    (title) => {
      render(<PageTitleEditor {...defaultProps} title={title} />)

      const heading = screen.getByRole('heading', { level: 1 })
      expect(within(heading).getByRole('textbox', { name: /page title/i })).toBeInTheDocument()
    },
  )

  it('sets the title in the look’s title type', () => {
    render(<PageTitleEditor {...defaultProps} />)

    const el = screen.getByRole('textbox', { name: /page title/i })
    expect(el).toHaveClass('text-title', 'leading-tight')
  })

  it('rich-display branch has the same title metrics as the editing branch (no jump)', () => {
    render(<PageTitleEditor {...defaultProps} title="Hello [[01HXXXXXXX]] world" />)

    const el = screen.getByRole('textbox', { name: /page title/i })
    expect(el).toHaveClass('text-title', 'leading-tight')
  })

  it('plain-text branch signals editability with cursor-text', () => {
    render(<PageTitleEditor {...defaultProps} />)

    const el = screen.getByRole('textbox', { name: /page title/i })
    expect(el).toHaveClass('cursor-text')
  })

  it('plain-text branch does not render the edit hint icon', () => {
    render(<PageTitleEditor {...defaultProps} />)

    expect(screen.queryByTestId('pencil-icon')).not.toBeInTheDocument()
  })

  it('rich-display branch signals editability with cursor-text', () => {
    render(<PageTitleEditor {...defaultProps} title="Hello [[01HXXXXXXX]] world" />)

    const el = screen.getByRole('textbox', { name: /page title/i })
    expect(el).toHaveClass('cursor-text')
  })

  it('rich-display branch renders a hover-revealed Pencil edit hint', () => {
    render(<PageTitleEditor {...defaultProps} title="Hello [[01HXXXXXXX]] world" />)

    expect(screen.getByTestId('pencil-icon')).toBeInTheDocument()
  })
})

describe('PageTitleEditor interaction', () => {
  it('calls onInput when user types', async () => {
    const onInput = vi.fn()
    const user = userEvent.setup()

    render(<PageTitleEditor {...defaultProps} onInput={onInput} />)

    const el = screen.getByRole('textbox', { name: /page title/i })
    await user.click(el)
    await user.type(el, 'x')

    expect(onInput).toHaveBeenCalled()
  })

  it('calls onBlur when the element loses focus', async () => {
    const onBlur = vi.fn()
    const user = userEvent.setup()

    render(<PageTitleEditor {...defaultProps} onBlur={onBlur} />)

    const el = screen.getByRole('textbox', { name: /page title/i })
    await user.click(el)
    await user.tab()

    expect(onBlur).toHaveBeenCalled()
  })

  it('goes on being edited while its own menu or picker has the focus', () => {
    const picker = document.createElement('div')
    picker.dataset['editorPortal'] = ''
    const search = document.createElement('input')
    picker.append(search)
    document.body.append(picker)
    onTestFinished(() => picker.remove())
    const onBlur = vi.fn()
    render(<PageTitleEditor {...defaultProps} onBlur={onBlur} />)
    fireEvent.blur(screen.getByRole('textbox', { name: /page title/i }), { relatedTarget: search })
    expect(onBlur).not.toHaveBeenCalled()
  })

  it('shows its links as chips again once it is left', async () => {
    const user = userEvent.setup()
    render(<PageTitleEditor {...defaultProps} title="Hello [[01HXXXXXXX]] world" />)
    const field = () => screen.getByRole('textbox', { name: /page title/i })
    await user.click(field())
    expect(field()).toHaveAttribute('contenteditable', 'true')
    fireEvent.blur(field())
    expect(field()).not.toHaveAttribute('contenteditable')
  })

  it('calls onKeyDown when Enter is pressed', async () => {
    const onKeyDown = vi.fn()
    const user = userEvent.setup()

    render(<PageTitleEditor {...defaultProps} onKeyDown={onKeyDown} />)

    const el = screen.getByRole('textbox', { name: /page title/i })
    await user.click(el)
    await user.keyboard('{Enter}')

    expect(onKeyDown).toHaveBeenCalled()
  })
})

describe('PageTitleEditor accessibility', () => {
  it('has no a11y violations', async () => {
    const { container } = render(<PageTitleEditor {...defaultProps} />)

    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })

  it('has tabIndex for keyboard accessibility', () => {
    render(<PageTitleEditor {...defaultProps} />)

    const el = screen.getByRole('textbox', { name: /page title/i })
    expect(el).toHaveAttribute('tabindex', '0')
  })
})
