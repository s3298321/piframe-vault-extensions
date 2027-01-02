// @vitest-environment jsdom
;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrganizerApp } from '../src/renderer/OrganizerApp'
import {
  buildJournalAskQuote,
  clampAskPillPosition,
  measureTextareaSelectionPoint
} from '../src/renderer/journal-ask-about'
import type {
  ChatQuote,
  JournalEntry,
  OrganizerSnapshot,
  OrganizerTactical,
  ProjectFileLayerStatus,
  WorkspaceExtensionContext
} from '../src/shared/types'

function makeEntry(overrides: Partial<JournalEntry> = {}): JournalEntry {
  return {
    id: 'j_1',
    timestamp: '2027-01-01T10:00:00.000Z',
    text: 'First line\nSecond line with key detail',
    ...overrides
  }
}

describe('buildJournalAskQuote', () => {
  it('builds a public extension quote for an existing journal entry with single-line metadata', () => {
    const quote = buildJournalAskQuote({
      selectedText: '  Second line with key detail  ',
      itemKind: 'tactical',
      itemId: 'tac_1',
      itemTitle: 'Launch Plan',
      isPrivate: false,
      editingEntry: makeEntry()
    })

    expect(quote).toEqual({
      text: 'Second line with key detail',
      source: 'extension',
      meta: {
        label: 'Journal · Launch Plan',
        context:
          'organizer tactical id=tac_1, title="Launch Plan", journalEntryId=j_1, timestamp=2027-01-01T10:00:00.000Z'
      }
    })
    expect(quote.filePath).toBeUndefined()
  })

  it('marks new journal entry drafts when editingEntry is null', () => {
    const quote = buildJournalAskQuote({
      selectedText: 'Draft thought',
      itemKind: 'goal',
      itemId: 'goal_7',
      itemTitle: 'Ship Q1',
      isPrivate: false,
      editingEntry: null
    })

    expect(quote.meta?.label).toBe('Journal · Ship Q1')
    expect(quote.meta?.context).toBe(
      'organizer goal id=goal_7, title="Ship Q1", draft=new_journal_entry'
    )
  })

  it('builds a privacy-safe quote for unlocked private items without exposing id or file read hints', () => {
    const quote = buildJournalAskQuote({
      selectedText: 'Personal reflection excerpt',
      itemKind: 'purpose',
      itemId: 'pur_secret',
      itemTitle: 'Private Reflection',
      isPrivate: true,
      editingEntry: makeEntry({ id: 'j_priv', timestamp: '2027-01-01T11:30:00.000Z' })
    })

    expect(quote.text).toBe('Personal reflection excerpt')
    expect(quote.source).toBe('extension')
    expect(quote.filePath).toBeUndefined()
    expect(quote.meta?.label).toBe('Journal · Private Reflection')
    const context = String(quote.meta?.context ?? '')
    expect(context).toContain('private organizer purpose')
    expect(context).toContain('title="Private Reflection"')
    expect(context).toContain('timestamp=2027-01-01T11:30:00.000Z')
    expect(context).toContain('.vlock')
    expect(context).not.toContain('pur_secret')
    expect(context).not.toContain('j_priv')
    expect(context).not.toMatch(/[\r\n]/)
  })

  it('sanitizes multiline titles and falls back to Untitled for blank titles', () => {
    const multiline = buildJournalAskQuote({
      selectedText: 'Excerpt',
      itemKind: 'tactical',
      itemId: 'tac_2',
      itemTitle: 'Line 1\n  Line "2"\r\n\tLine 3',
      isPrivate: false,
      editingEntry: null
    })

    const label = String(multiline.meta?.label ?? '')
    const context = String(multiline.meta?.context ?? '')
    expect(label).toBe('Journal · Line 1 Line "2" Line 3')
    expect(label).not.toMatch(/[\r\n]/)
    expect(context).not.toMatch(/[\r\n]/)

    const untitled = buildJournalAskQuote({
      selectedText: 'Excerpt',
      itemKind: 'tactical',
      itemId: 'tac_3',
      itemTitle: '   \n\t  ',
      isPrivate: true,
      editingEntry: null
    })
    expect(untitled.meta?.label).toBe('Journal · Untitled')
    expect(String(untitled.meta?.context ?? '')).toContain('title="Untitled"')
  })
})

