#!/usr/bin/env node
/**
 * Two-phase atomic migration CLI converting a legacy piframe vault:
 *   - `.piflock-vault` / `.pifprivate` / `*.pifenc` -> `.vlock-vault` / `.vlock-private` / `*.vlock` (Vault Lock v1)
 *   - `.pi/piframe-extension-data/piframe-organizer/` -> `<vault>/<organizerDir>/` (default: `organizer/`)
 *   - `.piframe/extension-settings/piframe-organizer.json` -> `piframe-vault-organizer.json` (copy if absent)
 *
 * Zero external dependencies (Node.js >= 20 built-ins only).
 */

import {
  createCipheriv,
  createDecipheriv,
  hkdfSync,
  randomBytes,
  scryptSync
} from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const LEGACY_MAGIC = Buffer.from([0x50, 0x49, 0x46, 0x50, 0x52, 0x49, 0x56, 0x01]) // PIFPRIV\x01
const VLOCK_MAGIC = Buffer.from([0x56, 0x4c, 0x4f, 0x43, 0x4b, 0x00, 0x00, 0x01]) // VLOCK\x00\x00\x01
const LEGACY_HKDF_INFO = Buffer.from('piframe-private:file:v1', 'utf8')
const VLOCK_HKDF_INFO = Buffer.from('vlock:file:v1', 'utf8')

const MAX_HEADER_BYTES = 65_536
const GCM_TAG_BYTES = 16
const GCM_IV_BYTES = 12
const KEY_BYTES = 32
const SALT_BYTES = 32
const MAX_ALLOWED_SCRYPT_N = 1 << 20
const MAX_ALLOWED_SCRYPT_R = 32
const MAX_ALLOWED_SCRYPT_P = 8

const LEGACY_VAULT_KEY_FILE = '.piflock-vault'
const VLOCK_VAULT_KEY_FILE = '.vlock-vault'
const LEGACY_FOLDER_MARKER = '.pifprivate'
const VLOCK_FOLDER_MARKER = '.vlock-private'
const LEGACY_SUFFIX = '.pifenc'
const VLOCK_SUFFIX = '.vlock'

const DEFAULT_ORGANIZER_DIR = 'organizer'
const LEGACY_ORGANIZER_REL = '.pi/piframe-extension-data/piframe-organizer'
const LEGACY_SETTINGS_REL = '.piframe/extension-settings/piframe-organizer.json'
const NEW_SETTINGS_REL = '.piframe/extension-settings/piframe-vault-organizer.json'

const RESERVED_TOP_DIRS = new Set(['.pi', '.piframe', '.git'])
const SKIPPED_WALK_DIRS = new Set(['.git', 'node_modules', '.pi', '.piframe'])

export class InvalidPasswordError extends Error {
  constructor(message = 'Incorrect vault password.') {
    super(message)
    this.name = 'InvalidPasswordError'
  }
}

export class CorruptEnvelopeError extends Error {
  constructor(message = 'Encrypted file envelope is corrupt or unsupported.') {
    super(message)
    this.name = 'CorruptEnvelopeError'
  }
}

function zeroBuffer(buf) {
  if (buf && typeof buf.fill === 'function') {
    buf.fill(0)
  }
}

function isPowerOfTwo(n) {
  return Number.isInteger(n) && n >= 1024 && (n & (n - 1)) === 0
}

function validateScryptParams(params) {
  if (!isPowerOfTwo(params.N) || params.N > MAX_ALLOWED_SCRYPT_N) {
    throw new CorruptEnvelopeError(`Invalid scrypt N parameter: ${String(params.N)}`)
  }
  if (!Number.isInteger(params.r) || params.r < 1 || params.r > MAX_ALLOWED_SCRYPT_R) {
    throw new CorruptEnvelopeError(`Invalid scrypt r parameter: ${String(params.r)}`)
  }
  if (!Number.isInteger(params.p) || params.p < 1 || params.p > MAX_ALLOWED_SCRYPT_P) {
    throw new CorruptEnvelopeError(`Invalid scrypt p parameter: ${String(params.p)}`)
  }
  if (params.dkLen !== KEY_BYTES) {
    throw new CorruptEnvelopeError(`Invalid scrypt dkLen parameter: ${String(params.dkLen)}`)
  }
}

function derivePasswordKek(password, salt, params) {
  validateScryptParams(params)
  if (typeof password !== 'string' || password.length === 0) {
    throw new InvalidPasswordError('Password must not be empty.')
  }
  const requiredMem = 128 * params.N * params.r
  const maxmem = Math.max(256 * 1024 * 1024, requiredMem * 2)
  return scryptSync(Buffer.from(password, 'utf8'), salt, params.dkLen, {
    N: params.N,
    r: params.r,
    p: params.p,
    maxmem
  })
}

