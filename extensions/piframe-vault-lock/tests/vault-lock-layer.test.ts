import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import vaultLockPiExtension from '../index'
import { type ScryptParams } from '../src/main/crypto'
import { activate, SERVICE_VAULT_PRIVACY } from '../src/main/index'
import {
  ACTION_MAKE_FOLDER_PRIVATE,
  ACTION_MAKE_FOLDER_PUBLIC,
  ACTION_MAKE_PRIVATE,
  ACTION_MAKE_PUBLIC,
  ENC_SUFFIX,
  FOLDER_MARKER_FILE,
  VAULT_KEY_FILE,
  VaultLockLayer
} from '../src/main/vault-lock-layer'
import type { BackendRpcHandler, PiframeMainContext, VaultTreeNode } from '../src/shared/types'

const FAST_SCRYPT: ScryptParams = { N: 1024, r: 8, p: 1, dkLen: 32 }

function makeTreeNode(
  relPath: string,
  kind: 'file' | 'folder',
  children?: VaultTreeNode[]
): VaultTreeNode {
  const name = path.posix.basename(relPath)
  const extIdx = name.lastIndexOf('.')
  const extension = kind === 'file' && extIdx > 0 ? name.slice(extIdx + 1).toLowerCase() : ''
  return { path: relPath, name, kind, extension, ...(children ? { children } : {}) }
}

