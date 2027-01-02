/**
 * `piframe.main` backend entry for `piframe-organizer`.
 *
 * Registers all `organizer.*` RPC handlers, the `'organizer.associations'` cross-extension
 * service, the cascading `'Associate to tactical goal'` file-tree context action provider, and
 * `globalThis.__PIFRAME_ORGANIZER__` (strictly hiding private items from Pi sessions).
 *
 * Privacy is completely optional and delegated to the cross-extension `'vault.privacy'`
 * service (provided by `piframe-vault-lock`) when installed and enabled.
 */

import { existsSync, statSync } from 'node:fs'
import path from 'node:path'
import {
  EVENT_ORGANIZER_CHANGED,
  SERVICE_ASSOCIATIONS,
  SERVICE_OPENER_PREFIX,
  SERVICE_PRIVACY,
  SERVICE_PROVIDER_PREFIX,
  SETTING_PURPOSES_ENABLED,
  SETTING_STRATEGIC_GOALS_ENABLED,
  type AssociationRepertoireItem,
  type AssociationSourceDescriptor,
  type ExtensionBackendServicesApi,
  type FileLayerActionResult,
  type FileTreeContextAction,
  type OrganizerActiveItem,
  type OrganizerEntityKind,
  type OrganizerEntityStatus,
  type OrganizerPrivacyClient,
  type OrganizerPrivacyStatus,
  type OrganizerSnapshot,
  type PiframeMainContext,
  type TacticalActionStatus,
  type TacticalRoutineStatus,
  type TacticalState,
  type ProjectTreeNode
} from '../shared/types'
import { OrganizerStore } from './store'

const FILE_ACTION_PARENT_ID = 'associate-to-tactical'
const FILE_ACTION_EMPTY_ID = 'no-tacticals'
const FILE_ACTION_TOGGLE_PREFIX = 'toggle-tactical:'

const VALID_ENTITY_KINDS = new Set<OrganizerEntityKind>(['purpose', 'goal', 'tactical'])
const VALID_ENTITY_STATUSES = new Set<OrganizerEntityStatus>(['active', 'archived'])
const VALID_TACTICAL_STATES = new Set<TacticalState>([
  'requires_action',
  'action_planned',
  'requires_routine',
  'waiting',
  'benched',
  'done'
])
const VALID_ACTION_STATUSES = new Set<TacticalActionStatus>(['planned', 'done', 'cancelled'])
const VALID_ROUTINE_STATUSES = new Set<TacticalRoutineStatus>(['ongoing', 'stopped'])

export interface OrganizerGlobalBridge {
  vaultPath: string | null
  getActiveItem: () => OrganizerActiveItem | null
  getHierarchySettings: () => { strategicGoalsEnabled: boolean; purposesEnabled: boolean }
  notifyChanged: () => void
}

export interface OpenAssociationResult {
  handled: boolean
  workspace?: { extensionId: string; workspaceId: string }
  reason?: string
}

declare global {
  // eslint-disable-next-line no-var
  var __PIFRAME_ORGANIZER__: OrganizerGlobalBridge | undefined
}

function emptySnapshot(): OrganizerSnapshot {
  return {
    purposes: [],
    goals: [],
    tacticals: [],
    lockedPrivateCount: 0,
    lockedNameById: {
      purposes: {},
      goals: {}
    }
  }
}

function asRecord(params: unknown): Record<string, unknown> {
  if (typeof params === 'object' && params !== null && !Array.isArray(params)) {
    return params as Record<string, unknown>
  }
  return {}
}

function requireString(obj: Record<string, unknown>, field: string): string {
  const value = obj[field]
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`Missing or invalid '${field}' parameter.`)
  }
  return value
}

function optionalString(obj: Record<string, unknown>, field: string): string | undefined {
  const value = obj[field]
  if (value === undefined) return undefined
  if (typeof value !== 'string') {
    throw new Error(`Invalid '${field}' parameter: expected string.`)
  }
  return value
}

function optionalNullableString(
  obj: Record<string, unknown>,
  field: string
): string | null | undefined {
  const value = obj[field]
  if (value === undefined) return undefined
  if (value === null) return null
  if (typeof value !== 'string') {
    throw new Error(`Invalid '${field}' parameter: expected string or null.`)
  }
  return value
}

function requireBoolean(obj: Record<string, unknown>, field: string): boolean {
  const value = obj[field]
  if (typeof value !== 'boolean') {
    throw new Error(`Missing or invalid '${field}' parameter: expected boolean.`)
  }
  return value
}

