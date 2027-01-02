#!/usr/bin/env node
/**
 * Vault Micro-App Protocol v1 — zero-dependency HTTP server engine & CLI.
 *
 * Security invariants:
 * - Binds strictly to 127.0.0.1 with one port per mounted micro-app folder.
 * - Rejects non-exact Host headers, foreign Origin headers, CORS preflight, and
 *   cross-port/cross-site Sec-Fetch-Site requests.
 * - Exchanges short-lived single-use launch tokens for port-qualified
 *   HttpOnly; SameSite=Strict session cookies (__micro_app_session_<port>).
 * - Requires X-Micro-App: 1 on all /_fs/* and /_micro_app/info endpoints.
 * - Enforces folder jail, symlink refusal, dotfile/.vlock hard blocks, and
 *   .vlock-private subtree refusal on mount, read, list, write, mkdir, and delete.
 * - Applies offline CSP by default (connect-src 'self' data: blob:).
 */

import http from 'node:http'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'
import os from 'node:os'
import { execFile } from 'node:child_process'
import { pipeline } from 'node:stream'
import { fileURLToPath } from 'node:url'

const PROTOCOL_NAME = 'vault-micro-app'
const PROTOCOL_VERSION = 1
const DETERMINISTIC_PORT_MIN = 49152
const DETERMINISTIC_PORT_MAX = 60999
const DETERMINISTIC_PORT_SPAN = DETERMINISTIC_PORT_MAX - DETERMINISTIC_PORT_MIN + 1
const DEFAULT_MAX_FILE_BYTES = 50 * 1024 * 1024
const DEFAULT_LAUNCH_TOKEN_TTL_MS = 60_000
const MAX_PENDING_LAUNCH_TOKENS = 32
const PRIVATE_MARKER = '.vlock-private'
const VAULT_MARKER = '.vlock-vault'
const CUSTOM_API_HEADER = 'x-micro-app'
const WINDOWS_DRIVE_RE = /^[A-Za-z]:/
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/

const MIME_TYPES = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.htm', 'text/html; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.mjs', 'text/javascript; charset=utf-8'],
  ['.cjs', 'text/javascript; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.map', 'application/json; charset=utf-8'],
  ['.txt', 'text/plain; charset=utf-8'],
  ['.md', 'text/markdown; charset=utf-8'],
  ['.csv', 'text/csv; charset=utf-8'],
  ['.tsv', 'text/tab-separated-values; charset=utf-8'],
  ['.xml', 'application/xml; charset=utf-8'],
  ['.yaml', 'application/yaml; charset=utf-8'],
  ['.yml', 'application/yaml; charset=utf-8'],
  ['.svg', 'image/svg+xml'],
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.gif', 'image/gif'],
  ['.webp', 'image/webp'],
  ['.avif', 'image/avif'],
  ['.ico', 'image/x-icon'],
  ['.webm', 'video/webm'],
  ['.ogv', 'video/ogg'],
  ['.ogg', 'audio/ogg'],
  ['.oga', 'audio/ogg'],
  ['.mp4', 'video/mp4'],
  ['.m4a', 'audio/mp4'],
  ['.wav', 'audio/wav'],
  ['.mp3', 'audio/mpeg'],
  ['.flac', 'audio/flac'],
  ['.aac', 'audio/aac'],
  ['.pdf', 'application/pdf'],
  ['.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
  ['.xls', 'application/vnd.ms-excel'],
  ['.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  ['.zip', 'application/zip'],
  ['.wasm', 'application/wasm'],
  ['.woff', 'font/woff'],
  ['.woff2', 'font/woff2'],
  ['.ttf', 'font/ttf'],
  ['.otf', 'font/otf']
])

class HttpError extends Error {
  constructor(status, message, extraHeaders = null) {
    super(message)
    this.status = status
    this.extraHeaders = extraHeaders
  }
}

/**
 * Deterministically maps a canonical directory path into [49152, 60999].
 * @param {string} realRootDir
 * @returns {number}
 */
export function computeDeterministicPort(realRootDir) {
  if (typeof realRootDir !== 'string' || realRootDir.length === 0) {
    throw new Error('realRootDir must be a non-empty string')
  }
  const digest = crypto.createHash('sha256').update(realRootDir, 'utf8').digest()
  return DETERMINISTIC_PORT_MIN + (digest.readUInt32BE(0) % DETERMINISTIC_PORT_SPAN)
}

/**
 * Opens a validated local micro-app loopback URL in the system default browser.
 * @param {string} url
 * @returns {Promise<void>}
 */
export function openInBrowser(url) {
  if (typeof url !== 'string' || url.length === 0 || CONTROL_CHAR_RE.test(url)) {
    return Promise.reject(new Error('Invalid micro-app URL'))
  }
  let parsed
  try {
    parsed = new URL(url)
  } catch {
    return Promise.reject(new Error('Invalid micro-app URL'))
  }
  if (parsed.protocol !== 'http:' || parsed.hostname !== '127.0.0.1') {
    return Promise.reject(new Error('Refusing to open non-loopback URL'))
  }
  if (parsed.username !== '' || parsed.password !== '') {
    return Promise.reject(new Error('Refusing to open URL with credentials'))
  }
  if (!/^\d+$/.test(parsed.port)) {
    return Promise.reject(new Error('Micro-app URL must specify an explicit port'))
  }
  const portNum = Number(parsed.port)
  if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
    return Promise.reject(new Error('Micro-app URL port out of range'))
  }

  let command
  let args
  if (process.platform === 'darwin') {
    command = 'open'
    args = [parsed.href]
  } else if (process.platform === 'win32') {
    command = 'rundll32.exe'
    args = ['url.dll,FileProtocolHandler', parsed.href]
  } else {
    command = 'xdg-open'
    args = [parsed.href]
  }

  return new Promise((resolve, reject) => {
    execFile(command, args, { shell: false, windowsHide: true }, (err) => {
      if (err) reject(err)
      else resolve()
    })
  })
}

function getMimeType(filePath) {
  const ext = path.extname(filePath).toLowerCase()
  return MIME_TYPES.get(ext) ?? 'application/octet-stream'
}

