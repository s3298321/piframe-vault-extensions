import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { syncSkills } from '../scripts/sync-skills.mjs'

const REPO_ROOT = path.resolve(import.meta.dirname, '..')
const SCRIPT_PATH = path.join(REPO_ROOT, 'scripts/sync-skills.mjs')

function makeFixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'sync-skills-test-'))
  const sourceDir = path.join(root, 'vault-skills')
  const targetRepo = path.join(root, 'piframe-vault-extensions')

  mkdirSync(path.join(sourceDir, 'skills/vault-lock/references'), { recursive: true })
  writeFileSync(path.join(sourceDir, 'skills/vault-lock/SKILL.md'), '# vault-lock\n', 'utf8')
  writeFileSync(path.join(sourceDir, 'skills/vault-lock/references/format.md'), '# format v1\n', 'utf8')

  mkdirSync(path.join(sourceDir, 'skills/vault-organizer/scripts'), { recursive: true })
  writeFileSync(path.join(sourceDir, 'skills/vault-organizer/SKILL.md'), '# vault-organizer\n', 'utf8')
  writeFileSync(path.join(sourceDir, 'skills/vault-organizer/scripts/init-vault.mjs'), 'export {}\n', 'utf8')

  mkdirSync(path.join(sourceDir, 'skills/vault-micro-apps/scripts'), { recursive: true })
  writeFileSync(path.join(sourceDir, 'skills/vault-micro-apps/SKILL.md'), '# vault-micro-apps\n', 'utf8')
  writeFileSync(
    path.join(sourceDir, 'skills/vault-micro-apps/scripts/vault-micro-app-server.mjs'),
    'export function createVaultMicroAppServer() {}\n',
    'utf8'
  )

  mkdirSync(path.join(targetRepo, 'extensions/piframe-vault-lock'), { recursive: true })
  mkdirSync(path.join(targetRepo, 'extensions/piframe-vault-organizer'), { recursive: true })
  mkdirSync(path.join(targetRepo, 'extensions/piframe-vault-micro-apps'), { recursive: true })
  return { root, sourceDir, targetRepo }
}

test('syncSkills copies vault-lock, vault-organizer, and vault-micro-apps cleanly and removes stale extra files', () => {
  const { root, sourceDir, targetRepo } = makeFixture()
  try {
    const res1 = syncSkills({ sourceDir, repoRoot: targetRepo, check: false })
    assert.equal(res1.ok, true)
    assert.equal(
      readFileSync(path.join(targetRepo, 'extensions/piframe-vault-lock/skills/vault-lock/references/format.md'), 'utf8'),
      '# format v1\n'
    )
    assert.equal(
      readFileSync(path.join(targetRepo, 'extensions/piframe-vault-organizer/skills/vault-organizer/scripts/init-vault.mjs'), 'utf8'),
      'export {}\n'
    )
    assert.equal(
      readFileSync(
        path.join(
          targetRepo,
          'extensions/piframe-vault-micro-apps/skills/vault-micro-apps/scripts/vault-micro-app-server.mjs'
        ),
        'utf8'
      ),
      'export function createVaultMicroAppServer() {}\n'
    )

    // Add a stale file that does not exist upstream
    const stalePath = path.join(targetRepo, 'extensions/piframe-vault-lock/skills/vault-lock/stale.txt')
    writeFileSync(stalePath, 'stale\n', 'utf8')
    assert.ok(existsSync(stalePath))

    const res2 = syncSkills({ sourceDir, repoRoot: targetRepo, check: false })
    assert.equal(res2.ok, true)
    assert.equal(existsSync(stalePath), false, 'Stale file must be removed on sync')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('syncSkills --check passes when identical and fails listing drifted or extra files', () => {
  const { root, sourceDir, targetRepo } = makeFixture()
  try {
    syncSkills({ sourceDir, repoRoot: targetRepo, check: false })

    const okCheck = syncSkills({ sourceDir, repoRoot: targetRepo, check: true })
    assert.equal(okCheck.ok, true)
    assert.deepEqual(okCheck.diffs, [])

    // Drift one file
    const targetSkill = path.join(targetRepo, 'extensions/piframe-vault-organizer/skills/vault-organizer/SKILL.md')
    writeFileSync(targetSkill, '# drifted\n', 'utf8')
    const targetMicroApps = path.join(
      targetRepo,
      'extensions/piframe-vault-micro-apps/skills/vault-micro-apps/scripts/vault-micro-app-server.mjs'
    )
    writeFileSync(targetMicroApps, '// drifted\n', 'utf8')
    const drifted = syncSkills({ sourceDir, repoRoot: targetRepo, check: true })
    assert.equal(drifted.ok, false)
    assert.ok(drifted.diffs.some((d) => d.includes('vault-organizer/SKILL.md')))
    assert.ok(drifted.diffs.some((d) => d.includes('vault-micro-apps/scripts/vault-micro-app-server.mjs')))

    // Verify CLI exit codes
    const cliFail = spawnSync(
      process.execPath,
      [SCRIPT_PATH, '--source', sourceDir, '--repo-root', targetRepo, '--check'],
      { encoding: 'utf8' }
    )
    assert.equal(cliFail.status, 1)

    syncSkills({ sourceDir, repoRoot: targetRepo, check: false })
    const cliOk = spawnSync(
      process.execPath,
      [SCRIPT_PATH, '--source', sourceDir, '--repo-root', targetRepo, '--check'],
      { encoding: 'utf8' }
    )
    assert.equal(cliOk.status, 0, cliOk.stderr)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('syncSkills throws cleanly if source directory is missing required skill folders', () => {
  const { root, targetRepo } = makeFixture()
  const emptySource = path.join(root, 'empty-source')
  mkdirSync(emptySource, { recursive: true })
  try {
    assert.throws(
      () => syncSkills({ sourceDir: emptySource, repoRoot: targetRepo, check: false }),
      /missing upstream skill/iu
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
