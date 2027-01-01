import test from 'node:test'
import assert from 'node:assert/strict'
import { createCipheriv, hkdfSync, randomBytes, scryptSync } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { migrateLegacyVault } from '../scripts/migrate-legacy-vault.mjs'
import { activate as activateVaultLock } from '../extensions/piframe-vault-lock/dist/piframe/main.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, '..')
const CLI_PATH = path.join(REPO_ROOT, 'scripts', 'migrate-legacy-vault.mjs')

const LEGACY_MAGIC = Buffer.from([0x50, 0x49, 0x46, 0x50, 0x52, 0x49, 0x56, 0x01]) // PIFPRIV\x01
const VLOCK_MAGIC = Buffer.from([0x56, 0x4c, 0x4f, 0x43, 0x4b, 0x00, 0x00, 0x01]) // VLOCK\x00\x00\x01
const LEGACY_HKDF_INFO = Buffer.from('piframe-private:file:v1', 'utf8')
const TEST_SCRYPT = { N: 1024, r: 8, p: 1, dkLen: 32 }

function createLegacyVaultHeader(password) {
  const vmk = randomBytes(32)
  const salt = randomBytes(32)
  const saltBase64 = salt.toString('base64')
  const iv = randomBytes(12)
  const kek = scryptSync(Buffer.from(password, 'utf8'), salt, TEST_SCRYPT.dkLen, {
    N: TEST_SCRYPT.N,
    r: TEST_SCRYPT.r,
    p: TEST_SCRYPT.p,
    maxmem: 256 * 1024 * 1024
  })
  const cipher = createCipheriv('aes-256-gcm', kek, iv)
  cipher.setAAD(
    Buffer.from(
      `piframe-private-vault:v1:scrypt:${TEST_SCRYPT.N}:${TEST_SCRYPT.r}:${TEST_SCRYPT.p}:${saltBase64}`,
      'utf8'
    )
  )
  const ciphertext = Buffer.concat([cipher.update(vmk), cipher.final()])
  const tag = cipher.getAuthTag()
  const header = {
    format: 'piframe-private-vault',
    version: 1,
    kdf: {
      alg: 'scrypt',
      ...TEST_SCRYPT,
      salt: saltBase64
    },
    keyWrap: {
      alg: 'aes-256-gcm',
      iv: iv.toString('base64'),
      ciphertext: ciphertext.toString('base64'),
      tag: tag.toString('base64')
    }
  }
  return { header, vmk }
}

function encryptLegacyFile(vmk, plaintext) {
  const bytes = Buffer.isBuffer(plaintext) ? plaintext : Buffer.from(plaintext, 'utf8')
  const salt = randomBytes(32)
  const iv = randomBytes(12)
  const headerBytes = Buffer.from(
    JSON.stringify({
      v: 1,
      alg: 'aes-256-gcm',
      hkdf: 'sha512',
      salt: salt.toString('base64'),
      iv: iv.toString('base64')
    }),
    'utf8'
  )
  const lenBytes = Buffer.allocUnsafe(4)
  lenBytes.writeUInt32BE(headerBytes.byteLength, 0)
  const headerAad = Buffer.concat([LEGACY_MAGIC, lenBytes, headerBytes])
  const fileKey = Buffer.from(hkdfSync('sha512', vmk, salt, LEGACY_HKDF_INFO, 32))
  const cipher = createCipheriv('aes-256-gcm', fileKey, iv)
  cipher.setAAD(headerAad)
  const ciphertext = Buffer.concat([cipher.update(bytes), cipher.final()])
  const tag = cipher.getAuthTag()
  return Buffer.concat([headerAad, tag, ciphertext])
}

function writeFileEnsureDir(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, content)
}

