#!/usr/bin/env node
/**
 * Syncs vendored harness-agnostic skills from `vault-skills` into each extension's
 * `skills/` directory, keeping npm packages 100% self-contained without git submodules.
 *
 * Usage:
 *   node scripts/sync-skills.mjs [--source <path-to-vault-skills>] [--check] [--repo-root <dir>]
 */

import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync
} from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const IGNORED_NAMES = new Set(['.DS_Store', '__pycache__'])

export const SKILL_MAPPINGS = [
  {
    skillName: 'vault-lock',
    sourceRel: 'skills/vault-lock',
    destRel: 'extensions/piframe-vault-lock/skills/vault-lock'
  },
  {
    skillName: 'vault-organizer',
    sourceRel: 'skills/vault-organizer',
    destRel: 'extensions/piframe-vault-organizer/skills/vault-organizer'
  },
  {
    skillName: 'vault-micro-apps',
    sourceRel: 'skills/vault-micro-apps',
    destRel: 'extensions/piframe-vault-micro-apps/skills/vault-micro-apps'
  }
]

function collectFiles(rootDir, baseDir = rootDir) {
  const map = new Map()
  if (!existsSync(rootDir)) return map
  for (const entry of readdirSync(rootDir, { withFileTypes: true })) {
    if (IGNORED_NAMES.has(entry.name) || entry.name.endsWith('.pyc') || entry.name.endsWith('.pyo')) {
      continue
    }
    const fullPath = path.join(rootDir, entry.name)
    const relPath = path.relative(baseDir, fullPath).split(path.sep).join('/')
    if (entry.isDirectory()) {
      for (const [k, v] of collectFiles(fullPath, baseDir)) {
        map.set(k, v)
      }
    } else if (entry.isFile()) {
      map.set(relPath, fullPath)
    }
  }
  return map
}

export function syncSkills(options = {}) {
  const repoRoot = path.resolve(options.repoRoot ?? path.resolve(import.meta.dirname, '..'))
  const sourceDir = path.resolve(
    options.sourceDir ?? process.env.VAULT_SKILLS_DIR ?? path.resolve(repoRoot, '../vault-skills')
  )
  const check = Boolean(options.check)
  const only = options.only ? new Set(options.only) : null

  const diffs = []
  const synced = []

  for (const mapping of SKILL_MAPPINGS) {
    if (only && !only.has(mapping.skillName)) continue

    const srcAbs = path.join(sourceDir, ...mapping.sourceRel.split('/'))
    if (!existsSync(srcAbs) || !statSync(srcAbs).isDirectory()) {
      throw new Error(`Missing upstream skill directory: ${srcAbs}`)
    }
    const destAbs = path.join(repoRoot, ...mapping.destRel.split('/'))

    if (check) {
      const srcFiles = collectFiles(srcAbs)
      const destFiles = collectFiles(destAbs)

      for (const [rel, srcFile] of srcFiles) {
        const destFile = destFiles.get(rel)
        if (!destFile) {
          diffs.push(`MISSING: ${mapping.destRel}/${rel}`)
          continue
        }
        if (!readFileSync(srcFile).equals(readFileSync(destFile))) {
          diffs.push(`DRIFTED: ${mapping.destRel}/${rel}`)
        }
      }
      for (const rel of destFiles.keys()) {
        if (!srcFiles.has(rel)) {
          diffs.push(`EXTRA:   ${mapping.destRel}/${rel}`)
        }
      }
      continue
    }

    rmSync(destAbs, { recursive: true, force: true })
    mkdirSync(destAbs, { recursive: true })
    const srcFiles = collectFiles(srcAbs)
    for (const [rel, srcFile] of srcFiles) {
      const destFile = path.join(destAbs, ...rel.split('/'))
      mkdirSync(path.dirname(destFile), { recursive: true })
      copyFileSync(srcFile, destFile)
    }
    synced.push(`${mapping.skillName} (${srcFiles.size} files -> ${mapping.destRel})`)
  }

  return { ok: diffs.length === 0, diffs, synced }
}

function parseArgs(argv) {
  let sourceDir
  let repoRoot
  let check = false
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--source') {
      sourceDir = argv[++i]
      if (!sourceDir) throw new Error('Missing value for --source')
    } else if (arg === '--repo-root') {
      repoRoot = argv[++i]
      if (!repoRoot) throw new Error('Missing value for --repo-root')
    } else if (arg === '--check') {
      check = true
    } else if (arg === '-h' || arg === '--help') {
      console.log('Usage: node scripts/sync-skills.mjs [--source <vault-skills-dir>] [--check]')
      process.exit(0)
    } else {
      throw new Error(`Unknown option: ${arg}`)
    }
  }
  return { sourceDir, repoRoot, check }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const args = parseArgs(process.argv.slice(2))
    const result = syncSkills(args)
    if (args.check) {
      if (result.ok) {
        console.log('Vendored skills match upstream vault-skills.')
      } else {
        console.error('Vendored skills are out of sync with upstream vault-skills:')
        for (const d of result.diffs) console.error(`  ${d}`)
        process.exit(1)
      }
    } else {
      for (const line of result.synced) console.log(`Synced: ${line}`)
    }
  } catch (err) {
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`)
    process.exit(1)
  }
}