function parseLegacyVaultKeyHeader(rawText) {
  let parsed
  try {
    parsed = JSON.parse(rawText)
  } catch {
    throw new CorruptEnvelopeError('Vault key file (.piflock-vault) is not valid JSON.')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new CorruptEnvelopeError('Vault key file (.piflock-vault) must be a JSON object.')
  }
  if (parsed.format !== 'piframe-private-vault' || parsed.version !== 1) {
    throw new CorruptEnvelopeError('Unsupported legacy vault key file format or version.')
  }
  const { kdf, keyWrap } = parsed
  if (!kdf || typeof kdf !== 'object' || kdf.alg !== 'scrypt') {
    throw new CorruptEnvelopeError('Unsupported legacy vault KDF configuration.')
  }
  if (!keyWrap || typeof keyWrap !== 'object' || keyWrap.alg !== 'aes-256-gcm') {
    throw new CorruptEnvelopeError('Unsupported legacy vault key-wrap algorithm.')
  }
  const scryptParams = {
    N: Number(kdf.N),
    r: Number(kdf.r),
    p: Number(kdf.p),
    dkLen: Number(kdf.dkLen)
  }
  validateScryptParams(scryptParams)
  if (
    typeof kdf.salt !== 'string' ||
    typeof keyWrap.iv !== 'string' ||
    typeof keyWrap.ciphertext !== 'string' ||
    typeof keyWrap.tag !== 'string'
  ) {
    throw new CorruptEnvelopeError('Legacy vault key file is missing cryptographic fields.')
  }
  const saltBuf = Buffer.from(kdf.salt, 'base64')
  const ivBuf = Buffer.from(keyWrap.iv, 'base64')
  const ctBuf = Buffer.from(keyWrap.ciphertext, 'base64')
  const tagBuf = Buffer.from(keyWrap.tag, 'base64')
  if (
    saltBuf.byteLength !== SALT_BYTES ||
    ivBuf.byteLength !== GCM_IV_BYTES ||
    ctBuf.byteLength !== KEY_BYTES ||
    tagBuf.byteLength !== GCM_TAG_BYTES
  ) {
    throw new CorruptEnvelopeError('Legacy vault key file has malformed key-wrap parameters.')
  }
  return {
    format: 'piframe-private-vault',
    version: 1,
    kdf: { alg: 'scrypt', ...scryptParams, salt: kdf.salt },
    keyWrap: {
      alg: 'aes-256-gcm',
      iv: keyWrap.iv,
      ciphertext: keyWrap.ciphertext,
      tag: keyWrap.tag
    }
  }
}

function unwrapLegacyVaultKey(header, password) {
  const salt = Buffer.from(header.kdf.salt, 'base64')
  const iv = Buffer.from(header.keyWrap.iv, 'base64')
  const ciphertext = Buffer.from(header.keyWrap.ciphertext, 'base64')
  const tag = Buffer.from(header.keyWrap.tag, 'base64')
  const kek = derivePasswordKek(password, salt, header.kdf)
  try {
    const decipher = createDecipheriv('aes-256-gcm', kek, iv)
    const aad = Buffer.from(
      `piframe-private-vault:v1:scrypt:${header.kdf.N}:${header.kdf.r}:${header.kdf.p}:${header.kdf.salt}`,
      'utf8'
    )
    decipher.setAAD(aad)
    decipher.setAuthTag(tag)
    const vmk = Buffer.concat([decipher.update(ciphertext), decipher.final()])
    if (vmk.byteLength !== KEY_BYTES) {
      zeroBuffer(vmk)
      throw new CorruptEnvelopeError('Unwrapped legacy Vault Master Key has unexpected length.')
    }
    return vmk
  } catch (err) {
    if (err instanceof CorruptEnvelopeError || err instanceof InvalidPasswordError) {
      throw err
    }
    throw new InvalidPasswordError('Incorrect vault password.')
  } finally {
    zeroBuffer(kek)
  }
}

function wrapVlockVaultKey(vmk, password, scryptParams) {
  const salt = randomBytes(SALT_BYTES)
  const saltBase64 = salt.toString('base64')
  const iv = randomBytes(GCM_IV_BYTES)
  const kek = derivePasswordKek(password, salt, scryptParams)
  try {
    const cipher = createCipheriv('aes-256-gcm', kek, iv)
    const aad = Buffer.from(
      `vlock-vault:v1:scrypt:${scryptParams.N}:${scryptParams.r}:${scryptParams.p}:${saltBase64}`,
      'utf8'
    )
    cipher.setAAD(aad)
    const ciphertext = Buffer.concat([cipher.update(vmk), cipher.final()])
    const tag = cipher.getAuthTag()
    return {
      format: 'vlock-vault',
      version: 1,
      kdf: {
        alg: 'scrypt',
        N: scryptParams.N,
        r: scryptParams.r,
        p: scryptParams.p,
        dkLen: scryptParams.dkLen,
        salt: saltBase64
      },
      keyWrap: {
        alg: 'aes-256-gcm',
        iv: iv.toString('base64'),
        ciphertext: ciphertext.toString('base64'),
        tag: tag.toString('base64')
      }
    }
  } finally {
    zeroBuffer(kek)
  }
}