function createLegacyFixtureVault(password) {
  const vaultDir = fs.mkdtempSync(path.join(os.tmpdir(), 'piframe-migrate-vault-'))
  const { header, vmk } = createLegacyVaultHeader(password)

  writeFileEnsureDir(path.join(vaultDir, '.piflock-vault'), JSON.stringify(header, null, 2) + '\n')
  writeFileEnsureDir(
    path.join(vaultDir, 'journal', '.pifprivate'),
    JSON.stringify({ format: 'piframe-private-folder', version: 1 }, null, 2) + '\n'
  )

  const journalNote = '# Secret Journal\n\nPrivate thoughts 2027.'
  const binaryData = Buffer.from([0x00, 0x01, 0x02, 0xfe, 0xff, 0x42, 0x13, 0x37])
  const privateTactical = JSON.stringify(
    {
      id: 'tac_priv1',
      title: 'Private Task',
      status: 'active',
      createdAt: '2027-01-01T00:00:00.000Z',
      updatedAt: '2027-01-01T00:00:00.000Z',
      actions: []
    },
    null,
    2
  )
  const publicTactical = JSON.stringify(
    {
      id: 'tac_pub1',
      title: 'Public Task',
      status: 'active',
      createdAt: '2027-01-01T00:00:00.000Z',
      updatedAt: '2027-01-01T00:00:00.000Z',
      actions: []
    },
    null,
    2
  )
  const activityLog = '{"ts":"2027-01-01T00:00:00.000Z","op":"create","kind":"tactical","id":"tac_pub1"}\n'

  writeFileEnsureDir(
    path.join(vaultDir, 'journal', 'entry.md.pifenc'),
    encryptLegacyFile(vmk, journalNote)
  )
  writeFileEnsureDir(
    path.join(vaultDir, 'documents', 'scan.bin.pifenc'),
    encryptLegacyFile(vmk, binaryData)
  )
  writeFileEnsureDir(path.join(vaultDir, 'notes', 'public.md'), '# Public Note\n')

  const legacyOrg = path.join(vaultDir, '.pi', 'piframe-extension-data', 'piframe-organizer')
  writeFileEnsureDir(
    path.join(legacyOrg, 'goals', 'Run-10K--sg_1.json'),
    JSON.stringify({ id: 'sg_1', title: 'Run 10K' })
  )
  writeFileEnsureDir(path.join(legacyOrg, 'tacticals', 'Public-Task--tac_pub1.json'), publicTactical)
  writeFileEnsureDir(
    path.join(legacyOrg, 'tacticals', 'Private-Task--tac_priv1.json.pifenc'),
    encryptLegacyFile(vmk, privateTactical)
  )
  writeFileEnsureDir(path.join(legacyOrg, 'activity.jsonl'), activityLog)

  writeFileEnsureDir(
    path.join(vaultDir, '.piframe', 'extension-settings', 'piframe-organizer.json'),
    JSON.stringify({ strategicGoalsEnabled: true, purposesEnabled: false }, null, 2) + '\n'
  )

  return {
    vaultDir,
    vmk,
    journalNote,
    binaryData,
    privateTactical,
    publicTactical,
    activityLog
  }
}

function createVaultLockInstance(projectPath) {
  let layer = null
  const dispose = activateVaultLock({
    projectPath,
    registerFileLayer: (l) => {
      layer = l
      return () => {}
    },
    registerRpc: () => {},
    emit: () => {},
    services: {
      register: () => () => {}
    }
  })
  assert.ok(layer, 'VaultLockLayer should be registered')
  return { layer, dispose }
}

function listTree(rootDir) {
  const results = []
  function walk(dir, rel) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const childRel = rel ? `${rel}/${entry.name}` : entry.name
      const childAbs = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(childAbs, childRel)
      } else {
        results.push(childRel)
      }
    }
  }
  walk(rootDir, '')
  return results.sort()
}

test('dry-run reports complete plan without modifying any file on disk', () => {
  const password = 'correct-horse-battery-staple'
  const { vaultDir } = createLegacyFixtureVault(password)
  try {
    const before = listTree(vaultDir)
    const report = migrateLegacyVault(vaultDir, { dryRun: true })

    assert.equal(report.dryRun, true)
    assert.equal(report.lock.foundVaultKey, true)
    assert.equal(report.lock.encryptedFiles.length, 3)
    assert.equal(report.lock.folderMarkers.length, 1)
    assert.equal(report.organizer.foundLegacyDir, true)
    assert.equal(report.organizer.targetDir, 'organizer')
    assert.equal(report.settings.foundLegacySettings, true)
    assert.deepEqual(listTree(vaultDir), before)
  } finally {
    fs.rmSync(vaultDir, { recursive: true, force: true })
  }
})