describe('VaultLockLayer (.vlock v1)', () => {
  let vaultDir: string
  let layer: VaultLockLayer

  beforeEach(() => {
    vaultDir = mkdtempSync(path.join(os.tmpdir(), 'piframe-vlock-test-'))
    layer = new VaultLockLayer(FAST_SCRYPT)
  })

  afterEach(() => {
    layer.dispose()
    rmSync(vaultDir, { recursive: true, force: true })
  })

  it('encrypts/decrypts files with .vlock, .vlock-vault, and survives rename without re-encryption', async () => {
    layer.setupPassword(vaultDir, 'vault-pass')
    expect(existsSync(path.join(vaultDir, VAULT_KEY_FILE))).toBe(true)
    const keyHeader = JSON.parse(readFileSync(path.join(vaultDir, VAULT_KEY_FILE), 'utf8'))
    expect(keyHeader.format).toBe('vlock-vault')

    writeFileSync(path.join(vaultDir, 'secret.md'), '# Top Secret\n', 'utf8')
    const encRes = await layer.runContextAction(vaultDir, ACTION_MAKE_PRIVATE, 'secret.md')
    expect(encRes).toEqual({ status: 'ok' })
    expect(existsSync(path.join(vaultDir, 'secret.md'))).toBe(false)
    expect(existsSync(path.join(vaultDir, `secret.md${ENC_SUFFIX}`))).toBe(true)

    // Reading while unlocked works; locking blocks reading
    expect(layer.readText(vaultDir, 'secret.md')?.content).toBe('# Top Secret\n')
    layer.lock()
    expect(() => layer.readText(vaultDir, 'secret.md')).toThrow(/PIFRAME_FILE_LAYER_LOCKED/)

    // Unlock and rename on disk — decrypts identically (AAD = headerAad only)
    layer.unlock(vaultDir, 'vault-pass')
    const renamed = layer.rename(vaultDir, 'secret.md', 'moved.md')
    expect(renamed?.newRelPath).toBe('moved.md')
    expect(existsSync(path.join(vaultDir, 'moved.md.vlock'))).toBe(true)
    expect(layer.readText(vaultDir, 'moved.md')?.content).toBe('# Top Secret\n')

    const pubRes = await layer.runContextAction(vaultDir, ACTION_MAKE_PUBLIC, 'moved.md')
    expect(pubRes).toEqual({ status: 'ok' })
    expect(readFileSync(path.join(vaultDir, 'moved.md'), 'utf8')).toBe('# Top Secret\n')
    expect(existsSync(path.join(vaultDir, 'moved.md.vlock'))).toBe(false)
  })

  it('enforces recursive .vlock-private protection, blocks descendant unprotect, and encrypts stray plaintext on write', async () => {
    layer.setupPassword(vaultDir, 'vault-pass')
    mkdirSync(path.join(vaultDir, 'journal/2027'), { recursive: true })
    writeFileSync(
      path.join(vaultDir, 'journal', FOLDER_MARKER_FILE),
      JSON.stringify({ format: 'vlock-folder', version: 1 }),
      'utf8'
    )
    // Simulate a nested folder without its own marker containing a stray plaintext file
    writeFileSync(path.join(vaultDir, 'journal/2027/stray.md'), 'draft entry', 'utf8')

    // Ancestor detection treats both 2027 and stray.md as protected
    expect(layer.isProtectedPath(vaultDir, 'journal/2027')).toBe(true)
    expect(layer.isProtectedPath(vaultDir, 'journal/2027/stray.md')).toBe(true)

    // transformTree propagates parentPrivate recursively and badges stray plaintext
    const rawTree: VaultTreeNode[] = [
      makeTreeNode('journal', 'folder', [
        makeTreeNode(`journal/${FOLDER_MARKER_FILE}`, 'file'),
        makeTreeNode('journal/2027', 'folder', [
          makeTreeNode('journal/2027/stray.md', 'file')
        ])
      ])
    ]
    const transformed = layer.transformTree(vaultDir, rawTree)
    expect(transformed[0]?.protected).toBe(true)
    expect(transformed[0]?.badge).toBe('lock')
    const nestedFolder = transformed[0]?.children?.[0]
    expect(nestedFolder?.protected).toBe(true)
    expect(nestedFolder?.children?.[0]?.protected).toBe(true)
    expect(nestedFolder?.children?.[0]?.badge).toBe('lock')

    // Writing stray plaintext through VaultLockLayer encrypts it to .vlock and removes stray plaintext
    const writeRes = layer.writeText(vaultDir, 'journal/2027/stray.md', 'updated secret')
    expect(writeRes?.status).toBe('ok')
    expect(existsSync(path.join(vaultDir, 'journal/2027/stray.md'))).toBe(false)
    expect(existsSync(path.join(vaultDir, 'journal/2027/stray.md.vlock'))).toBe(true)
    expect(layer.readText(vaultDir, 'journal/2027/stray.md')?.content).toBe('updated secret')

    // Descendant "Make Non-Private" and "Make Folder Non-Private" are BLOCKED while ancestor journal/ is private
    const fileUnprotect = await layer.runContextAction(
      vaultDir,
      ACTION_MAKE_PUBLIC,
      'journal/2027/stray.md'
    )
    expect(fileUnprotect.status).toBe('error')
    if (fileUnprotect.status === 'error') {
      expect(fileUnprotect.message).toMatch(/journal/i)
    }

    const folderUnprotect = await layer.runContextAction(
      vaultDir,
      ACTION_MAKE_FOLDER_PUBLIC,
      'journal/2027'
    )
    expect(folderUnprotect.status).toBe('error')
    if (folderUnprotect.status === 'error') {
      expect(folderUnprotect.message).toMatch(/journal/i)
    }

    // Unprotecting the top-level private folder `journal` succeeds
    const rootUnprotect = await layer.runContextAction(
      vaultDir,
      ACTION_MAKE_FOLDER_PUBLIC,
      'journal'
    )
    expect(rootUnprotect).toEqual({ status: 'ok' })
    expect(readFileSync(path.join(vaultDir, 'journal/2027/stray.md'), 'utf8')).toBe('updated secret')
  })

  it('exposes vault.privacy service for normal project paths while blocking .pi/ and .piframe/', async () => {
    const services = new Map<string, Record<string, BackendRpcHandler>>()
    const rpcs = new Map<string, BackendRpcHandler>()
    const ctx: PiframeMainContext = {
      extensionId: 'piframe-vault-lock',
      extensionDir: vaultDir,
      vaultPath: vaultDir,
      registerRpc: (m, h) => rpcs.set(m, h),
      emit: () => {},
      services: {
        register: (name, handlers) => {
          services.set(name, handlers)
          return () => services.delete(name)
        },
        has: (name) => services.has(name),
        list: () => [...services.keys()],
        call: async <T = unknown>() => undefined as T,
        onChanged: () => () => {}
      }
    }

    const dispose = activate(ctx)
    try {
      const setup = (await rpcs.get('vaultLock.setupPassword')!({
        password: 'pw-test-1234'
      })) as { ok: boolean }
      expect(setup.ok).toBe(true)

      const privacy = services.get(SERVICE_VAULT_PRIVACY)!
      expect(privacy).toBeDefined()

      // Normal project path works (e.g. organizer/tacticals/Task--t1.json)
      const rel = 'organizer/tacticals/Task--t1.json'
      mkdirSync(path.join(vaultDir, 'organizer/tacticals'), { recursive: true })
      writeFileSync(path.join(vaultDir, rel), '{"id":"t1"}\n', 'utf8')

      const made = (await privacy.makeFilePrivate({ path: rel })) as { encryptedRelPath: string }
      expect(made.encryptedRelPath).toBe(`${rel}.vlock`)
      expect(await privacy.isPrivateFile({ path: rel })).toBe(true)
      expect(await privacy.readPrivateText({ path: rel })).toBe('{"id":"t1"}\n')

      await privacy.writePrivateText({ path: rel, content: '{"id":"t1","title":"Updated"}\n' })
      expect(await privacy.readPrivateText({ path: rel })).toBe('{"id":"t1","title":"Updated"}\n')

      const renamedRel = 'organizer/tacticals/Updated--t1.json'
      await privacy.renamePrivateFile({ oldPath: rel, newPath: renamedRel })
      expect(existsSync(path.join(vaultDir, `${renamedRel}.vlock`))).toBe(true)

      await privacy.deletePrivateFile({ path: renamedRel })
      expect(existsSync(path.join(vaultDir, `${renamedRel}.vlock`))).toBe(false)

      // Reserved .pi/ and .piframe/ paths and escaping symlinks MUST be rejected
      await expect(
        Promise.resolve().then(() => privacy.writePrivateText({ path: '.pi/piframe-extension-data/x/a.json', content: '{}' }))
      ).rejects.toThrow(/\.pi|\.piframe|reserved/i)
      await expect(
        Promise.resolve().then(() => privacy.writePrivateText({ path: '.piframe/secret.json', content: '{}' }))
      ).rejects.toThrow(/\.pi|\.piframe|reserved/i)

      const outside = mkdtempSync(path.join(os.tmpdir(), 'vlock-outside-'))
      try {
        symlinkSync(outside, path.join(vaultDir, 'linked-dir'))
        await expect(
          Promise.resolve().then(() => privacy.writePrivateText({ path: 'linked-dir/escape.json', content: '{}' }))
        ).rejects.toThrow(/symlink|escapes/i)
      } finally {
        rmSync(outside, { recursive: true, force: true })
      }
    } finally {
      dispose()
    }
  })

  it('registers zero Pi tools in index.ts (only /vault-lock-status command)', () => {
    const tools: string[] = []
    const commands: string[] = []
    vaultLockPiExtension({
      registerTool: (t: { name: string }) => tools.push(t.name),
      registerCommand: (name: string) => commands.push(name)
    } as never)
    expect(tools).toEqual([])
    expect(commands).toEqual(['vault-lock-status'])
  })

  it('makes a folder private with .vlock-private marker format vlock-folder', async () => {
    layer.setupPassword(vaultDir, 'pw-1234')
    mkdirSync(path.join(vaultDir, 'diary'), { recursive: true })
    writeFileSync(path.join(vaultDir, 'diary/day1.md'), 'Dear diary', 'utf8')

    const res = await layer.runContextAction(vaultDir, ACTION_MAKE_FOLDER_PRIVATE, 'diary')
    expect(res).toEqual({ status: 'ok' })
    const marker = JSON.parse(readFileSync(path.join(vaultDir, 'diary', FOLDER_MARKER_FILE), 'utf8'))
    expect(marker).toEqual({ format: 'vlock-folder', version: 1 })
    expect(existsSync(path.join(vaultDir, 'diary/day1.md.vlock'))).toBe(true)
  })
})
