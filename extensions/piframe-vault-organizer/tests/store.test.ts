import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { VaultLockLayer } from '../../piframe-vault-lock/src/main/vault-lock-layer'
import { OrganizerStore } from '../src/main/store'
import { DEFAULT_ORGANIZER_DIR, normalizeOrganizerDir, type OrganizerPrivacyClient } from '../src/shared/types'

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

  it('stores entities under default organizer/ folder and supports custom organizerDir while rejecting reserved/escaping paths', async () => {
    expect(DEFAULT_ORGANIZER_DIR).toBe('organizer')
    expect(() => normalizeOrganizerDir('.pi/org')).toThrow()
    expect(() => normalizeOrganizerDir('.piframe/org')).toThrow()
    expect(() => normalizeOrganizerDir('../escape')).toThrow()
    expect(() => normalizeOrganizerDir('/abs/path')).toThrow()

    const store = new OrganizerStore({ vaultPath: vaultDir, privacy })
    const p = await store.createPurpose({ title: 'Health' })
    const g = await store.createGoal({ purposeId: p.id, title: 'Run 10K' })
    const t = await store.createTactical({ strategicGoalId: g.id, title: 'Buy running shoes' })

    expect(existsSync(path.join(vaultDir, `organizer/purposes/Health--${p.id}.json`))).toBe(true)
    expect(existsSync(path.join(vaultDir, `organizer/goals/Run 10K--${g.id}.json`))).toBe(true)
    expect(existsSync(path.join(vaultDir, `organizer/tacticals/Buy running shoes--${t.id}.json`))).toBe(true)
    expect(existsSync(path.join(vaultDir, 'organizer/activity.jsonl'))).toBe(true)
    expect(existsSync(path.join(vaultDir, '.pi'))).toBe(false)

    // Custom organizerDir
    const customStore = new OrganizerStore({
      vaultPath: vaultDir,
      privacy,
      organizerDir: 'planning/board'
    })
    const t2 = await customStore.createTactical({ title: 'Custom folder task' })
    expect(
      existsSync(path.join(vaultDir, `planning/board/tacticals/Custom folder task--${t2.id}.json`))
    ).toBe(true)

    // Symlinked organizerDir rejected
    const outside = mkdtempSync(path.join(os.tmpdir(), 'org-outside-'))
    try {
      symlinkSync(outside, path.join(vaultDir, 'sym-org'))
      const symStore = new OrganizerStore({ vaultPath: vaultDir, privacy, organizerDir: 'sym-org' })
      await expect(symStore.createTactical({ title: 'Escape' })).rejects.toThrow(/symlink/i)
    } finally {
      rmSync(outside, { recursive: true, force: true })
    }
  })

  it('integrates .json.vlock private items with VaultLockLayer and never logs private items', async () => {
    layer.setupPassword(vaultDir, 'vault-pass')
    const store = new OrganizerStore({ vaultPath: vaultDir, privacy })

    const p = await store.createPurpose({ title: 'Private Life', private: true })
    expect(existsSync(path.join(vaultDir, `organizer/purposes/Private Life--${p.id}.json.vlock`))).toBe(true)
    expect(existsSync(path.join(vaultDir, 'organizer/activity.jsonl'))).toBe(false)

    const g = await store.createGoal({ purposeId: p.id, title: 'Public Child Goal' })
    const gPriv = await store.createGoal({ purposeId: p.id, title: 'Secret Goal', private: true })
    expect(existsSync(path.join(vaultDir, `organizer/goals/Secret Goal--${gPriv.id}.json.vlock`))).toBe(true)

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

  it('respects folder-level .vlock-private on organizer/ or collections: forces .json.vlock, blocks makePublic, suppresses activity.jsonl', async () => {
    layer.setupPassword(vaultDir, 'vault-pass')
    mkdirSync(path.join(vaultDir, 'organizer'), { recursive: true })
    writeFileSync(
      path.join(vaultDir, 'organizer/.vlock-private'),
      JSON.stringify({ format: 'vlock-folder', version: 1 }),
      'utf8'
    )

    const store = new OrganizerStore({ vaultPath: vaultDir, privacy })
    // Even if caller passes private: false, folder-level .vlock-private forces .json.vlock
    const t = await store.createTactical({ title: 'Forced Private Task', private: false })
    expect(t.private).toBe(true)
    expect(existsSync(path.join(vaultDir, `organizer/tacticals/Forced Private Task--${t.id}.json.vlock`))).toBe(true)
    expect(existsSync(path.join(vaultDir, `organizer/tacticals/Forced Private Task--${t.id}.json`))).toBe(false)
    expect(existsSync(path.join(vaultDir, 'organizer/activity.jsonl'))).toBe(false)

    // Per-item Make Non-Private must be refused while organizer/ is private
    await expect(store.setEntityPrivate('tactical', t.id, false)).rejects.toThrow(/private/i)

    // Test collection-level .vlock-private on tacticals/ only
    rmSync(path.join(vaultDir, 'organizer/.vlock-private'))
    mkdirSync(path.join(vaultDir, 'organizer/tacticals'), { recursive: true })
    writeFileSync(
      path.join(vaultDir, 'organizer/tacticals/.VLOCK-PRIVATE'),
      JSON.stringify({ format: 'vlock-folder', version: 1 }),
      'utf8'
    )
    const p = await store.createPurpose({ title: 'Public Purpose' })
    expect(p.private).toBe(false)
    expect(existsSync(path.join(vaultDir, 'organizer/activity.jsonl'))).toBe(true)
    expect(readFileSync(path.join(vaultDir, 'organizer/activity.jsonl'), 'utf8')).toContain('Public Purpose')

    const t2 = await store.createTactical({ title: 'Locked By Collection' })
    expect(t2.private).toBe(true)
    expect(existsSync(path.join(vaultDir, `organizer/tacticals/Locked By Collection--${t2.id}.json.vlock`))).toBe(true)
    await expect(store.setEntityPrivate('tactical', t2.id, false)).rejects.toThrow(/private/i)

    // Finding #4: case-insensitive reserved dirs + .git rejected
    expect(() => normalizeOrganizerDir('.PI/foo')).toThrow(/reserved/i)
    expect(() => normalizeOrganizerDir('.PiFrame/foo')).toThrow(/reserved/i)
    expect(() => normalizeOrganizerDir('.git/foo')).toThrow(/reserved/i)

    // Finding #5: deleting a stray plaintext .json inside organizer/tacticals/.vlock-private must NOT log to activity.jsonl
    const strayId = 'tac_stray1'
    writeFileSync(
      path.join(vaultDir, `organizer/tacticals/Stray Secret--${strayId}.json`),
      JSON.stringify({
        id: strayId,
        strategicGoalId: null,
        title: 'Stray Secret',
        objective: '',
        result: '',
        targetDate: null,
        state: 'requires_action',
        status: 'active',
        associations: [],
        actions: [],
        journal: [],
        createdAt: '2027-01-01T00:00:00.000Z',
        updatedAt: '2027-01-01T00:00:00.000Z'
      }),
      'utf8'
    )
    await store.deleteTactical(strayId)
    expect(readFileSync(path.join(vaultDir, 'organizer/activity.jsonl'), 'utf8')).not.toContain('Stray Secret')

    // Finding #5: resolvePublicEntityLocation returns null if duplicate .json and .json.vlock coexist
    const dupId = 'tac_dup1'
    const goalsDir = path.join(vaultDir, 'organizer/goals')
    mkdirSync(goalsDir, { recursive: true })
    writeFileSync(path.join(goalsDir, `Dup Goal--${dupId}.json`), '{}', 'utf8')
    writeFileSync(path.join(goalsDir, `Dup Goal--${dupId}.json.vlock`), 'VLOCK', 'utf8')
    expect(store.resolvePublicEntityLocation('goal', dupId)).toBeNull()
  })
})
