import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { VaultLockLayer } from '../../piframe-vault-lock/src/main/vault-lock-layer'
import { OrganizerStore } from '../src/main/store'
import { ORGANIZER_DIR, type OrganizerPrivacyClient } from '../src/shared/types'

const FAST_SCRYPT = { N: 1024, r: 8, p: 1, dkLen: 32 }

function createPrivacyClient(vaultDir: string, layer: VaultLockLayer): OrganizerPrivacyClient {
  return {
    getStatus: async () => {
      const s = layer.getStatus(vaultDir)
      return { available: true, initialized: s.initialized, locked: s.locked }
    },
    lock: async () => {
      layer.lock()
      const s = layer.getStatus(vaultDir)
      return { available: true, initialized: s.initialized, locked: s.locked }
    },
    makeFilePrivate: async (relPath) => layer.makeVaultFilePrivate(vaultDir, relPath),
    makeFilePublic: async (relPath) => layer.makeVaultFilePublic(vaultDir, relPath),
    readPrivateText: async (relPath) => layer.readVaultPrivateText(vaultDir, relPath),
    writePrivateText: async (relPath, content) => layer.writeVaultPrivateText(vaultDir, relPath, content),
    renamePrivateFile: async (oldPath, newPath) => layer.renameVaultPrivateFile(vaultDir, oldPath, newPath),
    deletePrivateFile: async (relPath) => layer.deleteVaultPrivateFile(vaultDir, relPath)
  }
}