function optionalBoolean(obj: Record<string, unknown>, field: string): boolean | undefined {
  const value = obj[field]
  if (value === undefined) return undefined
  if (typeof value !== 'boolean') {
    throw new Error(`Invalid '${field}' parameter: expected boolean.`)
  }
  return value
}

function requireEntityKind(obj: Record<string, unknown>, field: string): OrganizerEntityKind {
  const value = requireString(obj, field)
  if (!VALID_ENTITY_KINDS.has(value as OrganizerEntityKind)) {
    throw new Error(`Invalid '${field}' parameter: expected 'purpose', 'goal', or 'tactical'.`)
  }
  return value as OrganizerEntityKind
}

function optionalEntityStatus(
  obj: Record<string, unknown>,
  field: string
): OrganizerEntityStatus | undefined {
  const value = obj[field]
  if (value === undefined) return undefined
  if (typeof value !== 'string' || !VALID_ENTITY_STATUSES.has(value as OrganizerEntityStatus)) {
    throw new Error(`Invalid '${field}' parameter: expected 'active' or 'archived'.`)
  }
  return value as OrganizerEntityStatus
}

function optionalTacticalState(
  obj: Record<string, unknown>,
  field: string
): TacticalState | undefined {
  const value = obj[field]
  if (value === undefined) return undefined
  if (typeof value !== 'string' || !VALID_TACTICAL_STATES.has(value as TacticalState)) {
    throw new Error(`Invalid '${field}' parameter.`)
  }
  return value as TacticalState
}

function optionalActionStatus(
  obj: Record<string, unknown>,
  field: string
): TacticalActionStatus | undefined {
  const value = obj[field]
  if (value === undefined) return undefined
  if (typeof value !== 'string' || !VALID_ACTION_STATUSES.has(value as TacticalActionStatus)) {
    throw new Error(`Invalid '${field}' parameter: expected 'planned', 'done', or 'cancelled'.`)
  }
  return value as TacticalActionStatus
}

function optionalRoutineStatus(
  obj: Record<string, unknown>,
  field: string
): TacticalRoutineStatus | undefined {
  const value = obj[field]
  if (value === undefined) return undefined
  if (typeof value !== 'string' || !VALID_ROUTINE_STATUSES.has(value as TacticalRoutineStatus)) {
    throw new Error(`Invalid '${field}' parameter: expected 'ongoing' or 'stopped'.`)
  }
  return value as TacticalRoutineStatus
}

function normalizeRelPath(relPath: string): string {
  return relPath.replace(/\\/g, '/').replace(/^\/+/, '')
}

function isInternalConfigPath(relPath: string): boolean {
  const normalized = normalizeRelPath(relPath)
  return (
    normalized === '.pi' ||
    normalized.startsWith('.pi/') ||
    normalized === '.piframe' ||
    normalized.startsWith('.piframe/')
  )
}

function isEscapingRelPath(relPath: string): boolean {
  const normalized = normalizeRelPath(relPath)
  if (!normalized || normalized.includes('\0')) return true
  const segments = normalized.split('/')
  return segments.some((seg) => seg === '..')
}

function buildGoalTitleMap(snapshot: OrganizerSnapshot): Map<string, string> {
  const titles = new Map<string, string>()
  for (const [id, title] of Object.entries(snapshot.lockedNameById.goals)) {
    titles.set(id, title)
  }
  for (const goal of snapshot.goals) {
    titles.set(goal.id, goal.title)
  }
  return titles
}

function isPublicInSnapshot(snapshot: OrganizerSnapshot, item: OrganizerActiveItem): boolean {
  if (item.kind === 'purpose') {
    const found = snapshot.purposes.find((p) => p.id === item.id)
    return Boolean(found && !found.private)
  }
  if (item.kind === 'goal') {
    const found = snapshot.goals.find((g) => g.id === item.id)
    return Boolean(found && !found.private)
  }
  const found = snapshot.tacticals.find((t) => t.id === item.id)
  return Boolean(found && !found.private)
}

function extractWorkspaceTarget(
  raw: unknown
): { extensionId: string; workspaceId: string } | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined
  const workspace = (raw as Record<string, unknown>).workspace
  if (typeof workspace !== 'object' || workspace === null || Array.isArray(workspace)) {
    return undefined
  }
  const rec = workspace as Record<string, unknown>
  if (
    typeof rec.extensionId === 'string' &&
    rec.extensionId.trim() &&
    typeof rec.workspaceId === 'string' &&
    rec.workspaceId.trim()
  ) {
    return { extensionId: rec.extensionId, workspaceId: rec.workspaceId }
  }
  return undefined
}