function buildCsp(allowNetwork) {
  const connectSrc = allowNetwork ? "'self' data: blob: https: wss:" : "'self' data: blob:"
  return [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob:",
    "style-src 'self' 'unsafe-inline' blob:",
    "img-src 'self' data: blob:",
    "media-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src ${connectSrc}`,
    "worker-src 'self' blob:",
    "frame-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'"
  ].join('; ')
}

function formatEtag(stat) {
  return `"${stat.size}-${stat.mtimeNs}"`
}

function statMtimeMs(stat) {
  return Number(stat.mtimeNs / 1_000_000n)
}

function timingSafeEqualString(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false
  const bufA = Buffer.from(a, 'utf8')
  const bufB = Buffer.from(b, 'utf8')
  if (bufA.length !== bufB.length) {
    // Compare equal-sized dummy buffers to keep timing uniform on length mismatch.
    crypto.timingSafeEqual(bufA, bufA)
    return false
  }
  return crypto.timingSafeEqual(bufA, bufB)
}

function countHeader(rawHeaders, lowerName) {
  let count = 0
  for (let i = 0; i < rawHeaders.length; i += 2) {
    if (rawHeaders[i].toLowerCase() === lowerName) count += 1
  }
  return count
}

function parseCookieValues(cookieHeader, targetName) {
  if (typeof cookieHeader !== 'string' || cookieHeader.length === 0) return []
  const matches = []
  for (const part of cookieHeader.split(';')) {
    const eqIndex = part.indexOf('=')
    if (eqIndex === -1) continue
    const name = part.slice(0, eqIndex).trim()
    if (name === targetName) {
      matches.push(part.slice(eqIndex + 1).trim())
    }
  }
  return matches
}

function hasEntrySync(dir, name) {
  try {
    fs.lstatSync(path.join(dir, name))
    return true
  } catch (err) {
    if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) return false
    return true
  }
}

async function hasEntry(dir, name) {
  try {
    await fsp.lstat(path.join(dir, name))
    return true
  } catch (err) {
    if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) return false
    return true
  }
}

function isInsideRoot(candidateReal, realRoot) {
  return candidateReal === realRoot || candidateReal.startsWith(realRoot + path.sep)
}

function isBlockedSegment(segment, extraBlockedLower) {
  if (segment.startsWith('.')) return true
  const lower = segment.toLowerCase()
  if (lower.endsWith('.vlock')) return true
  return extraBlockedLower.has(lower)
}

function validateDecodedSegment(segment, extraBlockedLower) {
  if (segment.length === 0) {
    return { status: 400, message: 'Empty path segment is not allowed' }
  }
  if (CONTROL_CHAR_RE.test(segment) || segment.includes('/') || segment.includes('\\')) {
    return { status: 403, message: 'Invalid characters in path segment' }
  }
  if (segment === '.' || segment === '..' || WINDOWS_DRIVE_RE.test(segment)) {
    return { status: 403, message: 'Path traversal is forbidden' }
  }
  if (isBlockedSegment(segment, extraBlockedLower)) {
    return { status: 403, message: 'Access to blocked path is forbidden' }
  }
  return null
}

function parseRawSubpath(rawSubpath, { allowEmpty, extraBlockedLower }) {
  if (CONTROL_CHAR_RE.test(rawSubpath) || rawSubpath.includes('\\')) {
    return { error: new HttpError(403, 'Invalid characters in path') }
  }
  const hasTrailingSlash = rawSubpath.endsWith('/')
  const trimmed = hasTrailingSlash ? rawSubpath.slice(0, -1) : rawSubpath
  if (trimmed.length === 0) {
    if (!allowEmpty) return { error: new HttpError(400, 'Path must not be empty') }
    return { segments: [], relPath: '', hasTrailingSlash }
  }

  const rawSegments = trimmed.split('/')
  const segments = []
  for (const rawSeg of rawSegments) {
    if (rawSeg.length === 0) {
      return { error: new HttpError(400, 'Empty path segment is not allowed') }
    }
    let decoded
    try {
      decoded = decodeURIComponent(rawSeg)
    } catch {
      return { error: new HttpError(400, 'Malformed percent-encoding in path') }
    }
    const invalid = validateDecodedSegment(decoded, extraBlockedLower)
    if (invalid) return { error: new HttpError(invalid.status, invalid.message) }
    segments.push(decoded)
  }

  return { segments, relPath: segments.join('/'), hasTrailingSlash }
}

function parsePlainRelPath(relPath, extraBlockedLower) {
  if (typeof relPath !== 'string' || relPath.length === 0) {
    throw new HttpError(400, 'Entry path must be a non-empty relative path')
  }
  if (
    CONTROL_CHAR_RE.test(relPath) ||
    relPath.startsWith('/') ||
    relPath.endsWith('/') ||
    relPath.includes('\\') ||
    relPath.includes('?') ||
    relPath.includes('#')
  ) {
    throw new HttpError(403, 'Invalid relative entry path')
  }
  const segments = relPath.split('/')
  for (const seg of segments) {
    const invalid = validateDecodedSegment(seg, extraBlockedLower)
    if (invalid) throw new HttpError(invalid.status, invalid.message)
  }
  return { segments, relPath: segments.join('/') }
}

function encodeRelPath(relPath) {
  return relPath
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/')
}

function validateMountRoot(rootDir) {
  if (typeof rootDir !== 'string' || rootDir.trim().length === 0) {
    throw new Error('rootDir must be a non-empty string')
  }
  let realRootDir
  try {
    realRootDir = fs.realpathSync(path.resolve(rootDir))
  } catch (err) {
    throw new Error(`Micro-app root directory does not exist: ${rootDir}`, { cause: err })
  }
  const st = fs.statSync(realRootDir)
  if (!st.isDirectory()) {
    throw new Error(`Micro-app root path is not a directory: ${realRootDir}`)
  }
  if (realRootDir === path.parse(realRootDir).root) {
    throw new Error('Refusing to mount filesystem root as a micro-app')
  }

  const homeResolved = path.resolve(os.homedir())
  let homeReal = homeResolved
  try {
    homeReal = fs.realpathSync(homeResolved)
  } catch {
    // Keep resolved home path when home does not exist in ephemeral environments.
  }
  if (realRootDir === homeResolved || realRootDir === homeReal) {
    throw new Error('Refusing to mount user home directory as a micro-app')
  }

  if (hasEntrySync(realRootDir, VAULT_MARKER)) {
    throw new Error('Refusing to mount a vault root directory containing .vlock-vault')
  }

  let current = realRootDir
  while (true) {
    if (hasEntrySync(current, PRIVATE_MARKER)) {
      throw new Error(`Refusing to mount micro-app inside a ${PRIVATE_MARKER} subtree: ${current}`)
    }
    if (current !== realRootDir && hasEntrySync(current, VAULT_MARKER)) {
      break
    }
    const parent = path.dirname(current)
    if (parent === current) break
    current = parent
  }

  return realRootDir
}