describe('OrganizerStore (vault-organizer spec + .vlock privacy)', () => {
  let vaultDir: string
  let layer: VaultLockLayer
  let privacy: OrganizerPrivacyClient

  beforeEach(() => {
    vaultDir = mkdtempSync(path.join(os.tmpdir(), 'piframe-vault-org-'))
    layer = new VaultLockLayer(FAST_SCRYPT)
    privacy = createPrivacyClient(vaultDir, layer)
  })

  afterEach(() => {
    layer.dispose()
    rmSync(vaultDir, { recursive: true, force: true })
  })

  it('stores entities under fixed organizer/{purposes,strategic-goals,tactical-goals}/ without activity.jsonl and rejects symlinked organizer/', async () => {
    expect(ORGANIZER_DIR).toBe('organizer')

    const store = new OrganizerStore({ vaultPath: vaultDir, privacy })
    const p = await store.createPurpose({ title: 'Health' })
    const g = await store.createGoal({ purposeId: p.id, title: 'Run 10K' })
    const t = await store.createTactical({ strategicGoalId: g.id, title: 'Buy running shoes' })

    expect(existsSync(path.join(vaultDir, `organizer/purposes/Health--${p.id}.json`))).toBe(true)
    expect(existsSync(path.join(vaultDir, `organizer/strategic-goals/Run 10K--${g.id}.json`))).toBe(true)
    expect(existsSync(path.join(vaultDir, `organizer/tactical-goals/Buy running shoes--${t.id}.json`))).toBe(true)
    expect(existsSync(path.join(vaultDir, 'organizer/activity.jsonl'))).toBe(false)
    expect(existsSync(path.join(vaultDir, '.pi'))).toBe(false)

    // Symlinked organizer/ rejected
    const symVault = mkdtempSync(path.join(os.tmpdir(), 'org-sym-vault-'))
    const outside = mkdtempSync(path.join(os.tmpdir(), 'org-outside-'))
    try {
      symlinkSync(outside, path.join(symVault, 'organizer'))
      const symStore = new OrganizerStore({ vaultPath: symVault, privacy })
      await expect(symStore.createTactical({ title: 'Escape' })).rejects.toThrow(/symlink/i)
    } finally {
      rmSync(symVault, { recursive: true, force: true })
      rmSync(outside, { recursive: true, force: true })
    }
  })

  it('integrates .json.vlock private items with VaultLockLayer', async () => {
    layer.setupPassword(vaultDir, 'vault-pass')
    const store = new OrganizerStore({ vaultPath: vaultDir, privacy })

    const p = await store.createPurpose({ title: 'Private Life', private: true })
    expect(existsSync(path.join(vaultDir, `organizer/purposes/Private Life--${p.id}.json.vlock`))).toBe(true)
    expect(existsSync(path.join(vaultDir, 'organizer/activity.jsonl'))).toBe(false)

    const g = await store.createGoal({ purposeId: p.id, title: 'Public Child Strategic Goal' })
    const gPriv = await store.createGoal({ purposeId: p.id, title: 'Secret Strategic Goal', private: true })
    expect(existsSync(path.join(vaultDir, `organizer/strategic-goals/Secret Strategic Goal--${gPriv.id}.json.vlock`))).toBe(true)

    // Lock vault -> private items hidden, parent display name preserved from filename
    layer.lock()
    const lockedSnap = await store.getSnapshot()
    expect(lockedSnap.purposes).toHaveLength(0)
    expect(lockedSnap.goals.map((x) => x.id)).toEqual([g.id])
    expect(lockedSnap.lockedPrivateCount).toBe(2)
    expect(lockedSnap.lockedNameById.purposes[p.id]).toBe('Private Life')

    // Unlock -> all items visible again
    layer.unlock(vaultDir, 'vault-pass')
    const unlockedSnap = await store.getSnapshot()
    expect(unlockedSnap.purposes.map((x) => x.id)).toEqual([p.id])
    expect(unlockedSnap.goals).toHaveLength(2)
  })

  it('treats .vlock-private on organizer/ or collections as default-private for new items while allowing items to be made public permanently', async () => {
    layer.setupPassword(vaultDir, 'vault-pass')
    mkdirSync(path.join(vaultDir, 'organizer'), { recursive: true })
    writeFileSync(
      path.join(vaultDir, 'organizer/.vlock-private'),
      JSON.stringify({ format: 'vlock-folder', version: 1 }),
      'utf8'
    )

    const store = new OrganizerStore({ vaultPath: vaultDir, privacy })
    // New items created inside a .vlock-private folder default to .json.vlock
    const t = await store.createTactical({ title: 'Default Private Task' })
    expect(t.private).toBe(true)
    expect(existsSync(path.join(vaultDir, `organizer/tactical-goals/Default Private Task--${t.id}.json.vlock`))).toBe(true)
    expect(existsSync(path.join(vaultDir, `organizer/tactical-goals/Default Private Task--${t.id}.json`))).toBe(false)

    // Per-item Make Non-Private SUCCEEDS even inside a .vlock-private folder
    const madePublic = await store.setEntityPrivate('tactical', t.id, false)
    expect(madePublic.private).toBe(false)
    expect(existsSync(path.join(vaultDir, `organizer/tactical-goals/Default Private Task--${t.id}.json`))).toBe(true)
    expect(existsSync(path.join(vaultDir, `organizer/tactical-goals/Default Private Task--${t.id}.json.vlock`))).toBe(false)

    // Editing a public item inside a .vlock-private folder keeps it public (does NOT re-encrypt it)
    const edited = await store.updateTactical(t.id, { objective: 'Still public' })
    expect(edited.private).toBe(false)
    expect(existsSync(path.join(vaultDir, `organizer/tactical-goals/Default Private Task--${t.id}.json`))).toBe(true)
    expect(existsSync(path.join(vaultDir, `organizer/tactical-goals/Default Private Task--${t.id}.json.vlock`))).toBe(false)
    expect(readFileSync(path.join(vaultDir, `organizer/tactical-goals/Default Private Task--${t.id}.json`), 'utf8')).toContain('Still public')

    // resolvePublicEntityLocation returns the public item's location even inside a .vlock-private folder
    const loc = store.resolvePublicEntityLocation('tactical', t.id)
    expect(loc).toEqual({
      title: 'Default Private Task',
      filePath: `organizer/tactical-goals/Default Private Task--${t.id}.json`
    })

    // resolvePublicEntityLocation still returns null if duplicate .json and .json.vlock coexist
    const dupId = 'sg_dup1'
    const goalsDir = path.join(vaultDir, 'organizer/strategic-goals')
    mkdirSync(goalsDir, { recursive: true })
    writeFileSync(path.join(goalsDir, `Dup Goal--${dupId}.json`), '{}', 'utf8')
    writeFileSync(path.join(goalsDir, `Dup Goal--${dupId}.json.vlock`), 'VLOCK', 'utf8')
    expect(store.resolvePublicEntityLocation('goal', dupId)).toBeNull()
  })

  it('supports routine CRUD without altering tactical state, validates endDate/status/label, handles legacy JSON, and works on private .vlock tacticals', async () => {
    layer.setupPassword(vaultDir, 'vault-pass')
    const store = new OrganizerStore({ vaultPath: vaultDir, privacy })

    const t = await store.createTactical({ title: 'Run 10K Prep', state: 'requires_action' })
    expect(t.routines).toEqual([])

    // Add routine with defaults (status: 'ongoing', endDate: null)
    const r1 = await store.addRoutine(t.id, { label: '  30m Zone 2 run  ' })
    expect(r1.label).toBe('30m Zone 2 run')
    expect(r1.endDate).toBeNull()
    expect(r1.status).toBe('ongoing')

    // Update label, endDate, status, then clear endDate via '' and null
    const r1Updated = await store.updateRoutine(t.id, r1.id, {
      label: '40m Zone 2 run',
      endDate: '2027-04-01',
      status: 'stopped'
    })
    expect(r1Updated.label).toBe('40m Zone 2 run')
    expect(r1Updated.endDate).toBe('2027-04-01')
    expect(r1Updated.status).toBe('stopped')

    const r1Cleared = await store.updateRoutine(t.id, r1.id, { endDate: '' })
    expect(r1Cleared.endDate).toBeNull()

    const r1ReSet = await store.updateRoutine(t.id, r1.id, { endDate: '2027-05-01' })
    expect(r1ReSet.endDate).toBe('2027-05-01')

    const r1ClearedNull = await store.updateRoutine(t.id, r1.id, { endDate: null })
    expect(r1ClearedNull.endDate).toBeNull()

    // Validation rejects empty label, invalid calendar date, datetime, invalid status (add & update)
    await expect(store.addRoutine(t.id, { label: '   ' })).rejects.toThrow(/empty/i)
    await expect(store.addRoutine(t.id, { label: 'Bad date', endDate: '2027-02-30' })).rejects.toThrow(
      /date/i
    )
    await expect(
      store.addRoutine(t.id, { label: 'Datetime rejected', endDate: '2027-04-01T09:00' })
    ).rejects.toThrow(/YYYY-MM-DD/i)
    await expect(
      store.addRoutine(t.id, { label: 'Bad status', status: 'paused' as never })
    ).rejects.toThrow(/status/i)

    await expect(store.updateRoutine(t.id, r1.id, { label: '   ' })).rejects.toThrow(/empty/i)
    await expect(
      store.updateRoutine(t.id, r1.id, { endDate: '2027-02-30' })
    ).rejects.toThrow(/date/i)
    await expect(
      store.updateRoutine(t.id, r1.id, { endDate: '2027-04-01T09:00' })
    ).rejects.toThrow(/YYYY-MM-DD/i)
    await expect(
      store.updateRoutine(t.id, r1.id, { status: 'paused' as never })
    ).rejects.toThrow(/status/i)
    await expect(
      store.updateRoutine(t.id, 'missing_routine_id', { label: 'Nope' })
    ).rejects.toThrow(/not found/i)

    // No-op updateRoutine preserves updatedAt without rewriting
    const noopResult = await store.updateRoutine(t.id, r1.id, {
      label: r1ClearedNull.label,
      endDate: r1ClearedNull.endDate,
      status: r1ClearedNull.status
    })
    expect(noopResult.updatedAt).toBe(r1ClearedNull.updatedAt)

    // Delete returns true then false; tactical state remains untouched
    expect(await store.deleteRoutine(t.id, r1.id)).toBe(true)
    expect(await store.deleteRoutine(t.id, r1.id)).toBe(false)

    const snapAfterCrud = await store.getSnapshot()
    const reloadedT = snapAfterCrud.tacticals.find((x) => x.id === t.id)!
    expect(reloadedT.state).toBe('requires_action')
    expect(reloadedT.routines).toEqual([])

    // Legacy tactical JSON without `routines` key loads cleanly and supports update/delete/addRoutine
    const legacyId = 'tg_legacy_no_routines'
    writeFileSync(
      path.join(vaultDir, `organizer/tactical-goals/Legacy Card--${legacyId}.json`),
      JSON.stringify({
        id: legacyId,
        strategicGoalId: null,
        title: 'Legacy Card',
        objective: '',
        result: '',
        targetDate: null,
        state: 'waiting',
        status: 'active',
        associations: [],
        actions: [],
        journal: [],
        private: false,
        createdAt: '2027-01-01T08:00:00.000Z',
        updatedAt: '2027-01-01T08:00:00.000Z'
      }),
      'utf8'
    )
    const legacySnap = await store.getSnapshot()
    expect(legacySnap.tacticals.find((x) => x.id === legacyId)?.routines).toEqual([])
    await expect(
      store.updateRoutine(legacyId, 'nonexistent', { label: 'X' })
    ).rejects.toThrow(/not found/i)
    expect(await store.deleteRoutine(legacyId, 'nonexistent')).toBe(false)
    const addedLegacy = await store.addRoutine(legacyId, { label: 'Weekly check-in' })
    expect(addedLegacy.id).toBeTruthy()
    expect((await store.getSnapshot()).tacticals.find((x) => x.id === legacyId)?.state).toBe('waiting')

    // Private .json.vlock tactical goal full routine CRUD, encrypted persistence, and locked rejection
    const privT = await store.createTactical({ title: 'Private Habit', private: true })
    const privPlainPath = path.join(vaultDir, `organizer/tactical-goals/Private Habit--${privT.id}.json`)
    const privLockedPath = `${privPlainPath}.vlock`

    const privR = await store.addRoutine(privT.id, {
      label: 'Evening reflection',
      endDate: '2027-06-01'
    })
    expect(privR.label).toBe('Evening reflection')
    expect(existsSync(privPlainPath)).toBe(false)
    expect(existsSync(privLockedPath)).toBe(true)
    expect(readFileSync(privLockedPath, 'utf8')).not.toContain('Evening reflection')
    expect((await store.getSnapshot()).tacticals.find((x) => x.id === privT.id)?.routines).toHaveLength(1)

    const privRUpdated = await store.updateRoutine(privT.id, privR.id, {
      label: 'Quiet evening reflection',
      endDate: null,
      status: 'stopped'
    })
    expect(privRUpdated.label).toBe('Quiet evening reflection')
    expect(privRUpdated.endDate).toBeNull()
    expect(privRUpdated.status).toBe('stopped')
    expect(existsSync(privPlainPath)).toBe(false)
    expect(readFileSync(privLockedPath, 'utf8')).not.toContain('Quiet evening reflection')

    layer.lock()
    const lockedSnap = await store.getSnapshot()
    expect(lockedSnap.tacticals.find((x) => x.id === privT.id)).toBeUndefined()
    await expect(
      store.addRoutine(privT.id, { label: 'Should fail while locked' })
    ).rejects.toThrow(/locked/i)

    layer.unlock(vaultDir, 'vault-pass')
    const unlockedSnap = await store.getSnapshot()
    expect(unlockedSnap.tacticals.find((x) => x.id === privT.id)?.routines[0]?.label).toBe(
      'Quiet evening reflection'
    )
    expect(await store.deleteRoutine(privT.id, privR.id)).toBe(true)
    expect((await store.getSnapshot()).tacticals.find((x) => x.id === privT.id)?.routines).toEqual([])
    expect(existsSync(privPlainPath)).toBe(false)
  })
})
