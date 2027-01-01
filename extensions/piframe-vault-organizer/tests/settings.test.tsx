// @vitest-environment jsdom
;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SettingsApp } from '../src/renderer/SettingsApp'
import {
  SETTING_PURPOSES_ENABLED,
  SETTING_STRATEGIC_GOALS_ENABLED,
  type SettingsTabExtensionContext
} from '../src/shared/types'

describe('piframe-vault-organizer SettingsApp (Hierarchy)', () => {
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

  it('toggles Strategic Goals and Purposes hierarchy settings without exposing a custom Storage Folder field', async () => {
    const store = new Map<string, unknown>([
      [SETTING_STRATEGIC_GOALS_ENABLED, false],
      [SETTING_PURPOSES_ENABLED, false]
    ])
    const setMock = vi.fn(async (key: string, value: unknown) => {
      store.set(key, value)
    })

    const ctx: SettingsTabExtensionContext = {
      kind: 'settingsTab',
      extensionId: 'piframe-vault-organizer',
      tabId: 'organizer',
      tabKey: 'ext:piframe-vault-organizer:organizer',
      projectPath: '/tmp/vault',
      projectTrusted: true,
      theme: { theme: 'bond', effectiveAppearance: 'dark', reducedTransparency: false },
      rpc: {
        call: vi.fn(async () => null) as unknown as SettingsTabExtensionContext['rpc']['call'],
        onEvent: () => () => {}
      },
      settings: {
        getAll: async () => Object.fromEntries(store),
        get: async <T = unknown>(key: string) => store.get(key) as T,
        set: setMock,
        delete: async () => {},
        reset: async () => {},
        onChange: () => () => {}
      },
      onThemeChange: () => () => {},
      onOpenSettings: () => {},
      onClose: () => {}
    }

    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)

    await act(async () => {
      root!.render(<SettingsApp ctx={ctx} />)
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(container.textContent).toContain('Hierarchy')
    expect(container.textContent).not.toContain('Storage Folder')
    expect(container.querySelector('input[aria-label="Organizer folder path"]')).toBeNull()

    const goalsToggle = container.querySelector<HTMLButtonElement>(
      '[aria-label="Enable Strategic Goals"]'
    )!
    const purposesToggle = container.querySelector<HTMLButtonElement>(
      '[aria-label="Enable Purposes"]'
    )!
    expect(goalsToggle).not.toBeNull()
    expect(purposesToggle.disabled).toBe(true)

    await act(async () => {
      goalsToggle.click()
      await Promise.resolve()
    })
    expect(setMock).toHaveBeenCalledWith(SETTING_STRATEGIC_GOALS_ENABLED, true, 'project')
    expect(purposesToggle.disabled).toBe(false)

    await act(async () => {
      purposesToggle.click()
      await Promise.resolve()
    })
    expect(setMock).toHaveBeenCalledWith(SETTING_PURPOSES_ENABLED, true, 'project')
  })

  it('disables This Project scope when no trusted project is open', async () => {
    const store = new Map<string, unknown>()
    const ctx: SettingsTabExtensionContext = {
      kind: 'settingsTab',
      extensionId: 'piframe-vault-organizer',
      tabId: 'organizer',
      tabKey: 'ext:piframe-vault-organizer:organizer',
      projectPath: null,
      projectTrusted: false,
      theme: { theme: 'bond', effectiveAppearance: 'dark', reducedTransparency: false },
      rpc: {
        call: vi.fn(async () => null) as unknown as SettingsTabExtensionContext['rpc']['call'],
        onEvent: () => () => {}
      },
      settings: {
        getAll: async () => Object.fromEntries(store),
        get: async <T = unknown>(key: string) => store.get(key) as T,
        set: async () => {},
        delete: async () => {},
        reset: async () => {},
        onChange: () => () => {}
      },
      onThemeChange: () => () => {},
      onOpenSettings: () => {},
      onClose: () => {}
    }

    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)

    await act(async () => {
      root!.render(<SettingsApp ctx={ctx} />)
      await Promise.resolve()
      await Promise.resolve()
    })

    const buttons = Array.from(container.querySelectorAll<HTMLButtonElement>('button'))
    const projectBtn = buttons.find((b) => b.textContent?.includes('This Project'))
    const globalBtn = buttons.find((b) => b.textContent?.includes('Global'))
    expect(projectBtn).toBeDefined()
    expect(projectBtn?.disabled).toBe(true)
    expect(globalBtn).toBeDefined()
    expect(globalBtn?.disabled).toBe(false)
    expect(globalBtn?.getAttribute('aria-pressed')).toBe('true')
  })
})