function etagMatchesHeader(headerValue, currentEtag) {
  if (typeof headerValue !== 'string' || headerValue.trim().length === 0) return false
  const trimmed = headerValue.trim()
  if (trimmed === '*') return true
  let inQuote = false
  let token = ''
  const tokens = []
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i]
    if (ch === '"' && trimmed[i - 1] !== '\\') {
      inQuote = !inQuote
      token += ch
    } else if (ch === ',' && !inQuote) {
      tokens.push(token.trim())
      token = ''
    } else {
      token += ch
    }
  }
  if (token.trim().length > 0) tokens.push(token.trim())
  return tokens.some((candidate) => candidate === currentEtag)
}

function parseSingleRange(rangeHeader, totalSize) {
  if (typeof rangeHeader !== 'string' || !rangeHeader.startsWith('bytes=')) return null
  const spec = rangeHeader.slice('bytes='.length).trim()
  // Ignore multi-range requests per RFC 9110 §14.1.2 (serve full 200).
  if (spec.includes(',')) return null
  const match = /^(\d*)-(\d*)$/.exec(spec)
  if (!match) return null
  const [, rawStart, rawEnd] = match
  if (rawStart === '' && rawEnd === '') return null
  if (totalSize === 0) return { unsatisfiable: true }

  if (rawStart === '') {
    const suffix = Number(rawEnd)
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return { unsatisfiable: true }
    const length = Math.min(suffix, totalSize)
    return { start: totalSize - length, end: totalSize - 1 }
  }

  const start = Number(rawStart)
  if (!Number.isSafeInteger(start) || start >= totalSize) return { unsatisfiable: true }

  if (rawEnd === '') {
    return { start, end: totalSize - 1 }
  }

  const end = Number(rawEnd)
  if (!Number.isSafeInteger(end) || end < start) return { unsatisfiable: true }
  return { start, end: Math.min(end, totalSize - 1) }
}

function applyBaseHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
  res.setHeader('Referrer-Policy', 'no-referrer')
  res.setHeader('Cache-Control', 'no-store')
}

function applyHtmlSecurityHeaders(res, csp) {
  res.setHeader('X-Frame-Options', 'DENY')
  res.setHeader('Content-Security-Policy', csp)
}

function sendJson(res, status, payload, extraHeaders = null) {
  if (res.headersSent || res.destroyed) return
  applyBaseHeaders(res)
  if (extraHeaders) {
    for (const [k, v] of Object.entries(extraHeaders)) res.setHeader(k, v)
  }
  const body = Buffer.from(JSON.stringify(payload), 'utf8')
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Content-Length', String(body.length))
  res.writeHead(status)
  res.end(body)
}

function sendError(res, status, message, extraHeaders = null) {
  sendJson(res, status, { error: message }, extraHeaders)
}

function sendConnectionCloseError(res, req, status, message) {
  if (res.headersSent || res.destroyed) return
  applyBaseHeaders(res)
  res.setHeader('Connection', 'close')
  const body = Buffer.from(JSON.stringify({ error: message }), 'utf8')
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Content-Length', String(body.length))
  res.on('finish', () => {
    res.socket?.end()
  })
  res.writeHead(status)
  res.end(body)
  req.pause()
}

async function resolveExistingForRead(realRoot, segments) {
  if (await hasEntry(realRoot, PRIVATE_MARKER)) {
    throw new HttpError(403, `Access inside ${PRIVATE_MARKER} directory is forbidden`)
  }
  let current = realRoot
  let stat = await fsp.lstat(realRoot, { bigint: true })

  for (let i = 0; i < segments.length; i += 1) {
    current = path.join(current, segments[i])
    try {
      stat = await fsp.lstat(current, { bigint: true })
    } catch (err) {
      if (err && err.code === 'ENOENT') return { exists: false }
      if (err && err.code === 'ENOTDIR') {
        throw new HttpError(400, 'Parent path is not a directory')
      }
      throw err
    }
    if (stat.isSymbolicLink()) {
      throw new HttpError(403, 'Symlinks are forbidden')
    }
    if (stat.isDirectory() && (await hasEntry(current, PRIVATE_MARKER))) {
      throw new HttpError(403, `Access inside ${PRIVATE_MARKER} directory is forbidden`)
    }
  }

  const realTarget = await fsp.realpath(current)
  if (!isInsideRoot(realTarget, realRoot)) {
    throw new HttpError(403, 'Path escapes micro-app root')
  }
  return { exists: true, absPath: realTarget, stat }
}

async function assertExistingAncestorsSafe(realRoot, segments) {
  if (await hasEntry(realRoot, PRIVATE_MARKER)) {
    throw new HttpError(403, `Access inside ${PRIVATE_MARKER} directory is forbidden`)
  }
  let current = realRoot
  for (let i = 0; i < segments.length; i += 1) {
    current = path.join(current, segments[i])
    let st
    try {
      st = await fsp.lstat(current, { bigint: true })
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        return { existingCount: i, leafExists: false, leafStat: null }
      }
      if (err && err.code === 'ENOTDIR') {
        throw new HttpError(400, 'Parent path is not a directory')
      }
      throw err
    }
    if (st.isSymbolicLink()) {
      throw new HttpError(403, 'Symlinks are forbidden')
    }
    const realCurrent = await fsp.realpath(current)
    if (!isInsideRoot(realCurrent, realRoot)) {
      throw new HttpError(403, 'Path escapes micro-app root')
    }
    if (i < segments.length - 1) {
      if (!st.isDirectory()) {
        throw new HttpError(400, 'Parent path is not a directory')
      }
      if (await hasEntry(realCurrent, PRIVATE_MARKER)) {
        throw new HttpError(403, `Access inside ${PRIVATE_MARKER} directory is forbidden`)
      }
    } else {
      if (st.isDirectory() && (await hasEntry(realCurrent, PRIVATE_MARKER))) {
        throw new HttpError(403, `Access inside ${PRIVATE_MARKER} directory is forbidden`)
      }
      return { existingCount: segments.length, leafExists: true, leafStat: st }
    }
  }
  return { existingCount: segments.length, leafExists: false, leafStat: null }
}