function decryptEnvelopeWithSpec(vmk, buf, expectedMagic, hkdfInfo) {
  const minPrefix = expectedMagic.byteLength + 4 + GCM_TAG_BYTES
  if (buf.byteLength < minPrefix) {
    throw new CorruptEnvelopeError('Encrypted file is truncated.')
  }
  if (!buf.subarray(0, expectedMagic.byteLength).equals(expectedMagic)) {
    throw new CorruptEnvelopeError('Encrypted file has invalid magic header.')
  }
  const headerLen = buf.readUInt32BE(expectedMagic.byteLength)
  if (headerLen === 0 || headerLen > MAX_HEADER_BYTES) {
    throw new CorruptEnvelopeError('Encrypted file header length is out of bounds.')
  }
  const headerStart = expectedMagic.byteLength + 4
  const headerEnd = headerStart + headerLen
  const tagEnd = headerEnd + GCM_TAG_BYTES
  if (buf.byteLength < tagEnd) {
    throw new CorruptEnvelopeError('Encrypted file header or auth tag is truncated.')
  }

  let header
  try {
    const parsed = JSON.parse(buf.subarray(headerStart, headerEnd).toString('utf8'))
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      Array.isArray(parsed) ||
      parsed.v !== 1 ||
      parsed.alg !== 'aes-256-gcm' ||
      parsed.hkdf !== 'sha512' ||
      typeof parsed.salt !== 'string' ||
      typeof parsed.iv !== 'string'
    ) {
      throw new Error('Invalid header')
    }
    header = parsed
  } catch {
    throw new CorruptEnvelopeError('Encrypted file header is malformed or unsupported.')
  }

  const salt = Buffer.from(header.salt, 'base64')
  const iv = Buffer.from(header.iv, 'base64')
  if (salt.byteLength !== SALT_BYTES || iv.byteLength !== GCM_IV_BYTES) {
    throw new CorruptEnvelopeError('Encrypted file salt or IV has invalid length.')
  }

  const headerAad = buf.subarray(0, headerEnd)
  const tag = buf.subarray(headerEnd, tagEnd)
  const ciphertext = buf.subarray(tagEnd)

  const fileKey = Buffer.from(hkdfSync('sha512', vmk, salt, hkdfInfo, KEY_BYTES))
  try {
    const decipher = createDecipheriv('aes-256-gcm', fileKey, iv)
    decipher.setAAD(headerAad)
    decipher.setAuthTag(tag)
    return Buffer.concat([decipher.update(ciphertext), decipher.final()])
  } catch {
    throw new CorruptEnvelopeError('Failed to decrypt encrypted file (corrupt data or wrong key).')
  } finally {
    zeroBuffer(fileKey)
  }
}

function encryptVlockEnvelope(vmk, plaintext) {
  const salt = randomBytes(SALT_BYTES)
  const iv = randomBytes(GCM_IV_BYTES)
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
  const headerAad = Buffer.concat([VLOCK_MAGIC, lenBytes, headerBytes])

  const fileKey = Buffer.from(hkdfSync('sha512', vmk, salt, VLOCK_HKDF_INFO, KEY_BYTES))
  try {
    const cipher = createCipheriv('aes-256-gcm', fileKey, iv)
    cipher.setAAD(headerAad)
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()])
    const tag = cipher.getAuthTag()
    return Buffer.concat([headerAad, tag, ciphertext])
  } finally {
    zeroBuffer(fileKey)
  }
}

function normalizeOrganizerDir(raw) {
  const value = raw === undefined || raw === null ? DEFAULT_ORGANIZER_DIR : String(raw).trim()
  if (!value) {
    throw new Error('organizerDir must be a non-empty vault-relative path.')
  }
  if (value.includes('\0')) {
    throw new Error('organizerDir must not contain NUL bytes.')
  }
  const posix = value.replace(/\\/g, '/').replace(/\/+$/g, '')
  if (!posix || posix.startsWith('/') || /^[A-Za-z]:/.test(posix)) {
    throw new Error(`organizerDir must be a relative path inside the vault: "${value}"`)
  }
  const segments = posix.split('/')
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..') {
      throw new Error(`organizerDir contains invalid path segment: "${value}"`)
    }
  }
  if (RESERVED_TOP_DIRS.has(segments[0].toLowerCase())) {
    throw new Error(`organizerDir must not be inside reserved folder "${segments[0]}".`)
  }
  return segments.join('/')
}

