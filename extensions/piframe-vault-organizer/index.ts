/**
 * Minimal Pi extension entry for `piframe-vault-organizer` (zero runtime npm dependencies).
 *
 * Registers ONLY the 4 pure UI-awareness & UI-navigation tools:
 * - `organizer_get_active_item` (returns the currently open non-private card's kind, id, title, and vault-relative `filePath`)
 * - `organizer_open_item` (opens a non-private card in the Organizer UI)
 * - `organizer_close_item` (closes the open card in the Organizer UI)
 * - `organizer_set_filters` (adjusts board filters in the Organizer UI)
 *
 * All domain CRUD/query/review workflows operate directly on plain JSON files in `<vault>/<organizerDir>/`
 * using standard file tools guided by the vendored `vault-organizer` skill — zero domain-logic tool wrappers.
 *
 * PRIVACY INVARIANT: Never opens, reads, decrypts, or exposes `.json.vlock` items.
 */

import { existsSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { createWorkspaceNavigationTool } from '@piframe/navigation'
import {
  DEFAULT_ORGANIZER_DIR,
  EXTENSION_ID,
  normalizeOrganizerDir,
  type OrganizerActiveItem,
  type OrganizerCollection,
  type OrganizerEntityKind
} from './src/shared/types'

export interface OrganizerGlobalBridge {
  vaultPath: string | null
  getOrganizerDir: () => string
  getActiveItem: () => OrganizerActiveItem | null
  getHierarchySettings: () => { strategicGoalsEnabled: boolean; purposesEnabled: boolean }
  notifyChanged: () => void
}

declare global {
  // eslint-disable-next-line no-var
  var __PIFRAME_ORGANIZER__: OrganizerGlobalBridge | undefined
}

const LOCKED_SUFFIX = '.json.vlock'
const FOLDER_MARKER_FILE = '.vlock-private'

function kindToCollection(kind: OrganizerEntityKind): OrganizerCollection {
  if (kind === 'purpose') return 'purposes'
  if (kind === 'goal') return 'goals'
  return 'tacticals'
}

function getEffectiveOrganizerDir(): string {
  const raw = globalThis.__PIFRAME_ORGANIZER__?.getOrganizerDir?.()
  if (!raw) return DEFAULT_ORGANIZER_DIR
  try {
    return normalizeOrganizerDir(raw)
  } catch {
    return DEFAULT_ORGANIZER_DIR
  }
}

function dirHasPrivateMarker(dirAbs: string): boolean {
  try {
    return readdirSync(dirAbs).some((name) => name.toLowerCase() === FOLDER_MARKER_FILE)
  } catch {
    return false
  }
}

function isCollectionSubtreePrivate(
  vaultPath: string,
  organizerDir: string,
  collection: OrganizerCollection
): boolean {
  if (dirHasPrivateMarker(vaultPath)) return true
  let cursor = vaultPath
  for (const seg of organizerDir.split('/')) {
    cursor = path.join(cursor, seg)
    if (!existsSync(cursor)) return false
    if (dirHasPrivateMarker(cursor)) return true
  }
  const colDir = path.join(cursor, collection)
  return existsSync(colDir) && dirHasPrivateMarker(colDir)
}

function isEntityLockedOnDisk(
  vaultPath: string | null | undefined,
  kind: OrganizerEntityKind,
  id: string
): boolean {
  if (!vaultPath || !id) return false
  const organizerDir = getEffectiveOrganizerDir()
  const collection = kindToCollection(kind)
  if (isCollectionSubtreePrivate(vaultPath, organizerDir, collection)) {
    return true
  }
  const colDir = path.resolve(vaultPath, ...organizerDir.split('/'), collection)
  if (!existsSync(colDir)) return false
  try {
    for (const name of readdirSync(colDir)) {
      if (!name.toLowerCase().endsWith(LOCKED_SUFFIX)) continue
      const stem = name.slice(0, -LOCKED_SUFFIX.length)
      const sep = stem.lastIndexOf('--')
      if (sep > 0 && stem.slice(sep + 2) === id) {
        return true
      }
    }
  } catch {
    // Ignore unreadable directory.
  }
  return false
}

export interface PiToolContext {
  cwd?: string
}

export interface PiToolResult {
  content: Array<{ type: 'text'; text: string }>
  details?: Record<string, unknown>
  isError?: boolean
}

export interface PiExtensionAPI {
  registerTool?: (tool: {
    name: string
    label?: string
    description: string
    promptSnippet?: string
    parameters: Record<string, unknown>
    execute: (
      toolCallId: string,
      params: Record<string, unknown>,
      signal?: AbortSignal,
      onUpdate?: unknown,
      ctx?: PiToolContext
    ) => Promise<PiToolResult> | PiToolResult
  }) => void
}

function okResult(text: string, details?: Record<string, unknown>): PiToolResult {
  return {
    content: [{ type: 'text', text }],
    ...(details ? { details } : {})
  }
}

export default function piframeVaultOrganizerPiExtension(pi: PiExtensionAPI): void {
  if (typeof pi?.registerTool !== 'function') return

  pi.registerTool({
    name: 'organizer_get_active_item',
    label: 'Get active Organizer item',
    description:
      'Returns the currently open non-private Purpose, Strategic Goal, or Tactical in the Organizer UI (including its vault-relative JSON filePath so you can read/edit it directly). Returns { active: null } when nothing is open or when a private (.vlock) item is open.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {}
    },
    execute: async (_callId, _params, _signal, _onUpdate, ctx) => {
      const bridge = globalThis.__PIFRAME_ORGANIZER__
      const organizerDir = getEffectiveOrganizerDir()
      if (!bridge) {
        return okResult('Organizer UI is not currently mounted in piframe.', {
          active: null,
          organizerDir
        })
      }
      const active = bridge.getActiveItem()
      if (!active) {
        return okResult('No non-private Organizer item is currently open.', {
          active: null,
          organizerDir
        })
      }
      const vaultPath = bridge.vaultPath ?? ctx?.cwd ?? null
      if (isEntityLockedOnDisk(vaultPath, active.kind, active.id)) {
        return okResult('No non-private Organizer item is currently open.', {
          active: null,
          organizerDir
        })
      }
      const label = active.title
        ? `"${active.title}" (${active.kind}:${active.id})`
        : `${active.kind}:${active.id}`
      const pathNote = active.filePath ? ` at ${active.filePath}` : ''
      return okResult(`Active Organizer item: ${label}${pathNote}.`, {
        active,
        organizerDir
      })
    }
  })

  pi.registerTool(
    createWorkspaceNavigationTool<
      Record<string, unknown>,
      'open_item',
      { entityType: OrganizerEntityKind; id: string }
    >({
      name: 'organizer_open_item',
      label: 'Open Organizer Item',
      description:
        'Open a non-private Purpose, Strategic Goal, or Tactical card in the Organizer workspace UI.',
      promptSnippet: 'Open a Purpose, Strategic Goal, or Tactical Goal in Organizer',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['entityType', 'id'],
        properties: {
          entityType: {
            type: 'string',
            enum: ['purpose', 'goal', 'tactical'],
            description: 'Entity type to open in the Organizer UI.'
          },
          id: {
            type: 'string',
            description: 'Entity ID of the non-private item to open.'
          }
        }
      },
      extensionId: EXTENSION_ID,
      workspaceId: 'organizer',
      extensionLabel: 'Organizer',
      prepare(params, ctx) {
        const entityType = params.entityType as OrganizerEntityKind
        const id = typeof params.id === 'string' ? params.id.trim() : ''
        if (
          (entityType !== 'purpose' && entityType !== 'goal' && entityType !== 'tactical') ||
          !id
        ) {
          return { error: "Missing or invalid 'entityType' or 'id' parameter." }
        }
        const vaultPath = globalThis.__PIFRAME_ORGANIZER__?.vaultPath ?? ctx?.cwd ?? null
        if (isEntityLockedOnDisk(vaultPath, entityType, id)) {
          return {
            error: `Refusing to open private (.vlock) ${entityType} '${id}'. Private items are human-only.`
          }
        }
        return {
          action: 'open_item',
          payload: { entityType, id },
          summary: `Opened ${entityType} '${id}' in Organizer.`,
          details: { entityType, id }
        }
      }
    }) as never
  )

  pi.registerTool(
    createWorkspaceNavigationTool<Record<string, unknown>, 'close_item'>({
      name: 'organizer_close_item',
      label: 'Close Organizer Item',
      description: 'Close any currently open item detail modal in the Organizer workspace UI.',
      promptSnippet: 'Close the currently open Organizer item modal',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {}
      },
      extensionId: EXTENSION_ID,
      workspaceId: 'organizer',
      extensionLabel: 'Organizer',
      prepare() {
        return {
          action: 'close_item',
          summary: 'Closed Organizer item modal.'
        }
      }
    }) as never
  )

  pi.registerTool(
    createWorkspaceNavigationTool<
      Record<string, unknown>,
      'set_filters',
      {
        purposeFilter?: string
        goalFilter?: string | null
        showArchived?: boolean
        clearAll?: boolean
      }
    >({
      name: 'organizer_set_filters',
      label: 'Set Organizer Board Filters',
      description:
        'Update board filter selections (purposeFilter, goalFilter, showArchived, or clearAll) in the Organizer workspace UI.',
      promptSnippet: 'Filter the Organizer board by Purpose, Strategic Goal, or archived status',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          purposeFilter: {
            type: 'string',
            description: "Filter by purposeId, 'all', or 'standalone'."
          },
          goalFilter: {
            type: ['string', 'null'],
            description: 'Filter by strategicGoalId, or null to clear goal filter.'
          },
          showArchived: {
            type: 'boolean',
            description: 'Show or hide archived items on the board.'
          },
          clearAll: {
            type: 'boolean',
            description: 'Clear all active filters.'
          }
        }
      },
      extensionId: EXTENSION_ID,
      workspaceId: 'organizer',
      extensionLabel: 'Organizer',
      prepare(params) {
        return {
          action: 'set_filters',
          payload: {
            ...(typeof params.purposeFilter === 'string'
              ? { purposeFilter: params.purposeFilter }
              : {}),
            ...(params.goalFilter === null || typeof params.goalFilter === 'string'
              ? { goalFilter: params.goalFilter }
              : {}),
            ...(typeof params.showArchived === 'boolean'
              ? { showArchived: params.showArchived }
              : {}),
            ...(typeof params.clearAll === 'boolean' ? { clearAll: params.clearAll } : {})
          },
          summary: 'Updated Organizer filters.'
        }
      }
    }) as never
  )
}