async function ensureDirectoriesSafe(realRoot, dirSegments) {
  if (await hasEntry(realRoot, PRIVATE_MARKER)) {
    throw new HttpError(403, `Access inside ${PRIVATE_MARKER} directory is forbidden`)
  }
  let current = realRoot
  let lastCreated = false
  for (let i = 0; i < dirSegments.length; i += 1) {
    current = path.join(current, dirSegments[i])
    let createdThis = false
    try {
      await fsp.mkdir(current)
      createdThis = true
    } catch (err) {
      if (!err || err.code !== 'EEXIST') throw err
    }
    const st = await fsp.lstat(current, { bigint: true })
    if (st.isSymbolicLink()) {
      throw new HttpError(403, 'Symlinks are forbidden')
    }
    if (!st.isDirectory()) {
      throw new HttpError(409, 'Path collides with an existing file')
    }
    const realCurrent = await fsp.realpath(current)
    if (!isInsideRoot(realCurrent, realRoot)) {
      throw new HttpError(403, 'Path escapes micro-app root')
    }
    if (await hasEntry(realCurrent, PRIVATE_MARKER)) {
      throw new HttpError(403, `Access inside ${PRIVATE_MARKER} directory is forbidden`)
    }
    lastCreated = createdThis
  }
  return { dirPath: current, created: lastCreated }
}

function listenOnce(server, port) {
  return new Promise((resolve, reject) => {
    const onError = (err) => {
      server.removeListener('listening', onListening)
      reject(err)
    }
    const onListening = () => {
      server.removeListener('error', onError)
      resolve()
    }
    server.once('error', onError)
    server.once('listening', onListening)
    server.listen(port, '127.0.0.1')
  })
}

/**
 * Starts a hardened localhost Vault Micro-App Protocol v1 server.
 */
