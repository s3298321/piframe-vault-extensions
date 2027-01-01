/**
 * Shared contracts for `piframe-private` (backend main module and renderer UI modules).
 */

export interface ThemeState {
  theme: 'bond' | 'panda' | 'system'
  effectiveAppearance: 'dark' | 'light'
  reducedTransparency: boolean
}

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

export interface FileStatResult {
  path: string
  name: string
  extension: string
  size: number
  mtimeMs: number
  hash: string
}

export interface FileTextResult extends FileStatResult {
  content: string
}

export interface FileBytesResult extends FileStatResult {
  bytes: Uint8Array
}

export interface FileWriteContext {
  sourceFilePath?: string
}

export type FileWriteResult =
  | { status: 'ok'; mtimeMs: number; hash: string }
  | { status: 'conflict'; diskContent: string; diskMtimeMs: number; diskHash: string }

export type FileBinaryWriteResult =
  | { status: 'ok'; mtimeMs: number; hash: string }
  | { status: 'conflict'; diskMtimeMs: number; diskHash: string }

export interface FileTreeContextAction {
  id: string
  label: string
  icon?: string
  separatorBefore?: boolean
}

export type FileLayerActionResult =
  | { status: 'ok' }
  | { status: 'needs_auth'; mode: 'setup' | 'unlock'; reason?: string }
  | { status: 'error'; message: string }

export type ProjectFileLayerAssetResult =
  | { status: 'ok'; bytes: Uint8Array; isProtected: boolean }
  | { status: 'locked' }

export interface ProjectFileLayerStatusSnapshot {
  initialized: boolean
  locked: boolean
  protectedFileCount: number
}

export interface PrivateRpcStatus extends ProjectFileLayerStatusSnapshot {
  vaultPath: string | null
  algorithmSummary: string
}

export interface PrivateActionRpcResult {
  ok: boolean
  error?: string
  status?: PrivateRpcStatus
}

export interface ExtensionRpcApi {
  call: <T = unknown>(method: string, params?: unknown) => Promise<T>
  onEvent?: (handler: (event: { extensionId: string; event: string; payload?: unknown }) => void) => () => void
}

export interface FileLayerPromptContext {
  readonly kind: 'fileLayerPrompt'
  readonly extensionId: string
  readonly mode: 'unlock' | 'setup'
  readonly projectPath: string
  readonly targetPath?: string | null
  readonly reason?: string
  readonly theme: ThemeState
  readonly rpc: ExtensionRpcApi
  readonly onComplete: () => void
  readonly onCancel?: () => void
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
  readonly onClose: () => void
}

export type BackendRpcHandler = (params: unknown) => Promise<unknown> | unknown

export interface ProjectFileLayerRegistration {
  readonly id: string
  readonly label: string
  transformTree: (projectPath: string, nodes: ProjectTreeNode[]) => ProjectTreeNode[]
  isMetadataPath: (diskRelPath: string) => boolean
  toLogicalPath: (diskRelPath: string) => string | null
  isProtectedPath: (projectPath: string, logicalRelPath: string) => boolean
  getStatus: (projectPath: string) => ProjectFileLayerStatusSnapshot
  onChange?: (listener: () => void) => () => void
  lock: () => void
  onProjectClosed?: () => void
  statFile?: (projectPath: string, logicalRelPath: string) => FileStatResult | null
  readText?: (projectPath: string, logicalRelPath: string) => FileTextResult | null
  readBytes?: (projectPath: string, logicalRelPath: string) => FileBytesResult | null
  readAssetBytes?: (projectPath: string, logicalRelPath: string) => ProjectFileLayerAssetResult | null
  writeText?: (
    projectPath: string,
    logicalRelPath: string,
    content: string,
    expectedHash?: string | null,
    context?: FileWriteContext
  ) => FileWriteResult | null
  writeBytes?: (
    projectPath: string,
    logicalRelPath: string,
    bytes: Uint8Array,
    expectedHash?: string | null,
    context?: FileWriteContext
  ) => FileBinaryWriteResult | null
  createFile?: (
    projectPath: string,
    parentRelPath: string,
    name: string,
    initialContent?: string
  ) => ProjectTreeNode | null
  createFolder?: (
    projectPath: string,
    parentRelPath: string,
    name: string
  ) => ProjectTreeNode | null
  rename?: (
    projectPath: string,
    logicalRelPath: string,
    newName: string
  ) => { oldRelPath: string; newRelPath: string; node: ProjectTreeNode } | null
  duplicate?: (projectPath: string, logicalRelPath: string) => ProjectTreeNode | null
  copy?: (
    projectPath: string,
    sourceLogicalRelPath: string,
    targetFolderRelPath: string
  ) => ProjectTreeNode | null
  delete?: (projectPath: string, logicalRelPath: string) => string | null
  move?: (
    projectPath: string,
    sourceLogicalRelPath: string,
    targetFolderRelPath: string
  ) => { oldRelPath: string; newRelPath: string; node: ProjectTreeNode } | null
  resolveRevealPath?: (projectPath: string, logicalRelPath: string) => string | null
  importDropped?: (
    projectPath: string,
    targetFolderRelPath: string,
    sourcePaths: string[]
  ) => ProjectTreeNode[] | null
  getContextActions?: (projectPath: string, node: ProjectTreeNode) => FileTreeContextAction[]
  runContextAction?: (
    projectPath: string,
    actionId: string,
    logicalRelPath: string
  ) => Promise<FileLayerActionResult>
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
  services?: ExtensionBackendServicesApi
  registerFileLayer?: (layer: ProjectFileLayerRegistration) => () => void
}