test('full end-to-end migration converts .pifenc -> .vlock, moves organizer data -> organizer/ (renaming goals/tacticals and dropping activity.jsonl), copies settings, and decrypts cleanly in VaultLockLayer (including after rename)', () => {
  const password = 'correct-horse-battery-staple'
  const { vaultDir, journalNote, binaryData, privateTactical, publicTactical } =
    createLegacyFixtureVault(password)
  try {
    const report = migrateLegacyVault(vaultDir, { password })

    assert.equal(report.dryRun, false)
    assert.equal(report.lock.migratedFiles, 3)
    assert.equal(report.lock.migratedMarkers, 1)
    assert.equal(report.organizer.migrated, true)
    assert.equal(report.settings.copied, true)

    // Legacy artifacts removed
    assert.equal(fs.existsSync(path.join(vaultDir, '.piflock-vault')), false)
    assert.equal(fs.existsSync(path.join(vaultDir, 'journal', '.pifprivate')), false)
    assert.equal(fs.existsSync(path.join(vaultDir, 'journal', 'entry.md.pifenc')), false)
    assert.equal(fs.existsSync(path.join(vaultDir, 'documents', 'scan.bin.pifenc')), false)
    assert.equal(
      fs.existsSync(path.join(vaultDir, '.pi', 'piframe-extension-data', 'piframe-organizer')),
      false
    )
    assert.equal(fs.existsSync(path.join(vaultDir, '.pi', 'piframe-extension-data')), false)
    // Never delete .pi itself
    assert.equal(fs.existsSync(path.join(vaultDir, '.pi')), true)

    // New Vault Lock v1 artifacts exist with exact magic bytes
    assert.equal(fs.existsSync(path.join(vaultDir, '.vlock-vault')), true)
    const vlockVaultJson = JSON.parse(fs.readFileSync(path.join(vaultDir, '.vlock-vault'), 'utf8'))
    assert.equal(vlockVaultJson.format, 'vlock-vault')
    assert.equal(vlockVaultJson.version, 1)

    const folderMarker = JSON.parse(
      fs.readFileSync(path.join(vaultDir, 'journal', '.vlock-private'), 'utf8')
    )
    assert.deepEqual(folderMarker, { format: 'vlock-folder', version: 1 })

    const migratedVlockPaths = [
      path.join(vaultDir, 'journal', 'entry.md.vlock'),
      path.join(vaultDir, 'documents', 'scan.bin.vlock'),
      path.join(vaultDir, 'organizer', 'tactical-goals', 'Private-Task--tac_priv1.json.vlock')
    ]
    for (const filePath of migratedVlockPaths) {
      assert.equal(fs.existsSync(filePath), true, `Expected ${filePath}`)
      const bytes = fs.readFileSync(filePath)
      assert.deepEqual(bytes.subarray(0, 8), VLOCK_MAGIC, `Expected VLOCK magic on ${filePath}`)
    }

    // Public organizer files moved with renamed collection folders; activity.jsonl dropped
    assert.equal(
      fs.existsSync(path.join(vaultDir, 'organizer', 'strategic-goals', 'Run-10K--sg_1.json')),
      true
    )
    assert.equal(
      fs.readFileSync(
        path.join(vaultDir, 'organizer', 'tactical-goals', 'Public-Task--tac_pub1.json'),
        'utf8'
      ),
      publicTactical
    )
    assert.equal(fs.existsSync(path.join(vaultDir, 'organizer', 'goals')), false)
    assert.equal(fs.existsSync(path.join(vaultDir, 'organizer', 'tacticals')), false)
    assert.equal(fs.existsSync(path.join(vaultDir, 'organizer', 'activity.jsonl')), false)

    // Settings copied (preserving legacy settings file and keys)
    const copiedSettings = JSON.parse(
      fs.readFileSync(
        path.join(vaultDir, '.piframe', 'extension-settings', 'piframe-vault-organizer.json'),
        'utf8'
      )
    )
    assert.equal(copiedSettings.strategicGoalsEnabled, true)
    assert.equal(copiedSettings.purposesEnabled, false)
    assert.equal('organizerDir' in copiedSettings, false)

    // Cross-verify every migrated .vlock file decrypts cleanly via real VaultLockLayer
    const { layer, dispose } = createVaultLockInstance(vaultDir)
    try {
      const status = layer.unlock(vaultDir, password)
      assert.equal(status.initialized, true)
      assert.equal(status.locked, false)

      assert.equal(layer.readText(vaultDir, 'journal/entry.md').content, journalNote)
      assert.deepEqual(
        Buffer.from(layer.readBytes(vaultDir, 'documents/scan.bin').bytes),
        binaryData
      )
      assert.equal(
        layer.readVaultPrivateText(vaultDir, 'organizer/tactical-goals/Private-Task--tac_priv1.json'),
        privateTactical
      )

      // Review Focus #1: renaming a migrated .vlock file on disk preserves decryption (AAD = headerAad only)
      fs.renameSync(
        path.join(vaultDir, 'journal', 'entry.md.vlock'),
        path.join(vaultDir, 'journal', 'renamed-entry.md.vlock')
      )
      assert.equal(layer.readText(vaultDir, 'journal/renamed-entry.md').content, journalNote)
    } finally {
      dispose()
    }
  } finally {
    fs.rmSync(vaultDir, { recursive: true, force: true })
  }
})

