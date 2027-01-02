import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_VAULT_MICRO_APPS_SETTINGS,
  EVENT_VAULT_MICRO_APPS_CHANGED,
  EXTENSION_ID,
  SERVICE_VAULT_MICRO_APPS,
  type BackendRpcHandler,
  type FileTreeContextActionProvider,
  type MountedMicroAppSummary,
  type PiframeMainContext,
  type ProjectTreeNode,
  type VaultMicroAppsActionResult,
  type VaultMicroAppsMountResult,
  type VaultMicroAppsStatus
} from '../src/shared/types'
import { createVaultMicroAppServer } from '../skills/vault-micro-apps/scripts/vault-micro-app-server.mjs'
import { ACTION_RUN_MICRO_APP, ACTION_STOP_MICRO_APP, VaultMicroAppManager } from '../src/main/manager'
import { activate } from '../src/main/index'

function makeTempProject(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'piframe-micro-apps-test-'))
  fs.mkdirSync(path.join(dir, 'workspace', 'recorder'), { recursive: true })
  fs.writeFileSync(
    path.join(dir, 'workspace', 'recorder', 'Recorder.html'),
    '<!doctype html><html><body>Recorder</body></html>',
    'utf8'
  )
  fs.mkdirSync(path.join(dir, 'workspace', 'diet'), { recursive: true })
  fs.writeFileSync(
    path.join(dir, 'workspace', 'diet', 'index.html'),
    '<!doctype html><html><body>Diet</body></html>',
    'utf8'
  )
  fs.writeFileSync(path.join(dir, 'workspace', 'diet', 'notes.txt'), 'hello', 'utf8')
  fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><html><body>Root</body></html>', 'utf8')
  fs.mkdirSync(path.join(dir, 'workspace', 'plain-folder'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'workspace', 'plain-folder', 'readme.md'), '# hi', 'utf8')
  fs.mkdirSync(path.join(dir, '.pi', 'foo'), { recursive: true })
  fs.writeFileSync(path.join(dir, '.pi', 'foo', 'index.html'), 'pi', 'utf8')
  fs.mkdirSync(path.join(dir, '.piframe', 'foo'), { recursive: true })
  fs.writeFileSync(path.join(dir, '.piframe', 'foo', 'index.html'), 'piframe', 'utf8')
  fs.mkdirSync(path.join(dir, '.git', 'foo'), { recursive: true })
  fs.writeFileSync(path.join(dir, '.git', 'foo', 'index.html'), 'git', 'utf8')
  fs.mkdirSync(path.join(dir, 'workspace', 'secret-box', 'nested'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'workspace', 'secret-box', '.vlock-private'), '', 'utf8')
  fs.writeFileSync(path.join(dir, 'workspace', 'secret-box', 'nested', 'index.html'), 'secret', 'utf8')
  fs.writeFileSync(path.join(dir, 'workspace', 'diet', 'secret.vlock'), 'locked', 'utf8')
  return dir
}

function httpGet(
  urlStr: string,
  headers: Record<string, string> = {}
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(urlStr, { method: 'GET', headers }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (chunk) => chunks.push(Buffer.from(chunk)))
      res.on('end', () => {
        resolve({
          status: res.statusCode ?? 0,
          headers: res.headers,
          body: Buffer.concat(chunks).toString('utf8')
        })
      })
    })
    req.on('error', reject)
    req.end()
  })
}

async function waitForPortClosed(port: number): Promise<void> {
  const deadline = Date.now() + 2000
  while (Date.now() < deadline) {
    try {
      await httpGet(`http://127.0.0.1:${port}/_micro_app/info`, { 'X-Micro-App': '1' })
      await new Promise((r) => setTimeout(r, 25))
    } catch {
      return
    }
  }
  throw new Error(`Expected port ${port} to be closed`)
}

function makeFolderNode(relPath: string): ProjectTreeNode {
  return {
    path: relPath,
    name: path.posix.basename(relPath),
    kind: 'folder',
    extension: ''
  }
}

function makeFileNode(relPath: string): ProjectTreeNode {
  return {
    path: relPath,
    name: path.posix.basename(relPath),
    kind: 'file',
    extension: path.posix.extname(relPath)
  }
}