function lstatSafe(targetPath) {
  try {
    return fs.lstatSync(targetPath)
  } catch (err) {
    if (err && err.code === 'ENOENT') return null
    throw err
  }
}

function assertNoSymlinkEscape(canonicalVault, relPosix) {
  const segments = relPosix.split('/')
  let cur = canonicalVault
  for (const seg of segments) {
    cur = path.join(cur, seg)
    const st = lstatSafe(cur)
    if (!st) break
    if (st.isSymbolicLink()) {
      throw new Error(`Refusing to traverse symlink at "${relPosix}".`)
    }
  }
  const resolved = path.resolve(canonicalVault, ...segments)
  const relCheck = path.relative(canonicalVault, resolved)
  if (!relCheck || relCheck.startsWith('..') || path.isAbsolute(relCheck)) {
    throw new Error(`Path "${relPosix}" escapes vault root.`)
  }
  return resolved
}

function atomicWriteBytes(destPath, bytes) {
  const dir = path.dirname(destPath)
  fs.mkdirSync(dir, { recursive: true })
  const tmpName = `.${path.basename(destPath)}.migrate-tmp-${process.pid}-${randomBytes(6).toString('hex')}`
  const tmpPath = path.join(dir, tmpName)
  try {
    fs.writeFileSync(tmpPath, bytes)
    fs.renameSync(tmpPath, destPath)
  } catch (err) {
    try {
      fs.rmSync(tmpPath, { force: true })
    } catch {
      // best effort cleanup
    }
    throw err
  }
}

function discoverLegacyLockArtifacts(canonicalVault, { includeLegacyOrganizer }) {
  const encryptedFiles = []
  const folderMarkers = []

  function walk(absDir, relPosix) {
    const entries = fs.readdirSync(absDir, { withFileTypes: true })
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue
      const childRel = relPosix ? `${relPosix}/${entry.name}` : entry.name
      const childAbs = path.join(absDir, entry.name)
      if (entry.isDirectory()) {
        if (!relPosix && SKIPPED_WALK_DIRS.has(entry.name)) continue
        if (entry.name === '.git' || entry.name === 'node_modules') continue
        walk(childAbs, childRel)
      } else if (entry.isFile()) {
        const lower = entry.name.toLowerCase()
        if (lower.endsWith(LEGACY_SUFFIX)) {
          encryptedFiles.push(childRel)
        } else if (lower === LEGACY_FOLDER_MARKER) {
          folderMarkers.push(childRel)
        }
      }
    }
  }

  walk(canonicalVault, '')

  if (includeLegacyOrganizer) {
    const legacyOrgAbs = path.join(canonicalVault, ...LEGACY_ORGANIZER_REL.split('/'))
    const st = lstatSafe(legacyOrgAbs)
    if (st && st.isDirectory() && !st.isSymbolicLink()) {
      walk(legacyOrgAbs, LEGACY_ORGANIZER_REL)
    }
  }

  encryptedFiles.sort()
  folderMarkers.sort()

  const vaultKeySt = lstatSafe(path.join(canonicalVault, LEGACY_VAULT_KEY_FILE))
  const foundVaultKey = Boolean(vaultKeySt && vaultKeySt.isFile() && !vaultKeySt.isSymbolicLink())

  return { foundVaultKey, encryptedFiles, folderMarkers }
}

function toVlockRelPath(encRel) {
  return `${encRel.slice(0, -LEGACY_SUFFIX.length)}${VLOCK_SUFFIX}`
}

function toVlockMarkerRelPath(markerRel) {
  const dir = path.posix.dirname(markerRel)
  return dir === '.' ? VLOCK_FOLDER_MARKER : `${dir}/${VLOCK_FOLDER_MARKER}`
}

function moveEntrySafe(srcPath, destPath) {
  try {
    fs.renameSync(srcPath, destPath)
  } catch (err) {
    if (err && err.code === 'EXDEV') {
      fs.cpSync(srcPath, destPath, { recursive: true, errorOnExist: true })
      fs.rmSync(srcPath, { recursive: true, force: true })
      return
    }
    throw err
  }
}

