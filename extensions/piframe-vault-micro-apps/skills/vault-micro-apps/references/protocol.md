# Vault Micro-App Protocol v1 — Specification

This document defines the normative **Vault Micro-App Protocol v1** (`"vault-micro-app"`, version `1`) for running local, zero-build HTML/JS micro-apps against a scoped directory on `127.0.0.1` without exposing the wider vault or opening cross-origin/CSRF vulnerabilities.

Reference implementation: [`../scripts/vault-micro-app-server.mjs`](../scripts/vault-micro-app-server.mjs) (zero-dependency Node.js ESM library and CLI).

---

## 1. Reserved URL Prefixes

| Path Prefix | Role |
| --- | --- |
| `/_micro_app/*` | Server bootstrap and capability discovery (`/_micro_app/launch`, `/_micro_app/info`). Any other `/_micro_app/*` path returns `404`. |
| `/_fs` and `/_fs/*` | Scoped filesystem REST API (`GET`, `HEAD`, `PUT`, `POST ?mkdir=1`, `DELETE`). |
| `/<relPath>` | Static file serving relative to the mounted micro-app root directory. `/` maps to the server's configured `entry` file (default `index.html`). Directories do NOT auto-list on static routes (`404`). |

---

## 2. Network Binding & Port Selection

- **Loopback bind address:** Servers MUST bind strictly to `127.0.0.1` (never `0.0.0.0` or wildcard IPv6).
- **Per-app origin isolation:** Each mounted micro-app root directory gets its own `127.0.0.1:<port>` origin so browser cookies, `localStorage`, and media/microphone permissions stay isolated per app.
- **Port selection:**
  - **Deterministic-if-free (default):** Hash the canonical `realpath` of `rootDir` with SHA-256 and map the big-endian `uint32` prefix into the dynamic port range `49152–60999` (`49152 + (u32 % 11848)`). If that port fails with `EADDRINUSE`, fall back automatically to OS-assigned ephemeral port `0`. Reusing the same port across restarts lets browsers preserve per-app microphone/camera permissions.
  - **Explicit (`--port <n>`):** Bind `<n>` and fail fast if unavailable.
  - **Ephemeral (`--ephemeral`):** Always bind port `0`.

---

## 3. Security & Authentication Contract

### 3.1 `Host`, `Origin`, `Sec-Fetch-Site`, and CORS
1. **Exact `Host` header:** Every request MUST carry exactly one `Host` header equal to `127.0.0.1:<actualPort>`. Any mismatch (including `localhost:<port>` or external domains) MUST return `403 Forbidden`. (Blocks DNS rebinding.)
2. **No duplicate security headers:** Reject requests with duplicate `Origin`, `Sec-Fetch-Site`, `Sec-Fetch-Mode`, or `X-Micro-App` headers (`403`).
3. **Strict `Origin` check:** When `Origin` is present, it MUST strictly equal `http://127.0.0.1:<actualPort>`; otherwise `403 Forbidden`.
4. **Zero CORS:** Never emit `Access-Control-Allow-Origin` or other `Access-Control-*` headers. `OPTIONS` preflight requests MUST return `405 Method Not Allowed`.
5. **`Sec-Fetch-Site` enforcement (when present):**
   - For `/_fs/*`, `/_micro_app/info`, and other `/_micro_app/*` routes: MUST equal `same-origin` (blocks cross-port `same-site` and `cross-site` requests from other tabs or running micro-apps); otherwise `403 Forbidden`.
   - For static `GET`/`HEAD` paths (`/<relPath>`): allow `same-origin`, or allow `none` **only** when `Sec-Fetch-Mode` is `navigate` or absent (preserving direct address-bar reloads while rejecting cross-port `same-site` subresource or navigation requests); otherwise `403 Forbidden`.
6. **Custom API header guard:** Every request to `/_fs`, `/_fs/*`, and `/_micro_app/info` MUST include `X-Micro-App: 1`; otherwise `403 Forbidden`.

### 3.2 Launch Token & Session Cookie Bootstrap
1. On startup, the server generates a 256-bit cryptographically random `sessionToken` (in memory only) and binds a port-qualified cookie name:
   ```text
   __micro_app_session_<actualPort>
   ```
   Port qualification prevents concurrent micro-apps on different `127.0.0.1:<port>` origins from overwriting each other's cookies under RFC 6265 §8.5, while `HttpOnly` prevents any app's JavaScript from reading the cookie value.
