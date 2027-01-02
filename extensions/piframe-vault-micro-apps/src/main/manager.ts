/**
 * VaultMicroAppManager — lifecycle, project-boundary security, settings ceiling,
 * cross-extension service logic, and file-tree context actions for
 * `piframe-vault-micro-apps`.
 *
 * All HTTP serving and browser launching delegate directly to the vendored
 * `vault-micro-app-server.mjs` engine (zero protocol or security drift).
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {
  createVaultMicroAppServer,
  openInBrowser as defaultOpenInBrowser
} from '../../skills/vault-micro-apps/scripts/vault-micro-app-server.mjs'
import {
  DEFAULT_VAULT_MICRO_APPS_SETTINGS,
  SETTING_ALLOW_NETWORK,
  SETTING_DETERMINISTIC_PORTS,
  SETTING_MAX_FILE_MB,
  type FileLayerActionResult,
  type FileTreeContextAction,
  type MountedMicroAppSummary,
  type ProjectTreeNode,
  type VaultMicroAppsCreateLaunchUrlParams,
  type VaultMicroAppsMountParams,
  type VaultMicroAppsMountResult,
  type VaultMicroAppsSettings,
  type VaultMicroAppsStatus,
  type VaultMicroAppsUnmountParams
} from '../shared/types'

export const EXTRA_BLOCKED_SEGMENTS = ['.pi', '.piframe'] as const
export const ACTION_RUN_MICRO_APP = 'run'
export const ACTION_STOP_MICRO_APP = 'stop'

const PRIVATE_MARKER = '.vlock-private'
const VAULT_MARKER = '.vlock-vault'
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/
const WINDOWS_DRIVE_RE = /^[A-Za-z]:/
const MIN_MAX_FILE_MB = 1
const MAX_MAX_FILE_MB = 500
const BYTES_PER_MIB = 1024 * 1024
const EXTRA_BLOCKED_LOWER = new Set(EXTRA_BLOCKED_SEGMENTS.map((seg) => seg.toLowerCase()))

type ServerInstance = Awaited<ReturnType<typeof createVaultMicroAppServer>>

interface RunningMicroApp {
  appId: string
  realRootDir: string
  rootRelPath: string
  defaultEntryRelPath: string
  startedAt: string
  server: ServerInstance
}

interface PendingMount {
  appId: string
  rootRelPath: string
  allowNetwork: boolean
  cancelled: boolean
  promise: Promise<RunningMicroApp>
}

interface PendingRestart {
  appId: string
  realRootDir: string
  rootRelPath: string
  defaultEntryRelPath: string
  cancelled: boolean
  promise: Promise<VaultMicroAppsMountResult>
}

interface ResolvedMountTarget {
  realRootDir: string
  rootRelPath: string
  defaultEntryRelPath: string
}

export interface VaultMicroAppManagerOptions {
  getProjectPath: () => string | null
  getSettings: () => Record<string, unknown> | undefined
  openBrowser?: (url: string) => Promise<void>
  createServer?: typeof createVaultMicroAppServer
}

function hasEntrySync(dir: string, name: string): boolean {
  try {
    fs.lstatSync(path.join(dir, name))
    return true
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code
    if (code === 'ENOENT' || code === 'ENOTDIR') return false
    return true
  }
}

function isStrictlyInside(candidateReal: string, realRoot: string): boolean {
  return candidateReal.startsWith(realRoot + path.sep)
}

function isHtmlPath(relPath: string): boolean {
  const ext = path.posix.extname(relPath).toLowerCase()
  return ext === '.html' || ext === '.htm'
}

function computeAppId(realRootDir: string): string {
  return crypto.createHash('sha256').update(realRootDir, 'utf8').digest('hex').slice(0, 16)
}

function validateSegment(segment: string): void {
  if (segment.length === 0) {
    throw new Error('Empty path segment is not allowed.')
  }
  if (CONTROL_CHAR_RE.test(segment) || segment.includes('/') || segment.includes('\\')) {
    throw new Error('Invalid characters in path segment.')
  }
  if (segment === '.' || segment === '..' || WINDOWS_DRIVE_RE.test(segment)) {
    throw new Error('Path traversal is forbidden.')
  }
  const lower = segment.toLowerCase()
  if (segment.startsWith('.') || lower.endsWith('.vlock') || EXTRA_BLOCKED_LOWER.has(lower)) {
    throw new Error(`Access to blocked path segment "${segment}" is forbidden.`)
  }
}

function parseProjectRelPath(rawPath: string): { segments: string[]; relPath: string } {
  if (typeof rawPath !== 'string') {
    throw new Error('Micro-app path must be a non-empty string.')
  }
  if (CONTROL_CHAR_RE.test(rawPath) || rawPath.includes('\\')) {
    throw new Error('Invalid characters in path.')
  }
  if (rawPath.startsWith('/')) {
    throw new Error('Micro-app path must be project-relative.')
  }
  const trimmed = rawPath.endsWith('/') ? rawPath.slice(0, -1) : rawPath
  if (trimmed.length === 0 || trimmed === '.') {
    throw new Error('Refusing to mount the project root directory.')
  }
  const segments = trimmed.split('/')
  for (const segment of segments) {
    validateSegment(segment)
  }
  return { segments, relPath: segments.join('/') }
}

function validateEntryRelPath(rawEntry: string): string {
  if (typeof rawEntry !== 'string' || rawEntry.length === 0) {
    throw new Error('Entry path must be a non-empty relative path.')
  }
  if (
    CONTROL_CHAR_RE.test(rawEntry) ||
    rawEntry.startsWith('/') ||
    rawEntry.endsWith('/') ||
    rawEntry.includes('\\') ||
    rawEntry.includes('?') ||
    rawEntry.includes('#')
  ) {
    throw new Error('Invalid relative entry path.')
  }
  const segments = rawEntry.split('/')
  for (const segment of segments) {
    validateSegment(segment)
  }
  return segments.join('/')
}

function resolveProjectRealPath(projectPath: string): string {
  return fs.realpathSync(path.resolve(projectPath))
}

function resolveExistingInsideProject(
  realProjectPath: string,
  segments: string[]
): { absPath: string; stat: fs.Stats } {
  let current = realProjectPath
  let stat = fs.lstatSync(realProjectPath)
  for (const segment of segments) {
    current = path.join(current, segment)
    stat = fs.lstatSync(current)
    if (stat.isSymbolicLink()) {
      throw new Error('Symlinks are forbidden for micro-apps.')
    }
  }
  const realTarget = fs.realpathSync(current)
  if (!isStrictlyInside(realTarget, realProjectPath)) {
    throw new Error('Path escapes project root.')
  }
  return { absPath: realTarget, stat }
}

function isInsidePrivateSubtree(realDir: string, realProjectPath: string): boolean {
  let current = realDir
  while (true) {
    if (hasEntrySync(current, PRIVATE_MARKER)) {
      return true
    }
    if (current === realProjectPath) {
      return false
    }
    const parent = path.dirname(current)
    if (parent === current) {
      return false
    }
    current = parent
  }
}

function resolveMountTarget(
  realProjectPath: string,
  rawPath: string,
  explicitEntry?: string
): ResolvedMountTarget {
  const { segments, relPath } = parseProjectRelPath(rawPath)
  const { absPath, stat } = resolveExistingInsideProject(realProjectPath, segments)

  let realRootDir: string
  let rootRelPath: string
  let defaultEntryRelPath: string

  if (stat.isFile()) {
    if (!isHtmlPath(relPath)) {
      throw new Error('Only HTML files (.html/.htm) or micro-app folders can be mounted.')
    }
    if (segments.length < 2) {
      throw new Error('Refusing to mount the project root directory.')
    }
    rootRelPath = segments.slice(0, -1).join('/')
    realRootDir = fs.realpathSync(path.dirname(absPath))
    defaultEntryRelPath =
      explicitEntry !== undefined
        ? validateEntryRelPath(explicitEntry)
        : segments[segments.length - 1]
  } else if (stat.isDirectory()) {
    rootRelPath = relPath
    realRootDir = absPath
    defaultEntryRelPath =
      explicitEntry !== undefined ? validateEntryRelPath(explicitEntry) : 'index.html'
  } else {
    throw new Error('Micro-app target must be a folder or an HTML file.')
  }

  if (realRootDir === realProjectPath || !isStrictlyInside(realRootDir, realProjectPath)) {
    throw new Error('Refusing to mount the project root directory.')
  }
  if (hasEntrySync(realRootDir, VAULT_MARKER)) {
    throw new Error('Refusing to mount a vault root directory containing .vlock-vault.')
  }
  if (isInsidePrivateSubtree(realRootDir, realProjectPath)) {
    throw new Error(`Refusing to mount micro-app inside a ${PRIVATE_MARKER} subtree.`)
  }

  return { realRootDir, rootRelPath, defaultEntryRelPath }
}

function maxFileBytesFromSettings(settings: VaultMicroAppsSettings): number {
  return Math.round(settings.maxFileMb * BYTES_PER_MIB)
}

function normalizeSettings(raw: Record<string, unknown> | undefined): VaultMicroAppsSettings {
  const record = raw && typeof raw === 'object' ? raw : {}
  const deterministicPorts =
    typeof record[SETTING_DETERMINISTIC_PORTS] === 'boolean'
      ? record[SETTING_DETERMINISTIC_PORTS]
      : DEFAULT_VAULT_MICRO_APPS_SETTINGS.deterministicPorts
  const allowNetwork =
    typeof record[SETTING_ALLOW_NETWORK] === 'boolean'
      ? record[SETTING_ALLOW_NETWORK]
      : DEFAULT_VAULT_MICRO_APPS_SETTINGS.allowNetwork
  const rawMaxFileMb = record[SETTING_MAX_FILE_MB]
  const maxFileMb =
    typeof rawMaxFileMb === 'number' && Number.isFinite(rawMaxFileMb)
      ? Math.min(MAX_MAX_FILE_MB, Math.max(MIN_MAX_FILE_MB, rawMaxFileMb))
      : DEFAULT_VAULT_MICRO_APPS_SETTINGS.maxFileMb

  return { deterministicPorts, maxFileMb, allowNetwork }
}

function hasRegularIndexHtml(realDir: string): boolean {
  try {
    const st = fs.lstatSync(path.join(realDir, 'index.html'))
    return st.isFile() && !st.isSymbolicLink()
  } catch {
    return false
  }
}

export class VaultMicroAppManager {
  private readonly getProjectPathFn: () => string | null
  private readonly getSettingsFn: () => Record<string, unknown> | undefined
  private readonly openBrowserFn: (url: string) => Promise<void>
  private readonly createServerFn: typeof createVaultMicroAppServer

  private readonly apps = new Map<string, RunningMicroApp>()
  private readonly pendingMounts = new Map<string, PendingMount>()
  private readonly pendingRestarts = new Map<string, PendingRestart>()
  private readonly listeners = new Set<(status: VaultMicroAppsStatus) => void>()

  private disposed = false
  private disposePromise: Promise<void> | null = null

  constructor(options: VaultMicroAppManagerOptions) {
    this.getProjectPathFn = options.getProjectPath
    this.getSettingsFn = options.getSettings
    this.openBrowserFn = options.openBrowser ?? defaultOpenInBrowser
    this.createServerFn = options.createServer ?? createVaultMicroAppServer
  }

  getSettings(): VaultMicroAppsSettings {
    try {
      return normalizeSettings(this.getSettingsFn())
    } catch {
      return { ...DEFAULT_VAULT_MICRO_APPS_SETTINGS }
    }
  }

  getStatus(): VaultMicroAppsStatus {
    const projectOpen = Boolean(this.getProjectPathFn())
    return {
      projectOpen,
      apps: this.list()
    }
  }

  list(): MountedMicroAppSummary[] {
    const currentSettings = this.getSettings()
    return Array.from(this.apps.values())
      .map((entry) => this.toSummary(entry, currentSettings))
      .sort((a, b) => a.rootRelPath.localeCompare(b.rootRelPath))
  }

  onChange(cb: (status: VaultMicroAppsStatus) => void): () => void {
    this.listeners.add(cb)
    return () => {
      this.listeners.delete(cb)
    }
  }

  notifySettingsChanged(): void {
    if (this.disposed) return
    this.emitChanged()
  }

  async mount(params: VaultMicroAppsMountParams): Promise<VaultMicroAppsMountResult> {
    return this.mountInternal(params)
  }

  private async mountInternal(
    params: VaultMicroAppsMountParams,
    options?: { fromRestart?: boolean }
  ): Promise<VaultMicroAppsMountResult> {
    this.assertNotDisposed()
    const realProjectPath = this.requireProjectRealPath()
    if (params.allowNetwork !== undefined && typeof params.allowNetwork !== 'boolean') {
      throw new Error('allowNetwork must be a boolean.')
    }

    const target = resolveMountTarget(realProjectPath, params.path, params.entry)
    if (!options?.fromRestart && this.pendingRestarts.has(target.realRootDir)) {
      throw new Error(`Micro-app "${target.rootRelPath}" is currently restarting; try again.`)
    }
    const currentSettings = this.getSettings()

    // Hard security ceiling: settings.allowNetwork === false forbids opting in.
    if (params.allowNetwork === true && !currentSettings.allowNetwork) {
      throw new Error(
        'Network access is disabled in Vault Micro-Apps settings. Enable "allowNetwork" before mounting with allowNetwork: true.'
      )
    }
    const effectiveAllowNetwork = params.allowNetwork ?? currentSettings.allowNetwork

    const existing = this.apps.get(target.realRootDir)
    if (existing) {
      if (existing.server.allowNetwork !== effectiveAllowNetwork) {
        throw new Error(
          `Micro-app "${existing.rootRelPath}" is already running with allowNetwork=${existing.server.allowNetwork}. Stop and remount it to change allowNetwork.`
        )
      }
      const launchUrl = existing.server.createLaunchUrl(target.defaultEntryRelPath)
      return {
        app: this.toSummary(existing, currentSettings),
        launchUrl
      }
    }

    let pending = this.pendingMounts.get(target.realRootDir)
    if (pending) {
      if (pending.cancelled) {
        throw new Error(`Micro-app "${target.rootRelPath}" is currently stopping; try again.`)
      }
      if (pending.allowNetwork !== effectiveAllowNetwork) {
        throw new Error(
          `Micro-app "${target.rootRelPath}" is already starting with allowNetwork=${pending.allowNetwork}. Stop and remount it to change allowNetwork.`
        )
      }
    } else {
      const appId = computeAppId(target.realRootDir)
      const maxFileBytes = maxFileBytesFromSettings(currentSettings)
      const mountRecord: PendingMount = {
        appId,
        rootRelPath: target.rootRelPath,
        allowNetwork: effectiveAllowNetwork,
        cancelled: false,
        promise: Promise.resolve(null as unknown as RunningMicroApp)
      }

      mountRecord.promise = (async () => {
        const server = await this.createServerFn({
          rootDir: target.realRootDir,
          entry: target.defaultEntryRelPath,
          deterministicPort: currentSettings.deterministicPorts,
          maxFileBytes,
          allowNetwork: effectiveAllowNetwork,
          extraBlockedSegments: [...EXTRA_BLOCKED_SEGMENTS]
        })

        if (this.disposed || mountRecord.cancelled) {
          await server.close()
          throw new Error(`Micro-app mount for "${target.rootRelPath}" was cancelled.`)
        }

        const running: RunningMicroApp = {
          appId,
          realRootDir: target.realRootDir,
          rootRelPath: target.rootRelPath,
          defaultEntryRelPath: target.defaultEntryRelPath,
          startedAt: new Date().toISOString(),
          server
        }
        this.apps.set(target.realRootDir, running)
        this.emitChanged()
        return running
      })().finally(() => {
        if (this.pendingMounts.get(target.realRootDir) === mountRecord) {
          this.pendingMounts.delete(target.realRootDir)
        }
      })

      this.pendingMounts.set(target.realRootDir, mountRecord)
      pending = mountRecord
    }

    const running = await pending.promise
    if (this.disposed || this.apps.get(target.realRootDir) !== running) {
      throw new Error(`Micro-app "${target.rootRelPath}" was stopped while starting.`)
    }
    const launchUrl = running.server.createLaunchUrl(target.defaultEntryRelPath)
    return {
      app: this.toSummary(running, this.getSettings()),
      launchUrl
    }
  }

  createLaunchUrl(params: VaultMicroAppsCreateLaunchUrlParams = {}): VaultMicroAppsMountResult {
    this.assertNotDisposed()
    const running = this.findRunningApp(params.appId, params.path)
    if (!running) {
      throw new Error('Micro-app is not currently running.')
    }
    const entryOverride =
      params.entry !== undefined
        ? validateEntryRelPath(params.entry)
        : running.defaultEntryRelPath
    const launchUrl = running.server.createLaunchUrl(entryOverride)
    return {
      app: this.toSummary(running, this.getSettings()),
      launchUrl
    }
  }

  async restart(params: VaultMicroAppsUnmountParams = {}): Promise<VaultMicroAppsMountResult> {
    this.assertNotDisposed()
    if (!params.appId && !params.path) {
      throw new Error("Missing required 'appId' or 'path' parameter.")
    }

    const targetRealRoot = this.resolveTargetRoot(params.appId, params.path, true)
    if (targetRealRoot) {
      const existingRestart = this.pendingRestarts.get(targetRealRoot)
      if (existingRestart) {
        if (existingRestart.cancelled) {
          throw new Error(
            `Micro-app restart for "${existingRestart.rootRelPath}" was cancelled.`
          )
        }
        return existingRestart.promise
      }
    }

    const running = targetRealRoot ? this.apps.get(targetRealRoot) ?? null : null
    if (!running) {
      throw new Error('Micro-app is not currently running.')
    }

    const { appId, realRootDir, rootRelPath, defaultEntryRelPath } = running
    const restartRecord: PendingRestart = {
      appId,
      realRootDir,
      rootRelPath,
      defaultEntryRelPath,
      cancelled: false,
      promise: Promise.resolve(null as unknown as VaultMicroAppsMountResult)
    }

    restartRecord.promise = (async () => {
      const pendingBefore = this.pendingMounts.get(realRootDir)
      if (pendingBefore) {
        pendingBefore.cancelled = true
      }

      let stoppedRunning = false
      if (this.apps.get(realRootDir) === running) {
        this.apps.delete(realRootDir)
        stoppedRunning = true
      }

      await running.server.close()
      if (pendingBefore) {
        await pendingBefore.promise.catch(() => {})
      }

      if (this.disposed || restartRecord.cancelled) {
        if (stoppedRunning && !this.disposed) {
          this.emitChanged()
        }
        throw new Error(`Micro-app restart for "${rootRelPath}" was cancelled.`)
      }

      let result: VaultMicroAppsMountResult
      try {
        result = await this.mountInternal(
          { path: rootRelPath, entry: defaultEntryRelPath },
          { fromRestart: true }
        )
      } catch (err) {
        if (stoppedRunning && !this.disposed) {
          this.emitChanged()
        }
        throw err
      }

      if (this.disposed || restartRecord.cancelled) {
        throw new Error(`Micro-app restart for "${rootRelPath}" was cancelled.`)
      }

      return result
    })().finally(() => {
      if (this.pendingRestarts.get(realRootDir) === restartRecord) {
        this.pendingRestarts.delete(realRootDir)
      }
    })

    this.pendingRestarts.set(realRootDir, restartRecord)
    return restartRecord.promise
  }

  async unmount(params: VaultMicroAppsUnmountParams = {}): Promise<{ stopped: boolean }> {
    if (!params.appId && !params.path) {
      throw new Error("Missing required 'appId' or 'path' parameter.")
    }

    const targetRealRoot = this.resolveTargetRoot(params.appId, params.path, true)
    if (!targetRealRoot) {
      return { stopped: false }
    }

    const pendingRestart = this.pendingRestarts.get(targetRealRoot)
    const pending = this.pendingMounts.get(targetRealRoot)
    const running = this.apps.get(targetRealRoot)
    if (!pendingRestart && !pending && !running) {
      return { stopped: false }
    }

    if (pendingRestart) {
      pendingRestart.cancelled = true
    }
    if (pending) {
      pending.cancelled = true
    }

    if (running) {
      this.apps.delete(targetRealRoot)
      await running.server.close()
    }

    if (pending) {
      await pending.promise.catch(() => {})
    }
    if (pendingRestart) {
      await pendingRestart.promise.catch(() => {})
    }

    if (running && !this.disposed) {
      this.emitChanged()
    }

    return { stopped: true }
  }

  async unmountAll(): Promise<{ stoppedCount: number }> {
    const pendingRestarts = Array.from(this.pendingRestarts.values())
    for (const pendingRestart of pendingRestarts) {
      pendingRestart.cancelled = true
    }

    const pendings = Array.from(this.pendingMounts.values())
    for (const pending of pendings) {
      pending.cancelled = true
    }

    const runnings = Array.from(this.apps.values())
    this.apps.clear()

    await Promise.allSettled([
      ...runnings.map((entry) => entry.server.close()),
      ...pendings.map((pending) => pending.promise.catch(() => {})),
      ...pendingRestarts.map((pendingRestart) => pendingRestart.promise.catch(() => {}))
    ])

    const stoppedCount = runnings.length
    if (stoppedCount > 0 && !this.disposed) {
      this.emitChanged()
    }
    return { stoppedCount }
  }

  async openInBrowser(
    params: VaultMicroAppsCreateLaunchUrlParams = {}
  ): Promise<VaultMicroAppsMountResult> {
    this.assertNotDisposed()
    let result: VaultMicroAppsMountResult
    if (params.appId !== undefined) {
      result = this.createLaunchUrl(params)
    } else if (params.path !== undefined) {
      result = await this.mount({ path: params.path, entry: params.entry })
    } else {
      throw new Error("Missing required 'appId' or 'path' parameter.")
    }
    await this.openBrowserFn(result.launchUrl)
    return result
  }

  getContextActions(projectPath: string, node: ProjectTreeNode): FileTreeContextAction[] {
    if (this.disposed) return []
    const realProjectPath = this.matchingProjectRealPath(projectPath)
    if (!realProjectPath) return []

    let parsed: { segments: string[]; relPath: string }
    try {
      parsed = parseProjectRelPath(node.path)
    } catch {
      return []
    }

    let resolved: { absPath: string; stat: fs.Stats }
    try {
      resolved = resolveExistingInsideProject(realProjectPath, parsed.segments)
    } catch {
      return []
    }

    if (node.kind === 'folder') {
      if (!resolved.stat.isDirectory()) return []
      if (hasEntrySync(resolved.absPath, VAULT_MARKER)) return []
      if (isInsidePrivateSubtree(resolved.absPath, realProjectPath)) return []

      const hasIndex = hasRegularIndexHtml(resolved.absPath)
      const isMounted = this.apps.has(resolved.absPath)
      if (!hasIndex && !isMounted) return []

      const actions: FileTreeContextAction[] = []
      if (hasIndex) {
        actions.push({
          id: ACTION_RUN_MICRO_APP,
          label: 'Run Micro-App in Browser',
          icon: 'play',
          separatorBefore: true
        })
      }
      if (isMounted) {
        actions.push({
          id: ACTION_STOP_MICRO_APP,
          label: 'Stop Micro-App',
          icon: 'stop',
          separatorBefore: !hasIndex
        })
      }
      return actions
    }

    if (!resolved.stat.isFile()) return []
    if (parsed.segments.length < 2) return []
    if (!isHtmlPath(parsed.relPath)) return []

    let realParentDir: string
    try {
      realParentDir = fs.realpathSync(path.dirname(resolved.absPath))
    } catch {
      return []
    }
    if (realParentDir === realProjectPath || !isStrictlyInside(realParentDir, realProjectPath)) {
      return []
    }
    if (hasEntrySync(realParentDir, VAULT_MARKER)) return []
    if (isInsidePrivateSubtree(realParentDir, realProjectPath)) return []

    const isMounted = this.apps.has(realParentDir)
    const actions: FileTreeContextAction[] = [
      {
        id: ACTION_RUN_MICRO_APP,
        label: 'Run Micro-App in Browser',
        icon: 'play',
        separatorBefore: true
      }
    ]
    if (isMounted) {
      actions.push({
        id: ACTION_STOP_MICRO_APP,
        label: 'Stop Micro-App',
        icon: 'stop'
      })
    }
    return actions
  }

  async runContextAction(
    projectPath: string,
    actionId: string,
    logicalRelPath: string
  ): Promise<FileLayerActionResult> {
    if (this.disposed) {
      return { status: 'error', message: 'Vault Micro-Apps manager has been disposed.' }
    }
    if (!this.matchingProjectRealPath(projectPath)) {
      return { status: 'error', message: 'Project path does not match the active vault.' }
    }
    try {
      if (actionId === ACTION_RUN_MICRO_APP) {
        await this.openInBrowser({ path: logicalRelPath })
        return { status: 'ok' }
      }
      if (actionId === ACTION_STOP_MICRO_APP) {
        await this.unmount({ path: logicalRelPath })
        return { status: 'ok' }
      }
      return { status: 'error', message: `Unknown Vault Micro-Apps action: ${actionId}` }
    } catch (err) {
      return { status: 'error', message: (err as Error).message }
    }
  }

  dispose(): Promise<void> {
    if (this.disposePromise) return this.disposePromise
    this.disposed = true
    this.disposePromise = this.unmountAll()
      .then(() => undefined)
      .finally(() => {
        this.listeners.clear()
      })
    return this.disposePromise
  }

  private assertNotDisposed(): void {
    if (this.disposed) {
      throw new Error('Vault Micro-Apps manager has been disposed.')
    }
  }

  private requireProjectRealPath(): string {
    const projectPath = this.getProjectPathFn()
    if (!projectPath) {
      throw new Error('No vault is currently open.')
    }
    return resolveProjectRealPath(projectPath)
  }

  private matchingProjectRealPath(projectPath: string): string | null {
    const active = this.getProjectPathFn()
    if (!active || !projectPath) return null
    try {
      const realActive = resolveProjectRealPath(active)
      const realGiven = resolveProjectRealPath(projectPath)
      return realActive === realGiven ? realActive : null
    } catch {
      return null
    }
  }

  private findRunningApp(appId?: string, rawPath?: string): RunningMicroApp | null {
    if (!appId && !rawPath) {
      throw new Error("Missing required 'appId' or 'path' parameter.")
    }
    const realRoot = this.resolveTargetRoot(appId, rawPath, false)
    return realRoot ? this.apps.get(realRoot) ?? null : null
  }

  private resolveTargetRoot(
    appId: string | undefined,
    rawPath: string | undefined,
    includePending: boolean
  ): string | null {
    let rootFromId: string | null = null
    if (appId !== undefined) {
      for (const entry of this.apps.values()) {
        if (entry.appId === appId) {
          rootFromId = entry.realRootDir
          break
        }
      }
      if (!rootFromId && includePending) {
        for (const [realRoot, pending] of this.pendingMounts) {
          if (pending.appId === appId) {
            rootFromId = realRoot
            break
          }
        }
      }
      if (!rootFromId && includePending) {
        for (const [realRoot, pendingRestart] of this.pendingRestarts) {
          if (pendingRestart.appId === appId) {
            rootFromId = realRoot
            break
          }
        }
      }
    }

    if (rawPath === undefined) {
      return rootFromId
    }

    // Always validate relative path syntax so traversal/blocked segments are rejected.
    const { segments, relPath } = parseProjectRelPath(rawPath)
    const realProjectPath = this.requireProjectRealPath()

    let rootFromPath: string | null = null
    try {
      const { absPath, stat } = resolveExistingInsideProject(realProjectPath, segments)
      if (stat.isFile()) {
        if (isHtmlPath(relPath) && segments.length >= 2) {
          rootFromPath = fs.realpathSync(path.dirname(absPath))
        }
      } else if (stat.isDirectory()) {
        rootFromPath = absPath
      }
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        // Allow targeting an already-running (or pending) app whose folder/file was deleted from disk.
        const parentRel =
          isHtmlPath(relPath) && segments.length >= 2 ? segments.slice(0, -1).join('/') : null
        for (const entry of this.apps.values()) {
          if (
            entry.rootRelPath === relPath ||
            (parentRel !== null && entry.rootRelPath === parentRel)
          ) {
            rootFromPath = entry.realRootDir
            break
          }
        }
        if (!rootFromPath && includePending) {
          for (const [realRoot, pending] of this.pendingMounts) {
            if (
              pending.rootRelPath === relPath ||
              (parentRel !== null && pending.rootRelPath === parentRel)
            ) {
              rootFromPath = realRoot
              break
            }
          }
        }
        if (!rootFromPath && includePending) {
          for (const [realRoot, pendingRestart] of this.pendingRestarts) {
            if (
              pendingRestart.rootRelPath === relPath ||
              (parentRel !== null && pendingRestart.rootRelPath === parentRel)
            ) {
              rootFromPath = realRoot
              break
            }
          }
        }
      } else {
        throw err
      }
    }

    if (appId !== undefined) {
      if (rootFromId) {
        if (rootFromPath !== rootFromId) {
          throw new Error('Provided appId and path refer to different micro-apps.')
        }
        return rootFromId
      }
      if (
        rootFromPath &&
        (this.apps.has(rootFromPath) ||
          (includePending &&
            (this.pendingMounts.has(rootFromPath) || this.pendingRestarts.has(rootFromPath))))
      ) {
        throw new Error('Provided appId and path refer to different micro-apps.')
      }
      return null
    }

    return rootFromPath
  }

  private toSummary(
    entry: RunningMicroApp,
    currentSettings: VaultMicroAppsSettings
  ): MountedMicroAppSummary {
    const expectedMaxFileBytes = maxFileBytesFromSettings(currentSettings)
    const settingsStale =
      entry.server.allowNetwork !== currentSettings.allowNetwork ||
      entry.server.maxFileBytes !== expectedMaxFileBytes

    return {
      appId: entry.appId,
      rootRelPath: entry.rootRelPath,
      defaultEntryRelPath: entry.defaultEntryRelPath,
      origin: entry.server.origin,
      port: entry.server.port,
      startedAt: entry.startedAt,
      allowNetwork: entry.server.allowNetwork,
      maxFileBytes: entry.server.maxFileBytes,
      settingsStale
    }
  }

  private emitChanged(): void {
    const status = this.getStatus()
    for (const listener of this.listeners) {
      try {
        listener(status)
      } catch {
        // Keep other listeners and server lifecycle unaffected.
      }
    }
  }
}