export function migrateLegacyVault(vaultDir, options = {}) {
  if (!vaultDir || typeof vaultDir !== 'string') {
    throw new Error('vaultDir is required.')
  }
  const vaultStat = lstatSafe(vaultDir)
  if (!vaultStat) {
    throw new Error(`Vault directory does not exist: ${vaultDir}`)
  }
  const canonicalVault = fs.realpathSync(vaultDir)
  if (!fs.statSync(canonicalVault).isDirectory()) {
    throw new Error(`Vault path is not a directory: ${vaultDir}`)
  }

  const dryRun = Boolean(options.dryRun)
  const skipLock = Boolean(options.skipLock)
  const skipOrganizer = Boolean(options.skipOrganizer)
  const skipSettings = Boolean(options.skipSettings)
  const organizerDir = normalizeOrganizerDir(options.organizerDir)

  // Preflight discovery
  const lockDiscovery = skipLock
    ? { foundVaultKey: false, encryptedFiles: [], folderMarkers: [] }
    : discoverLegacyLockArtifacts(canonicalVault, { includeLegacyOrganizer: !skipOrganizer })

  const legacyOrgAbs = path.join(canonicalVault, ...LEGACY_ORGANIZER_REL.split('/'))
  const legacyOrgSt = lstatSafe(legacyOrgAbs)
  const foundLegacyOrganizerDir =
    !skipOrganizer && Boolean(legacyOrgSt && legacyOrgSt.isDirectory() && !legacyOrgSt.isSymbolicLink())

  const legacySettingsAbs = path.join(canonicalVault, ...LEGACY_SETTINGS_REL.split('/'))
  const legacySettingsSt = lstatSafe(legacySettingsAbs)
  const foundLegacySettings =
    !skipSettings &&
    Boolean(legacySettingsSt && legacySettingsSt.isFile() && !legacySettingsSt.isSymbolicLink())
  const newSettingsAbs = path.join(canonicalVault, ...NEW_SETTINGS_REL.split('/'))
  const newSettingsExists = Boolean(lstatSafe(newSettingsAbs))

  const hasLockWork =
    lockDiscovery.foundVaultKey ||
    lockDiscovery.encryptedFiles.length > 0 ||
    lockDiscovery.folderMarkers.length > 0

  // Preflight collision & integrity checks (before writing ANY byte)
  if (!skipLock && hasLockWork) {
    if (lockDiscovery.encryptedFiles.length > 0 && !lockDiscovery.foundVaultKey) {
      throw new Error(
        `Refusing to migrate: found ${lockDiscovery.encryptedFiles.length} ${LEGACY_SUFFIX} file(s) but ${LEGACY_VAULT_KEY_FILE} is missing.`
      )
    }
    if (lstatSafe(path.join(canonicalVault, VLOCK_VAULT_KEY_FILE))) {
      throw new Error(
        `Refusing to migrate: ${VLOCK_VAULT_KEY_FILE} already exists at vault root.`
      )
    }
    for (const encRel of lockDiscovery.encryptedFiles) {
      const targetRel = toVlockRelPath(encRel)
      if (lstatSafe(path.join(canonicalVault, ...targetRel.split('/')))) {
        throw new Error(`Refusing to migrate: target file "${targetRel}" already exists.`)
      }
    }
    for (const markerRel of lockDiscovery.folderMarkers) {
      const targetRel = toVlockMarkerRelPath(markerRel)
      if (lstatSafe(path.join(canonicalVault, ...targetRel.split('/')))) {
        throw new Error(`Refusing to migrate: target marker "${targetRel}" already exists.`)
      }
    }
  }

  let targetOrgAbs = null
  if (foundLegacyOrganizerDir) {
    targetOrgAbs = assertNoSymlinkEscape(canonicalVault, organizerDir)
    const targetSt = lstatSafe(targetOrgAbs)
    if (targetSt) {
      if (!targetSt.isDirectory() || targetSt.isSymbolicLink()) {
        throw new Error(
          `Refusing to migrate organizer: target "${organizerDir}" already exists and is not a directory.`
        )
      }
      if (fs.readdirSync(targetOrgAbs).length > 0) {
        throw new Error(
          `Refusing to migrate organizer: target "${organizerDir}" already exists and is non-empty.`
        )
      }
    }
  }

  let preflightSettingsPayload = null
  if (foundLegacySettings && !newSettingsExists) {
    assertNoSymlinkEscape(canonicalVault, LEGACY_SETTINGS_REL)
    assertNoSymlinkEscape(canonicalVault, NEW_SETTINGS_REL)
    let parsed
    try {
      parsed = JSON.parse(fs.readFileSync(legacySettingsAbs, 'utf8'))
    } catch (err) {
      throw new Error(
        `Refusing to migrate: malformed legacy settings JSON at "${LEGACY_SETTINGS_REL}": ${err.message}`
      )
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(
        `Refusing to migrate: malformed legacy settings JSON at "${LEGACY_SETTINGS_REL}" (expected JSON object).`
      )
    }
    preflightSettingsPayload = { ...parsed }
    if (organizerDir !== DEFAULT_ORGANIZER_DIR) {
      preflightSettingsPayload.organizerDir = organizerDir
    }
  }

  const report = {
    vaultDir: canonicalVault,
    dryRun,
    lock: {
      skipped: skipLock,
      foundVaultKey: lockDiscovery.foundVaultKey,
      encryptedFiles: [...lockDiscovery.encryptedFiles],
      folderMarkers: [...lockDiscovery.folderMarkers],
      migratedFiles: 0,
      migratedMarkers: 0
    },
    organizer: {
      skipped: skipOrganizer,
      foundLegacyDir: foundLegacyOrganizerDir,
      targetDir: organizerDir,
      migrated: false
    },
    settings: {
      skipped: skipSettings,
      foundLegacySettings,
      copied: false
    }
  }

  if (dryRun) {
    return report
  }

  // Preflight password verification (before writing ANY byte)
  let legacyHeader = null
  let legacyVmk = null
  let newVmk = null

  try {
    if (!skipLock && lockDiscovery.foundVaultKey) {
      if (typeof options.password !== 'string' || options.password.length === 0) {
        throw new InvalidPasswordError(
          'Vault password is required to migrate legacy encrypted files.'
        )
      }
      const rawKeyText = fs.readFileSync(
        path.join(canonicalVault, LEGACY_VAULT_KEY_FILE),
        'utf8'
      )
      legacyHeader = parseLegacyVaultKeyHeader(rawKeyText)
      legacyVmk = unwrapLegacyVaultKey(legacyHeader, options.password)
    }

    // Phase 1: Two-phase atomic Vault Lock migration (.pifenc -> .vlock)
    if (!skipLock && hasLockWork) {
      const stagedFiles = []
      try {
        if (lockDiscovery.foundVaultKey && legacyHeader && legacyVmk) {
          newVmk = randomBytes(KEY_BYTES)
          const vlockVaultHeader = wrapVlockVaultKey(newVmk, options.password, {
            N: legacyHeader.kdf.N,
            r: legacyHeader.kdf.r,
            p: legacyHeader.kdf.p,
            dkLen: legacyHeader.kdf.dkLen
          })

          // Stage & verify every .pifenc -> .vlock file first
          for (const encRel of lockDiscovery.encryptedFiles) {
            const srcAbs = path.join(canonicalVault, ...encRel.split('/'))
            const dstRel = toVlockRelPath(encRel)
            const dstAbs = path.join(canonicalVault, ...dstRel.split('/'))

            const legacyRaw = fs.readFileSync(srcAbs)
            const plaintext = decryptEnvelopeWithSpec(
              legacyVmk,
              legacyRaw,
              LEGACY_MAGIC,
              LEGACY_HKDF_INFO
            )
            const vlockEnvelope = encryptVlockEnvelope(newVmk, plaintext)
            const verified = decryptEnvelopeWithSpec(
              newVmk,
              vlockEnvelope,
              VLOCK_MAGIC,
              VLOCK_HKDF_INFO
            )
            if (!verified.equals(plaintext)) {
              throw new Error(`Verification mismatch while migrating "${encRel}".`)
            }

            atomicWriteBytes(dstAbs, vlockEnvelope)
            stagedFiles.push(dstAbs)
          }

          // Stage .vlock-vault
          const vlockVaultAbs = path.join(canonicalVault, VLOCK_VAULT_KEY_FILE)
          atomicWriteBytes(
            vlockVaultAbs,
            Buffer.from(JSON.stringify(vlockVaultHeader, null, 2) + '\n', 'utf8')
          )
          stagedFiles.push(vlockVaultAbs)
        }

        // Stage .vlock-private markers
        const markerContent = Buffer.from(
          JSON.stringify({ format: 'vlock-folder', version: 1 }, null, 2) + '\n',
          'utf8'
        )
        for (const markerRel of lockDiscovery.folderMarkers) {
          const dstRel = toVlockMarkerRelPath(markerRel)
          const dstAbs = path.join(canonicalVault, ...dstRel.split('/'))
          atomicWriteBytes(dstAbs, markerContent)
          stagedFiles.push(dstAbs)
        }
      } catch (err) {
        // Roll back every newly created .vlock* file so original vault stays 100% intact
        for (let i = stagedFiles.length - 1; i >= 0; i--) {
          try {
            fs.rmSync(stagedFiles[i], { force: true })
          } catch {
            // best effort rollback
          }
        }
        throw err
      }

      // Commit cleanup: all staged files written & verified -> unlink legacy files
      for (const encRel of lockDiscovery.encryptedFiles) {
        fs.unlinkSync(path.join(canonicalVault, ...encRel.split('/')))
      }
      for (const markerRel of lockDiscovery.folderMarkers) {
        fs.unlinkSync(path.join(canonicalVault, ...markerRel.split('/')))
      }
      if (lockDiscovery.foundVaultKey) {
        fs.unlinkSync(path.join(canonicalVault, LEGACY_VAULT_KEY_FILE))
      }

      report.lock.migratedFiles = lockDiscovery.encryptedFiles.length
      report.lock.migratedMarkers = lockDiscovery.folderMarkers.length
    }

    // Phase 2: Organizer data migration (.pi/piframe-extension-data/piframe-organizer -> <organizerDir>)
    if (foundLegacyOrganizerDir && targetOrgAbs) {
      const targetExisted = Boolean(lstatSafe(targetOrgAbs))
      fs.mkdirSync(targetOrgAbs, { recursive: true })
      const entries = fs.readdirSync(legacyOrgAbs)
      const movedEntries = []
      try {
        for (const name of entries) {
          const src = path.join(legacyOrgAbs, name)
          const dst = path.join(targetOrgAbs, name)
          moveEntrySafe(src, dst)
          movedEntries.push([src, dst])
        }
      } catch (err) {
        for (let i = movedEntries.length - 1; i >= 0; i--) {
          const [src, dst] = movedEntries[i]
          try {
            moveEntrySafe(dst, src)
          } catch {
            // best effort rollback
          }
        }
        if (!targetExisted) {
          try {
            if (fs.readdirSync(targetOrgAbs).length === 0) {
              fs.rmdirSync(targetOrgAbs)
            }
          } catch {
            // ignore cleanup failure
          }
        }
        throw err
      }
      // Remove now-empty legacy organizer directory (and empty piframe-extension-data parent; never .pi)
      fs.rmdirSync(legacyOrgAbs)
      const legacyDataParent = path.dirname(legacyOrgAbs)
      if (fs.readdirSync(legacyDataParent).length === 0) {
        fs.rmdirSync(legacyDataParent)
      }
      report.organizer.migrated = true
    }

    // Phase 2b: Copy preflight-validated extension settings (if present and destination absent)
    if (preflightSettingsPayload) {
      atomicWriteBytes(
        newSettingsAbs,
        Buffer.from(JSON.stringify(preflightSettingsPayload, null, 2) + '\n', 'utf8')
      )
      report.settings.copied = true
    }

    return report
  } finally {
    zeroBuffer(legacyVmk)
    zeroBuffer(newVmk)
  }
}

