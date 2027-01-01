// @vitest-environment jsdom
;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SettingsApp } from '../src/renderer/SettingsApp'
import { SETTING_ORGANIZER_DIR, type SettingsTabExtensionContext } from '../src/shared/types'

describe('piframe-vault-organizer SettingsApp (Storage Folder)', () => {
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

  it('validates and saves pointer-only organizerDir setting without moving files', async () => {
    const store = new Map<string, unknown>([[SETTING_ORGANIZER_DIR, 'organizer']])
    const setMock = vi.fn(async (key: string, value: unknown) => {
      store.set(key, value)
    })
    const rpcCall = vi.fn(async () => null)

    const ctx: SettingsTabExtensionContext = {
      kind: 'settingsTab',
      extensionId: 'piframe-vault-organizer',
      tabId: 'organizer',
      tabKey: 'ext:piframe-vault-organizer:organizer',
      projectPath: '/tmp/vault',
      projectTrusted: true,
      theme: { theme: 'bond', effectiveAppearance: 'dark', reducedTransparency: false },
      rpc: {
        call: rpcCall as unknown as SettingsTabExtensionContext['rpc']['call'],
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

    expect(container.textContent).toContain('Storage Folder')
    expect(container.textContent).toMatch(/without moving/i)

    const input = container.querySelector<HTMLInputElement>('input[aria-label="Organizer folder path"]')!
    expect(input).not.toBeNull()
    expect(input.value).toBe('organizer')

    const form = input.closest('form')!
    const setInputValue = (val: string) => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(input, val)
      input.dispatchEvent(new Event('input', { bubbles: true }))
      input.dispatchEvent(new Event('change', { bubbles: true }))
    }

    // Invalid reserved path `.pi/org` rejected
    await act(async () => {
      setInputValue('.pi/org')
    })
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      await Promise.resolve()
    })
    expect(setMock).not.toHaveBeenCalled()
    expect(container.textContent).toMatch(/\.pi|\.piframe|reserved/i)

    // Valid custom folder saved
    await act(async () => {
      setInputValue('planning/board')
    })
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      await Promise.resolve()
    })
    expect(setMock).toHaveBeenCalledWith(SETTING_ORGANIZER_DIR, 'planning/board', 'project')
  })

  it('disables This Project scope when no trusted project is open', async () => {
    const store = new Map<string, unknown>([[SETTING_ORGANIZER_DIR, 'organizer']])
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
