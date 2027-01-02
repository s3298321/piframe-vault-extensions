// @vitest-environment jsdom
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import mountSettings from '../src/renderer/settings'
import {
  DEFAULT_VAULT_MICRO_APPS_SETTINGS,
  EVENT_VAULT_MICRO_APPS_CHANGED,
  EXTENSION_ID,
  SETTING_ALLOW_NETWORK,
  SETTING_DETERMINISTIC_PORTS,
  SETTING_MAX_FILE_MB,
  type MountedMicroAppSummary,
  type SettingsTabExtensionContext,
  type VaultMicroAppsStatus
} from '../src/shared/types'

function flushPromises(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

function makeApp(overrides: Partial<MountedMicroAppSummary> = {}): MountedMicroAppSummary {
  return {
    appId: 'app-1',
    rootRelPath: 'workspace/recorder',
    defaultEntryRelPath: 'Recorder.html',
    origin: 'http://127.0.0.1:51234',
    port: 51234,
    startedAt: '2027-01-02T00:00:00.000Z',
    allowNetwork: false,
    maxFileBytes: 50 * 1024 * 1024,
    settingsStale: false,
    ...overrides
  }
}

interface FakeSettingsContextOptions {
  projectPath?: string | null
  projectTrusted?: boolean
  initialStatus?: VaultMicroAppsStatus
  userSettings?: Record<string, unknown>
  projectSettings?: Record<string, unknown>
  rpcImpl?: (method: string, params?: unknown) => Promise<unknown> | unknown
}

function createFakeSettingsContext(options: FakeSettingsContextOptions = {}) {
  const projectPath = options.projectPath === undefined ? '/tmp/vault' : options.projectPath
  const projectTrusted = options.projectTrusted ?? true

  let status: VaultMicroAppsStatus = options.initialStatus ?? {
    projectOpen: Boolean(projectPath),
    apps: []
  }

  const userStore: Record<string, unknown> = { ...(options.userSettings ?? {}) }
  const projectStore: Record<string, unknown> = { ...(options.projectSettings ?? {}) }

  const rpcEventListeners = new Set<
    (event: { extensionId: string; event: string; payload?: unknown }) => void
  >()
  const settingsListeners = new Set<
    (event: { extensionId: string; scope: 'user' | 'project' }) => void
  >()

  const getStore = (scope: 'user' | 'project' | 'effective' = 'effective'): Record<string, unknown> => {
    if (scope === 'user') return { ...userStore }
    if (scope === 'project') return { ...projectStore }
    return { ...userStore, ...projectStore }
  }

  const rpcCall = vi.fn(async (method: string, params?: unknown) => {
    if (options.rpcImpl) {
      const custom = await options.rpcImpl(method, params)
      if (custom !== undefined) return custom
    }
    if (method === 'vaultMicroApps.getStatus') return status
    if (method === 'vaultMicroApps.openInBrowser') {
      return { ok: true, status, launchUrl: 'http://127.0.0.1:51234/_micro_app/launch?token=abc' }
    }
    if (method === 'vaultMicroApps.createLaunchUrl') {
      return {
        ok: true,
        status,
        launchUrl: 'http://127.0.0.1:51234/_micro_app/launch?token=fresh-token'
      }
    }
    if (method === 'vaultMicroApps.restart') {
      return { ok: true, status }
    }
    if (method === 'vaultMicroApps.stop') {
      return { ok: true, status, stopped: true }
    }
    if (method === 'vaultMicroApps.stopAll') {
      return { ok: true, status, stoppedCount: status.apps.length }
    }
    throw new Error(`Unexpected RPC: ${method}`)
  })

  const settingsGetAll = vi.fn(async (scope: 'user' | 'project' | 'effective' = 'effective') =>
    getStore(scope)
  )
  const settingsGet = vi.fn(
    async <T = unknown>(
      key: string,
      scope: 'user' | 'project' | 'effective' = 'effective'
    ): Promise<T | undefined> => getStore(scope)[key] as T | undefined
  )
  const settingsSet = vi.fn(
    async (key: string, value: unknown, scope: 'user' | 'project' = 'project') => {
      if (scope === 'user') {
        userStore[key] = value
      } else {
        projectStore[key] = value
      }
      for (const listener of settingsListeners) {
        listener({ extensionId: EXTENSION_ID, scope })
      }
    }
  )

  const ctx: SettingsTabExtensionContext = {
    kind: 'settingsTab',
    extensionId: EXTENSION_ID,
    tabId: 'vault-micro-apps',
    tabKey: 'ext:piframe-vault-micro-apps:vault-micro-apps',
    projectPath,
    projectTrusted,
    theme: { theme: 'bond', effectiveAppearance: 'dark', reducedTransparency: false },
    rpc: {
      call: rpcCall as SettingsTabExtensionContext['rpc']['call'],
      onEvent: (handler) => {
        rpcEventListeners.add(handler)
        return () => rpcEventListeners.delete(handler)
      }
    },
    settings: {
      getAll: settingsGetAll,
      get: settingsGet as SettingsTabExtensionContext['settings']['get'],
      set: settingsSet,
      onChange: (handler) => {
        settingsListeners.add(handler)
        return () => settingsListeners.delete(handler)
      }
    },
    onClose: () => {}
  }

  return {
    ctx,
    rpcCall,
    settingsGetAll,
    settingsGet,
    settingsSet,
    emitStatus: (next: VaultMicroAppsStatus) => {
      status = next
      for (const listener of rpcEventListeners) {
        listener({
          extensionId: EXTENSION_ID,
          event: EVENT_VAULT_MICRO_APPS_CHANGED,
          payload: next
        })
      }
    },
    getListenerCounts: () => ({
      rpc: rpcEventListeners.size,
      settings: settingsListeners.size
    })
  }
}

describe('piframe-vault-micro-apps Settings UI', () => {
  let container: HTMLDivElement
  let clipboardWriteText: ReturnType<typeof vi.fn>
  const cleanups: Array<() => void> = []

  const mountTracked = (ctx: SettingsTabExtensionContext): (() => void) => {
    const unmount = mountSettings(container, ctx)
    let called = false
    const wrapped = () => {
      if (called) return
      called = true
      unmount()
    }
    cleanups.push(wrapped)
    return wrapped
  }

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    clipboardWriteText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: clipboardWriteText }
    })
  })

  afterEach(() => {
    while (cleanups.length > 0) {
      cleanups.pop()!()
    }
    container.remove()
    document.getElementById('piframe-vault-micro-apps-settings-style')?.remove()
    vi.restoreAllMocks()
  })

  it('renders SettingsHeader with This Project / Global scope switch and respects trust state', async () => {
    const trusted = createFakeSettingsContext({
      projectPath: '/tmp/vault',
      projectTrusted: true,
      userSettings: { [SETTING_ALLOW_NETWORK]: false },
      projectSettings: { [SETTING_ALLOW_NETWORK]: true }
    })

    const unmountTrusted = mountTracked(trusted.ctx)
    await flushPromises()

    const heading = container.querySelector('.pf-settings-header h3')
    expect(heading?.textContent).toBe('Vault Micro-Apps')

    const radios = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="radio"]'))
    expect(radios.map((el) => el.textContent?.trim())).toEqual(['This Project', 'Global'])
    expect(radios[0].getAttribute('aria-checked')).toBe('true')
    expect(radios[0].disabled).toBe(false)
    expect(radios[1].getAttribute('aria-checked')).toBe('false')
    expect(trusted.settingsGetAll).toHaveBeenCalledWith('effective')

    const allowNetSwitch = container.querySelector<HTMLButtonElement>(
      'button[role="switch"][aria-label*="external HTTPS"]'
    )!
    expect(allowNetSwitch.getAttribute('aria-checked')).toBe('true')

    // Switch to Global
    radios[1].click()
    await flushPromises()
    expect(trusted.settingsGetAll).toHaveBeenLastCalledWith('user')
    const allowNetAfterSwitch = container.querySelector<HTMLButtonElement>(
      'button[role="switch"][aria-label*="external HTTPS"]'
    )!
    expect(allowNetAfterSwitch.getAttribute('aria-checked')).toBe('false')
    unmountTrusted()

    // Untrusted project defaults to Global with This Project disabled
    const untrusted = createFakeSettingsContext({
      projectPath: '/tmp/untrusted',
      projectTrusted: false
    })
    const unmountUntrusted = mountTracked(untrusted.ctx)
    await flushPromises()

    const untrustedRadios = Array.from(
      container.querySelectorAll<HTMLButtonElement>('[role="radio"]')
    )
    expect(untrustedRadios[0].disabled).toBe(true)
    expect(untrustedRadios[1].getAttribute('aria-checked')).toBe('true')
    expect(untrusted.settingsGetAll).toHaveBeenCalledWith('user')
    unmountUntrusted()
  })

  it('renders running micro-apps list, handles Open / Copy Launch URL / Stop / Stop All, and live-updates on vaultMicroApps.changed', async () => {
    const app1 = makeApp({
      appId: 'app-1',
      rootRelPath: 'workspace/recorder',
      port: 51234,
      allowNetwork: false
    })
    const app2 = makeApp({
      appId: 'app-2',
      rootRelPath: 'workspace/diet',
      defaultEntryRelPath: 'index.html',
      origin: 'http://127.0.0.1:52345',
      port: 52345,
      allowNetwork: true
    })

    const fake = createFakeSettingsContext({
      initialStatus: { projectOpen: true, apps: [app1] }
    })

    const unmount = mountTracked(fake.ctx)
    await flushPromises()

    expect(container.textContent).toContain('workspace/recorder')
    expect(container.textContent).toContain('127.0.0.1:51234')
    expect(container.textContent).not.toContain('workspace/diet')

    // Live update without remounting
    fake.emitStatus({ projectOpen: true, apps: [app1, app2] })
    expect(container.textContent).toContain('workspace/diet')
    expect(container.textContent).toContain('127.0.0.1:52345')

    const findButtonByLabel = (label: string, root: ParentNode = container): HTMLButtonElement => {
      const btn = Array.from(root.querySelectorAll<HTMLButtonElement>('button')).find(
        (el) => el.textContent?.trim() === label
      )
      if (!btn) throw new Error(`Missing button "${label}"`)
      return btn
    }

    // Open
    findButtonByLabel('Open').click()
    await flushPromises()
    expect(fake.rpcCall).toHaveBeenCalledWith('vaultMicroApps.openInBrowser', { appId: 'app-1' })

    // Copy Launch URL
    findButtonByLabel('Copy Launch URL').click()
    await flushPromises()
    expect(fake.rpcCall).toHaveBeenCalledWith('vaultMicroApps.createLaunchUrl', { appId: 'app-1' })
    expect(clipboardWriteText).toHaveBeenCalledWith(
      'http://127.0.0.1:51234/_micro_app/launch?token=fresh-token'
    )

    // Stop
    findButtonByLabel('Stop').click()
    await flushPromises()
    expect(fake.rpcCall).toHaveBeenCalledWith('vaultMicroApps.stop', { appId: 'app-1' })

    // Stop All
    findButtonByLabel('Stop All').click()
    await flushPromises()
    expect(fake.rpcCall).toHaveBeenCalledWith('vaultMicroApps.stopAll')

    // Clipboard error banner
    clipboardWriteText.mockRejectedValueOnce(new Error('Clipboard unavailable'))
    findButtonByLabel('Copy Launch URL').click()
    await flushPromises()
    const alert = container.querySelector('[role="alert"]')
    expect(alert?.textContent).toContain('Clipboard unavailable')

    unmount()
  })

  it('shows Restart to apply settings badge and Restart button when settingsStale is true', async () => {
    const staleApp = makeApp({
      appId: 'stale-1',
      rootRelPath: 'workspace/recorder',
      settingsStale: true
    })
    const fake = createFakeSettingsContext({
      initialStatus: { projectOpen: true, apps: [staleApp] }
    })

    const unmount = mountTracked(fake.ctx)
    await flushPromises()

    expect(container.textContent).toContain('Restart to apply settings')
    const restartBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
      (el) => el.textContent?.trim() === 'Restart'
    )
    expect(restartBtn).toBeDefined()
    restartBtn!.click()
    await flushPromises()

    expect(fake.rpcCall).toHaveBeenCalledWith('vaultMicroApps.restart', { appId: 'stale-1' })
    unmount()
  })

  it('validates and writes deterministicPorts, maxFileMb (1-500), and allowNetwork to active scope', async () => {
    const fake = createFakeSettingsContext({
      projectPath: '/tmp/vault',
      projectTrusted: true,
      userSettings: { ...DEFAULT_VAULT_MICRO_APPS_SETTINGS }
    })

    const unmount = mountTracked(fake.ctx)
    await flushPromises()

    const portsSwitch = container.querySelector<HTMLButtonElement>(
      'button[role="switch"][aria-label*="Deterministic ports"]'
    )!
    expect(portsSwitch.getAttribute('aria-checked')).toBe('true')
    portsSwitch.click()
    await flushPromises()
    expect(fake.settingsSet).toHaveBeenCalledWith(SETTING_DETERMINISTIC_PORTS, false, 'project')

    const allowNetSwitch = container.querySelector<HTMLButtonElement>(
      'button[role="switch"][aria-label*="external HTTPS"]'
    )!
    expect(allowNetSwitch.getAttribute('aria-checked')).toBe('false')
    expect(container.textContent).toContain('offline-only')
    allowNetSwitch.click()
    await flushPromises()
    expect(fake.settingsSet).toHaveBeenCalledWith(SETTING_ALLOW_NETWORK, true, 'project')

    const maxFileInput = container.querySelector<HTMLInputElement>(
      'input[type="number"][aria-label*="Maximum file write size"]'
    )!
    expect(maxFileInput.value).toBe('50')

    // Invalid values (0, 501) must not write and must mark invalid
    maxFileInput.value = '0'
    maxFileInput.dispatchEvent(new Event('change'))
    await flushPromises()
    expect(maxFileInput.getAttribute('aria-invalid')).toBe('true')
    expect(fake.settingsSet).not.toHaveBeenCalledWith(SETTING_MAX_FILE_MB, 0, expect.anything())

    maxFileInput.value = '501'
    maxFileInput.dispatchEvent(new Event('change'))
    await flushPromises()
    expect(maxFileInput.getAttribute('aria-invalid')).toBe('true')
    expect(fake.settingsSet).not.toHaveBeenCalledWith(SETTING_MAX_FILE_MB, 501, expect.anything())

    // Valid value writes on active scope
    maxFileInput.value = '128'
    maxFileInput.dispatchEvent(new Event('change'))
    await flushPromises()
    const updatedMaxFileInput = container.querySelector<HTMLInputElement>(
      'input[type="number"][aria-label*="Maximum file write size"]'
    )!
    expect(updatedMaxFileInput.getAttribute('aria-invalid')).not.toBe('true')
    expect(updatedMaxFileInput.value).toBe('128')
    expect(fake.settingsSet).toHaveBeenCalledWith(SETTING_MAX_FILE_MB, 128, 'project')

    // Restoring invalid value back to current saved value clears error without redundant write
    updatedMaxFileInput.value = '501'
    updatedMaxFileInput.dispatchEvent(new Event('change'))
    expect(updatedMaxFileInput.getAttribute('aria-invalid')).toBe('true')
    updatedMaxFileInput.value = '128'
    updatedMaxFileInput.dispatchEvent(new Event('change'))
    expect(updatedMaxFileInput.getAttribute('aria-invalid')).not.toBe('true')

    // Switch to Global and write there
    const radios = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="radio"]'))
    radios[1].click()
    await flushPromises()

    const globalPortsSwitch = container.querySelector<HTMLButtonElement>(
      'button[role="switch"][aria-label*="Deterministic ports"]'
    )!
    globalPortsSwitch.click()
    await flushPromises()
    expect(fake.settingsSet).toHaveBeenCalledWith(SETTING_DETERMINISTIC_PORTS, false, 'user')

    unmount()
  })

  it('preserves fresher vaultMicroApps.changed state when slow initial getStatus resolves or rejects later', async () => {
    let resolveInitialStatus!: (value: VaultMicroAppsStatus) => void
    const initialStatusPromise = new Promise<VaultMicroAppsStatus>((resolve) => {
      resolveInitialStatus = resolve
    })

    const fake = createFakeSettingsContext({
      rpcImpl: (method) => {
        if (method === 'vaultMicroApps.getStatus') return initialStatusPromise
        return undefined
      }
    })

    const unmount = mountTracked(fake.ctx)
    const newerApp = makeApp({
      appId: 'app-fresh',
      rootRelPath: 'workspace/fresh-app',
      port: 54321
    })

    fake.emitStatus({ projectOpen: true, apps: [newerApp] })
    expect(container.textContent).toContain('workspace/fresh-app')
    expect(container.textContent).toContain('127.0.0.1:54321')

    resolveInitialStatus({ projectOpen: true, apps: [] })
    await flushPromises()

    expect(container.textContent).toContain('workspace/fresh-app')
    expect(container.textContent).toContain('127.0.0.1:54321')
    unmount()

    // Rejecting slow initial getStatus after a push event must not replace state or show an error banner.
    let rejectInitialStatus!: (err: Error) => void
    const failingInitialPromise = new Promise<VaultMicroAppsStatus>((_, reject) => {
      rejectInitialStatus = reject
    })

    const fake2 = createFakeSettingsContext({
      rpcImpl: (method) => {
        if (method === 'vaultMicroApps.getStatus') return failingInitialPromise
        return undefined
      }
    })

    const unmount2 = mountTracked(fake2.ctx)
    fake2.emitStatus({ projectOpen: true, apps: [newerApp] })
    rejectInitialStatus(new Error('late stale failure'))
    await flushPromises()

    expect(container.textContent).toContain('workspace/fresh-app')
    expect(container.querySelector('[role="alert"]')).toBeNull()
    unmount2()
  })

  it('cleans up injected style tag and event listeners on unmount and uses only CSS variables in styles.css', async () => {
    const fake = createFakeSettingsContext()
    const unmount = mountTracked(fake.ctx)
    await flushPromises()

    expect(document.getElementById('piframe-vault-micro-apps-settings-style')).not.toBeNull()
    expect(fake.getListenerCounts()).toEqual({ rpc: 1, settings: 1 })

    unmount()

    expect(document.getElementById('piframe-vault-micro-apps-settings-style')).toBeNull()
    expect(fake.getListenerCounts()).toEqual({ rpc: 0, settings: 0 })

    const cssPath = path.resolve(import.meta.dirname, '../src/renderer/styles.css')
    const cssText = fs.readFileSync(cssPath, 'utf8')
    expect(cssText).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(cssText).toContain('var(--')
  })
})