describe('clampAskPillPosition', () => {
  it('clamps horizontal and vertical coordinates within viewport bounds', () => {
    expect(clampAskPillPosition(10, 20, 1000)).toEqual({ x: 72, y: 52 })
    expect(clampAskPillPosition(980, 120, 1000)).toEqual({ x: 928, y: 120 })
    expect(clampAskPillPosition(400, 260, 1000)).toEqual({ x: 400, y: 260 })
    expect(clampAskPillPosition(40, 10, 100)).toEqual({ x: 72, y: 52 })
  })
})

describe('measureTextareaSelectionPoint', () => {
  it('uses fallbackPoint when layout mirror dimensions are zero', () => {
    const ta = document.createElement('textarea')
    ta.value = 'Hello world'
    document.body.appendChild(ta)
    try {
      const point = measureTextareaSelectionPoint(ta, 0, 5, { x: 240, y: 180 })
      expect(point).toEqual({ x: 240, y: 180 })
    } finally {
      ta.remove()
    }
  })

  it('falls back to textarea top-center when rect is non-zero and no fallbackPoint is passed', () => {
    const ta = document.createElement('textarea')
    ta.value = 'Hello world'
    ta.getBoundingClientRect = () =>
      ({
        left: 100,
        top: 200,
        right: 500,
        bottom: 400,
        width: 400,
        height: 200,
        x: 100,
        y: 200,
        toJSON: () => ({})
      }) as DOMRect
    document.body.appendChild(ta)
    try {
      const point = measureTextareaSelectionPoint(ta, 0, 5)
      expect(point).toEqual({ x: 300, y: 208 })
    } finally {
      ta.remove()
    }
  })

  it('returns null when textarea rect and mirror are empty and no fallbackPoint is provided', () => {
    const ta = document.createElement('textarea')
    ta.value = 'Hello world'
    document.body.appendChild(ta)
    try {
      expect(measureTextareaSelectionPoint(ta, 0, 5)).toBeNull()
    } finally {
      ta.remove()
    }
  })

  it('clamps selection and fallback coordinates to the visible .org-journal-editor-body scroll container', () => {
    const body = document.createElement('div')
    body.className = 'org-journal-editor-body'
    body.getBoundingClientRect = () =>
      ({
        left: 200,
        top: 180,
        right: 680,
        bottom: 500,
        width: 480,
        height: 320,
        x: 200,
        y: 180,
        toJSON: () => ({})
      }) as DOMRect

    const ta = document.createElement('textarea')
    ta.value = 'Long scrolled journal entry text'
    // Textarea top is scrolled far above the visible .org-journal-editor-body viewport
    ta.getBoundingClientRect = () =>
      ({
        left: 200,
        top: -300,
        right: 680,
        bottom: 700,
        width: 480,
        height: 1000,
        x: 200,
        y: -300,
        toJSON: () => ({})
      }) as DOMRect

    body.appendChild(ta)
    document.body.appendChild(body)
    try {
      // Fallback when mirror has zero rect must clamp into visible body [180, 500], not -292
      const fallbackPoint = measureTextareaSelectionPoint(ta, 0, 4)
      expect(fallbackPoint).toEqual({ x: 440, y: 188 })
    } finally {
      body.remove()
    }
  })
})

