// @vitest-environment jsdom
;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrganizerApp } from '../src/renderer/OrganizerApp'
import type {
  OrganizerSnapshot,
  OrganizerTactical,
  TacticalRoutine,
  TacticalRoutineStatus,
  WorkspaceExtensionContext
} from '../src/shared/types'

function makeTactical(overrides: Partial<OrganizerTactical> = {}): OrganizerTactical {
  return {
    id: 'tac_1',
    strategicGoalId: null,
    title: 'Run 10K Prep',
    objective: 'Build aerobic base',
    result: '',
    targetDate: null,
    state: 'requires_action',
    status: 'active',
    associations: [],
    actions: [],
    routines: [],
    journal: [],
    private: false,
    createdAt: '2027-01-01T08:00:00.000Z',
    updatedAt: '2027-01-01T08:00:00.000Z',
    ...overrides
  }
}

function createHarness(initialSnapshot: OrganizerSnapshot) {
  let currentSnapshot = initialSnapshot
  let routineCounter = 1

  const rpcCall = vi.fn(async (method: string, params?: unknown) => {
    if (method === 'organizer.getPrivacyStatus') {
      return { available: false, initialized: false, locked: true }
    }
    if (method === 'organizer.getSnapshot') {
      return currentSnapshot
    }
    if (method === 'organizer.addRoutine') {
      const rec = params as {
        tacticalId: string
        label: string
        endDate?: string | null
        status?: TacticalRoutineStatus
      }
      const now = '2027-01-02T09:00:00.000Z'
      const created: TacticalRoutine = {
        id: `rtn_${routineCounter++}`,
        label: rec.label,
        endDate: rec.endDate ?? null,
        status: rec.status ?? 'ongoing',
        createdAt: now,
        updatedAt: now
      }
      currentSnapshot = {
        ...currentSnapshot,
        tacticals: currentSnapshot.tacticals.map((t) =>
          t.id === rec.tacticalId
            ? { ...t, updatedAt: now, routines: [...t.routines, created] }
            : t
        )
      }
      return created
    }
    if (method === 'organizer.updateRoutine') {
      const rec = params as {
        tacticalId: string
        routineId: string
        label?: string
        endDate?: string | null
        status?: TacticalRoutineStatus
      }
      const now = '2027-01-02T09:05:00.000Z'
      let updatedRoutine: TacticalRoutine | null = null
      currentSnapshot = {
        ...currentSnapshot,
        tacticals: currentSnapshot.tacticals.map((t) => {
          if (t.id !== rec.tacticalId) return t
          return {
            ...t,
            updatedAt: now,
            routines: t.routines.map((r) => {
              if (r.id !== rec.routineId) return r
              updatedRoutine = {
                ...r,
                label: rec.label !== undefined ? rec.label : r.label,
                endDate: rec.endDate !== undefined ? rec.endDate : r.endDate,
                status: rec.status !== undefined ? rec.status : r.status,
                updatedAt: now
              }
              return updatedRoutine
            })
          }
        })
      }
      return updatedRoutine
    }
    if (method === 'organizer.deleteRoutine') {
      const rec = params as { tacticalId: string; routineId: string }
      const now = '2027-01-02T09:10:00.000Z'
      currentSnapshot = {
        ...currentSnapshot,
        tacticals: currentSnapshot.tacticals.map((t) =>
          t.id === rec.tacticalId
            ? {
                ...t,
                updatedAt: now,
                routines: t.routines.filter((r) => r.id !== rec.routineId)
              }
            : t
        )
      }
      return { deleted: true }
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

function setSelectValue(select: HTMLSelectElement, nextValue: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!
  setter.call(select, nextValue)
  select.dispatchEvent(new Event('change', { bubbles: true }))
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
}

describe('Organizer RoutinesSection UI and Kanban status dot integration', () => {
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

  it('renders Routines directly below Actions, supports add/edit/clear-endDate/stop/delete, and updates the Kanban card dot', async () => {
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

    // Initially no status dot on card
    expect(container.querySelector('[data-tactical-id="tac_1"] .org-card-action-dot')).toBeNull()

    // Open tactical detail modal
    await act(async () => {
      container!.querySelector<HTMLElement>('[data-tactical-id="tac_1"]')!.click()
      await flushMicrotasks()
    })

    // Routines section exists directly after Actions section with empty state
    const leftSections = Array.from(
      container.querySelectorAll<HTMLElement>('.org-detail-col--left > section[data-field]')
    ).map((el) => el.dataset.field)
    const actionsIdx = leftSections.indexOf('actions')
    const routinesIdx = leftSections.indexOf('routines')
    expect(actionsIdx).toBeGreaterThan(-1)
    expect(routinesIdx).toBe(actionsIdx + 1)

    const routinesSection = container.querySelector<HTMLElement>('section[data-field="routines"]')!
    expect(routinesSection.textContent).toContain('No routines yet.')

    // Open add routine form -> verify no TimePicker exists in routines section
    await act(async () => {
      routinesSection.querySelector<HTMLButtonElement>('[aria-label="Add routine"]')!.click()
      await flushMicrotasks()
    })
    expect(routinesSection.querySelector('.pf-time-trigger')).toBeNull()

    const labelField = routinesSection.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="Routine label"]'
    )!
    await act(async () => {
      setTextareaValue(labelField, '30m Zone 2 run')
      await flushMicrotasks()
    })

    // Pick an end date via DatePicker
    await act(async () => {
      routinesSection.querySelector<HTMLButtonElement>('[aria-label="Routine end date"]')!.click()
      await flushMicrotasks()
    })
    const dayBtn = document.body.querySelector<HTMLButtonElement>('.pf-date-popover .pf-date-day:not(.is-outside)')!
    await act(async () => {
      dayBtn.click()
      await flushMicrotasks()
    })

    // Default status is Ongoing
    const statusSelect = routinesSection.querySelector<HTMLSelectElement>(
      'select[aria-label="Routine status"]'
    )!
    expect(statusSelect.value).toBe('ongoing')

    // Submit add form
    await act(async () => {
      routinesSection.querySelector<HTMLButtonElement>('button[type="submit"]')!.click()
      await flushMicrotasks()
    })

    const addCalls = harness.rpcCall.mock.calls.filter(([m]) => m === 'organizer.addRoutine')
    expect(addCalls).toHaveLength(1)
    expect(addCalls[0][1]).toMatchObject({
      tacticalId: 'tac_1',
      label: '30m Zone 2 run',
      status: 'ongoing'
    })
    expect((addCalls[0][1] as { endDate: string | null }).endDate).toMatch(/^\d{4}-\d{2}-\d{2}$/)

    // Kanban card now has a green dot labeled Ongoing routine
    const greenDot = container.querySelector<HTMLElement>(
      '[data-tactical-id="tac_1"] .org-card-action-dot'
    )
    expect(greenDot?.dataset.urgency).toBe('green')
    expect(greenDot?.getAttribute('aria-label')).toBe('Ongoing routine')

    // Inline edit routine label
    const titleBtn = routinesSection.querySelector<HTMLElement>(
      '[aria-label="Title for 30m Zone 2 run"]'
    )!
    await act(async () => {
      titleBtn.click()
      await flushMicrotasks()
    })
    const inlineInput = routinesSection.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="Title for 30m Zone 2 run"]'
    )!
    await act(async () => {
      setTextareaValue(inlineInput, '45m Zone 2 run')
      inlineInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      await flushMicrotasks()
    })
    expect(
      harness.rpcCall.mock.calls.some(
        ([m, p]) =>
          m === 'organizer.updateRoutine' &&
          (p as { label?: string }).label === '45m Zone 2 run'
      )
    ).toBe(true)

    // Clear endDate via DatePicker Clear button -> sends endDate: null
    await act(async () => {
      routinesSection
        .querySelector<HTMLButtonElement>('[aria-label="End date for 45m Zone 2 run"]')!
        .click()
      await flushMicrotasks()
    })
    const clearBtn = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('.pf-date-popover .pf-date-footer-btn')
    ).find((b) => b.textContent?.trim() === 'Clear')!
    await act(async () => {
      clearBtn.click()
      await flushMicrotasks()
    })
    expect(
      harness.rpcCall.mock.calls.some(
        ([m, p]) =>
          m === 'organizer.updateRoutine' && (p as { endDate?: unknown }).endDate === null
      )
    ).toBe(true)

    // Switch status to Stopped -> row gets is-status-stopped and card dot disappears
    const rowStatus = routinesSection.querySelector<HTMLSelectElement>(
      'select[aria-label="Status for 45m Zone 2 run"]'
    )!
    await act(async () => {
      setSelectValue(rowStatus, 'stopped')
      await flushMicrotasks()
    })
    const row = routinesSection.querySelector<HTMLElement>('[data-routine-id="rtn_1"]')!
    expect(row.classList.contains('is-status-stopped')).toBe(true)
    expect(container.querySelector('[data-tactical-id="tac_1"] .org-card-action-dot')).toBeNull()

    // Delete routine
    await act(async () => {
      routinesSection
        .querySelector<HTMLButtonElement>('[aria-label="Delete 45m Zone 2 run"]')!
        .click()
      await flushMicrotasks()
    })
    expect(
      harness.rpcCall.mock.calls.filter(([m]) => m === 'organizer.deleteRoutine')
    ).toHaveLength(1)
    expect(routinesSection.textContent).toContain('No routines yet.')
  })

  it('gives overdue action urgency precedence over an ongoing routine on the Kanban card dot', async () => {
    const harness = createHarness({
      purposes: [],
      goals: [],
      tacticals: [
        makeTactical({
          actions: [
            {
              id: 'act_1',
              label: 'Overdue step',
              dueAt: '2020-01-01',
              status: 'planned',
              createdAt: '2027-01-01T08:00:00.000Z',
              updatedAt: '2027-01-01T08:00:00.000Z'
            }
          ],
          routines: [
            {
              id: 'rtn_1',
              label: 'Daily practice',
              endDate: null,
              status: 'ongoing',
              createdAt: '2027-01-01T08:00:00.000Z',
              updatedAt: '2027-01-01T08:00:00.000Z'
            }
          ]
        })
      ],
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

    const dot = container.querySelector<HTMLElement>(
      '[data-tactical-id="tac_1"] .org-card-action-dot'
    )
    expect(dot?.dataset.urgency).toBe('red')
    expect(dot?.getAttribute('aria-label')).toBe('Planned action overdue')
  })

  it('styles stopped routine rows with muted strikethrough text matching done/cancelled actions', () => {
    const css = readFileSync(
      path.resolve(import.meta.dirname, '../src/renderer/styles.css'),
      'utf8'
    )
    expect(css).toContain('.org-action-row.is-status-stopped .org-inline-text.org-action-label')
  })
})