function createPrivacyClient(services: ExtensionBackendServicesApi): OrganizerPrivacyClient {
  const unavailableStatus = (): OrganizerPrivacyStatus => ({
    available: false,
    initialized: false,
    locked: true
  })

  const requireService = (): void => {
    if (!services.has(SERVICE_PRIVACY)) {
      throw new Error('Install and enable Vault Lock extension to use private items.')
    }
  }

  return {
    getStatus: async (): Promise<OrganizerPrivacyStatus> => {
      if (!services.has(SERVICE_PRIVACY)) {
        return unavailableStatus()
      }
      try {
        const raw = await services.call(SERVICE_PRIVACY, 'getStatus')
        const rec = asRecord(raw)
        return {
          available: true,
          initialized: Boolean(rec.initialized),
          locked: Boolean(rec.locked)
        }
      } catch {
        return unavailableStatus()
      }
    },
    lock: async (): Promise<OrganizerPrivacyStatus> => {
      if (!services.has(SERVICE_PRIVACY)) {
        return unavailableStatus()
      }
      const raw = await services.call(SERVICE_PRIVACY, 'lock')
      const rec = asRecord(raw)
      return {
        available: true,
        initialized: Boolean(rec.initialized),
        locked: Boolean(rec.locked)
      }
    },
    makeFilePrivate: async (logicalRelPath: string) => {
      requireService()
      return services.call<{ encryptedRelPath: string }>(SERVICE_PRIVACY, 'makeFilePrivate', {
        path: logicalRelPath
      })
    },
    makeFilePublic: async (logicalRelPath: string) => {
      requireService()
      return services.call<{ relPath: string }>(SERVICE_PRIVACY, 'makeFilePublic', {
        path: logicalRelPath
      })
    },
    readPrivateText: async (logicalRelPath: string) => {
      requireService()
      return services.call<string>(SERVICE_PRIVACY, 'readPrivateText', {
        path: logicalRelPath
      })
    },
    writePrivateText: async (logicalRelPath: string, content: string) => {
      requireService()
      return services.call<{ encryptedRelPath: string }>(SERVICE_PRIVACY, 'writePrivateText', {
        path: logicalRelPath,
        content
      })
    },
    renamePrivateFile: async (oldLogicalRelPath: string, newLogicalRelPath: string) => {
      requireService()
      return services.call<{ encryptedRelPath: string }>(SERVICE_PRIVACY, 'renamePrivateFile', {
        oldPath: oldLogicalRelPath,
        newPath: newLogicalRelPath
      })
    },
    deletePrivateFile: async (logicalRelPath: string) => {
      requireService()
      return services.call<{ deleted: boolean }>(SERVICE_PRIVACY, 'deletePrivateFile', {
        path: logicalRelPath
      })
    }
  }
}