export async function createVaultMicroAppServer({
  rootDir,
  entry = 'index.html',
  port,
  deterministicPort = true,
  maxFileBytes = DEFAULT_MAX_FILE_BYTES,
  allowNetwork = false,
  launchTokenTtlMs = DEFAULT_LAUNCH_TOKEN_TTL_MS,
  extraBlockedSegments = [],
  onActivity
} = {}) {
  const realRootDir = validateMountRoot(rootDir)
  if (!Number.isSafeInteger(maxFileBytes) || maxFileBytes <= 0) {
    throw new Error('maxFileBytes must be a positive safe integer')
  }
  if (!Number.isFinite(launchTokenTtlMs) || launchTokenTtlMs <= 0) {
    throw new Error('launchTokenTtlMs must be a positive finite number')
  }
  if (port !== undefined && (!Number.isInteger(port) || port < 0 || port > 65535)) {
    throw new Error('port must be an integer between 0 and 65535')
  }
  if (!Array.isArray(extraBlockedSegments)) {
    throw new Error('extraBlockedSegments must be an array of strings')
  }

  const extraBlockedLower = new Set(
    extraBlockedSegments.filter((s) => typeof s === 'string' && s.length > 0).map((s) => s.toLowerCase())
  )
  const normalizedEntry = parsePlainRelPath(entry, extraBlockedLower).relPath
  const networkEnabled = Boolean(allowNetwork)
  const cspHeader = buildCsp(networkEnabled)
  const sessionToken = crypto.randomBytes(32).toString('base64url')
  const pendingTokens = new Map()
  const pathLocks = new Map()

  let actualPort = 0
  let expectedHost = ''
  let origin = ''
  let cookieName = ''

  function pruneExpiredTokens(now) {
    for (const [token, info] of pendingTokens) {
      if (now >= info.expiresAt) pendingTokens.delete(token)
    }
  }

  async function withPathLock(lockKey, fn) {
    const previous = pathLocks.get(lockKey) ?? Promise.resolve()
    let release
    const current = new Promise((resolve) => {
      release = resolve
    })
    const chained = previous.then(() => current)
    pathLocks.set(lockKey, chained)
    await previous
    try {
      return await fn()
    } finally {
      release()
      if (pathLocks.get(lockKey) === chained) {
        pathLocks.delete(lockKey)
      }
    }
  }

  function notifyActivity() {
    if (typeof onActivity !== 'function') return
    try {
      onActivity()
    } catch {
      // Never let activity callbacks break HTTP responses.
    }
  }

  function pipeFileToResponse(res, absPath, streamOptions) {
    const stream = fs.createReadStream(absPath, streamOptions)
    pipeline(stream, res, (err) => {
      if (!err) return
      if (!res.headersSent) {
        sendError(res, 500, 'Failed to read file')
      } else if (!res.destroyed) {
        res.destroy()
      }
    })
  }

  function serveFile(req, res, absPath, stat, { includeMtimeHeader = false } = {}) {
    const totalSize = Number(stat.size)
    const etag = formatEtag(stat)
    const contentType = getMimeType(absPath)

    applyBaseHeaders(res)
    if (contentType.startsWith('text/html')) {
      applyHtmlSecurityHeaders(res, cspHeader)
    }
    res.setHeader('Content-Type', contentType)
    res.setHeader('ETag', etag)
    res.setHeader('Last-Modified', new Date(statMtimeMs(stat)).toUTCString())
    res.setHeader('Accept-Ranges', 'bytes')
    if (includeMtimeHeader) {
      res.setHeader('X-Micro-App-Mtime-Ms', String(statMtimeMs(stat)))
    }

    if (req.method === 'HEAD') {
      res.setHeader('Content-Length', String(totalSize))
      res.writeHead(200)
      res.end()
      return
    }

    const rangeHeader = req.headers.range
    if (typeof rangeHeader === 'string') {
      const range = parseSingleRange(rangeHeader, totalSize)
      if (range && range.unsatisfiable) {
        res.setHeader('Content-Range', `bytes */${totalSize}`)
        res.setHeader('Content-Length', '0')
        res.writeHead(416)
        res.end()
        return
      }
      if (range) {
        const length = range.end - range.start + 1
        res.setHeader('Content-Range', `bytes ${range.start}-${range.end}/${totalSize}`)
        res.setHeader('Content-Length', String(length))
        res.writeHead(206)
        pipeFileToResponse(res, absPath, { start: range.start, end: range.end })
        return
      }
    }

    res.setHeader('Content-Length', String(totalSize))
    res.writeHead(200)
    if (totalSize === 0) {
      res.end()
      return
    }
    pipeFileToResponse(res, absPath)
  }

  async function handleLaunch(req, res, searchParams) {
    if (req.method !== 'GET') {
      sendError(res, 405, 'Method not allowed')
      return
    }
    const tokens = searchParams.getAll('token')
    const rawToken = tokens.length === 1 ? tokens[0] : ''
    const now = Date.now()
    pruneExpiredTokens(now)

    let matchedToken = null
    for (const [candidate, info] of pendingTokens) {
      if (info.expiresAt > now && timingSafeEqualString(rawToken, candidate)) {
        matchedToken = candidate
      }
    }
    if (matchedToken === null) {
      sendError(res, 403, 'Invalid or expired launch token')
      return
    }
    // Single-use: consume token before validating optional entry.
    pendingTokens.delete(matchedToken)

    const entries = searchParams.getAll('entry')
    if (entries.length > 1) {
      sendError(res, 400, 'Duplicate entry parameter')
      return
    }
    let targetEntry = normalizedEntry
    if (entries.length === 1) {
      targetEntry = parsePlainRelPath(entries[0], extraBlockedLower).relPath
    }

    applyBaseHeaders(res)
    res.setHeader(
      'Set-Cookie',
      `${cookieName}=${sessionToken}; HttpOnly; SameSite=Strict; Path=/`
    )
    res.setHeader('Location', `/${encodeRelPath(targetEntry)}`)
    res.setHeader('Content-Length', '0')
    res.writeHead(302)
    res.end()
  }

  async function handleListDirectory(res, absPath, relPath) {
    if (await hasEntry(absPath, PRIVATE_MARKER)) {
      throw new HttpError(403, `Access inside ${PRIVATE_MARKER} directory is forbidden`)
    }
    const dirents = await fsp.readdir(absPath, { withFileTypes: true })
    const entries = []
    for (const dirent of dirents) {
      if (isBlockedSegment(dirent.name, extraBlockedLower)) continue
      if (dirent.isSymbolicLink()) continue
      let childStat
      try {
        childStat = await fsp.lstat(path.join(absPath, dirent.name), { bigint: true })
      } catch (err) {
        if (err && err.code === 'ENOENT') continue
        throw err
      }
      if (childStat.isSymbolicLink()) continue
      if (childStat.isFile()) {
        entries.push({
          name: dirent.name,
          kind: 'file',
          size: Number(childStat.size),
          mtimeMs: statMtimeMs(childStat)
        })
      } else if (childStat.isDirectory()) {
        entries.push({
          name: dirent.name,
          kind: 'directory',
          size: 0,
          mtimeMs: statMtimeMs(childStat)
        })
      }
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    sendJson(res, 200, { path: relPath, entries })
  }

  async function handlePutFile(req, res, parsed) {
    if (parsed.segments.length === 0 || parsed.hasTrailingSlash) {
      sendError(res, 400, 'PUT target must be a file path')
      return
    }
    const { segments, relPath } = parsed
    const contentLengthHeader = req.headers['content-length']
    if (typeof contentLengthHeader === 'string' && /^\d+$/.test(contentLengthHeader.trim())) {
      const declaredLength = Number(contentLengthHeader.trim())
      if (declaredLength > maxFileBytes) {
        sendConnectionCloseError(res, req, 413, 'File exceeds maximum allowed size')
        return
      }
    }

    const ifNoneMatchRaw = req.headers['if-none-match']
    const ifNoneMatchStar = typeof ifNoneMatchRaw === 'string' && ifNoneMatchRaw.trim() === '*'
    const ifMatchRaw = req.headers['if-match']
    const hasIfMatch = typeof ifMatchRaw === 'string'

    const preCheck = await assertExistingAncestorsSafe(realRootDir, segments)
    if (preCheck.leafExists) {
      if (preCheck.leafStat.isDirectory()) {
        throw new HttpError(409, 'Target path is a directory')
      }
      if (ifNoneMatchStar) {
        sendConnectionCloseError(res, req, 412, 'Precondition failed: file already exists')
        return
      }
      if (hasIfMatch && !etagMatchesHeader(ifMatchRaw, formatEtag(preCheck.leafStat))) {
        sendConnectionCloseError(res, req, 412, 'Precondition failed: ETag mismatch')
        return
      }
      if (typeof ifNoneMatchRaw === 'string' && !ifNoneMatchStar) {
        if (etagMatchesHeader(ifNoneMatchRaw, formatEtag(preCheck.leafStat))) {
          sendConnectionCloseError(res, req, 412, 'Precondition failed: ETag matches')
          return
        }
      }
    } else if (hasIfMatch) {
      sendConnectionCloseError(res, req, 412, 'Precondition failed: target file does not exist')
      return
    }

    const parentSegments = segments.slice(0, -1)
    const fileName = segments[segments.length - 1]
    const { dirPath } = await ensureDirectoriesSafe(realRootDir, parentSegments)
    const targetAbs = path.join(dirPath, fileName)
    const tmpPath = path.join(
      dirPath,
      `.micro-app-tmp-${process.pid}-${crypto.randomBytes(12).toString('hex')}`
    )

    let fileHandle = null
    let committed = false
    let overflowed = false
    let bytesWritten = 0

    try {
      fileHandle = await fsp.open(tmpPath, 'wx')
      for await (const chunk of req) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        if (bytesWritten + buf.length > maxFileBytes) {
          overflowed = true
          break
        }
        let offset = 0
        while (offset < buf.length) {
          const { bytesWritten: written } = await fileHandle.write(buf, offset, buf.length - offset)
          offset += written
        }
        bytesWritten += buf.length
      }

      if (overflowed) {
        await fileHandle.close()
        fileHandle = null
        await fsp.unlink(tmpPath).catch(() => {})
        sendConnectionCloseError(res, req, 413, 'File exceeds maximum allowed size')
        return
      }

      if (!req.complete) {
        throw new HttpError(400, 'Incomplete upload stream')
      }

      await fileHandle.sync()
      await fileHandle.close()
      fileHandle = null

      const result = await withPathLock(targetAbs, async () => {
        if (await hasEntry(dirPath, PRIVATE_MARKER)) {
          throw new HttpError(403, `Access inside ${PRIVATE_MARKER} directory is forbidden`)
        }
        let currentStat = null
        try {
          currentStat = await fsp.lstat(targetAbs, { bigint: true })
        } catch (err) {
          if (!err || err.code !== 'ENOENT') throw err
        }
        if (currentStat) {
          if (currentStat.isSymbolicLink()) {
            throw new HttpError(403, 'Symlinks are forbidden')
          }
          if (currentStat.isDirectory()) {
            throw new HttpError(409, 'Target path is a directory')
          }
        }
        const existed = currentStat !== null

        if (ifNoneMatchStar) {
          try {
            await fsp.link(tmpPath, targetAbs)
          } catch (err) {
            if (err && err.code === 'EEXIST') {
              throw new HttpError(412, 'Precondition failed: file already exists')
            }
            throw err
          }
          committed = true
          await fsp.unlink(tmpPath).catch(() => {})
        } else {
          if (hasIfMatch) {
            if (!existed || !etagMatchesHeader(ifMatchRaw, formatEtag(currentStat))) {
              throw new HttpError(412, 'Precondition failed: ETag mismatch')
            }
          }
          if (typeof ifNoneMatchRaw === 'string' && existed) {
            if (etagMatchesHeader(ifNoneMatchRaw, formatEtag(currentStat))) {
              throw new HttpError(412, 'Precondition failed: ETag matches')
            }
          }
          await fsp.rename(tmpPath, targetAbs)
          committed = true
        }

        const finalStat = await fsp.lstat(targetAbs, { bigint: true })
        return { existed, finalStat }
      })

      const etag = formatEtag(result.finalStat)
      const mtimeMs = statMtimeMs(result.finalStat)
      sendJson(
        res,
        result.existed ? 200 : 201,
        {
          path: relPath,
          size: Number(result.finalStat.size),
          mtimeMs,
          etag
        },
        {
          ETag: etag,
          'X-Micro-App-Mtime-Ms': String(mtimeMs)
        }
      )
    } finally {
      if (fileHandle) {
        await fileHandle.close().catch(() => {})
      }
      if (!committed) {
        await fsp.unlink(tmpPath).catch(() => {})
      }
    }
  }

  async function handleMkdir(res, parsed, searchParams) {
    if (searchParams.get('mkdir') !== '1') {
      throw new HttpError(400, 'POST to /_fs requires ?mkdir=1')
    }
    if (parsed.segments.length === 0) {
      sendJson(res, 200, { path: '', created: false })
      return
    }
    await assertExistingAncestorsSafe(realRootDir, parsed.segments)
    const { created } = await ensureDirectoriesSafe(realRootDir, parsed.segments)
    sendJson(res, created ? 201 : 200, { path: parsed.relPath, created })
  }

  async function handleDelete(req, res, parsed) {
    if (parsed.segments.length === 0) {
      throw new HttpError(400, 'Refusing to delete micro-app root directory')
    }
    const resolved = await resolveExistingForRead(realRootDir, parsed.segments)
    if (!resolved.exists) {
      throw new HttpError(404, 'Not found')
    }

    const ifMatchRaw = req.headers['if-match']
    await withPathLock(resolved.absPath, async () => {
      let currentStat
      try {
        currentStat = await fsp.lstat(resolved.absPath, { bigint: true })
      } catch (err) {
        if (err && err.code === 'ENOENT') throw new HttpError(404, 'Not found')
        throw err
      }
      if (currentStat.isSymbolicLink()) {
        throw new HttpError(403, 'Symlinks are forbidden')
      }
      if (currentStat.isDirectory()) {
        if (await hasEntry(resolved.absPath, PRIVATE_MARKER)) {
          throw new HttpError(403, `Access inside ${PRIVATE_MARKER} directory is forbidden`)
        }
        try {
          await fsp.rmdir(resolved.absPath)
        } catch (err) {
          if (err && (err.code === 'ENOTEMPTY' || err.code === 'EEXIST')) {
            throw new HttpError(409, 'Directory is not empty')
          }
          throw err
        }
      } else if (currentStat.isFile()) {
        if (typeof ifMatchRaw === 'string' && !etagMatchesHeader(ifMatchRaw, formatEtag(currentStat))) {
          throw new HttpError(412, 'Precondition failed: ETag mismatch')
        }
        await fsp.unlink(resolved.absPath)
      } else {
        throw new HttpError(403, 'Unsupported file type')
      }
    })

    sendJson(res, 200, { deleted: true, path: parsed.relPath })
  }

  async function handleFs(req, res, rawPathname, searchParams) {
    const rawSubpath = rawPathname === '/_fs' ? '' : rawPathname.slice('/_fs/'.length)
    const parsed = parseRawSubpath(rawSubpath, { allowEmpty: true, extraBlockedLower })
    if (parsed.error) throw parsed.error

    if (req.method === 'GET') {
      const resolved = await resolveExistingForRead(realRootDir, parsed.segments)
      if (!resolved.exists) throw new HttpError(404, 'Not found')
      const isListRequest =
        parsed.hasTrailingSlash || searchParams.get('list') === '1' || parsed.segments.length === 0
      if (resolved.stat.isDirectory()) {
        await handleListDirectory(res, resolved.absPath, parsed.relPath)
        return
      }
      if (isListRequest) {
        throw new HttpError(400, 'Target path is not a directory')
      }
      if (!resolved.stat.isFile()) {
        throw new HttpError(403, 'Unsupported file type')
      }
      serveFile(req, res, resolved.absPath, resolved.stat, { includeMtimeHeader: true })
      return
    }

    if (req.method === 'HEAD') {
      if (parsed.segments.length === 0 || parsed.hasTrailingSlash) {
        throw new HttpError(400, 'HEAD target must be a file path')
      }
      const resolved = await resolveExistingForRead(realRootDir, parsed.segments)
      if (!resolved.exists) throw new HttpError(404, 'Not found')
      if (!resolved.stat.isFile()) throw new HttpError(400, 'Target path is not a file')
      serveFile(req, res, resolved.absPath, resolved.stat, { includeMtimeHeader: true })
      return
    }

    if (req.method === 'PUT') {
      await handlePutFile(req, res, parsed)
      return
    }

    if (req.method === 'POST') {
      await handleMkdir(res, parsed, searchParams)
      return
    }

    if (req.method === 'DELETE') {
      await handleDelete(req, res, parsed)
      return
    }

    throw new HttpError(405, 'Method not allowed')
  }

  async function handleRequest(req, res) {
    try {
      // 1. Strict Host header validation (blocks DNS rebinding).
      if (countHeader(req.rawHeaders, 'host') !== 1 || req.headers.host !== expectedHost) {
        sendError(res, 403, 'Forbidden')
        return
      }

      // 2. Reject duplicate security headers.
      for (const h of ['origin', 'sec-fetch-site', 'sec-fetch-mode', CUSTOM_API_HEADER]) {
        if (countHeader(req.rawHeaders, h) > 1) {
          sendError(res, 403, 'Forbidden')
          return
        }
      }

      // 3. Strict Origin check (when present).
      const reqOrigin = req.headers.origin
      if (reqOrigin !== undefined && reqOrigin !== origin) {
        sendError(res, 403, 'Forbidden')
        return
      }

      // 4. Reject OPTIONS preflight with 405 and zero CORS headers.
      if (req.method === 'OPTIONS') {
        sendError(res, 405, 'Method not allowed')
        return
      }

      // 5. Parse raw request target without letting URL() collapse traversal segments.
      const rawUrl = req.url ?? ''
      if (!rawUrl.startsWith('/') || rawUrl.startsWith('//') || CONTROL_CHAR_RE.test(rawUrl)) {
        sendError(res, 400, 'Invalid request target')
        return
      }
      const hashIndex = rawUrl.indexOf('#')
      const cleanedUrl = hashIndex === -1 ? rawUrl : rawUrl.slice(0, hashIndex)
      const qIndex = cleanedUrl.indexOf('?')
      const rawPathname = qIndex === -1 ? cleanedUrl : cleanedUrl.slice(0, qIndex)
      const rawSearch = qIndex === -1 ? '' : cleanedUrl.slice(qIndex + 1)
      const searchParams = new URLSearchParams(rawSearch)

      // 6. Launch bootstrap endpoint (Host + single-use token only).
      if (rawPathname === '/_micro_app/launch') {
        await handleLaunch(req, res, searchParams)
        return
      }

      // 7. Session cookie authentication for all non-launch requests.
      const cookieValues = parseCookieValues(req.headers.cookie, cookieName)
      let cookieValid = false
      for (const value of cookieValues) {
        if (timingSafeEqualString(value, sessionToken)) cookieValid = true
      }
      if (!cookieValid) {
        sendError(res, 403, 'Forbidden')
        return
      }

      // 8. Route classification & Sec-Fetch-Site / X-Micro-App enforcement.
      const isApi =
        rawPathname === '/_micro_app/info' ||
        rawPathname === '/_fs' ||
        rawPathname.startsWith('/_fs/')
      const isOtherControl = !isApi && rawPathname.startsWith('/_micro_app/')
      const secFetchSite = req.headers['sec-fetch-site']
      const secFetchMode = req.headers['sec-fetch-mode']

      if (isApi || isOtherControl) {
        if (secFetchSite !== undefined && secFetchSite !== 'same-origin') {
          sendError(res, 403, 'Forbidden')
          return
        }
        if (isApi && req.headers[CUSTOM_API_HEADER] !== '1') {
          sendError(res, 403, 'Forbidden')
          return
        }
      } else if (secFetchSite !== undefined) {
        const allowNone =
          secFetchSite === 'none' && (secFetchMode === undefined || secFetchMode === 'navigate')
        if (secFetchSite !== 'same-origin' && !allowNone) {
          sendError(res, 403, 'Forbidden')
          return
        }
      }

      notifyActivity()

      // 9. Dispatch control, FS API, and static routes.
      if (rawPathname === '/_micro_app/info') {
        if (req.method !== 'GET') {
          sendError(res, 405, 'Method not allowed')
          return
        }
        sendJson(res, 200, {
          protocol: PROTOCOL_NAME,
          version: PROTOCOL_VERSION,
          rootName: path.basename(realRootDir),
          entry: normalizedEntry,
          maxFileBytes,
          allowNetwork: networkEnabled,
          capabilities: { read: true, write: true, delete: true, list: true, mkdir: true }
        })
        return
      }

      if (isOtherControl) {
        sendError(res, 404, 'Not found')
        return
      }

      if (isApi) {
        await handleFs(req, res, rawPathname, searchParams)
        return
      }

      if (req.method !== 'GET' && req.method !== 'HEAD') {
        sendError(res, 405, 'Method not allowed')
        return
      }

      const segments =
        rawPathname === '/'
          ? normalizedEntry.split('/')
          : (() => {
              const parsed = parseRawSubpath(rawPathname.slice(1), {
                allowEmpty: false,
                extraBlockedLower
              })
              if (parsed.error) throw parsed.error
              if (parsed.hasTrailingSlash) return null
              return parsed.segments
            })()

      if (segments === null) {
        sendError(res, 404, 'Not found')
        return
      }

      const resolved = await resolveExistingForRead(realRootDir, segments)
      if (!resolved.exists || !resolved.stat.isFile()) {
        sendError(res, 404, 'Not found')
        return
      }

      serveFile(req, res, resolved.absPath, resolved.stat)
    } catch (err) {
      if (err instanceof HttpError) {
        sendError(res, err.status, err.message, err.extraHeaders)
        return
      }
      sendError(res, 500, 'Internal server error')
    }
  }

  const server = http.createServer((req, res) => {
    void handleRequest(req, res)
  })

  if (port !== undefined) {
    await listenOnce(server, port)
  } else if (deterministicPort) {
    const candidate = computeDeterministicPort(realRootDir)
    try {
      await listenOnce(server, candidate)
    } catch (err) {
      if (err && err.code === 'EADDRINUSE') {
        await listenOnce(server, 0)
      } else {
        throw err
      }
    }
  } else {
    await listenOnce(server, 0)
  }

  const address = server.address()
  if (!address || typeof address === 'string') {
    server.close()
    throw new Error('Failed to bind micro-app HTTP server port')
  }
  actualPort = address.port
  expectedHost = `127.0.0.1:${actualPort}`
  origin = `http://${expectedHost}`
  cookieName = `__micro_app_session_${actualPort}`

  let closePromise = null

  return {
    rootDir: realRootDir,
    entry: normalizedEntry,
    port: actualPort,
    origin,
    cookieName,
    allowNetwork: networkEnabled,
    maxFileBytes,
    createLaunchUrl(entryOverride) {
      const now = Date.now()
      pruneExpiredTokens(now)
      while (pendingTokens.size >= MAX_PENDING_LAUNCH_TOKENS) {
        const oldestKey = pendingTokens.keys().next().value
        if (oldestKey === undefined) break
        pendingTokens.delete(oldestKey)
      }
      const token = crypto.randomBytes(32).toString('base64url')
      pendingTokens.set(token, { expiresAt: now + launchTokenTtlMs })

      let url = `${origin}/_micro_app/launch?token=${encodeURIComponent(token)}`
      if (entryOverride !== undefined) {
        const validated = parsePlainRelPath(entryOverride, extraBlockedLower).relPath
        url += `&entry=${encodeURIComponent(validated)}`
      }
      return url
    },
    close() {
      if (closePromise) return closePromise
      pendingTokens.clear()
      closePromise = new Promise((resolve) => {
        server.close(() => resolve())
        server.closeIdleConnections?.()
        server.closeAllConnections?.()
      })
      return closePromise
    }
  }
}