function readPasswordFromStdin() {
  return new Promise((resolve, reject) => {
    const chunks = []
    process.stdin.on('data', (chunk) => chunks.push(Buffer.from(chunk)))
    process.stdin.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8').replace(/\r?\n$/, '')
      resolve(text)
    })
    process.stdin.on('error', reject)
  })
}

function promptPasswordMasked(promptText) {
  return new Promise((resolve, reject) => {
    if (!process.stdin.isTTY) {
      reject(
        new Error(
          'Cannot prompt for password without a TTY. Pass --password-stdin to provide it on stdin.'
        )
      )
      return
    }
    process.stderr.write(promptText)
    const stdin = process.stdin
    const wasRaw = stdin.isRaw
    stdin.setRawMode(true)
    stdin.resume()
    stdin.setEncoding('utf8')

    let password = ''
    const cleanup = () => {
      stdin.removeListener('data', onData)
      stdin.setRawMode(Boolean(wasRaw))
      stdin.pause()
    }
    const onData = (ch) => {
      if (ch === '\r' || ch === '\n' || ch === '\u0004') {
        cleanup()
        process.stderr.write('\n')
        resolve(password)
        return
      }
      if (ch === '\u0003') {
        cleanup()
        process.stderr.write('\n')
        reject(new Error('Aborted by user.'))
        return
      }
      if (ch === '\u007f' || ch === '\b') {
        password = password.slice(0, -1)
        return
      }
      password += ch
    }
    stdin.on('data', onData)
  })
}