function createFakeContext(projectPath: string) {
  let settings: Record<string, unknown> = { ...DEFAULT_VAULT_MICRO_APPS_SETTINGS }
  const settingsListeners = new Set<(event: { extensionId: string; scope: 'user' | 'project' }) => void>()
  const rpcs = new Map<string, BackendRpcHandler>()
  const services = new Map<string, Record<string, BackendRpcHandler>>()
  const emitted: Array<{ event: string; payload: unknown }> = []
  let contextActionProvider: FileTreeContextActionProvider | null = null
  const unregisteredService = vi.fn()
  const unregisteredActions = vi.fn()

  const ctx: PiframeMainContext = {
    extensionId: EXTENSION_ID,
    extensionDir: path.resolve(import.meta.dirname, '..'),
    projectPath,
    registerRpc: (method, handler) => {
      rpcs.set(method, handler)
    },
    emit: (event, payload) => {
      emitted.push({ event, payload })
    },
    settings: {
      getAll: () => ({ ...settings }),
      get: (key) => settings[key],
      set: (key, value) => {
        settings[key] = value
        for (const listener of settingsListeners) {
          listener({ extensionId: EXTENSION_ID, scope: 'project' })
        }
      },
      onChange: (handler) => {
        settingsListeners.add(handler)
        return () => settingsListeners.delete(handler)
      }
    },
    services: {
      register: (name, handlers) => {
        services.set(name, handlers)
        return () => {
          services.delete(name)
          unregisteredService()
        }
      },
      has: (name) => services.has(name),
      list: () => Array.from(services.keys()),
      call: async <T = unknown>(name: string, method: string, params?: unknown) => {
        const svc = services.get(name)
        if (!svc || !svc[method]) throw new Error(`Missing service ${name}.${method}`)
        return (await svc[method](params)) as T
      },
      onChanged: () => () => {}
    },
    registerFileTreeContextActions: (provider) => {
      contextActionProvider = provider
      return () => {
        contextActionProvider = null
        unregisteredActions()
      }
    }
  }

  return {
    ctx,
    rpcs,
    services,
    emitted,
    getContextActionProvider: () => contextActionProvider,
    updateSettings: (patch: Record<string, unknown>) => {
      settings = { ...settings, ...patch }
      for (const listener of settingsListeners) {
        listener({ extensionId: EXTENSION_ID, scope: 'project' })
      }
    },
    unregisteredService,
    unregisteredActions
  }
}