function parseCliArgs(argv) {
  let rootDir = null
  let entry = 'index.html'
  let port
  let deterministicPort = true
  let shouldOpen = false
  let allowNetwork = false
  let maxFileMb = 50

  const requireValue = (flag, index) => {
    const val = argv[index + 1]
    if (val === undefined || val.startsWith('--')) {
      throw new Error(`Missing value for ${flag}`)
    }
    return val
  }

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--help' || arg === '-h') {
      return { help: true }
    }
    if (arg === '--entry') {
      entry = requireValue(arg, i)
      i += 1
    } else if (arg === '--port') {
      const raw = requireValue(arg, i)
      if (!/^\d+$/.test(raw)) throw new Error(`Invalid port number: ${raw}`)
      port = Number(raw)
      if (!Number.isInteger(port) || port < 0 || port > 65535) {
        throw new Error(`Port out of range (0-65535): ${raw}`)
      }
      i += 1
    } else if (arg === '--ephemeral') {
      deterministicPort = false
    } else if (arg === '--open') {
      shouldOpen = true
    } else if (arg === '--allow-network') {
      allowNetwork = true
    } else if (arg === '--max-file-mb') {
      const raw = requireValue(arg, i)
      const parsed = Number(raw)
      if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 1024) {
        throw new Error(`Invalid --max-file-mb value (must be > 0 and <= 1024): ${raw}`)
      }
      maxFileMb = parsed
      i += 1
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}`)
    } else if (rootDir === null) {
      rootDir = arg
    } else {
      throw new Error(`Unexpected extra argument: ${arg}`)
    }
  }

  if (rootDir === null) {
    throw new Error('Missing required <dir> argument')
  }

  return {
    help: false,
    rootDir,
    entry,
    port,
    deterministicPort,
    shouldOpen,
    allowNetwork,
    maxFileBytes: Math.round(maxFileMb * 1024 * 1024)
  }
}

function isDirectExecution() {
  if (!process.argv[1]) return false
  try {
    return fs.realpathSync(path.resolve(process.argv[1])) === fs.realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
  }
}

function printUsage() {
  process.stdout.write(
    [
      'Usage: node vault-micro-app-server.mjs <dir> [options]',
      '',
      'Options:',
      '  --entry <relPath>     Entry HTML file relative to <dir> (default: index.html)',
      '  --port <n>            Explicit port on 127.0.0.1 (fails if busy)',
      '  --ephemeral           Always bind an OS-assigned ephemeral port',
      '  --open                Open a single-use launch URL in the default browser',
      '  --allow-network       Allow outbound https:/wss: in CSP connect-src',
      '  --max-file-mb <n>     Maximum file write size in MiB (default: 50)',
      '  -h, --help            Show this help text'
    ].join('\n') + '\n'
  )
}

async function runCli() {
  let opts
  try {
    opts = parseCliArgs(process.argv.slice(2))
  } catch (err) {
    process.stderr.write(`Error: ${err.message}\n`)
    printUsage()
    process.exit(2)
  }
  if (opts.help) {
    printUsage()
    return
  }

  const instance = await createVaultMicroAppServer({
    rootDir: opts.rootDir,
    entry: opts.entry,
    port: opts.port,
    deterministicPort: opts.deterministicPort,
    allowNetwork: opts.allowNetwork,
    maxFileBytes: opts.maxFileBytes
  })

  process.stdout.write(
    `Vault Micro-App serving ${instance.rootDir} (entry: ${instance.entry})\n` +
      `Origin: ${instance.origin}\n` +
      `Network CSP: ${instance.allowNetwork ? 'https:/wss: enabled' : 'offline-only'}\n` +
      `Max file size: ${Math.round(instance.maxFileBytes / (1024 * 1024))} MiB\n`
  )

  const launchUrl = instance.createLaunchUrl()
  if (opts.shouldOpen) {
    await openInBrowser(launchUrl)
    process.stdout.write('Opened launch URL in default browser.\n')
  } else {
    process.stdout.write(`Launch URL (single-use, 60s TTL): ${launchUrl}\n`)
  }

  let shuttingDown = false
  const shutdown = async () => {
    if (shuttingDown) return
    shuttingDown = true
    await instance.close()
    process.exit(0)
  }
  process.on('SIGINT', () => void shutdown())
  process.on('SIGTERM', () => void shutdown())
}

if (isDirectExecution()) {
  runCli().catch((err) => {
    process.stderr.write(`Error: ${err?.message ?? err}\n`)
    process.exit(1)
  })
}
