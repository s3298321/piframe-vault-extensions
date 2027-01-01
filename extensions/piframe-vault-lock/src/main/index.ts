/**
 * `piframe.main` backend entry for `piframe-vault-lock`.
 *
 * Registers `VaultLockLayer` with `ProjectManager` via `ctx.registerFileLayer`,
 * exposes the cross-extension `'vault.privacy'` service for normal project paths,
 * and registers renderer-only `vaultLock.*` RPC methods. Never exposes key material
 * or decryption tools to Pi sessions.
 */

import type { PiframeMainContext, PrivateActionRpcResult } from '../shared/types'
import { VaultLockLayer } from './vault-lock-layer'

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

export const SERVICE_VAULT_PRIVACY = 'vault.privacy'

export function activate(ctx: PiframeMainContext): () => void {
  const layer = new VaultLockLayer()
  const unregisterLayer = ctx.registerFileLayer ? ctx.registerFileLayer(layer) : () => {}

  const unsubChange = layer.onChange(() => {
    ctx.emit('vaultLock.statusChanged', layer.getRpcStatus(ctx.projectPath))
  })

  const requireProjectPath = (): string => {
    if (!ctx.projectPath) {
      throw new Error('No vault is currently open.')
    }
    return ctx.projectPath
  }

  const unregisterPrivacyService = ctx.services?.register(SERVICE_VAULT_PRIVACY, {
    getStatus: () => layer.getRpcStatus(ctx.projectPath),
    lock: () => {
      layer.lock()
      return layer.getRpcStatus(ctx.projectPath)
    },
    isPrivateFile: (params) => {
      const projectPath = requireProjectPath()
      const relPath = requireString(asRecord(params), 'path')
      return layer.isVaultFilePrivate(projectPath, relPath)
    },
    makeFilePrivate: (params) => {
      const projectPath = requireProjectPath()
      const relPath = requireString(asRecord(params), 'path')
      return layer.makeVaultFilePrivate(projectPath, relPath)
    },
    makeFilePublic: (params) => {
      const projectPath = requireProjectPath()
      const relPath = requireString(asRecord(params), 'path')
      return layer.makeVaultFilePublic(projectPath, relPath)
    },
    readPrivateText: (params) => {
      const projectPath = requireProjectPath()
      const relPath = requireString(asRecord(params), 'path')
      return layer.readVaultPrivateText(projectPath, relPath)
    },
    writePrivateText: (params) => {
      const projectPath = requireProjectPath()
      const rec = asRecord(params)
      const relPath = requireString(rec, 'path')
      if (typeof rec.content !== 'string') {
        throw new Error("Missing required 'content' parameter.")
      }
      return layer.writeVaultPrivateText(projectPath, relPath, rec.content)
    },
    renamePrivateFile: (params) => {
      const projectPath = requireProjectPath()
      const rec = asRecord(params)
      const oldPath = requireString(rec, 'oldPath')
      const newPath = requireString(rec, 'newPath')
      return layer.renameVaultPrivateFile(projectPath, oldPath, newPath)
    },
    deletePrivateFile: (params) => {
      const projectPath = requireProjectPath()
      const relPath = requireString(asRecord(params), 'path')
      return layer.deleteVaultPrivateFile(projectPath, relPath)
    }
  })

  ctx.registerRpc('vaultLock.getStatus', () => layer.getRpcStatus(ctx.projectPath))

  ctx.registerRpc('vaultLock.setupPassword', (params): PrivateActionRpcResult => {
    if (!ctx.projectPath) {
      return { ok: false, error: 'No vault is currently open.' }
    }
    try {
      const password = requireString(asRecord(params), 'password')
      const status = layer.setupPassword(ctx.projectPath, password)
      return { ok: true, status }
    } catch (err) {
      return { ok: false, error: (err as Error).message }
    }
  })

  ctx.registerRpc('vaultLock.unlock', (params): PrivateActionRpcResult => {
    if (!ctx.projectPath) {
      return { ok: false, error: 'No vault is currently open.' }
    }
    try {
      const password = requireString(asRecord(params), 'password')
      const status = layer.unlock(ctx.projectPath, password)
      return { ok: true, status }
    } catch (err) {
      return { ok: false, error: (err as Error).message }
    }
  })

  ctx.registerRpc('vaultLock.lock', (): PrivateActionRpcResult => {
    layer.lock()
    return { ok: true, status: layer.getRpcStatus(ctx.projectPath) }
  })

  ctx.registerRpc('vaultLock.changePassword', (params): PrivateActionRpcResult => {
    if (!ctx.projectPath) {
      return { ok: false, error: 'No vault is currently open.' }
    }
    try {
      const rec = asRecord(params)
      const currentPassword = requireString(rec, 'currentPassword')
      const newPassword = requireString(rec, 'newPassword')
      const status = layer.changePassword(ctx.projectPath, currentPassword, newPassword)
      return { ok: true, status }
    } catch (err) {
      return { ok: false, error: (err as Error).message }
    }
  })

  return () => {
    unsubChange()
    unregisterPrivacyService?.()
    unregisterLayer()
    layer.dispose()
  }
}

export default activate
