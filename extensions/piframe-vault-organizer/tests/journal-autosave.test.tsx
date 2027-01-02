// @vitest-environment jsdom
;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrganizerApp } from '../src/renderer/OrganizerApp'
import type {
  OrganizerSnapshot,
  OrganizerTactical,
  WorkspaceExtensionContext
} from '../src/shared/types'

function makeTactical(overrides: Partial<OrganizerTactical> = {}): OrganizerTactical {
  return {
    id: 'tac_1',
    strategicGoalId: null,
    title: 'Journal Task',
    objective: '',
    result: '',
    targetDate: null,
    state: 'requires_action',
    status: 'active',
    associations: [],
    actions: [],
    routines: [],
    journal: [
      {
        id: 'j_1',
        timestamp: '2027-01-01T08:00:00.000Z',
        text: 'Initial note'
      }
    ],
    private: false,
    createdAt: '2027-01-01T08:00:00.000Z',
    updatedAt: '2027-01-01T08:00:00.000Z',
    ...overrides
  }
}

function createHarness(initialSnapshot: OrganizerSnapshot) {
  let currentSnapshot = initialSnapshot

  const rpcCall = vi.fn(async (method: string, params?: unknown) => {
    if (method === 'organizer.getPrivacyStatus') {
      return { available: false, initialized: false, locked: true }
    }
    if (method === 'organizer.getSnapshot') {
      return currentSnapshot
    }
    if (method === 'organizer.updateJournalEntry') {
      const rec = params as { entityId: string; entryId: string; text: string }
      const now = '2027-01-01T09:00:00.000Z'
      currentSnapshot = {
        ...currentSnapshot,
        tacticals: currentSnapshot.tacticals.map((t) =>
          t.id === rec.entityId
            ? {
                ...t,
                updatedAt: now,
                journal: t.journal.map((j) =>
                  j.id === rec.entryId ? { ...j, text: rec.text, updatedAt: now } : j
                )
              }
            : t
        )
      }
      return {
        id: rec.entryId,
        timestamp: '2027-01-01T08:00:00.000Z',
        updatedAt: now,
        text: rec.text
      }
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
      has: async () => false,
      list: async () => [],
      call: async () => undefined as never,
      onChanged: () => () => {}
    },
    fileLayer: {
      getStatus: async () => ({
        registered: false,
        extensionId: null,
        label: null,
        initialized: false,
        locked: true,
        promptEntryUrl: null,
        protectedFileCount: 0
      }),
      onStatusChanged: () => () => {},
      requestAuth: async () => false,
      lock: async () => {}
    },
    chat: { askAbout: () => {}, openChat: () => {} },
    onThemeChange: () => () => {},
    onTextScaleChange: () => () => {},
    onUpdateTextScale: () => {},
    onRevealInFinder: () => {},
    onOpenExternal: async () => {},
    onSelectFile: () => {},
    onOpenWorkspace: () => {},
    onOpenSettings: () => {}
  }

  return { ctx, rpcCall }
}

function setTextareaValue(textarea: HTMLTextAreaElement, nextValue: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
  setter.call(textarea, nextValue)
  textarea.dispatchEvent(new Event('input', { bubbles: true }))
  textarea.dispatchEvent(new Event('change', { bubbles: true }))
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
}

describe('Organizer journal editor autosave debounce', () => {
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
    vi.useRealTimers()
  })

  async function mountAndOpenExistingEntry(harness: ReturnType<typeof createHarness>) {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)

    await act(async () => {
      root!.render(<OrganizerApp ctx={harness.ctx} />)
      await flushMicrotasks()
    })

    await act(async () => {
      container!.querySelector<HTMLElement>('[data-tactical-id="tac_1"]')!.click()
      await flushMicrotasks()
    })

    await act(async () => {
      container!.querySelector<HTMLElement>('.org-journal-entry')!.click()
      await flushMicrotasks()
    })

    const textarea = container.querySelector<HTMLTextAreaElement>(
      'textarea.org-journal-editor-textarea'
    )!
    const modeLabel = () =>
      container!.querySelector<HTMLElement>('.org-journal-editor-mode')?.textContent ?? ''

    return { container, textarea, modeLabel }
  }

  it('waits 2000ms of idle time before autosaving and resets the timer while typing', async () => {
    vi.useFakeTimers()
    const harness = createHarness({
      purposes: [],
      goals: [],
      tacticals: [makeTactical()],
      lockedPrivateCount: 0,
      lockedNameById: { purposes: {}, goals: {} }
    })

    const { textarea, modeLabel } = await mountAndOpenExistingEntry(harness)
    expect(modeLabel()).toBe('Saved')

    // Type first chunk
    await act(async () => {
      setTextareaValue(textarea, 'Initial note — first part')
      await flushMicrotasks()
    })
    expect(modeLabel()).toBe('Unsaved')

    // Past the old 450ms debounce and even after 1200ms, still must not save
    await act(async () => {
      vi.advanceTimersByTime(1200)
      await flushMicrotasks()
    })
    const savesBeforeSecondChunk = harness.rpcCall.mock.calls.filter(
      ([m]) => m === 'organizer.updateJournalEntry'
    )
    expect(savesBeforeSecondChunk).toHaveLength(0)

    // Keep typing -> resets debounce timer
    await act(async () => {
      setTextareaValue(textarea, 'Initial note — first part and second part')
      await flushMicrotasks()
    })

    // 1900ms after second keystroke: still not saved
    await act(async () => {
      vi.advanceTimersByTime(1900)
      await flushMicrotasks()
    })
    expect(
      harness.rpcCall.mock.calls.filter(([m]) => m === 'organizer.updateJournalEntry')
    ).toHaveLength(0)

    // At 2000ms after last keystroke: saves once with latest text
    await act(async () => {
      vi.advanceTimersByTime(100)
      await flushMicrotasks()
    })
    const savesAfterDebounce = harness.rpcCall.mock.calls.filter(
      ([m]) => m === 'organizer.updateJournalEntry'
    )
    expect(savesAfterDebounce).toHaveLength(1)
    expect(savesAfterDebounce[0][1]).toEqual({
      entityType: 'tactical',
      entityId: 'tac_1',
      entryId: 'j_1',
      text: 'Initial note — first part and second part'
    })
    expect(modeLabel()).toBe('Saved')
  })

  it('flushes immediately on Cmd/Ctrl+S without waiting for debounce', async () => {
    vi.useFakeTimers()
    const harness = createHarness({
      purposes: [],
      goals: [],
      tacticals: [makeTactical()],
      lockedPrivateCount: 0,
      lockedNameById: { purposes: {}, goals: {} }
    })

    const { textarea, modeLabel } = await mountAndOpenExistingEntry(harness)

    await act(async () => {
      setTextareaValue(textarea, 'Saved immediately via shortcut')
      await flushMicrotasks()
    })
    expect(modeLabel()).toBe('Unsaved')

    await act(async () => {
      textarea.dispatchEvent(
        new KeyboardEvent('keydown', { key: 's', metaKey: true, bubbles: true, cancelable: true })
      )
      await flushMicrotasks()
    })

    const saves = harness.rpcCall.mock.calls.filter(([m]) => m === 'organizer.updateJournalEntry')
    expect(saves).toHaveLength(1)
    expect(saves[0][1]).toMatchObject({ text: 'Saved immediately via shortcut' })
    expect(modeLabel()).toBe('Saved')

    // Advancing past the debounce window must not fire a duplicate save
    await act(async () => {
      vi.advanceTimersByTime(3000)
      await flushMicrotasks()
    })
    expect(
      harness.rpcCall.mock.calls.filter(([m]) => m === 'organizer.updateJournalEntry')
    ).toHaveLength(1)
  })

  it('flushes pending existing journal edits on modal close without showing a discard confirmation', async () => {
    vi.useFakeTimers()
    const harness = createHarness({
      purposes: [],
      goals: [],
      tacticals: [makeTactical()],
      lockedPrivateCount: 0,
      lockedNameById: { purposes: {}, goals: {} }
    })

    const { container: host, textarea } = await mountAndOpenExistingEntry(harness)

    await act(async () => {
      setTextareaValue(textarea, 'Edited right before closing')
      await flushMicrotasks()
    })

    // Close immediately before the 2000ms debounce expires
    const closeBtn = host.querySelector<HTMLButtonElement>('.org-detail-close-btn')!
    await act(async () => {
      closeBtn.click()
      await flushMicrotasks()
    })

    const saves = harness.rpcCall.mock.calls.filter(([m]) => m === 'organizer.updateJournalEntry')
    expect(saves).toHaveLength(1)
    expect(saves[0][1]).toMatchObject({ text: 'Edited right before closing' })
    expect(document.body.textContent).not.toContain('Discard unsaved changes?')
    await act(async () => {
      vi.advanceTimersByTime(250)
      await flushMicrotasks()
    })
    expect(host.querySelector('.org-detail-dialog')).toBeNull()
  })

  it('still prompts for discard confirmation when closing with an unsaved new journal entry draft', async () => {
    vi.useFakeTimers()
    const harness = createHarness({
      purposes: [],
      goals: [],
      tacticals: [makeTactical()],
      lockedPrivateCount: 0,
      lockedNameById: { purposes: {}, goals: {} }
    })

    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)

    await act(async () => {
      root!.render(<OrganizerApp ctx={harness.ctx} />)
      await flushMicrotasks()
    })

    await act(async () => {
      container!.querySelector<HTMLElement>('[data-tactical-id="tac_1"]')!.click()
      await flushMicrotasks()
    })

    const textarea = container.querySelector<HTMLTextAreaElement>(
      'textarea.org-journal-editor-textarea'
    )!
    await act(async () => {
      setTextareaValue(textarea, 'Unsaved new journal draft')
      await flushMicrotasks()
    })

    const closeBtn = container.querySelector<HTMLButtonElement>('.org-detail-close-btn')!
    await act(async () => {
      closeBtn.click()
      await flushMicrotasks()
    })

    expect(document.body.textContent).toContain('Discard unsaved changes?')
    expect(container.querySelector('.org-detail-dialog')).not.toBeNull()
  })
})