function makeTactical(overrides: Partial<OrganizerTactical> = {}): OrganizerTactical {
  return {
    id: 'tac_1',
    strategicGoalId: null,
    title: 'Launch Plan',
    objective: 'Ship the launch',
    result: '',
    targetDate: null,
    state: 'requires_action',
    status: 'active',
    associations: [],
    actions: [],
    routines: [],
    journal: [
      makeEntry({
        id: 'j_1',
        timestamp: '2027-01-01T10:00:00.000Z',
        text: 'Alpha beta gamma delta'
      }),
      makeEntry({
        id: 'j_2',
        timestamp: '2027-01-01T09:00:00.000Z',
        text: 'Older entry content'
      })
    ],
    private: false,
    createdAt: '2027-01-01T08:00:00.000Z',
    updatedAt: '2027-01-01T08:00:00.000Z',
    ...overrides
  }
}

function createOrganizerHarness(
  initialSnapshot: OrganizerSnapshot,
  options: { unlocked?: boolean } = {}
) {
  let currentSnapshot = initialSnapshot
  let locked = options.unlocked ? false : true
  const askAbout = vi.fn<(quote: ChatQuote) => void>()
  const openChat = vi.fn()
  const fileLayerListeners = new Set<(status: ProjectFileLayerStatus) => void>()

  const rpcCall = vi.fn(async (method: string) => {
    if (method === 'organizer.getPrivacyStatus') {
      return { available: true, initialized: true, locked }
    }
    if (method === 'organizer.getSnapshot') {
      return currentSnapshot
    }
    if (method === 'organizer.setActiveItem') return null
    if (method === 'organizer.listAssociationSources') return []
    return null
  })

  const ctx: WorkspaceExtensionContext = {
    kind: 'workspace',
    extensionId: 'piframe-vault-organizer',
    workspaceId: 'organizer',
    projectPath: '/tmp/vault',
    theme: { theme: 'bond', effectiveAppearance: 'dark', reducedTransparency: false },
    textScale: 1,
    project: {
      getTree: async () => [],
      watch: () => () => {}
    },
    rpc: {
      call: rpcCall as WorkspaceExtensionContext['rpc']['call'],
      onEvent: () => () => {}
    },
    settings: {
      getAll: async () => ({}),
      get: async () => false as never,
      set: async () => {},
      delete: async () => {},
      reset: async () => {},
      onChange: () => () => {}
    },
    services: {
      has: async () => true,
      list: async () => ['vault.privacy'],
      call: async () => undefined as never,
      onChanged: () => () => {}
    },
    fileLayer: {
      getStatus: async () => ({
        registered: true,
        extensionId: 'piframe-vault-lock',
        label: 'Vault Lock',
        initialized: true,
        locked,
        promptEntryUrl: null,
        protectedFileCount: 1
      }),
      onStatusChanged: (cb) => {
        fileLayerListeners.add(cb)
        return () => {
          fileLayerListeners.delete(cb)
        }
      },
      requestAuth: async () => false,
      lock: async () => {}
    },
    chat: { askAbout, openChat },
    onThemeChange: () => () => {},
    onTextScaleChange: () => () => {},
    onUpdateTextScale: () => {},
    onRevealInFinder: () => {},
    onOpenExternal: async () => {},
    onSelectFile: () => {},
    onOpenWorkspace: () => {},
    onOpenSettings: () => {}
  }

  return {
    ctx,
    askAbout,
    setSnapshot: (next: OrganizerSnapshot) => {
      currentSnapshot = next
    },
    emitFileLayerStatus: (nextLocked: boolean) => {
      locked = nextLocked
      const status: ProjectFileLayerStatus = {
        registered: true,
        extensionId: 'piframe-vault-lock',
        label: 'Vault Lock',
        initialized: true,
        locked: nextLocked,
        promptEntryUrl: null,
        protectedFileCount: 1
      }
      for (const listener of fileLayerListeners) {
        listener(status)
      }
    }
  }
}

function mockTextareaRect(ta: HTMLTextAreaElement): void {
  ta.getBoundingClientRect = () =>
    ({
      left: 200,
      top: 160,
      right: 680,
      bottom: 520,
      width: 480,
      height: 360,
      x: 200,
      y: 160,
      toJSON: () => ({})
    }) as DOMRect
}