test('wrong password fails during preflight before writing any file', () => {
  const password = 'correct-horse-battery-staple'
  const { vaultDir } = createLegacyFixtureVault(password)
  try {
    const before = listTree(vaultDir)
    assert.throws(
      () => migrateLegacyVault(vaultDir, { password: 'wrong-password' }),
      /incorrect vault password/i
    )
    assert.deepEqual(listTree(vaultDir), before)
  } finally {
    fs.rmSync(vaultDir, { recursive: true, force: true })
  }
})

test('two-phase rollback leaves vault 100% untouched if a corrupt .pifenc file fails mid-migration', () => {
  const password = 'correct-horse-battery-staple'
  const { vaultDir } = createLegacyFixtureVault(password)
  try {
    // Corrupt file 2 of 3 (lexicographically: .pi/.../Private-Task, documents/scan.bin.pifenc, journal/entry.md.pifenc)
    const corruptTarget = path.join(vaultDir, 'documents', 'scan.bin.pifenc')
    const raw = Buffer.from(fs.readFileSync(corruptTarget))
    raw[raw.length - 1] ^= 0xff
    fs.writeFileSync(corruptTarget, raw)

    const beforeTree = listTree(vaultDir)
    const beforeJournalBytes = fs.readFileSync(path.join(vaultDir, 'journal', 'entry.md.pifenc'))
    const beforeVaultKey = fs.readFileSync(path.join(vaultDir, '.piflock-vault'), 'utf8')

    assert.throws(() => migrateLegacyVault(vaultDir, { password }), /decrypt|corrupt/i)

    // Zero staged .vlock* files remain; every legacy file and organizer dir is 100% intact
    assert.deepEqual(listTree(vaultDir), beforeTree)
    assert.equal(fs.existsSync(path.join(vaultDir, '.vlock-vault')), false)
    assert.equal(fs.existsSync(path.join(vaultDir, 'journal', '.vlock-private')), false)
    assert.equal(fs.existsSync(path.join(vaultDir, 'journal', 'entry.md.vlock')), false)
    assert.equal(fs.existsSync(path.join(vaultDir, 'organizer')), false)
    assert.deepEqual(
      fs.readFileSync(path.join(vaultDir, 'journal', 'entry.md.pifenc')),
      beforeJournalBytes
    )
    assert.equal(fs.readFileSync(path.join(vaultDir, '.piflock-vault'), 'utf8'), beforeVaultKey)
  } finally {
    fs.rmSync(vaultDir, { recursive: true, force: true })
  }
})