2. Launch URLs are minted with a fresh 256-bit random single-use `token` stored in memory with a **60-second TTL** (`launchTokenTtlMs`, default `60000`, capped at 32 pending tokens evicting oldest).
3. **`GET /_micro_app/launch?token=<oneTimeToken>[&entry=<relPath>]`:**
   - Requires valid `Host` header (and valid `Origin` if present).
   - Non-`GET` returns `405`.
   - Validates `token` (single `token` query parameter) via constant-time comparison (`crypto.timingSafeEqual`) against non-expired pending launch tokens and **immediately deletes it** (single-use).
   - Validates optional `entry` (at most one `entry` query parameter) as a safe non-blocked relative file path inside the app root (defaults to the server's configured `entry`).
   - On success, responds `302 Found`:
     ```http
     HTTP/1.1 302 Found
     Set-Cookie: __micro_app_session_<actualPort>=<sessionToken>; HttpOnly; SameSite=Strict; Path=/
     Location: /<encodedEntryRelPath>
     Cache-Control: no-store
     Referrer-Policy: no-referrer
     X-Content-Type-Options: nosniff
     Cross-Origin-Resource-Policy: same-origin
     ```
   - Invalid, expired, or reused tokens MUST return `403 Forbidden`.
4. **Authenticated requests:** Every non-launch request MUST present cookie `__micro_app_session_<actualPort>` matching `sessionToken` (constant-time comparison; unrelated cookies on `127.0.0.1` are ignored), or return `403 Forbidden`.

### 3.3 Security Response Headers & CSP
- **All responses (including errors):**
  - `X-Content-Type-Options: nosniff`
  - `Cross-Origin-Resource-Policy: same-origin`
  - `Referrer-Policy: no-referrer`
  - `Cache-Control: no-store`
- **HTML responses (`text/html`):**
  - `X-Frame-Options: DENY`
  - **Default offline `Content-Security-Policy`:**
    ```text
    default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob:; style-src 'self' 'unsafe-inline' blob:; img-src 'self' data: blob:; media-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' data: blob:; worker-src 'self' blob:; frame-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'
    ```
  - **Network-enabled CSP (only when explicitly enabled via `allowNetwork: true` / `--allow-network`):** expands `connect-src` to `'self' data: blob: https: wss:`, still blocking plaintext external `http:` and other localhost `http://127.0.0.1:*` origins.

---

## 4. Path Jail, Blocked Entries & `.vlock-private` Rules

1. **Mount-root safety guard:**
   - Resolve `rootDir` via `realpath` at startup and verify it exists and is a directory.
   - Refuse to mount filesystem root (`/`), user home directory, or any directory directly containing `.vlock-vault` (never expose an entire vault root).
   - Walk `realRootDir` and its ancestors (stopping after checking ancestors up to a directory containing `.vlock-vault`, or filesystem root) and **refuse to mount** if any directory contains `.vlock-private`.
2. **Relative path normalization & validation:**
   - Parse the raw request target before normalizing dot segments. Reject non-`/` targets, `//` targets, ASCII control characters (`0x00–0x1f`, `0x7f`), or backslashes (`\`).
   - Decode each path segment once with `decodeURIComponent`; malformed percent-encoding or empty segments MUST return `400 Bad Request`.
   - Reject `.`, `..`, Windows drive prefixes (`^[A-Za-z]:`), or decoded segments containing `/`, `\`, or control chars with `403 Forbidden`.
3. **Hard-blocked entries (never read, listed, written, or deleted):**
   - Any segment starting with `.` (blocks `.git`, `.env`, `.env.*`, `.DS_Store`, `.vlock-private`, `.vlock-vault`, `.nosync`, and any hidden tool/app directories).
   - Any segment ending with `.vlock` (case-insensitive, e.g., `.VLOCK`).
   - Any optional `extraBlockedSegments` configured by the host.
4. **Symlink & `.vlock-private` subtree defense:**
   - On reads, `HEAD`, directory listings, and `DELETE`: walk every segment with `lstat`, reject symlinks (`403`), reject any directory containing `.vlock-private` (`403`), and confirm `realpath` remains strictly inside `realRootDir` (`403`). Directory listings skip blocked segments and symlinks.
   - On `PUT` and `POST ?mkdir=1`: walk existing ancestors with `lstat` (reject symlinks with `403`), verify `realpath` stays inside `realRootDir` (`403`), refuse (`403`) if `realRootDir` or any ancestor/target directory contains `.vlock-private`, and re-verify `.vlock-private` under a per-path lock before atomic commit.

---

## 5. Endpoint Reference

All `/_fs/*` and `/_micro_app/info` endpoints require valid `Host`, valid `Origin` (if present), `Sec-Fetch-Site: same-origin` (if present), session cookie `__micro_app_session_<actualPort>`, and header `X-Micro-App: 1`.

| Method & Path | Auth | Behavior & Status Codes |
| --- | --- | --- |
| `GET /_micro_app/launch?token=...&entry=...` | `Host` + single-use token | Exchanges token for `HttpOnly; SameSite=Strict` cookie `__micro_app_session_<port>` and returns `302` to `/<entry>`. (`400` malformed/duplicate `entry`; `403` bad/expired/reused token; `405` non-GET.) |
| `GET /_micro_app/info` | Cookie + `Host` + `X-Micro-App: 1` | Returns `200` capability/metadata JSON (see §5.1). (`405` non-GET.) |
| `GET /<relPath>` / `HEAD /<relPath>` | Cookie + `Host` | Serves static file (`/` → configured `entry`) with `Content-Type`, `ETag`, `Last-Modified`, `Accept-Ranges: bytes`, and HTTP `Range` (`206` / `416`). Does not auto-list directories (`404`). |
| `GET /_fs/` or `GET /_fs/<dirPath>/` or `GET /_fs/<dirPath>?list=1` | Cookie + `Host` + `X-Micro-App: 1` | Lists immediate non-blocked, non-symlink children sorted lexicographically by `name` (`200` JSON, see §5.2). `404` if missing; `400` if target is a file when `?list=1` or trailing `/`. |
| `GET /_fs/<filePath>` | Cookie + `Host` + `X-Micro-App: 1` | Reads raw file bytes (`200`, or `206` / `416` on `Range`) with `Content-Type`, `ETag`, `Last-Modified`, `Accept-Ranges: bytes`, and `X-Micro-App-Mtime-Ms`. If `<filePath>` is an existing directory (without trailing `/`), returns `200` directory listing JSON. |
| `HEAD /_fs/<filePath>` | Cookie + `Host` + `X-Micro-App: 1` | Returns `200` headers (`Content-Length`, `Content-Type`, `ETag`, `Last-Modified`, `Accept-Ranges: bytes`, `X-Micro-App-Mtime-Ms`) with empty body. (`400` if root, trailing `/`, or directory; `404` if missing.) |
| `PUT /_fs/<filePath>` | Cookie + `Host` + `X-Micro-App: 1` | Atomically writes request body to `<filePath>`, auto-creating missing non-blocked parent directories. Enforces streaming `maxFileBytes` limit (`413`). Supports `If-None-Match: *`, `If-None-Match: <etag>`, and `If-Match: <etag>` (`412`). Returns `201` (created) or `200` (updated) JSON + `ETag` & `X-Micro-App-Mtime-Ms` headers (see §5.3). |
| `POST /_fs/<dirPath>?mkdir=1` | Cookie + `Host` + `X-Micro-App: 1` | Idempotently creates directory and missing non-blocked parents. Returns `201` (`created: true`) or `200` (`created: false`) JSON (`{ "path", "created" }`). `400` if `mkdir=1` missing; `409` if path hits an existing file. |
| `DELETE /_fs/<relPath>` | Cookie + `Host` + `X-Micro-App: 1` | Deletes a single file or an **empty** directory (never recursive; refuses root with `400`). Supports optional `If-Match: <etag>` on files (`412`). Returns `200` JSON `{ "deleted": true, "path" }`, `404` if missing, `409` if directory non-empty. |

### 5.1 `GET /_micro_app/info` Response (`200 OK`)
```json
{
  "protocol": "vault-micro-app",
  "version": 1,
  "rootName": "my-micro-app",
  "entry": "index.html",
  "maxFileBytes": 52428800,
  "allowNetwork": false,
  "capabilities": {
    "read": true,
    "write": true,
    "delete": true,
    "list": true,
    "mkdir": true
  }
}
```

### 5.2 Directory Listing Response (`200 OK`)
```json
{
  "path": "recordings",
  "entries": [
    {
      "name": "notes",
      "kind": "directory",
      "size": 0,
      "mtimeMs": 1735785484000
    },
    {
      "name": "take-01.webm",
      "kind": "file",
      "size": 48219,
      "mtimeMs": 1735785490123
    }
  ]
}
```

### 5.3 Write & ETag Semantics (`PUT /_fs/<filePath>`)
- **ETag format:** Deterministic `"<size>-<mtimeNs>"` (`stat.size` + nanosecond `stat.mtimeNs`). Identical across `HEAD`, `GET`, and `PUT` without hashing file contents.
- **Atomic writes:** Writes stream to a hidden temp file in the target directory, `fsync`, and commit atomically:
  - With `If-None-Match: *`: commits via hard link (`link`), failing with `412 Precondition Failed` if the file already exists (race-free create-only semantics).
  - Normal / `If-Match: <etag>`: verifies precondition under a per-path lock and commits via `rename`. Returns `412` if `If-Match` misses or `If-None-Match: <etag>` matches.
- **Write response (`201 Created` or `200 OK`):**
  ```json
  {
    "path": "recordings/take-01.webm",
    "size": 48219,
    "mtimeMs": 1735785490123,
    "etag": "\"48219-1735785490123000000\""
  }
  ```
  Also emits `ETag` and `X-Micro-App-Mtime-Ms` response headers.
- **Payload limit:** Requests exceeding `maxFileBytes` (default `50 MiB` = `52428800` bytes) fail with `413 Payload Too Large` (both via `Content-Length` pre-check and while streaming chunked bodies) and leave no temp or target file behind.
- **Error response format:** All JSON error responses return `{ "error": "<message>" }`.

---

## 6. Minimal Client JavaScript Helper Pattern

Micro-apps probe `/_micro_app/info` once at startup and pass `X-Micro-App: 1` on every `/_fs/*` call:

```js
const MICRO_APP_HEADERS = { 'X-Micro-App': '1' };

async function probeMicroApp() {
  if (location.protocol === 'file:') return null;
  try {
    const res = await fetch('/_micro_app/info', {
      headers: MICRO_APP_HEADERS,
      credentials: 'same-origin'
    });
    if (!res.ok) return null;
    const info = await res.json();
    return info?.protocol === 'vault-micro-app' ? info : null;
  } catch {
    return null;
  }
}

async function fsList(dirPath = '') {
  const clean = dirPath.replace(/^\/+|\/+$/g, '');
  const url = clean ? `/_fs/${encodePath(clean)}/` : '/_fs/';
  const res = await fetch(url, { headers: MICRO_APP_HEADERS, credentials: 'same-origin' });
  if (!res.ok) throw new Error(`List failed (${res.status})`);
  return res.json();
}

async function fsRead(filePath) {
  const res = await fetch(`/_fs/${encodePath(filePath)}`, {
    headers: MICRO_APP_HEADERS,
    credentials: 'same-origin'
  });
  if (!res.ok) throw new Error(`Read failed (${res.status})`);
  return {
    etag: res.headers.get('ETag'),
    mtimeMs: Number(res.headers.get('X-Micro-App-Mtime-Ms')),
    response: res
  };
}

async function fsWrite(filePath, body, { ifMatch, ifNoneMatchStar = false, contentType } = {}) {
  const headers = { ...MICRO_APP_HEADERS };
  if (contentType) headers['Content-Type'] = contentType;
  if (ifNoneMatchStar) headers['If-None-Match'] = '*';
  else if (ifMatch) headers['If-Match'] = ifMatch;

  const res = await fetch(`/_fs/${encodePath(filePath)}`, {
    method: 'PUT',
    headers,
    body,
    credentials: 'same-origin'
  });
  if (!res.ok) throw new Error(`Write failed (${res.status})`);
  return res.json();
}

async function fsMkdir(dirPath) {
  const res = await fetch(`/_fs/${encodePath(dirPath)}?mkdir=1`, {
    method: 'POST',
    headers: MICRO_APP_HEADERS,
    credentials: 'same-origin'
  });
  if (!res.ok) throw new Error(`Mkdir failed (${res.status})`);
  return res.json();
}

async function fsDelete(relPath, { ifMatch } = {}) {
  const headers = { ...MICRO_APP_HEADERS };
  if (ifMatch) headers['If-Match'] = ifMatch;
  const res = await fetch(`/_fs/${encodePath(relPath)}`, {
    method: 'DELETE',
    headers,
    credentials: 'same-origin'
  });
  if (!res.ok) throw new Error(`Delete failed (${res.status})`);
  return res.json();
}

function encodePath(relPath) {
  return relPath.replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/');
}
```
