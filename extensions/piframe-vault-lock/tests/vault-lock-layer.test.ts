import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import vaultLockPiExtension from '../index'
import { type ScryptParams } from '../src/main/crypto'
import { activate, SERVICE_VAULT_PRIVACY } from '../src/main/index'
import { validateEntryName } from '../src/main/paths'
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
import type { BackendRpcHandler, PiframeMainContext, ProjectTreeNode } from '../src/shared/types'

const FAST_SCRYPT: ScryptParams = { N: 1024, r: 8, p: 1, dkLen: 32 }

function makeTreeNode(
  relPath: string,
  kind: 'file' | 'folder',
  children?: ProjectTreeNode[]
): ProjectTreeNode {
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

  it('treats .vlock-private as default-private for new files while allowing public files inside and per-file unprotect', async () => {
    layer.setupPassword(vaultDir, 'vault-pass')
    mkdirSync(path.join(vaultDir, 'journal/2027'), { recursive: true })
    writeFileSync(
      path.join(vaultDir, 'journal', FOLDER_MARKER_FILE),
      JSON.stringify({ format: 'vlock-folder', version: 1 }),
      'utf8'
    )
    // A public (plaintext) file coexisting inside a .vlock-private subtree
    writeFileSync(path.join(vaultDir, 'journal/2027/public.md'), 'public note', 'utf8')

    // Folders inherit default-private, while existing plaintext files remain public (not protected)
    expect(layer.isProtectedPath(vaultDir, 'journal/2027')).toBe(true)
    expect(layer.isProtectedPath(vaultDir, 'journal/2027/public.md')).toBe(false)

    // Creating a new file inside a .vlock-private subtree encrypts it by default
    const created = layer.createFile(vaultDir, 'journal/2027', 'secret.md', 'private entry')
    expect(created?.protected).toBe(true)
    expect(created?.badge).toBe('lock')
    expect(existsSync(path.join(vaultDir, 'journal/2027/secret.md.vlock'))).toBe(true)
    expect(layer.isProtectedPath(vaultDir, 'journal/2027/secret.md')).toBe(true)

    // transformTree badges private folders and .vlock files, but NOT plaintext public files inside
    const rawTree: ProjectTreeNode[] = [
      makeTreeNode('journal', 'folder', [
        makeTreeNode(`journal/${FOLDER_MARKER_FILE}`, 'file'),
        makeTreeNode('journal/2027', 'folder', [
          makeTreeNode('journal/2027/public.md', 'file'),
          makeTreeNode('journal/2027/secret.md.vlock', 'file')
        ])
      ])
    ]
    const transformed = layer.transformTree(vaultDir, rawTree)
    expect(transformed[0]?.protected).toBe(true)
    expect(transformed[0]?.badge).toBe('lock')
    const nestedFolder = transformed[0]?.children?.[0]
    expect(nestedFolder?.protected).toBe(true)
    const publicNode = nestedFolder?.children?.find((c) => c.name === 'public.md')
    const secretNode = nestedFolder?.children?.find((c) => c.name === 'secret.md')
    expect(publicNode?.protected).toBeUndefined()
    expect(publicNode?.badge).toBeUndefined()
    expect(secretNode?.protected).toBe(true)
    expect(secretNode?.badge).toBe('lock')

    // Saving an existing plaintext file inside a private folder does NOT re-encrypt it
    expect(layer.writeText(vaultDir, 'journal/2027/public.md', 'updated public')).toBeNull()
    expect(existsSync(path.join(vaultDir, 'journal/2027/public.md.vlock'))).toBe(false)

    // Writing a brand-new file inside a private folder encrypts it by default
    const newWriteRes = layer.writeText(vaultDir, 'journal/2027/new-secret.md', 'brand new secret')
    expect(newWriteRes?.status).toBe('ok')
    expect(existsSync(path.join(vaultDir, 'journal/2027/new-secret.md.vlock'))).toBe(true)

    // Permanently making an individual locked file public inside a private folder SUCCEEDS
    const fileUnprotect = await layer.runContextAction(
      vaultDir,
      ACTION_MAKE_PUBLIC,
      'journal/2027/secret.md'
    )
    expect(fileUnprotect).toEqual({ status: 'ok' })
    expect(existsSync(path.join(vaultDir, 'journal/2027/secret.md.vlock'))).toBe(false)
    expect(readFileSync(path.join(vaultDir, 'journal/2027/secret.md'), 'utf8')).toBe('private entry')
    expect(layer.isProtectedPath(vaultDir, 'journal/2027/secret.md')).toBe(false)

    // Folder-level unprotect on a nested folder still asks to unprotect the parent private folder first
    const folderUnprotect = await layer.runContextAction(
      vaultDir,
      ACTION_MAKE_FOLDER_PUBLIC,
      'journal/2027'
    )
    expect(folderUnprotect.status).toBe('error')
    if (folderUnprotect.status === 'error') {
      expect(folderUnprotect.message).toMatch(/journal/i)
    }

    // Unprotecting the top-level private folder `journal` decrypts remaining .vlock files and removes marker
    const rootUnprotect = await layer.runContextAction(
      vaultDir,
      ACTION_MAKE_FOLDER_PUBLIC,
      'journal'
    )
    expect(rootUnprotect).toEqual({ status: 'ok' })
    expect(readFileSync(path.join(vaultDir, 'journal/2027/new-secret.md'), 'utf8')).toBe('brand new secret')
  })

  it('exposes vault.privacy service for normal project paths while blocking .pi/ and .piframe/', async () => {
    const services = new Map<string, Record<string, BackendRpcHandler>>()
    const rpcs = new Map<string, BackendRpcHandler>()
    const ctx: PiframeMainContext = {
      extensionId: 'piframe-vault-lock',
      extensionDir: vaultDir,
      projectPath: vaultDir,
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

      // Normal project path works (e.g. organizer/tactical-goals/Task--tg_1.json)
      const rel = 'organizer/tactical-goals/Task--tg_1.json'
      mkdirSync(path.join(vaultDir, 'organizer/tactical-goals'), { recursive: true })
      writeFileSync(path.join(vaultDir, rel), '{"id":"tg_1"}\n', 'utf8')

      const made = (await privacy.makeFilePrivate({ path: rel })) as { encryptedRelPath: string }
      expect(made.encryptedRelPath).toBe(`${rel}.vlock`)
      expect(await privacy.isPrivateFile({ path: rel })).toBe(true)
      expect(await privacy.readPrivateText({ path: rel })).toBe('{"id":"tg_1"}\n')

      await privacy.writePrivateText({ path: rel, content: '{"id":"tg_1","title":"Updated"}\n' })
      expect(await privacy.readPrivateText({ path: rel })).toBe('{"id":"tg_1","title":"Updated"}\n')

      const renamedRel = 'organizer/tactical-goals/Updated--tg_1.json'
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

  it('does not decrypt embedded assets stored inside a .vlock-private subtree when making a public note non-private (Finding #1)', async () => {
    layer.setupPassword(vaultDir, 'pw-1234')
    mkdirSync(path.join(vaultDir, 'journal'), { recursive: true })
    mkdirSync(path.join(vaultDir, 'notes'), { recursive: true })
    writeFileSync(path.join(vaultDir, 'journal/scan.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    expect(await layer.runContextAction(vaultDir, ACTION_MAKE_FOLDER_PRIVATE, 'journal')).toEqual({
      status: 'ok'
    })
    writeFileSync(path.join(vaultDir, 'notes/ref.md'), 'See ![scan](../journal/scan.png)\n', 'utf8')
    expect(await layer.runContextAction(vaultDir, ACTION_MAKE_PRIVATE, 'notes/ref.md')).toEqual({
      status: 'ok'
    })
    expect(await layer.runContextAction(vaultDir, ACTION_MAKE_PUBLIC, 'notes/ref.md')).toEqual({
      status: 'ok'
    })

    // journal/scan.png MUST stay encrypted inside journal/.vlock-private
    expect(existsSync(path.join(vaultDir, 'journal/scan.png.vlock'))).toBe(true)
    expect(existsSync(path.join(vaultDir, 'journal/scan.png'))).toBe(false)
  })

  it('handles uppercase .VLOCK-PRIVATE marker consistently across copy and unprotect (Finding #2)', async () => {
    layer.setupPassword(vaultDir, 'pw-1234')
    mkdirSync(path.join(vaultDir, 'secret'), { recursive: true })
    mkdirSync(path.join(vaultDir, 'dest'), { recursive: true })
    writeFileSync(path.join(vaultDir, 'secret/a.md'), 'hidden', 'utf8')
    expect(await layer.runContextAction(vaultDir, ACTION_MAKE_PRIVATE, 'secret/a.md')).toEqual({
      status: 'ok'
    })
    writeFileSync(
      path.join(vaultDir, 'secret/.VLOCK-PRIVATE'),
      JSON.stringify({ format: 'vlock-folder', version: 1 }),
      'utf8'
    )

    // Copying a folder with uppercase .VLOCK-PRIVATE must NOT treat .VLOCK-PRIVATE as a regular file or drop folder privacy
    const copied = layer.copy(vaultDir, 'secret', 'dest')
    expect(copied).not.toBeNull()
    expect(existsSync(path.join(vaultDir, 'dest/secret/.VLOCK-PRIVATE.vlock'))).toBe(false)
    expect(
      readdirSync(path.join(vaultDir, 'dest/secret')).some(
        (n) => n.toLowerCase() === '.vlock-private'
      )
    ).toBe(true)

    expect(await layer.runContextAction(vaultDir, ACTION_MAKE_FOLDER_PUBLIC, 'secret')).toEqual({
      status: 'ok'
    })
    expect(existsSync(path.join(vaultDir, 'secret/a.md'))).toBe(true)
    expect(existsSync(path.join(vaultDir, 'secret/a.md.vlock'))).toBe(false)
    const remainingNames = readdirSync(path.join(vaultDir, 'secret')).map((n) => n.toLowerCase())
    expect(remainingNames).not.toContain('.vlock-private')
  })

  it('does not follow internal directory symlink cycles in getStatus / countEncryptedFiles (Finding #3)', async () => {
    layer.setupPassword(vaultDir, 'pw-1234')
    writeFileSync(path.join(vaultDir, 'one.md'), 'secret', 'utf8')
    expect(await layer.runContextAction(vaultDir, ACTION_MAKE_PRIVATE, 'one.md')).toEqual({
      status: 'ok'
    })
    mkdirSync(path.join(vaultDir, 'notes'), { recursive: true })
    symlinkSync(vaultDir, path.join(vaultDir, 'notes/loop-to-root'))

    const status = layer.getStatus(vaultDir)
    expect(status.initialized).toBe(true)
    expect(status.protectedFileCount).toBe(1)
  })

  it('rejects reserved .PI and .PiFrame paths case-insensitively (Finding #4)', () => {
    layer.setupPassword(vaultDir, 'pw-1234')
    expect(() => validateEntryName('.PI')).toThrow(/reserved/i)
    expect(() => validateEntryName('.PiFrame')).toThrow(/reserved/i)
    expect(() => layer.makeVaultFilePrivate(vaultDir, '.PI/secret.json')).toThrow(
      /\.pi|\.piframe|reserved/i
    )
    expect(() => layer.writeVaultPrivateText(vaultDir, '.PiFrame/settings.json', '{}')).toThrow(
      /\.pi|\.piframe|reserved/i
    )
  })

  it('implements onProjectClosed() to wipe unlocked key and targets apiVersion 2 / 0.3.0', () => {
    const pkg = JSON.parse(
      readFileSync(path.resolve(import.meta.dirname, '..', 'package.json'), 'utf8')
    ) as { version?: string; piframe?: { apiVersion?: number } }
    expect(pkg.version).toBe('0.3.0')
    expect(pkg.piframe?.apiVersion).toBe(2)

    layer.setupPassword(vaultDir, 'pw-1234')
    expect(layer.getStatus(vaultDir).locked).toBe(false)
    expect(typeof layer.onProjectClosed).toBe('function')
    layer.onProjectClosed()
    expect(layer.getStatus(vaultDir).locked).toBe(true)
  })
})