test('preflight refuses non-empty target organizerDir or pre-existing .vlock-vault before modifying disk', () => {
  const password = 'correct-horse-battery-staple'

  // Case 1: non-empty target organizerDir
  const fixture1 = createLegacyFixtureVault(password)
  try {
    writeFileEnsureDir(path.join(fixture1.vaultDir, 'organizer', 'existing.txt'), 'keep me')
    const before = listTree(fixture1.vaultDir)
    assert.throws(
      () => migrateLegacyVault(fixture1.vaultDir, { password }),
      /non-empty|already exists/i
    )
    assert.deepEqual(listTree(fixture1.vaultDir), before)
  } finally {
    fs.rmSync(fixture1.vaultDir, { recursive: true, force: true })
  }

  // Case 2: pre-existing .vlock-vault
  const fixture2 = createLegacyFixtureVault(password)
  try {
    writeFileEnsureDir(path.join(fixture2.vaultDir, '.vlock-vault'), '{"format":"vlock-vault"}\n')
    const before = listTree(fixture2.vaultDir)
    assert.throws(
      () => migrateLegacyVault(fixture2.vaultDir, { password }),
      /\.vlock-vault.*already exists/i
    )
    assert.deepEqual(listTree(fixture2.vaultDir), before)
  } finally {
    fs.rmSync(fixture2.vaultDir, { recursive: true, force: true })
  }
})

test('CLI supports --password-stdin, skip flags, and rejects --password and --organizer-dir', () => {
  const password = 'cli-test-password'
  const fixture1 = createLegacyFixtureVault(password)
  const fixture2 = createLegacyFixtureVault(password)
  try {
    // Rejects --password and --organizer-dir flags explicitly
    assert.throws(() => {
      execFileSync(process.execPath, [CLI_PATH, fixture1.vaultDir, '--password', password], {
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'pipe']
      })
    })
    assert.throws(() => {
      execFileSync(process.execPath, [CLI_PATH, fixture1.vaultDir, '--organizer-dir', 'planning'], {
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'pipe']
      })
    })

    // Full CLI run with --password-stdin
    const out = execFileSync(
      process.execPath,
      [CLI_PATH, fixture1.vaultDir, '--password-stdin'],
      {
        input: `${password}\n`,
        encoding: 'utf8'
      }
    )
    assert.match(out, /\.vaultignore/i)
    assert.equal(
      fs.existsSync(
        path.join(
          fixture1.vaultDir,
          'organizer',
          'tactical-goals',
          'Private-Task--tac_priv1.json.vlock'
        )
      ),
      true
    )
    const settings = JSON.parse(
      fs.readFileSync(
        path.join(
          fixture1.vaultDir,
          '.piframe',
          'extension-settings',
          'piframe-vault-organizer.json'
        ),
        'utf8'
      )
    )
    assert.equal('organizerDir' in settings, false)

    // Skip flags: --skip-lock --skip-organizer --skip-settings leaves vault untouched
    const before2 = listTree(fixture2.vaultDir)
    execFileSync(
      process.execPath,
      [CLI_PATH, fixture2.vaultDir, '--skip-lock', '--skip-organizer', '--skip-settings'],
      { encoding: 'utf8' }
    )
    assert.deepEqual(listTree(fixture2.vaultDir), before2)
  } finally {
    fs.rmSync(fixture1.vaultDir, { recursive: true, force: true })
    fs.rmSync(fixture2.vaultDir, { recursive: true, force: true })
  }
})

test('malformed legacy piframe-organizer.json fails during preflight before modifying disk (Finding #7)', () => {
  const password = 'correct-horse-battery-staple'
  const { vaultDir } = createLegacyFixtureVault(password)
  try {
    writeFileEnsureDir(
      path.join(vaultDir, '.piframe', 'extension-settings', 'piframe-organizer.json'),
      '{ broken json'
    )
    const before = listTree(vaultDir)

    assert.throws(() => migrateLegacyVault(vaultDir, { password }), /invalid json|malformed/i)
    assert.deepEqual(listTree(vaultDir), before)
    assert.equal(fs.existsSync(path.join(vaultDir, '.piflock-vault')), true)
    assert.equal(fs.existsSync(path.join(vaultDir, '.vlock-vault')), false)
    assert.equal(
      fs.existsSync(path.join(vaultDir, '.pi', 'piframe-extension-data', 'piframe-organizer')),
      true
    )
  } finally {
    fs.rmSync(vaultDir, { recursive: true, force: true })
  }
})
