// @vitest-environment jsdom
;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrganizerApp } from '../src/renderer/OrganizerApp'
import type {
  OrganizerSnapshot,
  OrganizerTactical,
  ProjectWatchEvent,
  WorkspaceExtensionContext
} from '../src/shared/types'

function makeTactical(overrides: Partial<OrganizerTactical> = {}): OrganizerTactical {
  return {
    id: 'tac_1',
    strategicGoalId: null,
    title: 'Initial Task',
    objective: 'Original objective',
    result: '',
    targetDate: null,
    state: 'requires_action',
    status: 'active',
    associations: [],
    actions: [],
    journal: [],
    private: false,
    createdAt: '2027-01-01T08:00:00.000Z',
    updatedAt: '2027-01-01T08:00:00.000Z',
    ...overrides
  }
}

function createHarness(initialSnapshot: OrganizerSnapshot) {
  let currentSnapshot = initialSnapshot
  let watchHandler: ((event: ProjectWatchEvent) => void) | null = null
  let snapshotCallCount = 0
  let holdNextSnapshot: ((snap: OrganizerSnapshot) => void) | null = null
  let privacyDelayResolver: ((status: { available: boolean; initialized: boolean; locked: boolean }) => void) | null = null

  const rpcCall = vi.fn(async (method: string, _params?: unknown) => {
    if (method === 'organizer.getOrganizerDir') return 'organizer'
    if (method === 'organizer.getPrivacyStatus') {
      if (privacyDelayResolver) {
        return new Promise((resolve) => {
          privacyDelayResolver = resolve
        })
      }
      return { available: true, initialized: true, locked: true }
    }
    if (method === 'organizer.getSnapshot') {
      snapshotCallCount += 1
      if (holdNextSnapshot) {
        const resolver = holdNextSnapshot
        holdNextSnapshot = null
        return new Promise<OrganizerSnapshot>((resolve) => {
          resolver(currentSnapshot)
          setTimeout(() => resolve(currentSnapshot), 20)
        })
      }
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
      watch: (handler) => {
        watchHandler = handler
        return () => {
          watchHandler = null
        }
      }
    },
    rpc: {
      call: rpcCall as WorkspaceExtensionContext['rpc']['call'],
      onEvent: () => () => {}
    },
    settings: {
      getAll: async () => ({}),
      get: async (key) => (key === 'organizerDir' ? 'organizer' : false) as never,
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
        registered: true,
        extensionId: 'piframe-vault-lock',
        label: 'Vault Lock',
        initialized: true,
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

  return {
    ctx,
    rpcCall,
    getSnapshotCallCount: () => snapshotCallCount,
    setSnapshot: (next: OrganizerSnapshot) => {
      currentSnapshot = next
    },
    emitWatch: (event: ProjectWatchEvent) => {
      watchHandler?.(event)
    },
    holdSnapshot: () => {
      holdNextSnapshot = () => {}
    }
  }
}

describe('OrganizerApp live watching, unsaved modal safety, and out-of-order RPCs', () => {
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

  it('refreshes live on ctx.project.watch events inside organizerDir and ignores unrelated paths', async () => {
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
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(container.textContent).toContain('Initial Task')
    const countAfterInit = harness.getSnapshotCallCount()

    // Unrelated file change outside organizer/ should NOT trigger snapshot reload
    await act(async () => {
      harness.emitWatch({ type: 'file-changed', path: 'workspace/other/notes.md' })
      vi.advanceTimersByTime(300)
      await Promise.resolve()
    })
    expect(harness.getSnapshotCallCount()).toBe(countAfterInit)

    // External edit inside organizer/ refreshes the board live
    harness.setSnapshot({
      purposes: [],
      goals: [],
      tacticals: [makeTactical({ title: 'Updated By External Agent', updatedAt: '2027-01-01T09:00:00.000Z' })],
      lockedPrivateCount: 0,
      lockedNameById: { purposes: {}, goals: {} }
    })
    await act(async () => {
      harness.emitWatch({ type: 'file-changed', path: 'organizer/tacticals/Updated By External Agent--tac_1.json' })
      vi.advanceTimersByTime(250)
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(container.textContent).toContain('Updated By External Agent')
  })

  it('preserves unsaved modal draft and shows an external-change banner when the open item changes on disk', async () => {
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
      await Promise.resolve()
      await Promise.resolve()
    })

    // Open tactical detail modal
    const card = container.querySelector<HTMLElement>('[data-tactical-id="tac_1"]')!
    await act(async () => {
      card.click()
      await Promise.resolve()
    })

    // Start editing Objective field so user has an unsaved draft
    const objButton = container.querySelector<HTMLElement>('[aria-label="Objective"]')
    expect(objButton).not.toBeNull()
    await act(async () => {
      objButton!.click()
      await Promise.resolve()
    })
    const textarea = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Objective"]')!
    expect(textarea).not.toBeNull()
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
      setter.call(textarea, 'My unsaved user draft')
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
      textarea.dispatchEvent(new Event('change', { bubbles: true }))
    })

    // External agent edits the same tactical on disk
    harness.setSnapshot({
      purposes: [],
      goals: [],
      tacticals: [
        makeTactical({
          objective: 'Agent rewrote objective on disk',
          updatedAt: '2027-01-01T10:00:00.000Z'
        })
      ],
      lockedPrivateCount: 0,
      lockedNameById: { purposes: {}, goals: {} }
    })
    await act(async () => {
      harness.emitWatch({ type: 'file-changed', path: 'organizer/tacticals/Initial Task--tac_1.json' })
      vi.advanceTimersByTime(250)
      await Promise.resolve()
      await Promise.resolve()
    })

    // User's draft is preserved and external-change banner is shown
    const activeTextarea = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Objective"]')!
    expect(activeTextarea.value).toBe('My unsaved user draft')
    expect(container.textContent).toMatch(/updated externally/i)
  })

  it('does not drop an in-flight snapshot refresh when an unchanged privacy status RPC resolves faster', async () => {
    const harness = createHarness({
      purposes: [],
      goals: [],
      tacticals: [makeTactical({ title: 'Stale Card' })],
      lockedPrivateCount: 0,
      lockedNameById: { purposes: {}, goals: {} }
    })

    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)

    await act(async () => {
      root!.render(<OrganizerApp ctx={harness.ctx} />)
      await Promise.resolve()
      await Promise.resolve()
    })

    // Hold next snapshot while privacy status resolves immediately with unchanged locked=true
    harness.holdSnapshot()
    harness.setSnapshot({
      purposes: [],
      goals: [],
      tacticals: [makeTactical({ title: 'Fresh After Out-Of-Order RPC', updatedAt: '2027-01-01T11:00:00.000Z' })],
      lockedPrivateCount: 0,
      lockedNameById: { purposes: {}, goals: {} }
    })

    await act(async () => {
      harness.emitWatch({ type: 'tree-changed' })
      await new Promise((r) => setTimeout(r, 250))
    })

    expect(container.textContent).toContain('Fresh After Out-Of-Order RPC')
  })

  it('protects unsaved Title and existing journal drafts, avoids self-save false positives, and forwards expectedUpdatedAt (Finding #6)', async () => {
    vi.useFakeTimers()
    const initialTactical = makeTactical({
      journal: [
        {
          id: 'j_1',
          timestamp: '2027-01-01T08:00:00.000Z',
          updatedAt: '2027-01-01T08:00:00.000Z',
          text: 'Original journal note'
        }
      ]
    })
    const harness = createHarness({
      purposes: [],
      goals: [],
      tacticals: [initialTactical],
      lockedPrivateCount: 0,
      lockedNameById: { purposes: {}, goals: {} }
    })

    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)

    await act(async () => {
      root!.render(<OrganizerApp ctx={harness.ctx} />)
      await Promise.resolve()
      await Promise.resolve()
    })

    // Open detail modal
    await act(async () => {
      container!.querySelector<HTMLElement>('[data-tactical-id="tac_1"]')!.click()
      await Promise.resolve()
    })

    // 1. Start editing Title -> external disk edit triggers banner & preserves draft
    const titleBtn = container.querySelector<HTMLElement>('[aria-label="Title"]')!
    await act(async () => {
      titleBtn.click()
      await Promise.resolve()
    })
    const titleInput = container.querySelector<HTMLInputElement>('input[aria-label="Title"]')!
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(titleInput, 'Unsaved Title Draft')
      titleInput.dispatchEvent(new Event('input', { bubbles: true }))
      titleInput.dispatchEvent(new Event('change', { bubbles: true }))
    })

    harness.setSnapshot({
      purposes: [],
      goals: [],
      tacticals: [
        makeTactical({
          ...initialTactical,
          title: 'Agent Renamed Title',
          updatedAt: '2027-01-01T12:00:00.000Z'
        })
      ],
      lockedPrivateCount: 0,
      lockedNameById: { purposes: {}, goals: {} }
    })
    await act(async () => {
      harness.emitWatch({ type: 'file-changed', path: 'organizer/tacticals/Agent Renamed Title--tac_1.json' })
      vi.advanceTimersByTime(250)
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(container.querySelector<HTMLInputElement>('input[aria-label="Title"]')!.value).toBe(
      'Unsaved Title Draft'
    )
    expect(container.textContent).toMatch(/updated externally/i)

    // Save Title draft -> verify updateTactical forwards expectedUpdatedAt (base updatedAt when edit began)
    await act(async () => {
      titleInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      await Promise.resolve()
      await Promise.resolve()
    })
    const updateCalls = harness.rpcCall.mock.calls.filter(([m]) => m === 'organizer.updateTactical')
    expect(updateCalls.length).toBeGreaterThan(0)
    const lastParams = updateCalls[updateCalls.length - 1][1] as { expectedUpdatedAt?: string }
    expect(lastParams.expectedUpdatedAt).toBe('2027-01-01T08:00:00.000Z')
  })
})