function parseCliArgs(argv) {
  const opts = {
    vaultDir: null,
    organizerDir: DEFAULT_ORGANIZER_DIR,
    dryRun: false,
    skipLock: false,
    skipOrganizer: false,
    skipSettings: false,
    passwordStdin: false,
    help: false
  }

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--password' || arg.startsWith('--password=')) {
      throw new Error(
        'Passing --password on the command line is not allowed (it leaks in shell history and process listings). Use the interactive prompt or --password-stdin.'
      )
    } else if (arg === '--help' || arg === '-h') {
      opts.help = true
    } else if (arg === '--dry-run') {
      opts.dryRun = true
    } else if (arg === '--skip-lock') {
      opts.skipLock = true
    } else if (arg === '--skip-organizer') {
      opts.skipOrganizer = true
    } else if (arg === '--skip-settings') {
      opts.skipSettings = true
    } else if (arg === '--password-stdin') {
      opts.passwordStdin = true
    } else if (arg === '--organizer-dir') {
      const next = argv[++i]
      if (!next) throw new Error('--organizer-dir requires a value.')
      opts.organizerDir = next
    } else if (arg.startsWith('--organizer-dir=')) {
      opts.organizerDir = arg.slice('--organizer-dir='.length)
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}`)
    } else if (!opts.vaultDir) {
      opts.vaultDir = arg
    } else {
      throw new Error(`Unexpected positional argument: ${arg}`)
    }
  }
  return opts
}

function printUsage() {
  console.log(`Usage:
  node scripts/migrate-legacy-vault.mjs <vault-dir> [options]