function setTextareaValue(ta: HTMLTextAreaElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
  setter?.call(ta, value)
  ta.dispatchEvent(new Event('input', { bubbles: true }))
}

describe('Organizer journal editor Ask about this UI integration', () => {
  let container: HTMLDivElement | null = null
  let root: Root | null = null

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount()
      })
      root = null
    }
    container?.remove()
    container = null
  })

  async function mountAndOpenCard(harness: ReturnType<typeof createOrganizerHarness>, cardTitle: string) {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)

    await act(async () => {
      root!.render(<OrganizerApp ctx={harness.ctx} />)
      await Promise.resolve()
      await Promise.resolve()
    })

    const card = Array.from(container.querySelectorAll<HTMLElement>('[data-tactical-id]')).find(
      (el) => el.textContent?.includes(cardTitle)
    )
    expect(card).toBeTruthy()

    await act(async () => {
      card!.click()
      await Promise.resolve()
    })

    const dialog = container.querySelector<HTMLElement>('.org-detail-dialog')
    expect(dialog).toBeTruthy()
    return { container, dialog: dialog! }
  }

  it('shows Ask about this pill outside dialog on journal entry selection and sends public quote', async () => {
    const harness = createOrganizerHarness({
      purposes: [],
      goals: [],
      tacticals: [makeTactical()],
      lockedPrivateCount: 0,
      lockedNameById: { purposes: {}, goals: {} }
    })

    const { container: host, dialog } = await mountAndOpenCard(harness, 'Launch Plan')

    // Select first journal entry from history
    const entryRow = host.querySelector<HTMLElement>('.org-journal-entry')
    expect(entryRow).toBeTruthy()
    await act(async () => {
      entryRow!.click()
    })

    const ta = host.querySelector<HTMLTextAreaElement>('textarea.org-journal-editor-textarea')!
    expect(ta.value).toBe('Alpha beta gamma delta')
    mockTextareaRect(ta)

    await act(async () => {
      ta.focus()
      ta.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 250, clientY: 200 }))
      ta.setSelectionRange(6, 16) // "beta gamma"
      ta.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 360, clientY: 200 }))
    })

    const pill = host.querySelector<HTMLButtonElement>('button.pf-ask-about.org-ask-about')
    expect(pill).toBeTruthy()
    expect(pill!.textContent).toBe('Ask about this')
    // Must be rendered outside .org-detail-dialog (inside .org-modal-backdrop) so overflow:hidden doesn't clip it
    expect(dialog.contains(pill)).toBe(false)
    expect(host.querySelector('.org-modal-backdrop')?.contains(pill)).toBe(true)

    await act(async () => {
      pill!.click()
    })

    expect(harness.askAbout).toHaveBeenCalledTimes(1)
    expect(harness.askAbout).toHaveBeenCalledWith({
      text: 'beta gamma',
      source: 'extension',
      meta: {
        label: 'Journal · Launch Plan',
        context:
          'organizer tactical id=tac_1, title="Launch Plan", journalEntryId=j_1, timestamp=2027-01-01T10:00:00.000Z'
      }
    })
    expect(ta.selectionStart).toBe(ta.selectionEnd)
    expect(host.querySelector('button.pf-ask-about')).toBeNull()
  })

  it('supports keyboard selection in a new journal entry draft', async () => {
    const harness = createOrganizerHarness({
      purposes: [],
      goals: [],
      tacticals: [makeTactical()],
      lockedPrivateCount: 0,
      lockedNameById: { purposes: {}, goals: {} }
    })

    const { container: host } = await mountAndOpenCard(harness, 'Launch Plan')
    const ta = host.querySelector<HTMLTextAreaElement>('textarea.org-journal-editor-textarea')!
    mockTextareaRect(ta)

    await act(async () => {
      ta.focus()
      setTextareaValue(ta, 'Drafting next milestone ideas')
    })

    await act(async () => {
      ta.setSelectionRange(9, 23) // "next milestone"
      ta.dispatchEvent(new Event('select', { bubbles: true }))
      ta.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'ArrowRight', shiftKey: true }))
    })

    const pill = host.querySelector<HTMLButtonElement>('button.pf-ask-about.org-ask-about')
    expect(pill).toBeTruthy()

    await act(async () => {
      pill!.click()
    })

    expect(harness.askAbout).toHaveBeenCalledTimes(1)
    expect(harness.askAbout).toHaveBeenCalledWith({
      text: 'next milestone',
      source: 'extension',
      meta: {
        label: 'Journal · Launch Plan',
        context: 'organizer tactical id=tac_1, title="Launch Plan", draft=new_journal_entry'
      }
    })
  })

  it('handles drag-release outside the textarea and respects parked [inert] workspace', async () => {
    const harness = createOrganizerHarness({
      purposes: [],
      goals: [],
      tacticals: [makeTactical()],
      lockedPrivateCount: 0,
      lockedNameById: { purposes: {}, goals: {} }
    })

    const { container: host } = await mountAndOpenCard(harness, 'Launch Plan')
    const entryRow = host.querySelector<HTMLElement>('.org-journal-entry')!
    await act(async () => {
      entryRow.click()
    })

    const ta = host.querySelector<HTMLTextAreaElement>('textarea.org-journal-editor-textarea')!
    mockTextareaRect(ta)

    // Drag starts inside textarea, releases on document outside textarea
    await act(async () => {
      ta.focus()
      ta.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 240, clientY: 200 }))
      ta.setSelectionRange(0, 5) // "Alpha"
      document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 120, clientY: 200 }))
    })
    expect(host.querySelector('button.pf-ask-about')).toBeTruthy()

    // Collapse selection and park the host container
    await act(async () => {
      ta.setSelectionRange(0, 0)
      ta.dispatchEvent(new Event('select', { bubbles: true }))
    })
    expect(host.querySelector('button.pf-ask-about')).toBeNull()

    host.setAttribute('inert', '')
    host.setAttribute('aria-hidden', 'true')
    await act(async () => {
      ta.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 240, clientY: 200 }))
      ta.setSelectionRange(0, 5)
      document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 280, clientY: 200 }))
    })
    expect(host.querySelector('button.pf-ask-about')).toBeNull()
  })

  it('dismisses the pill on whitespace-only selection, typing, scroll, blur, entry switch, and confirm dialog', async () => {
    const harness = createOrganizerHarness({
      purposes: [],
      goals: [],
      tacticals: [
        makeTactical({
          journal: [
            makeEntry({ id: 'j_1', timestamp: '2027-01-01T10:00:00.000Z', text: 'Alpha   beta' }),
            makeEntry({ id: 'j_2', timestamp: '2027-01-01T09:00:00.000Z', text: 'Second entry' })
          ]
        })
      ],
      lockedPrivateCount: 0,
      lockedNameById: { purposes: {}, goals: {} }
    })

    const { container: host } = await mountAndOpenCard(harness, 'Launch Plan')
    const entryRows = host.querySelectorAll<HTMLElement>('.org-journal-entry')
    await act(async () => {
      entryRows[0]!.click()
    })

    const ta = host.querySelector<HTMLTextAreaElement>('textarea.org-journal-editor-textarea')!
    const body = host.querySelector<HTMLElement>('.org-journal-editor-body')!
    mockTextareaRect(ta)

    const selectWord = async () => {
      await act(async () => {
        ta.focus()
        ta.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 240, clientY: 200 }))
        ta.setSelectionRange(0, 5) // "Alpha"
        ta.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 290, clientY: 200 }))
      })
      expect(host.querySelector('button.pf-ask-about')).toBeTruthy()
    }

    // 1. Whitespace-only selection does not show pill
    await act(async () => {
      ta.focus()
      ta.setSelectionRange(5, 8) // "   "
      ta.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 280, clientY: 200 }))
    })
    expect(host.querySelector('button.pf-ask-about')).toBeNull()

    // 2. Scroll dismisses pill
    await selectWord()
    await act(async () => {
      body.dispatchEvent(new Event('scroll'))
    })
    expect(host.querySelector('button.pf-ask-about')).toBeNull()

    // 3. Blur dismisses pill
    await selectWord()
    await act(async () => {
      ta.blur()
      ta.dispatchEvent(new FocusEvent('blur'))
    })
    expect(host.querySelector('button.pf-ask-about')).toBeNull()

    // 4. Typing dismisses pill
    await selectWord()
    await act(async () => {
      setTextareaValue(ta, 'Alpha   beta!')
    })
    expect(host.querySelector('button.pf-ask-about')).toBeNull()

    // 5. Switching journal entries dismisses pill
    await selectWord()
    await act(async () => {
      entryRows[1]!.click()
    })
    expect(host.querySelector('button.pf-ask-about')).toBeNull()

    // 6. Opening ConfirmDialog suppresses pill
    await selectWord()
    const closeBtn = host.querySelector<HTMLButtonElement>('button.org-detail-close-btn')!
    await act(async () => {
      setTextareaValue(ta, 'Unsaved edit to trigger confirm')
    })
    await act(async () => {
      ta.focus()
      ta.setSelectionRange(0, 7)
      ta.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 290, clientY: 200 }))
    })
    expect(host.querySelector('button.pf-ask-about')).toBeTruthy()

    await act(async () => {
      closeBtn.click()
    })
    expect(host.querySelector('button.pf-ask-about')).toBeNull()
  })

  it('works identically on unlocked private items and removes the pill immediately when vault locks', async () => {
    const privateTactical = makeTactical({
      id: 'tac_priv',
      title: 'Private Journal Goal',
      objective: 'Confidential objective that must never be leaked',
      private: true,
      journal: [
        makeEntry({
          id: 'j_priv_1',
          timestamp: '2027-01-01T14:00:00.000Z',
          text: 'Sensitive entry with chosen quote and secret rest'
        })
      ]
    })

    const harness = createOrganizerHarness(
      {
        purposes: [],
        goals: [],
        tacticals: [privateTactical],
        lockedPrivateCount: 0,
        lockedNameById: { purposes: {}, goals: {} }
      },
      { unlocked: true }
    )

    const { container: host } = await mountAndOpenCard(harness, 'Private Journal Goal')
    const entryRow = host.querySelector<HTMLElement>('.org-journal-entry')!
    await act(async () => {
      entryRow.click()
    })

    const ta = host.querySelector<HTMLTextAreaElement>('textarea.org-journal-editor-textarea')!
    mockTextareaRect(ta)

    await act(async () => {
      ta.focus()
      ta.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 240, clientY: 200 }))
      ta.setSelectionRange(21, 33) // "chosen quote"
      ta.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 360, clientY: 200 }))
    })

    const pill = host.querySelector<HTMLButtonElement>('button.pf-ask-about.org-ask-about')
    expect(pill).toBeTruthy()

    await act(async () => {
      pill!.click()
    })

    expect(harness.askAbout).toHaveBeenCalledTimes(1)
    const sentQuote = harness.askAbout.mock.calls[0]![0]!
    expect(sentQuote.text).toBe('chosen quote')
    expect(sentQuote.source).toBe('extension')
    expect(sentQuote.filePath).toBeUndefined()
    expect(sentQuote.meta?.label).toBe('Journal · Private Journal Goal')
    const ctxText = String(sentQuote.meta?.context ?? '')
    expect(ctxText).toContain('private organizer tactical')
    expect(ctxText).toContain('.vlock')
    expect(ctxText).not.toContain('tac_priv')
    expect(ctxText).not.toContain('Confidential objective')
    expect(ctxText).not.toContain('secret rest')

    // Select again so pill is visible, then lock the vault
    await act(async () => {
      ta.focus()
      ta.setSelectionRange(0, 9)
      ta.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 300, clientY: 200 }))
    })
    expect(host.querySelector('button.pf-ask-about')).toBeTruthy()

    await act(async () => {
      harness.emitFileLayerStatus(true)
      await Promise.resolve()
    })

    expect(host.querySelector('.org-detail-dialog')).toBeNull()
    expect(host.querySelector('button.pf-ask-about')).toBeNull()
  })

  it('does not wedge keyboard selection after a right-click mousedown without mouseup', async () => {
    const harness = createOrganizerHarness({
      purposes: [],
      goals: [],
      tacticals: [makeTactical()],
      lockedPrivateCount: 0,
      lockedNameById: { purposes: {}, goals: {} }
    })

    const { container: host } = await mountAndOpenCard(harness, 'Launch Plan')
    const entryRow = host.querySelector<HTMLElement>('.org-journal-entry')!
    await act(async () => {
      entryRow.click()
    })

    const ta = host.querySelector<HTMLTextAreaElement>('textarea.org-journal-editor-textarea')!
    mockTextareaRect(ta)

    // Right-click (button: 2) with OS context menu consuming mouseup
    await act(async () => {
      ta.focus()
      ta.dispatchEvent(
        new MouseEvent('mousedown', { bubbles: true, button: 2, clientX: 250, clientY: 200 })
      )
    })

    // Subsequent keyboard selection must still show the Ask about this pill
    await act(async () => {
      ta.setSelectionRange(0, 5)
      document.dispatchEvent(new Event('selectionchange'))
    })
    expect(host.querySelector('button.pf-ask-about')).toBeTruthy()
  })

  it('dismisses the pill on ancestor .org-detail-columns scroll and window resize', async () => {
    const harness = createOrganizerHarness({
      purposes: [],
      goals: [],
      tacticals: [makeTactical()],
      lockedPrivateCount: 0,
      lockedNameById: { purposes: {}, goals: {} }
    })

    const { container: host } = await mountAndOpenCard(harness, 'Launch Plan')
    const entryRow = host.querySelector<HTMLElement>('.org-journal-entry')!
    await act(async () => {
      entryRow.click()
    })

    const ta = host.querySelector<HTMLTextAreaElement>('textarea.org-journal-editor-textarea')!
    const columns = host.querySelector<HTMLElement>('.org-detail-columns')!
    mockTextareaRect(ta)

    const selectWord = async () => {
      await act(async () => {
        ta.focus()
        ta.dispatchEvent(
          new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: 240, clientY: 200 })
        )
        ta.setSelectionRange(0, 5)
        ta.dispatchEvent(
          new MouseEvent('mouseup', { bubbles: true, button: 0, clientX: 290, clientY: 200 })
        )
      })
      expect(host.querySelector('button.pf-ask-about')).toBeTruthy()
    }

    // Ancestor scroll (.org-detail-columns at narrow viewport)
    await selectWord()
    await act(async () => {
      columns.dispatchEvent(new Event('scroll'))
    })
    expect(host.querySelector('button.pf-ask-about')).toBeNull()

    // Window resize
    await selectWord()
    await act(async () => {
      window.dispatchEvent(new Event('resize'))
    })
    expect(host.querySelector('button.pf-ask-about')).toBeNull()
  })

  it('stacks .org-ask-about above .org-modal-backdrop in styles.css', () => {
    const cssPath = path.resolve(__dirname, '../src/renderer/styles.css')
    const css = readFileSync(cssPath, 'utf8')
    expect(css).toMatch(/\.org-modal-backdrop\s*\{[^}]*z-index:\s*40\b/s)
    expect(css).toMatch(/\.org-ask-about\s*\{[^}]*z-index:\s*50\b/s)
  })
})
