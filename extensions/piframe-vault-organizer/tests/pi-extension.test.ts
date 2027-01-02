import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import organizerPiExtension from '../index'

const EXT_ROOT = path.resolve(import.meta.dirname, '..')

interface RegisteredTool {
  name: string
  description: string
  execute: (toolCallId: string, params: Record<string, unknown>, signal?: AbortSignal, onUpdate?: unknown, ctx?: { cwd?: string }) => Promise<{
    content: Array<{ type: string; text: string }>
    details?: Record<string, unknown>
    isError?: boolean
  }>
}

function setupPiExtension() {
  const tools = new Map<string, RegisteredTool>()
  organizerPiExtension({
    registerTool: (def: RegisteredTool) => {
      tools.set(def.name, def)
    }
  } as never)
  return tools
}

describe('piframe-vault-organizer Pi extension (4 pure UI tools only)', () => {
  afterEach(() => {
    delete globalThis.__PIFRAME_ORGANIZER__
    delete (globalThis as Record<string, unknown>).__PIFRAME__
  })

  it('registers ONLY the 4 pure UI awareness/navigation tools (zero CRUD/query tools)', () => {
    const tools = setupPiExtension()
    expect([...tools.keys()].sort()).toEqual([
      'organizer_close_item',
      'organizer_get_active_item',
      'organizer_open_item',
      'organizer_set_filters'
    ])
  })

  it('organizer_get_active_item returns filePath for non-private items and null for locked/private items', async () => {
    const vaultDir = mkdtempSync(path.join(os.tmpdir(), 'org-pi-ext-'))
    try {
      const tools = setupPiExtension()
      const getActive = tools.get('organizer_get_active_item')!

      globalThis.__PIFRAME_ORGANIZER__ = {
        vaultPath: vaultDir,
        getActiveItem: () => ({
          kind: 'tactical',
          id: 'tg_1',
          title: 'Ship v1',
          filePath: 'organizer/tactical-goals/Ship v1--tg_1.json'
        }),
        getHierarchySettings: () => ({ strategicGoalsEnabled: true, purposesEnabled: true }),
        notifyChanged: () => {}
      }

      const res = await getActive.execute('call-1', {}, undefined, undefined, { cwd: vaultDir })
      expect(res.details?.active).toEqual({
        kind: 'tactical',
        id: 'tg_1',
        title: 'Ship v1',
        filePath: 'organizer/tactical-goals/Ship v1--tg_1.json'
      })

      // When active item is private, bridge returns null -> tool returns active: null
      globalThis.__PIFRAME_ORGANIZER__ = {
        vaultPath: vaultDir,
        getActiveItem: () => null,
        getHierarchySettings: () => ({ strategicGoalsEnabled: true, purposesEnabled: true }),
        notifyChanged: () => {}
      }
      const lockedRes = await getActive.execute('call-2', {}, undefined, undefined, { cwd: vaultDir })
      expect(lockedRes.details?.active).toBeNull()
    } finally {
      rmSync(vaultDir, { recursive: true, force: true })
    }
  })

  it('organizer_open_item refuses private .json.vlock items on disk and opens public .json items (even inside .vlock-private folders)', async () => {
    const vaultDir = mkdtempSync(path.join(os.tmpdir(), 'org-pi-open-'))
    try {
      mkdirSync(path.join(vaultDir, 'organizer/tactical-goals'), { recursive: true })
      writeFileSync(path.join(vaultDir, 'organizer/tactical-goals/Public--tg_pub.json'), '{"id":"tg_pub"}', 'utf8')
      writeFileSync(path.join(vaultDir, 'organizer/tactical-goals/Secret--tg_priv.json.vlock'), Buffer.from([0x56, 0x4c]))

      const dispatched: Array<Record<string, unknown>> = []
      ;(globalThis as Record<string, unknown>).__PIFRAME__ = {
        getProjectPath: () => vaultDir,
        navigation: {
          navigateWorkspace: async (req: Record<string, unknown>) => {
            dispatched.push(req)
            return { ok: true, workspace: { extensionId: 'piframe-vault-organizer', workspaceId: 'organizer' } }
          }
        }
      }
      globalThis.__PIFRAME_ORGANIZER__ = {
        vaultPath: vaultDir,
        getActiveItem: () => null,
        getHierarchySettings: () => ({ strategicGoalsEnabled: true, purposesEnabled: true }),
        notifyChanged: () => {}
      }

      const tools = setupPiExtension()
      const openTool = tools.get('organizer_open_item')!

      const refused = await openTool.execute(
        'call-priv',
        { entityType: 'tactical', id: 'tg_priv' },
        undefined,
        undefined,
        { cwd: vaultDir }
      )
      expect(refused.isError).toBe(true)
      expect(dispatched).toHaveLength(0)

      const ok = await openTool.execute(
        'call-pub',
        { entityType: 'tactical', id: 'tg_pub' },
        undefined,
        undefined,
        { cwd: vaultDir }
      )
      expect(ok.isError).not.toBe(true)
      expect(dispatched).toHaveLength(1)

      // Plaintext .json files inside a .vlock-private folder remain public and openable
      writeFileSync(
        path.join(vaultDir, 'organizer/tactical-goals/.vlock-private'),
        JSON.stringify({ format: 'vlock-folder', version: 1 }),
        'utf8'
      )
      const allowedPublicInPrivateFolder = await openTool.execute(
        'call-subtree',
        { entityType: 'tactical', id: 'tg_pub' },
        undefined,
        undefined,
        { cwd: vaultDir }
      )
      expect(allowedPublicInPrivateFolder.isError).not.toBe(true)
      expect(dispatched).toHaveLength(2)

      // Locked .json.vlock items remain refused
      const stillRefused = await openTool.execute(
        'call-priv-2',
        { entityType: 'tactical', id: 'tg_priv' },
        undefined,
        undefined,
        { cwd: vaultDir }
      )
      expect(stillRefused.isError).toBe(true)
      expect(dispatched).toHaveLength(2)
    } finally {
      rmSync(vaultDir, { recursive: true, force: true })
    }
  })

  it('bundles vendored vault-organizer skill matching package.json manifest (0.4.0 / apiVersion 2)', () => {
    const pkg = JSON.parse(readFileSync(path.join(EXT_ROOT, 'package.json'), 'utf8')) as {
      version?: string
      files?: string[]
      pi?: { skills?: string[] }
      piframe?: { apiVersion?: number }
    }
    expect(pkg.version).toBe('0.4.0')
    expect(pkg.piframe?.apiVersion).toBe(2)
    expect(pkg.files).toContain('skills/')
    expect(pkg.pi?.skills).toContain('./skills')
    expect(existsSync(path.join(EXT_ROOT, 'skills/vault-organizer/SKILL.md'))).toBe(true)
    expect(existsSync(path.join(EXT_ROOT, 'skills/vault-organizer/references/schema.md'))).toBe(true)
    expect(existsSync(path.join(EXT_ROOT, 'skills/vault-organizer/scripts/validate-organizer.mjs'))).toBe(true)
  })
})
