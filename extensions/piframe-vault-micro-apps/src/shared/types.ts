/**
 * Shared contracts for `piframe-vault-micro-apps` (backend main module,
 * cross-extension `'vault.micro-apps'` service, and Settings UI).
 */

export const EXTENSION_ID = 'piframe-vault-micro-apps'
export const SERVICE_VAULT_MICRO_APPS = 'vault.micro-apps'
export const EVENT_VAULT_MICRO_APPS_CHANGED = 'vaultMicroApps.changed'

export const SETTING_DETERMINISTIC_PORTS = 'deterministicPorts'
export const SETTING_MAX_FILE_MB = 'maxFileMb'
export const SETTING_ALLOW_NETWORK = 'allowNetwork'

export interface VaultMicroAppsSettings {
  deterministicPorts: boolean
  maxFileMb: number
  allowNetwork: boolean
}

export const DEFAULT_VAULT_MICRO_APPS_SETTINGS: VaultMicroAppsSettings = {
  deterministicPorts: true,
  maxFileMb: 50,
  allowNetwork: false
}

export interface MountedMicroAppSummary {
  appId: string
  rootRelPath: string
  defaultEntryRelPath: string
  origin: string
  port: number
  startedAt: string
  allowNetwork: boolean
  maxFileBytes: number
  settingsStale: boolean
}

export interface VaultMicroAppsStatus {
  projectOpen: boolean
  apps: MountedMicroAppSummary[]
}

export interface VaultMicroAppsMountParams {
  path: string
  entry?: string
  allowNetwork?: boolean
}

export interface VaultMicroAppsMountResult {
  app: MountedMicroAppSummary
  launchUrl: string
}

export interface VaultMicroAppsCreateLaunchUrlParams {
  appId?: string
  path?: string
  entry?: string
}

export interface VaultMicroAppsUnmountParams {
  appId?: string
  path?: string
}

export interface VaultMicroAppsActionResult {
  ok: boolean
  error?: string
  status?: VaultMicroAppsStatus
  app?: MountedMicroAppSummary
  launchUrl?: string
  stopped?: boolean
  stoppedCount?: number
}

// =============================================================================
// piframe Host Context Contracts (apiVersion: 2)
// =============================================================================

export interface ThemeState {
  theme: 'bond' | 'panda' | 'system'
  effectiveAppearance: 'dark' | 'light'
  reducedTransparency: boolean
}

export interface FileTreeContextAction {
  id: string
  label: string
  icon?: string
  separatorBefore?: boolean
  checked?: boolean
  disabled?: boolean
  children?: FileTreeContextAction[]
}

export type FileLayerActionResult =
  | { status: 'ok' }
  | { status: 'needs_auth'; mode: 'setup' | 'unlock'; reason?: string }
  | { status: 'error'; message: string }

export interface ProjectTreeNode {
  path: string
  name: string
  kind: 'file' | 'folder'
  extension: string
  size?: number
  mtimeMs?: number
  badge?: string
  protected?: boolean
  contextActions?: FileTreeContextAction[]
  children?: ProjectTreeNode[]
}

export type BackendRpcHandler = (params: unknown) => Promise<unknown> | unknown

export interface FileTreeContextActionProvider {
  getContextActions: (
    projectPath: string,
    node: ProjectTreeNode
  ) => FileTreeContextAction[] | Promise<FileTreeContextAction[]>
  runContextAction: (
    projectPath: string,
    actionId: string,
    logicalRelPath: string
  ) => Promise<FileLayerActionResult> | FileLayerActionResult
}

export interface ExtensionBackendSettingsApi {
  getAll: (
    scope?: 'user' | 'project' | 'effective',
    target?: 'piframe' | 'pi'
  ) => Record<string, unknown>
  get: (
    key: string,
    scope?: 'user' | 'project' | 'effective',
    target?: 'piframe' | 'pi'
  ) => unknown
  set: (
    key: string,
    value: unknown,
    scope?: 'user' | 'project',
    target?: 'piframe' | 'pi'
  ) => void
  delete?: (key: string, scope?: 'user' | 'project', target?: 'piframe' | 'pi') => void
  reset?: (scope?: 'user' | 'project', target?: 'piframe' | 'pi') => void
  onChange: (handler: (event: { extensionId: string; scope: 'user' | 'project' }) => void) => () => void
}

export interface ExtensionBackendServicesApi {
  register: (name: string, handlers: Record<string, BackendRpcHandler>) => () => void
  has: (name: string) => boolean
  list: () => string[]
  call: <T = unknown>(name: string, method: string, params?: unknown) => Promise<T>
  onChanged: (cb: (services: string[]) => void) => () => void
}

export interface PiframeMainContext {
  extensionId: string
  extensionDir: string
  projectPath: string | null
  registerRpc: (method: string, handler: BackendRpcHandler) => void
  emit: (event: string, payload?: unknown) => void
  settings: ExtensionBackendSettingsApi
  services: ExtensionBackendServicesApi
  registerFileTreeContextActions: (provider: FileTreeContextActionProvider) => () => void
}

export interface ExtensionRpcApi {
  call: <T = unknown>(method: string, params?: unknown) => Promise<T>
  onEvent: (
    handler: (event: { extensionId: string; event: string; payload?: unknown }) => void
  ) => () => void
}

export interface ExtensionSettingsApi {
  getAll: (
    scope?: 'user' | 'project' | 'effective',
    target?: 'piframe' | 'pi'
  ) => Promise<Record<string, unknown>>
  get: <T = unknown>(
    key: string,
    scope?: 'user' | 'project' | 'effective',
    target?: 'piframe' | 'pi'
  ) => Promise<T | undefined>
  set: (
    key: string,
    value: unknown,
    scope?: 'user' | 'project',
    target?: 'piframe' | 'pi'
  ) => Promise<void>
  delete?: (key: string, scope?: 'user' | 'project', target?: 'piframe' | 'pi') => Promise<void>
  reset?: (scope?: 'user' | 'project', target?: 'piframe' | 'pi') => Promise<void>
  onChange: (
    handler: (event: { extensionId: string; scope: 'user' | 'project' }) => void
  ) => () => void
}

export interface SettingsTabExtensionContext {
  readonly kind: 'settingsTab'
  readonly extensionId: string
  readonly tabId: string
  readonly tabKey: `ext:${string}:${string}`
  readonly projectPath: string | null
  readonly projectTrusted: boolean
  readonly theme: ThemeState
  readonly rpc: ExtensionRpcApi
  readonly settings: ExtensionSettingsApi
  readonly onThemeChange?: (handler: (theme: ThemeState) => void) => () => void
  readonly onOpenSettings?: (tab?: string) => void
  readonly onClose: () => void
}