export function activate(ctx: PiframeMainContext): () => void {
  const privacy = createPrivacyClient(ctx.services)

  const store = ctx.projectPath ? new OrganizerStore({ vaultPath: ctx.projectPath, privacy }) : null
  const getStore = (): OrganizerStore | null => store

  let disposed = false
  let activeItem: OrganizerActiveItem | null = null
  const lastKnownNodeInfo = new Map<string, { kind: 'file' | 'folder'; name: string }>()

  const emitChanged = (): void => {
    if (!disposed) {
      ctx.emit(EVENT_ORGANIZER_CHANGED)
    }
  }

  const requireStore = (): OrganizerStore => {
    const s = getStore()
    if (!s) {
      throw new Error('No vault is currently open.')
    }
    return s
  }

  const reconcileActiveItem = async (): Promise<void> => {
    if (!activeItem) return
    const s = getStore()
    if (!s) {
      activeItem = null
      return
    }
    const snapshot = await s.getSnapshot()
    if (activeItem && !isPublicInSnapshot(snapshot, activeItem)) {
      activeItem = null
    }
  }

  const bridge: OrganizerGlobalBridge = {
    vaultPath: ctx.projectPath,
    getActiveItem: () => {
      if (!activeItem) return null
      const s = getStore()
      if (!s) return null
      const loc = s.resolvePublicEntityLocation(activeItem.kind, activeItem.id)
      if (!loc) return null
      return {
        kind: activeItem.kind,
        id: activeItem.id,
        title: loc.title,
        filePath: loc.filePath
      }
    },
    getHierarchySettings: () => {
      const strategicGoalsEnabled =
        ctx.settings.get(SETTING_STRATEGIC_GOALS_ENABLED, 'effective') === true
      const purposesEnabled =
        strategicGoalsEnabled && ctx.settings.get(SETTING_PURPOSES_ENABLED, 'effective') === true
      return { strategicGoalsEnabled, purposesEnabled }
    },
    notifyChanged: emitChanged
  }
  globalThis.__PIFRAME_ORGANIZER__ = bridge

  let lastHasPrivacyService = ctx.services.has(SERVICE_PRIVACY)

  const unsubFileLayer = ctx.fileLayer.onStatusChanged((status) => {
    if (disposed) return
    if (status.locked || !status.initialized || !status.registered) {
      activeItem = null
      emitChanged()
      return
    }
    emitChanged()
    void reconcileActiveItem().catch(() => {})
  })

  const unsubServices = ctx.services.onChanged((serviceNames) => {
    if (disposed) return
    const hasPrivacy = serviceNames.includes(SERVICE_PRIVACY)
    if (hasPrivacy === lastHasPrivacyService) return
    lastHasPrivacyService = hasPrivacy
    if (!hasPrivacy) {
      activeItem = null
      emitChanged()
      return
    }
    emitChanged()
    void reconcileActiveItem().catch(() => {})
  })

  // ---------------------------------------------------------------------------
  // RPC Handlers
  // ---------------------------------------------------------------------------

  ctx.registerRpc('organizer.notifyChanged', (): void => {
    emitChanged()
  })

  ctx.registerRpc('organizer.getPrivacyStatus', async (): Promise<OrganizerPrivacyStatus> => {
    return privacy.getStatus()
  })

  ctx.registerRpc('organizer.lockPrivacy', async (): Promise<OrganizerPrivacyStatus> => {
    const status = await privacy.lock()
    activeItem = null
    emitChanged()
    return status
  })

  ctx.registerRpc('organizer.getSnapshot', async (): Promise<OrganizerSnapshot> => {
    const s = getStore()
    if (!s) return emptySnapshot()
    return s.getSnapshot()
  })

  ctx.registerRpc('organizer.createPurpose', async (params) => {
    const rec = asRecord(params)
    const created = await requireStore().createPurpose({
      title: requireString(rec, 'title'),
      definition: optionalString(rec, 'definition'),
      status: optionalEntityStatus(rec, 'status'),
      private: optionalBoolean(rec, 'private')
    })
    emitChanged()
    return created
  })

  ctx.registerRpc('organizer.updatePurpose', async (params) => {
    const rec = asRecord(params)
    const updated = await requireStore().updatePurpose(requireString(rec, 'id'), {
      title: optionalString(rec, 'title'),
      definition: optionalString(rec, 'definition'),
      status: optionalEntityStatus(rec, 'status'),
      expectedUpdatedAt: optionalString(rec, 'expectedUpdatedAt')
    })
    emitChanged()
    return updated
  })

  ctx.registerRpc('organizer.deletePurpose', async (params) => {
    const rec = asRecord(params)
    await requireStore().deletePurpose(requireString(rec, 'id'))
    await reconcileActiveItem()
    emitChanged()
    return { ok: true }
  })

  ctx.registerRpc('organizer.setPurposePrivate', async (params) => {
    const rec = asRecord(params)
    const isPrivate = requireBoolean(rec, 'private')
    const updated = await requireStore().setPurposePrivate(
      requireString(rec, 'id'),
      isPrivate,
      optionalString(rec, 'expectedUpdatedAt')
    )
    if (isPrivate) await reconcileActiveItem()
    emitChanged()
    return updated
  })

  ctx.registerRpc('organizer.createGoal', async (params) => {
    const rec = asRecord(params)
    const created = await requireStore().createGoal({
      purposeId: optionalNullableString(rec, 'purposeId'),
      title: requireString(rec, 'title'),
      definition: optionalString(rec, 'definition'),
      result: optionalString(rec, 'result'),
      targetDate: optionalNullableString(rec, 'targetDate'),
      status: optionalEntityStatus(rec, 'status'),
      private: optionalBoolean(rec, 'private')
    })
    emitChanged()
    return created
  })

  ctx.registerRpc('organizer.updateGoal', async (params) => {
    const rec = asRecord(params)
    const updated = await requireStore().updateGoal(requireString(rec, 'id'), {
      purposeId: optionalNullableString(rec, 'purposeId'),
      title: optionalString(rec, 'title'),
      definition: optionalString(rec, 'definition'),
      result: optionalString(rec, 'result'),
      targetDate: optionalNullableString(rec, 'targetDate'),
      status: optionalEntityStatus(rec, 'status'),
      expectedUpdatedAt: optionalString(rec, 'expectedUpdatedAt')
    })
    emitChanged()
    return updated
  })

  ctx.registerRpc('organizer.deleteGoal', async (params) => {
    const rec = asRecord(params)
    await requireStore().deleteGoal(requireString(rec, 'id'))
    await reconcileActiveItem()
    emitChanged()
    return { ok: true }
  })

  ctx.registerRpc('organizer.setGoalPrivate', async (params) => {
    const rec = asRecord(params)
    const isPrivate = requireBoolean(rec, 'private')
    const updated = await requireStore().setGoalPrivate(
      requireString(rec, 'id'),
      isPrivate,
      optionalString(rec, 'expectedUpdatedAt')
    )
    if (isPrivate) await reconcileActiveItem()
    emitChanged()
    return updated
  })

  ctx.registerRpc('organizer.createTactical', async (params) => {
    const rec = asRecord(params)
    const created = await requireStore().createTactical({
      strategicGoalId: optionalNullableString(rec, 'strategicGoalId'),
      title: requireString(rec, 'title'),
      objective: optionalString(rec, 'objective'),
      result: optionalString(rec, 'result'),
      targetDate: optionalNullableString(rec, 'targetDate'),
      state: optionalTacticalState(rec, 'state'),
      status: optionalEntityStatus(rec, 'status'),
      private: optionalBoolean(rec, 'private')
    })
    emitChanged()
    return created
  })

  ctx.registerRpc('organizer.updateTactical', async (params) => {
    const rec = asRecord(params)
    const updated = await requireStore().updateTactical(requireString(rec, 'id'), {
      strategicGoalId: optionalNullableString(rec, 'strategicGoalId'),
      title: optionalString(rec, 'title'),
      objective: optionalString(rec, 'objective'),
      result: optionalString(rec, 'result'),
      targetDate: optionalNullableString(rec, 'targetDate'),
      state: optionalTacticalState(rec, 'state'),
      status: optionalEntityStatus(rec, 'status'),
      expectedUpdatedAt: optionalString(rec, 'expectedUpdatedAt')
    })
    emitChanged()
    return updated
  })

  ctx.registerRpc('organizer.deleteTactical', async (params) => {
    const rec = asRecord(params)
    await requireStore().deleteTactical(requireString(rec, 'id'))
    await reconcileActiveItem()
    emitChanged()
    return { ok: true }
  })

  ctx.registerRpc('organizer.setTacticalPrivate', async (params) => {
    const rec = asRecord(params)
    const isPrivate = requireBoolean(rec, 'private')
    const updated = await requireStore().setTacticalPrivate(
      requireString(rec, 'id'),
      isPrivate,
      optionalString(rec, 'expectedUpdatedAt')
    )
    if (isPrivate) await reconcileActiveItem()
    emitChanged()
    return updated
  })

  ctx.registerRpc('organizer.addJournalEntry', async (params) => {
    const rec = asRecord(params)
    const created = await requireStore().addJournalEntry(
      requireEntityKind(rec, 'entityType'),
      requireString(rec, 'entityId'),
      requireString(rec, 'text')
    )
    emitChanged()
    return created
  })

  ctx.registerRpc('organizer.updateJournalEntry', async (params) => {
    const rec = asRecord(params)
    const updated = await requireStore().updateJournalEntry(
      requireEntityKind(rec, 'entityType'),
      requireString(rec, 'entityId'),
      requireString(rec, 'entryId'),
      requireString(rec, 'text')
    )
    emitChanged()
    return updated
  })

  ctx.registerRpc('organizer.deleteJournalEntry', async (params) => {
    const rec = asRecord(params)
    await requireStore().deleteJournalEntry(
      requireEntityKind(rec, 'entityType'),
      requireString(rec, 'entityId'),
      requireString(rec, 'entryId')
    )
    emitChanged()
    return { ok: true }
  })

  ctx.registerRpc('organizer.addAssociation', async (params) => {
    const rec = asRecord(params)
    const created = await requireStore().addAssociation(requireString(rec, 'tacticalId'), {
      source: requireString(rec, 'source'),
      kind: requireString(rec, 'kind'),
      name: requireString(rec, 'name'),
      reference: requireString(rec, 'reference')
    })
    emitChanged()
    return created
  })

  ctx.registerRpc('organizer.removeAssociation', async (params) => {
    const rec = asRecord(params)
    const removed = await requireStore().removeAssociation(requireString(rec, 'tacticalId'), {
      associationId: optionalString(rec, 'associationId'),
      source: optionalString(rec, 'source'),
      kind: optionalString(rec, 'kind'),
      reference: optionalString(rec, 'reference')
    })
    if (removed) emitChanged()
    return { removed }
  })

  ctx.registerRpc('organizer.addAction', async (params) => {
    const rec = asRecord(params)
    const created = await requireStore().addAction(requireString(rec, 'tacticalId'), {
      label: requireString(rec, 'label'),
      dueAt: optionalNullableString(rec, 'dueAt'),
      status: optionalActionStatus(rec, 'status')
    })
    emitChanged()
    return created
  })

  ctx.registerRpc('organizer.updateAction', async (params) => {
    const rec = asRecord(params)
    const updated = await requireStore().updateAction(
      requireString(rec, 'tacticalId'),
      requireString(rec, 'actionId'),
      {
        label: optionalString(rec, 'label'),
        dueAt: optionalNullableString(rec, 'dueAt'),
        status: optionalActionStatus(rec, 'status')
      }
    )
    emitChanged()
    return updated
  })

  ctx.registerRpc('organizer.deleteAction', async (params) => {
    const rec = asRecord(params)
    const deleted = await requireStore().deleteAction(
      requireString(rec, 'tacticalId'),
      requireString(rec, 'actionId')
    )
    if (deleted) emitChanged()
    return { deleted }
  })

  ctx.registerRpc('organizer.addRoutine', async (params) => {
    const rec = asRecord(params)
    const created = await requireStore().addRoutine(requireString(rec, 'tacticalId'), {
      label: requireString(rec, 'label'),
      endDate: optionalNullableString(rec, 'endDate'),
      status: optionalRoutineStatus(rec, 'status')
    })
    emitChanged()
    return created
  })

  ctx.registerRpc('organizer.updateRoutine', async (params) => {
    const rec = asRecord(params)
    const updated = await requireStore().updateRoutine(
      requireString(rec, 'tacticalId'),
      requireString(rec, 'routineId'),
      {
        label: optionalString(rec, 'label'),
        endDate: optionalNullableString(rec, 'endDate'),
        status: optionalRoutineStatus(rec, 'status')
      }
    )
    emitChanged()
    return updated
  })

  ctx.registerRpc('organizer.deleteRoutine', async (params) => {
    const rec = asRecord(params)
    const deleted = await requireStore().deleteRoutine(
      requireString(rec, 'tacticalId'),
      requireString(rec, 'routineId')
    )
    if (deleted) emitChanged()
    return { deleted }
  })

  ctx.registerRpc('organizer.setActiveItem', async (params): Promise<OrganizerActiveItem | null> => {
    const s = getStore()
    if (params === null || params === undefined || !s) {
      activeItem = null
      return null
    }
    const rec = asRecord(params)
    const kind = requireEntityKind(rec, 'kind')
    const id = requireString(rec, 'id')
    const candidate: OrganizerActiveItem = { kind, id }
    const snapshot = await s.getSnapshot()
    if (!isPublicInSnapshot(snapshot, candidate)) {
      activeItem = null
      return null
    }
    activeItem = candidate
    return { kind, id }
  })

  ctx.registerRpc(
    'organizer.listAssociationSources',
    async (): Promise<AssociationSourceDescriptor[]> => {
      const providers: AssociationSourceDescriptor[] = []
      const seen = new Set<string>(['filesystem'])
      for (const serviceName of ctx.services.list()) {
        if (!serviceName.startsWith(SERVICE_PROVIDER_PREFIX)) continue
        const source = serviceName.slice(SERVICE_PROVIDER_PREFIX.length).trim()
        if (!source || seen.has(source)) continue
        seen.add(source)
        let label = source
        try {
          const info = await ctx.services.call(serviceName, 'describe')
          const rec = asRecord(info)
          if (typeof rec.label === 'string' && rec.label.trim().length > 0) {
            label = rec.label.trim()
          }
        } catch {
          // Optional describe() — fall back to extension ID.
        }
        providers.push({ source, label })
      }
      providers.sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: 'base' }))
      return [{ source: 'filesystem', label: 'Filesystem' }, ...providers]
    }
  )

  ctx.registerRpc(
    'organizer.listAssociationRepertoire',
    async (params): Promise<AssociationRepertoireItem[]> => {
      const rec = asRecord(params)
      const source = requireString(rec, 'source')
      if (source === 'filesystem') {
        return []
      }
      const serviceName = `${SERVICE_PROVIDER_PREFIX}${source}`
      if (!ctx.services.has(serviceName)) {
        return []
      }
      const raw = await ctx.services.call(serviceName, 'listAssociations')
      const list = Array.isArray(raw)
        ? raw
        : Array.isArray(asRecord(raw).items)
          ? (asRecord(raw).items as unknown[])
          : []
      const items: AssociationRepertoireItem[] = []
      for (const entry of list) {
        const item = asRecord(entry)
        const kind = typeof item.kind === 'string' ? item.kind.trim() : ''
        const name = typeof item.name === 'string' ? item.name.trim() : ''
        const reference = typeof item.reference === 'string' ? item.reference.trim() : ''
        if (!kind || !name || !reference) continue
        // `source` is strictly controlled by Organizer from the registered provider name.
        items.push({ source, kind, name, reference })
      }
      return items
    }
  )

  ctx.registerRpc('organizer.openAssociation', async (params): Promise<OpenAssociationResult> => {
    if (!getStore()) {
      return { handled: false, reason: 'No vault is currently open.' }
    }
    const rec = asRecord(params)
    const source = requireString(rec, 'source')
    const kind = requireString(rec, 'kind')
    const reference = requireString(rec, 'reference')
    const name = optionalString(rec, 'name') ?? reference

    if (source === 'filesystem') {
      return {
        handled: false,
        reason: 'Filesystem associations open directly in the Files workspace.'
      }
    }

    const providerService = `${SERVICE_PROVIDER_PREFIX}${source}`
    const openerService = `${SERVICE_OPENER_PREFIX}${source}`
    const candidates = [providerService, openerService].filter((svc) => ctx.services.has(svc))
    if (candidates.length === 0) {
      return {
        handled: false,
        reason: `No opener registered for source '${source}'.`
      }
    }

    let lastError: string | null = null
    for (const serviceName of candidates) {
      try {
        const result = await ctx.services.call(serviceName, 'open', { kind, name, reference })
        const resultRec = asRecord(result)
        if (resultRec.handled === false) {
          return {
            handled: false,
            ...(typeof resultRec.reason === 'string' && resultRec.reason
              ? { reason: resultRec.reason }
              : {})
          }
        }
        const workspace = extractWorkspaceTarget(result)
        return workspace ? { handled: true, workspace } : { handled: true }
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err)
      }
    }

    return {
      handled: false,
      reason: lastError ?? `No opener registered for source '${source}'.`
    }
  })

  // ---------------------------------------------------------------------------
  // Cross-Extension Service: 'organizer.associations'
  // ---------------------------------------------------------------------------

  const unregisterService = ctx.services.register(SERVICE_ASSOCIATIONS, {
    listTargets: async () => {
      const s = getStore()
      if (!s) return { tacticals: [] }
      const snapshot = await s.getSnapshot()
      const goalTitles = buildGoalTitleMap(snapshot)
      return {
        tacticals: snapshot.tacticals.map((tactical) => ({
          id: tactical.id,
          title: tactical.title,
          state: tactical.state,
          strategicGoalId: tactical.strategicGoalId,
          strategicGoalTitle:
            tactical.strategicGoalId !== null
              ? (goalTitles.get(tactical.strategicGoalId) ?? null)
              : null,
          private: tactical.private,
          associations: tactical.associations.map((assoc) => ({ ...assoc }))
        }))
      }
    },
    addAssociation: async (params) => {
      const rec = asRecord(params)
      const created = await requireStore().addAssociation(requireString(rec, 'tacticalId'), {
        source: requireString(rec, 'source'),
        kind: requireString(rec, 'kind'),
        name: requireString(rec, 'name'),
        reference: requireString(rec, 'reference')
      })
      emitChanged()
      return created
    },
    removeAssociation: async (params) => {
      const rec = asRecord(params)
      const removed = await requireStore().removeAssociation(requireString(rec, 'tacticalId'), {
        associationId: optionalString(rec, 'associationId'),
        source: optionalString(rec, 'source'),
        kind: optionalString(rec, 'kind'),
        reference: optionalString(rec, 'reference')
      })
      if (removed) emitChanged()
      return { removed }
    },
    listForSource: async (params) => {
      const s = getStore()
      if (!s) return []
      const rec = asRecord(params)
      return s.listAssociationsForSource({
        source: requireString(rec, 'source'),
        kind: optionalString(rec, 'kind'),
        reference: optionalString(rec, 'reference')
      })
    }
  })

  // ---------------------------------------------------------------------------
  // File-Tree Context Action Provider
  // ---------------------------------------------------------------------------

  const unregisterContextActions = ctx.registerFileTreeContextActions({
    getContextActions: async (
      _projectPath: string,
      node: ProjectTreeNode
    ): Promise<FileTreeContextAction[]> => {
      const s = getStore()
      if (!s || isEscapingRelPath(node.path) || isInternalConfigPath(node.path)) {
        return []
      }
      const normalizedPath = normalizeRelPath(node.path)
      lastKnownNodeInfo.set(normalizedPath, { kind: node.kind, name: node.name })

      const snapshot = await s.getSnapshot()
      if (snapshot.tacticals.length === 0) {
        return [
          {
            id: FILE_ACTION_PARENT_ID,
            label: 'Associate to tactical goal',
            icon: 'paperclip',
            separatorBefore: true,
            children: [
              {
                id: FILE_ACTION_EMPTY_ID,
                label: 'No tactical goals yet',
                disabled: true
              }
            ]
          }
        ]
      }

      const goalTitles = buildGoalTitleMap(snapshot)
      const activeTacticals = snapshot.tacticals.filter((t) => t.state !== 'done')
      const doneTacticals = snapshot.tacticals.filter((t) => t.state === 'done')

      const toChildAction = (
        tactical: (typeof snapshot.tacticals)[number],
        separatorBefore: boolean
      ): FileTreeContextAction => {
        const goalTitle =
          tactical.strategicGoalId !== null ? goalTitles.get(tactical.strategicGoalId) : undefined
        const label = goalTitle ? `${tactical.title} (${goalTitle})` : tactical.title
        const checked = tactical.associations.some(
          (assoc) =>
            assoc.source === 'filesystem' &&
            assoc.kind === node.kind &&
            assoc.reference === normalizedPath
        )
        return {
          id: `${FILE_ACTION_TOGGLE_PREFIX}${tactical.id}`,
          label,
          checked,
          ...(separatorBefore ? { separatorBefore: true } : {})
        }
      }

      const children: FileTreeContextAction[] = [
        ...activeTacticals.map((tactical) => toChildAction(tactical, false)),
        ...doneTacticals.map((tactical, idx) =>
          toChildAction(tactical, idx === 0 && activeTacticals.length > 0)
        )
      ]

      return [
        {
          id: FILE_ACTION_PARENT_ID,
          label: 'Associate to tactical goal',
          icon: 'paperclip',
          separatorBefore: true,
          children
        }
      ]
    },

    runContextAction: async (
      vaultPath: string,
      actionId: string,
      logicalRelPath: string
    ): Promise<FileLayerActionResult> => {
      const s = getStore()
      if (!s) {
        return { status: 'error', message: 'No vault is currently open.' }
      }
      if (actionId === FILE_ACTION_PARENT_ID || actionId === FILE_ACTION_EMPTY_ID) {
        return { status: 'ok' }
      }
      if (!actionId.startsWith(FILE_ACTION_TOGGLE_PREFIX)) {
        return { status: 'error', message: `Unknown Organizer context action '${actionId}'.` }
      }

      const normalizedPath = normalizeRelPath(logicalRelPath)
      if (isEscapingRelPath(normalizedPath) || isInternalConfigPath(normalizedPath)) {
        return { status: 'error', message: 'Cannot associate internal or invalid vault path.' }
      }

      const tacticalId = actionId.slice(FILE_ACTION_TOGGLE_PREFIX.length)
      if (!tacticalId) {
        return { status: 'error', message: 'Missing tactical ID for association toggle.' }
      }

      try {
        const snapshot = await s.getSnapshot()
        const tactical = snapshot.tacticals.find((t) => t.id === tacticalId)
        if (!tactical) {
          return { status: 'error', message: `Tactical goal not found or locked: ${tacticalId}` }
        }

        const absPath = path.join(vaultPath, normalizedPath)
        const cached = lastKnownNodeInfo.get(normalizedPath)
        let kind: 'file' | 'folder' = cached?.kind ?? 'file'
        if (existsSync(absPath)) {
          try {
            kind = statSync(absPath).isDirectory() ? 'folder' : 'file'
          } catch {
            // Fall back to cached kind when stat fails.
          }
        }
        const name = path.posix.basename(normalizedPath) || cached?.name || normalizedPath

        const existing = tactical.associations.find(
          (assoc) =>
            assoc.source === 'filesystem' &&
            assoc.kind === kind &&
            assoc.reference === normalizedPath
        )

        if (existing) {
          await s.removeAssociation(tactical.id, { associationId: existing.id })
        } else {
          await s.addAssociation(tactical.id, {
            source: 'filesystem',
            kind,
            name,
            reference: normalizedPath
          })
        }

        emitChanged()
        return { status: 'ok' }
      } catch (err) {
        return {
          status: 'error',
          message: err instanceof Error ? err.message : String(err)
        }
      }
    }
  })

  return () => {
    disposed = true
    activeItem = null
    lastKnownNodeInfo.clear()
    try {
      unsubFileLayer()
    } catch {
      // Best-effort cleanup.
    }
    try {
      unsubServices()
    } catch {
      // Best-effort cleanup.
    }
    try {
      unregisterService()
    } catch {
      // Best-effort cleanup.
    }
    try {
      unregisterContextActions()
    } catch {
      // Best-effort cleanup.
    }
    if (globalThis.__PIFRAME_ORGANIZER__ === bridge) {
      delete globalThis.__PIFRAME_ORGANIZER__
    }
  }
}

export default activate