describe('VaultMicroAppManager', () => {
  let projectDir = ''
  let outsideDir = ''
  let manager: VaultMicroAppManager | null = null
  let openBrowserSpy = vi.fn<(url: string) => Promise<void>>()

  beforeEach(() => {
    projectDir = makeTempProject()
    outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'piframe-micro-apps-outside-'))
    fs.writeFileSync(path.join(outsideDir, 'index.html'), 'outside', 'utf8')
    openBrowserSpy = vi.fn(async () => {})
  })

  afterEach(async () => {
    if (manager) {
      await manager.dispose()
      manager = null
    }
    fs.rmSync(projectDir, { recursive: true, force: true })
    fs.rmSync(outsideDir, { recursive: true, force: true })
  })

  it('mounts file as parent folder with entry, serves via launchUrl cookie, and never exposes sessionToken', async () => {
    manager = new VaultMicroAppManager({
      getProjectPath: () => projectDir,
      getSettings: () => ({ ...DEFAULT_VAULT_MICRO_APPS_SETTINGS }),
      openBrowser: openBrowserSpy
    })

    const result = await manager.mount({ path: 'workspace/recorder/Recorder.html' })
    expect(result.app.rootRelPath).toBe('workspace/recorder')
    expect(result.app.defaultEntryRelPath).toBe('Recorder.html')
    expect(result.app.origin).toBe(`http://127.0.0.1:${result.app.port}`)
    expect(result.app.allowNetwork).toBe(false)
    expect(result.app.maxFileBytes).toBe(50 * 1024 * 1024)
    expect(result.app.settingsStale).toBe(false)
    expect('sessionToken' in result.app).toBe(false)
    expect(JSON.stringify(result.app)).not.toContain('sessionToken')
    expect(Object.keys(result.app).sort()).toEqual(
      [
        'allowNetwork',
        'appId',
        'defaultEntryRelPath',
        'maxFileBytes',
        'origin',
        'port',
        'rootRelPath',
        'settingsStale',
        'startedAt'
      ].sort()
    )

    const launchRes = await httpGet(result.launchUrl)
    expect(launchRes.status).toBe(302)
    expect(launchRes.headers.location).toBe('/Recorder.html')
    const setCookieHeader = launchRes.headers['set-cookie']?.[0] ?? ''
    expect(setCookieHeader).toContain(`__micro_app_session_${result.app.port}=`)
    const cookiePair = setCookieHeader.split(';')[0]

    const pageRes = await httpGet(`${result.app.origin}${launchRes.headers.location}`, {
      Cookie: cookiePair
    })
    expect(pageRes.status).toBe(200)
    expect(pageRes.body).toContain('Recorder')
    expect(pageRes.headers['content-security-policy']).toContain("connect-src 'self' data: blob:")

    // Ensure sessionToken value itself is never leaked in status/list payloads.
    const rawTokenValue = cookiePair.slice(cookiePair.indexOf('=') + 1)
    expect(JSON.stringify(manager.getStatus())).not.toContain(rawTokenValue)
    expect(JSON.stringify(manager.list())).not.toContain(rawTokenValue)
  })

  it('refuses project root, dotfiles, .pi, .piframe, .git, traversal, escaping symlinks, .vlock files, and .vlock-private subtrees', async () => {
    const symlinkPath = path.join(projectDir, 'workspace', 'escape-link')
    fs.symlinkSync(outsideDir, symlinkPath)

    manager = new VaultMicroAppManager({
      getProjectPath: () => projectDir,
      getSettings: () => ({ ...DEFAULT_VAULT_MICRO_APPS_SETTINGS }),
      openBrowser: openBrowserSpy
    })

    const forbidden = [
      '',
      '.',
      './',
      'index.html',
      '.pi/foo',
      '.pi/foo/index.html',
      '.piframe/foo',
      '.piframe/foo/index.html',
      '.git/foo',
      '../escape',
      `../${path.basename(outsideDir)}/index.html`,
      'workspace/escape-link',
      'workspace/escape-link/index.html',
      'workspace/diet/secret.vlock',
      'workspace/secret-box',
      'workspace/secret-box/nested',
      'workspace/secret-box/nested/index.html',
      'workspace/diet/notes.txt'
    ]

    for (const target of forbidden) {
      await expect(manager.mount({ path: target }), `expected reject for "${target}"`).rejects.toThrow()
    }
    expect(manager.list()).toHaveLength(0)
  })

  it('deduplicates concurrent mount() calls for the same canonical folder', async () => {
    let createCalls = 0
    manager = new VaultMicroAppManager({
      getProjectPath: () => projectDir,
      getSettings: () => ({ ...DEFAULT_VAULT_MICRO_APPS_SETTINGS }),
      openBrowser: openBrowserSpy,
      createServer: async (options) => {
        createCalls += 1
        await new Promise((r) => setTimeout(r, 40))
        return createVaultMicroAppServer(options)
      }
    })

    const [first, second] = await Promise.all([
      manager.mount({ path: 'workspace/diet/index.html' }),
      manager.mount({ path: 'workspace/diet/index.html' })
    ])

    expect(createCalls).toBe(1)
    expect(first.app.appId).toBe(second.app.appId)
    expect(first.app.port).toBe(second.app.port)
    expect(first.launchUrl).not.toBe(second.launchUrl)
    expect(manager.list()).toHaveLength(1)
  })

  it('rejects concurrent mount() calls that disagree on effective allowNetwork', async () => {
    manager = new VaultMicroAppManager({
      getProjectPath: () => projectDir,
      getSettings: () => ({ ...DEFAULT_VAULT_MICRO_APPS_SETTINGS, allowNetwork: true }),
      openBrowser: openBrowserSpy,
      createServer: async (options) => {
        await new Promise((r) => setTimeout(r, 40))
        return createVaultMicroAppServer(options)
      }
    })

    const [resA, resB] = await Promise.allSettled([
      manager.mount({ path: 'workspace/diet/index.html', allowNetwork: false }),
      manager.mount({ path: 'workspace/diet/index.html', allowNetwork: true })
    ])

    expect(resA.status).toBe('fulfilled')
    expect(resB.status).toBe('rejected')
    expect(manager.list()).toHaveLength(1)
    expect(manager.list()[0].allowNetwork).toBe(false)
  })

  it('enforces allowNetwork hard ceiling, keeps running config immutable, marks settingsStale, and applies on restart', async () => {
    let settings = { ...DEFAULT_VAULT_MICRO_APPS_SETTINGS, allowNetwork: false, maxFileMb: 50 }
    manager = new VaultMicroAppManager({
      getProjectPath: () => projectDir,
      getSettings: () => ({ ...settings }),
      openBrowser: openBrowserSpy
    })

    // Ceiling blocks allowNetwork: true when settings.allowNetwork is false.
    await expect(
      manager.mount({ path: 'workspace/diet/index.html', allowNetwork: true })
    ).rejects.toThrow(/allowNetwork|network/i)

    // Raise ceiling to true; mounting with allowNetwork: false stays stricter.
    settings = { ...settings, allowNetwork: true }
    const mounted = await manager.mount({ path: 'workspace/diet/index.html', allowNetwork: false })
    expect(mounted.app.allowNetwork).toBe(false)
    expect(mounted.app.settingsStale).toBe(true)

    // Trying to mount same folder with allowNetwork: true while running rejects asking to stop/remount.
    await expect(
      manager.mount({ path: 'workspace/diet/index.html', allowNetwork: true })
    ).rejects.toThrow(/stop|remount|restart/i)

    // Restart applies current settings (allowNetwork: true) and clears settingsStale.
    const restarted = await manager.restart({ appId: mounted.app.appId })
    expect(restarted.app.allowNetwork).toBe(true)
    expect(restarted.app.settingsStale).toBe(false)

    // Updating maxFileMb marks stale without stopping the running server.
    settings = { ...settings, maxFileMb: 10 }
    const staleSummary = manager.list()[0]
    expect(staleSummary.maxFileBytes).toBe(50 * 1024 * 1024)
    expect(staleSummary.settingsStale).toBe(true)

    const restartedMax = await manager.restart({ appId: restarted.app.appId })
    expect(restartedMax.app.maxFileBytes).toBe(10 * 1024 * 1024)
    expect(restartedMax.app.settingsStale).toBe(false)

    // Lowering allowNetwork back to false marks stale without stopping running server.
    settings = { ...settings, allowNetwork: false }
    expect(manager.list()[0].allowNetwork).toBe(true)
    expect(manager.list()[0].settingsStale).toBe(true)

    const lockedDown = await manager.restart({ appId: restartedMax.app.appId })
    expect(lockedDown.app.allowNetwork).toBe(false)
    expect(lockedDown.app.settingsStale).toBe(false)
  })

  it('provides file-tree context actions cleanly and runs/stops micro-apps', async () => {
    manager = new VaultMicroAppManager({
      getProjectPath: () => projectDir,
      getSettings: () => ({ ...DEFAULT_VAULT_MICRO_APPS_SETTINGS }),
      openBrowser: openBrowserSpy
    })

    const fileActions = manager.getContextActions(projectDir, makeFileNode('workspace/diet/index.html'))
    expect(fileActions.map((a) => a.id)).toEqual([ACTION_RUN_MICRO_APP])
    expect(fileActions[0].label).toBe('Run Micro-App in Browser')

    const folderActions = manager.getContextActions(projectDir, makeFolderNode('workspace/diet'))
    expect(folderActions.map((a) => a.id)).toEqual([ACTION_RUN_MICRO_APP])
    expect(folderActions[0].label).toBe('Run Micro-App in Browser')

    // Hidden on root index.html, non-HTML, folders without index.html, dotfiles, and .vlock-private subtrees.
    expect(manager.getContextActions(projectDir, makeFileNode('index.html'))).toEqual([])
    expect(manager.getContextActions(projectDir, makeFileNode('workspace/diet/notes.txt'))).toEqual([])
    expect(manager.getContextActions(projectDir, makeFolderNode('workspace/plain-folder'))).toEqual([])
    expect(manager.getContextActions(projectDir, makeFileNode('.pi/foo/index.html'))).toEqual([])
    expect(manager.getContextActions(projectDir, makeFolderNode('.piframe/foo'))).toEqual([])
    expect(manager.getContextActions(projectDir, makeFileNode('.git/foo/index.html'))).toEqual([])
    expect(manager.getContextActions(projectDir, makeFileNode('workspace/secret-box/nested/index.html'))).toEqual([])
    expect(manager.getContextActions(projectDir, makeFolderNode('workspace/secret-box/nested'))).toEqual([])

    // Run mounts and opens launch URL in browser, then Stop action appears.
    const runRes = await manager.runContextAction(projectDir, ACTION_RUN_MICRO_APP, 'workspace/diet/index.html')
    expect(runRes).toEqual({ status: 'ok' })
    expect(openBrowserSpy).toHaveBeenCalledTimes(1)
    expect(openBrowserSpy.mock.calls[0][0]).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/_micro_app\/launch\?token=/)

    const runningFileActions = manager.getContextActions(projectDir, makeFileNode('workspace/diet/index.html'))
    expect(runningFileActions.map((a) => a.label)).toEqual(['Run Micro-App in Browser', 'Stop Micro-App'])

    const runningFolderActions = manager.getContextActions(projectDir, makeFolderNode('workspace/diet'))
    expect(runningFolderActions.map((a) => a.label)).toEqual(['Run Micro-App in Browser', 'Stop Micro-App'])

    const stopRes = await manager.runContextAction(projectDir, ACTION_STOP_MICRO_APP, 'workspace/diet')
    expect(stopRes).toEqual({ status: 'ok' })
    expect(manager.list()).toHaveLength(0)
  })

  it('unmounts cleanly when an in-flight mount is cancelled or dispose() runs', async () => {
    let serverCreated = 0
    manager = new VaultMicroAppManager({
      getProjectPath: () => projectDir,
      getSettings: () => ({ ...DEFAULT_VAULT_MICRO_APPS_SETTINGS }),
      openBrowser: openBrowserSpy,
      createServer: async (options) => {
        serverCreated += 1
        await new Promise((r) => setTimeout(r, 40))
        return createVaultMicroAppServer(options)
      }
    })

    const mountPromise = manager.mount({ path: 'workspace/diet/index.html' })
    await new Promise((r) => setTimeout(r, 5))
    const disposePromise = manager.dispose()
    await expect(mountPromise).rejects.toThrow()
    await disposePromise
    await manager.dispose() // idempotent

    expect(serverCreated).toBe(1)
    expect(manager.list()).toHaveLength(0)
  })

  it('unmounts a running folder even if the folder was deleted from disk', async () => {
    const tempAppDir = path.join(projectDir, 'workspace', 'ephemeral-app')
    fs.mkdirSync(tempAppDir, { recursive: true })
    fs.writeFileSync(path.join(tempAppDir, 'index.html'), 'hi', 'utf8')

    manager = new VaultMicroAppManager({
      getProjectPath: () => projectDir,
      getSettings: () => ({ ...DEFAULT_VAULT_MICRO_APPS_SETTINGS }),
      openBrowser: openBrowserSpy
    })

    const mounted = await manager.mount({ path: 'workspace/ephemeral-app' })
    fs.rmSync(tempAppDir, { recursive: true, force: true })

    const stopRes = await manager.unmount({ path: 'workspace/ephemeral-app' })
    expect(stopRes).toEqual({ stopped: true })
    await waitForPortClosed(mounted.app.port)
  })

  it('passes extraBlockedSegments [".pi", ".piframe"] to createVaultMicroAppServer', async () => {
    let capturedExtra: string[] | undefined
    manager = new VaultMicroAppManager({
      getProjectPath: () => projectDir,
      getSettings: () => ({ ...DEFAULT_VAULT_MICRO_APPS_SETTINGS }),
      openBrowser: openBrowserSpy,
      createServer: async (options) => {
        capturedExtra = options.extraBlockedSegments
        return createVaultMicroAppServer(options)
      }
    })

    await manager.mount({ path: 'workspace/diet' })
    expect(capturedExtra).toEqual(['.pi', '.piframe'])
  })

  it('fails closed when explicit appId does not match path (never falls back to path)', async () => {
    manager = new VaultMicroAppManager({
      getProjectPath: () => projectDir,
      getSettings: () => ({ ...DEFAULT_VAULT_MICRO_APPS_SETTINGS }),
      openBrowser: openBrowserSpy
    })

    const mounted = await manager.mount({ path: 'workspace/diet' })

    expect(() =>
      manager!.createLaunchUrl({ appId: 'nonexistent', path: 'workspace/diet' })
    ).toThrow(/different micro-apps/i)
    await expect(
      manager.openInBrowser({ appId: 'nonexistent', path: 'workspace/diet' })
    ).rejects.toThrow(/different micro-apps/i)
    await expect(
      manager.restart({ appId: 'nonexistent', path: 'workspace/diet' })
    ).rejects.toThrow(/different micro-apps/i)
    await expect(
      manager.unmount({ appId: 'nonexistent', path: 'workspace/diet' })
    ).rejects.toThrow(/different micro-apps/i)
    await expect(
      manager.unmount({ appId: mounted.app.appId, path: 'workspace/diet/notes.txt' })
    ).rejects.toThrow(/different micro-apps/i)

    // Unknown appId with a non-running path cleanly reports stopped: false.
    await expect(
      manager.unmount({ appId: 'nonexistent', path: 'workspace/plain-folder' })
    ).resolves.toEqual({ stopped: false })

    // Running app at workspace/diet must remain untouched and serving.
    expect(openBrowserSpy).not.toHaveBeenCalled()
    expect(manager.list()).toHaveLength(1)
    expect(manager.list()[0].appId).toBe(mounted.app.appId)
    const launchRes = await httpGet(mounted.launchUrl)
    const cookiePair = (launchRes.headers['set-cookie']?.[0] ?? '').split(';')[0]
    const info = await httpGet(`${mounted.app.origin}/_micro_app/info`, {
      'X-Micro-App': '1',
      Cookie: cookiePair
    })
    expect(info.status).toBe(200)
  })

  it('serializes concurrent restart() calls onto the same deterministic port with one server', async () => {
    let createCalls = 0
    let closeStarts = 0
    let releaseFirstClose!: () => void
    const firstCloseGate = new Promise<void>((resolve) => {
      releaseFirstClose = resolve
    })

    manager = new VaultMicroAppManager({
      getProjectPath: () => projectDir,
      getSettings: () => ({ ...DEFAULT_VAULT_MICRO_APPS_SETTINGS }),
      openBrowser: openBrowserSpy,
      createServer: async (options) => {
        createCalls += 1
        const callNum = createCalls
        const real = await createVaultMicroAppServer(options)
        if (callNum === 1) {
          const origClose = real.close.bind(real)
          return {
            ...real,
            close: async () => {
              closeStarts += 1
              await firstCloseGate
              return origClose()
            }
          }
        }
        return real
      }
    })

    const mounted = await manager.mount({ path: 'workspace/diet' })
    const originalPort = mounted.app.port
    expect(createCalls).toBe(1)

    const restartPromise = Promise.all([
      manager.restart({ appId: mounted.app.appId }),
      manager.restart({ appId: mounted.app.appId })
    ])

    // Wait briefly to ensure both calls entered while old server is still closing.
    await new Promise((r) => setTimeout(r, 20))
    expect(closeStarts).toBe(1)
    expect(createCalls).toBe(1)

    releaseFirstClose()
    const [resA, resB] = await restartPromise

    expect(createCalls).toBe(2)
    expect(resA.app.port).toBe(originalPort)
    expect(resB.app.port).toBe(originalPort)
    expect(resA.launchUrl).toBe(resB.launchUrl)
    expect(manager.list()).toHaveLength(1)
    expect(manager.list()[0].port).toBe(originalPort)
  })

  it('cancels an in-flight restart() on unmount() or dispose() without resurrecting a server', async () => {
    // Sub-case 1: unmount() during old server close prevents remount entirely.
    let createCalls = 0
    let releaseClose!: () => void
    const closeGate = new Promise<void>((resolve) => {
      releaseClose = resolve
    })
    let closeStarted!: () => void
    const closeStartedPromise = new Promise<void>((resolve) => {
      closeStarted = resolve
    })

    manager = new VaultMicroAppManager({
      getProjectPath: () => projectDir,
      getSettings: () => ({ ...DEFAULT_VAULT_MICRO_APPS_SETTINGS }),
      openBrowser: openBrowserSpy,
      createServer: async (options) => {
        createCalls += 1
        const callNum = createCalls
        const real = await createVaultMicroAppServer(options)
        if (callNum === 1) {
          const origClose = real.close.bind(real)
          return {
            ...real,
            close: async () => {
              closeStarted()
              await closeGate
              return origClose()
            }
          }
        }
        return real
      }
    })

    const mounted1 = await manager.mount({ path: 'workspace/diet' })
    const restart1 = manager.restart({ appId: mounted1.app.appId })
    await closeStartedPromise

    const unmount1 = manager.unmount({ appId: mounted1.app.appId })
    releaseClose()

    await expect(restart1).rejects.toThrow(/cancelled/i)
    await expect(unmount1).resolves.toEqual({ stopped: true })
    expect(createCalls).toBe(1)
    expect(manager.list()).toHaveLength(0)
    await waitForPortClosed(mounted1.app.port)

    // Sub-case 2: unmount() during remount createServer closes the remounted server.
    let remountStarted!: () => void
    const remountStartedPromise = new Promise<void>((resolve) => {
      remountStarted = resolve
    })
    let releaseRemount!: () => void
    const remountGate = new Promise<void>((resolve) => {
      releaseRemount = resolve
    })
    let leakedPort = 0

    await manager.dispose()
    createCalls = 0
    manager = new VaultMicroAppManager({
      getProjectPath: () => projectDir,
      getSettings: () => ({ ...DEFAULT_VAULT_MICRO_APPS_SETTINGS }),
      openBrowser: openBrowserSpy,
      createServer: async (options) => {
        createCalls += 1
        if (createCalls === 2) {
          remountStarted()
          await remountGate
          const s = await createVaultMicroAppServer(options)
          leakedPort = s.port
          return s
        }
        return createVaultMicroAppServer(options)
      }
    })

    const mounted2 = await manager.mount({ path: 'workspace/diet' })
    const restart2 = manager.restart({ appId: mounted2.app.appId })
    await remountStartedPromise

    const unmount2 = manager.unmount({ appId: mounted2.app.appId })
    releaseRemount()

    await expect(restart2).rejects.toThrow(/cancelled/i)
    await expect(unmount2).resolves.toEqual({ stopped: true })
    expect(manager.list()).toHaveLength(0)
    expect(leakedPort).toBeGreaterThan(0)
    await waitForPortClosed(leakedPort)

    // Sub-case 3: dispose() during old server close waits for close and prevents remount.
    await manager.dispose()
    createCalls = 0
    let disposeCloseStarted!: () => void
    const disposeCloseStartedPromise = new Promise<void>((resolve) => {
      disposeCloseStarted = resolve
    })
    let releaseDisposeClose!: () => void
    const disposeCloseGate = new Promise<void>((resolve) => {
      releaseDisposeClose = resolve
    })

    manager = new VaultMicroAppManager({
      getProjectPath: () => projectDir,
      getSettings: () => ({ ...DEFAULT_VAULT_MICRO_APPS_SETTINGS }),
      openBrowser: openBrowserSpy,
      createServer: async (options) => {
        createCalls += 1
        const callNum = createCalls
        const real = await createVaultMicroAppServer(options)
        if (callNum === 1) {
          const origClose = real.close.bind(real)
          return {
            ...real,
            close: async () => {
              disposeCloseStarted()
              await disposeCloseGate
              return origClose()
            }
          }
        }
        return real
      }
    })

    const mounted3 = await manager.mount({ path: 'workspace/diet' })
    const restart3 = manager.restart({ appId: mounted3.app.appId })
    await disposeCloseStartedPromise

    let disposeSettled = false
    const disposePromise = manager.dispose().then(() => {
      disposeSettled = true
    })
    await new Promise((r) => setTimeout(r, 15))
    expect(disposeSettled).toBe(false)

    releaseDisposeClose()
    await expect(restart3).rejects.toThrow(/cancelled/i)
    await disposePromise
    expect(disposeSettled).toBe(true)
    expect(createCalls).toBe(1)
    expect(manager.list()).toHaveLength(0)
    await waitForPortClosed(mounted3.app.port)
  })

  it('dispose() resolves only after all running servers finish closing', async () => {
    const closeGates: Array<() => void> = []
    manager = new VaultMicroAppManager({
      getProjectPath: () => projectDir,
      getSettings: () => ({ ...DEFAULT_VAULT_MICRO_APPS_SETTINGS }),
      openBrowser: openBrowserSpy,
      createServer: async (options) => {
        const real = await createVaultMicroAppServer(options)
        const origClose = real.close.bind(real)
        let release!: () => void
        const gate = new Promise<void>((resolve) => {
          release = resolve
        })
        closeGates.push(release)
        return {
          ...real,
          close: async () => {
            await gate
            return origClose()
          }
        }
      }
    })

    const appA = await manager.mount({ path: 'workspace/diet' })
    const appB = await manager.mount({ path: 'workspace/recorder/Recorder.html' })
    expect(closeGates).toHaveLength(2)

    let settled = false
    const disposePromise = manager.dispose().then(() => {
      settled = true
    })
    await new Promise((r) => setTimeout(r, 15))
    expect(settled).toBe(false)

    closeGates[0]()
    await new Promise((r) => setTimeout(r, 15))
    expect(settled).toBe(false)

    closeGates[1]()
    await disposePromise
    expect(settled).toBe(true)
    await expect(
      httpGet(`${appA.app.origin}/_micro_app/info`, { 'X-Micro-App': '1' })
    ).rejects.toThrow()
    await expect(
      httpGet(`${appB.app.origin}/_micro_app/info`, { 'X-Micro-App': '1' })
    ).rejects.toThrow()
  })

  it('registers vault.micro-apps service, RPCs, emits changed events on mount/settings/stop, and cleans up on deactivate', async () => {
    const fake = createFakeContext(projectDir)
    const deactivate = activate(fake.ctx)

    expect(fake.services.has(SERVICE_VAULT_MICRO_APPS)).toBe(true)
    expect(fake.getContextActionProvider()).not.toBeNull()

    const mounted = await fake.ctx.services.call<VaultMicroAppsMountResult>(
      SERVICE_VAULT_MICRO_APPS,
      'mount',
      { path: 'workspace/diet' }
    )
    expect(mounted.app.rootRelPath).toBe('workspace/diet')
    expect(fake.emitted.some((e) => e.event === EVENT_VAULT_MICRO_APPS_CHANGED)).toBe(true)

    const listed = await fake.ctx.services.call<MountedMicroAppSummary[]>(SERVICE_VAULT_MICRO_APPS, 'list')
    expect(listed).toHaveLength(1)

    const freshLaunch = await fake.ctx.services.call<VaultMicroAppsMountResult>(
      SERVICE_VAULT_MICRO_APPS,
      'createLaunchUrl',
      { appId: mounted.app.appId, entry: 'index.html' }
    )
    expect(freshLaunch.launchUrl).not.toBe(mounted.launchUrl)

    // Changing settings emits updated status with settingsStale=true.
    fake.emitted.length = 0
    fake.updateSettings({ maxFileMb: 20 })
    const lastEvent = fake.emitted.at(-1)
    expect(lastEvent?.event).toBe(EVENT_VAULT_MICRO_APPS_CHANGED)
    expect((lastEvent?.payload as VaultMicroAppsStatus).apps[0].settingsStale).toBe(true)

    // RPC getStatus & restart work cleanly.
    const statusRpc = (await fake.rpcs.get('vaultMicroApps.getStatus')!(undefined)) as VaultMicroAppsStatus
    expect(statusRpc.projectOpen).toBe(true)
    expect(statusRpc.apps[0].settingsStale).toBe(true)

    const restartRpc = (await fake.rpcs.get('vaultMicroApps.restart')!({
      appId: mounted.app.appId
    })) as VaultMicroAppsActionResult
    expect(restartRpc.ok).toBe(true)
    expect(restartRpc.app?.settingsStale).toBe(false)
    expect(restartRpc.app?.maxFileBytes).toBe(20 * 1024 * 1024)

    const restartedPort = restartRpc.app!.port

    // Deactivate unregisters service/actions synchronously and returns manager.dispose() promise.
    const origDispose = VaultMicroAppManager.prototype.dispose
    let releaseDispose!: () => void
    let disposeStarted = false
    const disposeSpy = vi
      .spyOn(VaultMicroAppManager.prototype, 'dispose')
      .mockImplementation(function (this: VaultMicroAppManager) {
        disposeStarted = true
        const real = origDispose.call(this)
        return new Promise<void>((resolve, reject) => {
          releaseDispose = () => {
            void real.then(resolve, reject)
          }
        })
      })

    try {
      const deactivatePromise = deactivate()
      expect(deactivatePromise).toBeInstanceOf(Promise)
      expect(fake.unregisteredService).toHaveBeenCalledTimes(1)
      expect(fake.unregisteredActions).toHaveBeenCalledTimes(1)
      expect(disposeStarted).toBe(true)

      let settled = false
      void deactivatePromise.then(() => {
        settled = true
      })
      await new Promise((r) => setTimeout(r, 15))
      expect(settled).toBe(false)

      releaseDispose()
      await deactivatePromise
      expect(settled).toBe(true)
    } finally {
      disposeSpy.mockRestore()
    }

    await expect(
      httpGet(`http://127.0.0.1:${restartedPort}/_micro_app/info`, { 'X-Micro-App': '1' })
    ).rejects.toThrow()
  })
})
