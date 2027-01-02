/**
 * `piframe.main` backend entry for `piframe-vault-micro-apps`.
 *
 * Registers the cross-extension `'vault.micro-apps'` service, renderer-only
 * `vaultMicroApps.*` RPCs, live `vaultMicroApps.changed` events, and
 * file-tree context actions (`Run Micro-App in Browser`, `Stop Micro-App`).
 */

import {
  EVENT_VAULT_MICRO_APPS_CHANGED,
  SERVICE_VAULT_MICRO_APPS,
  type PiframeMainContext,
  type VaultMicroAppsActionResult,
  type VaultMicroAppsCreateLaunchUrlParams,
  type VaultMicroAppsMountParams,
  type VaultMicroAppsUnmountParams
} from '../shared/types'
import { VaultMicroAppManager } from './manager'

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>
  }
  return {}
}

function requireString(obj: Record<string, unknown>, key: string): string {
  const val = obj[key]
  if (typeof val !== 'string' || val.length === 0) {
    throw new Error(`Missing required '${key}' parameter.`)
  }
  return val
}

function optionalNonEmptyString(obj: Record<string, unknown>, key: string): string | undefined {
  const val = obj[key]
  if (val === undefined) return undefined
  if (typeof val !== 'string' || val.length === 0) {
    throw new Error(`Invalid '${key}' parameter: expected non-empty string.`)
  }
  return val
}

function optionalBoolean(obj: Record<string, unknown>, key: string): boolean | undefined {
  const val = obj[key]
  if (val === undefined) return undefined
  if (typeof val !== 'boolean') {
    throw new Error(`Invalid '${key}' parameter: expected boolean.`)
  }
  return val
}

function parseMountParams(params: unknown): VaultMicroAppsMountParams {
  const rec = asRecord(params)
  return {
    path: requireString(rec, 'path'),
    entry: optionalNonEmptyString(rec, 'entry'),
    allowNetwork: optionalBoolean(rec, 'allowNetwork')
  }
}

function parseLaunchUrlParams(params: unknown): VaultMicroAppsCreateLaunchUrlParams {
  const rec = asRecord(params)
  return {
    appId: optionalNonEmptyString(rec, 'appId'),
    path: optionalNonEmptyString(rec, 'path'),
    entry: optionalNonEmptyString(rec, 'entry')
  }
}

function parseUnmountParams(params: unknown): VaultMicroAppsUnmountParams {
  const rec = asRecord(params)
  return {
    appId: optionalNonEmptyString(rec, 'appId'),
    path: optionalNonEmptyString(rec, 'path')
  }
}

export function activate(ctx: PiframeMainContext): () => Promise<void> {
  const manager = new VaultMicroAppManager({
    getProjectPath: () => ctx.projectPath,
    getSettings: () => ctx.settings.getAll('effective')
  })

  const unsubChange = manager.onChange((status) => {
    ctx.emit(EVENT_VAULT_MICRO_APPS_CHANGED, status)
  })

  const unsubSettings = ctx.settings.onChange(() => {
    manager.notifySettingsChanged()
  })

  const unregisterService = ctx.services?.register(SERVICE_VAULT_MICRO_APPS, {
    getStatus: () => manager.getStatus(),
    list: () => manager.list(),
    mount: (params) => manager.mount(parseMountParams(params)),
    createLaunchUrl: (params) => manager.createLaunchUrl(parseLaunchUrlParams(params)),
    unmount: (params) => manager.unmount(parseUnmountParams(params)),
    unmountAll: () => manager.unmountAll()
  })

  const unregisterActions = ctx.registerFileTreeContextActions({
    getContextActions: (projectPath, node) => manager.getContextActions(projectPath, node),
    runContextAction: (projectPath, actionId, logicalRelPath) =>
      manager.runContextAction(projectPath, actionId, logicalRelPath)
  })

  ctx.registerRpc('vaultMicroApps.getStatus', () => manager.getStatus())

  ctx.registerRpc('vaultMicroApps.mount', async (params): Promise<VaultMicroAppsActionResult> => {
    try {
      const result = await manager.mount(parseMountParams(params))
      return { ok: true, status: manager.getStatus(), app: result.app, launchUrl: result.launchUrl }
    } catch (err) {
      return { ok: false, error: (err as Error).message, status: manager.getStatus() }
    }
  })

  ctx.registerRpc(
    'vaultMicroApps.openInBrowser',
    async (params): Promise<VaultMicroAppsActionResult> => {
      try {
        const result = await manager.openInBrowser(parseLaunchUrlParams(params))
        return {
          ok: true,
          status: manager.getStatus(),
          app: result.app,
          launchUrl: result.launchUrl
        }
      } catch (err) {
        return { ok: false, error: (err as Error).message, status: manager.getStatus() }
      }
    }
  )

  ctx.registerRpc('vaultMicroApps.createLaunchUrl', (params): VaultMicroAppsActionResult => {
    try {
      const result = manager.createLaunchUrl(parseLaunchUrlParams(params))
      return { ok: true, status: manager.getStatus(), app: result.app, launchUrl: result.launchUrl }
    } catch (err) {
      return { ok: false, error: (err as Error).message, status: manager.getStatus() }
    }
  })

  ctx.registerRpc('vaultMicroApps.restart', async (params): Promise<VaultMicroAppsActionResult> => {
    try {
      const result = await manager.restart(parseUnmountParams(params))
      return { ok: true, status: manager.getStatus(), app: result.app, launchUrl: result.launchUrl }
    } catch (err) {
      return { ok: false, error: (err as Error).message, status: manager.getStatus() }
    }
  })

  ctx.registerRpc('vaultMicroApps.stop', async (params): Promise<VaultMicroAppsActionResult> => {
    try {
      const result = await manager.unmount(parseUnmountParams(params))
      return { ok: true, status: manager.getStatus(), stopped: result.stopped }
    } catch (err) {
      return { ok: false, error: (err as Error).message, status: manager.getStatus() }
    }
  })

  ctx.registerRpc('vaultMicroApps.stopAll', async (): Promise<VaultMicroAppsActionResult> => {
    try {
      const result = await manager.unmountAll()
      return { ok: true, status: manager.getStatus(), stoppedCount: result.stoppedCount }
    } catch (err) {
      return { ok: false, error: (err as Error).message, status: manager.getStatus() }
    }
  })

  return () => {
    unsubSettings()
    unsubChange()
    unregisterActions()
    unregisterService?.()
    return manager.dispose()
  }
}

export default activate