Options:
  --organizer-dir <dir>  Target vault-relative folder for organizer data (default: organizer)
  --dry-run              Preview migration plan without modifying any files
  --skip-lock            Skip .piflock-vault / .pifprivate / *.pifenc -> .vlock migration
  --skip-organizer       Skip moving .pi/piframe-extension-data/piframe-organizer/
  --skip-settings        Skip copying .piframe/extension-settings/piframe-organizer.json
  --password-stdin       Read existing vault password from stdin (for automation)
  -h, --help             Show this help
`)
}

async function runCli() {
  let opts
  try {
    opts = parseCliArgs(process.argv.slice(2))
  } catch (err) {
    console.error(`Error: ${err.message}`)
    process.exit(1)
  }

  if (opts.help || !opts.vaultDir) {
    printUsage()
    process.exit(opts.help ? 0 : 1)
  }

  try {
    // Run dry-run discovery first to know if a password is needed
    const preview = migrateLegacyVault(opts.vaultDir, {
      organizerDir: opts.organizerDir,
      dryRun: true,
      skipLock: opts.skipLock,
      skipOrganizer: opts.skipOrganizer,
      skipSettings: opts.skipSettings
    })

    if (opts.dryRun) {
      console.log(`Dry-run migration plan for: ${preview.vaultDir}`)
      console.log(
        `  Vault Lock: ${preview.lock.foundVaultKey ? 'key found' : 'no key'}, ${preview.lock.encryptedFiles.length} encrypted file(s), ${preview.lock.folderMarkers.length} folder marker(s)`
      )
      console.log(
        `  Organizer:  ${preview.organizer.foundLegacyDir ? `move ${LEGACY_ORGANIZER_REL} -> ${preview.organizer.targetDir}` : 'none found'}`
      )
      console.log(
        `  Settings:   ${preview.settings.foundLegacySettings ? `copy ${LEGACY_SETTINGS_REL} -> ${NEW_SETTINGS_REL}` : 'none found'}`
      )
      return
    }

    let password
    if (!opts.skipLock && preview.lock.foundVaultKey) {
      password = opts.passwordStdin
        ? await readPasswordFromStdin()
        : await promptPasswordMasked('Existing vault password: ')
    }

    const result = migrateLegacyVault(opts.vaultDir, {
      organizerDir: opts.organizerDir,
      dryRun: false,
      skipLock: opts.skipLock,
      skipOrganizer: opts.skipOrganizer,
      skipSettings: opts.skipSettings,
      password
    })

    console.log(`Migration complete for: ${result.vaultDir}`)
    console.log(
      `  Vault Lock: ${result.lock.migratedFiles} file(s) converted to .vlock, ${result.lock.migratedMarkers} marker(s) converted to .vlock-private`
    )
    console.log(
      `  Organizer:  ${result.organizer.migrated ? `moved to ${result.organizer.targetDir}/` : 'no changes'}`
    )
    console.log(
      `  Settings:   ${result.settings.copied ? `copied to ${NEW_SETTINGS_REL}` : 'no changes'}`
    )
    console.log('')
    console.log('Post-migration checklist:')
    console.log(
      '  1. Update .vaultignore rules: replace *.pifenc* / .pifprivate / .piflock* with *.vlock* / .vlock-private / .vlock-vault*.'
    )
    console.log(
      `  2. Update vault-sync settings.json roots to include "${result.organizer.targetDir}" (if syncing organizer data).`
    )
    console.log(
      '  3. Install piframe-vault-lock and piframe-vault-organizer in piframe and uninstall the legacy extensions.'
    )
  } catch (err) {
    console.error(`Migration failed: ${err.message}`)
    process.exit(1)
  }
}

const isDirectExecution =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (isDirectExecution) {
  runCli()
}
