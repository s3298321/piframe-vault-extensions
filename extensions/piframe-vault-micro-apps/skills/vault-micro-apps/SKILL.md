---
name: vault-micro-apps
description: Build and launch local interactive HTML/JS micro-apps (voice recorders, trackers, forms, timers, calculators, study tools, dashboards) backed by files in a vault project folder via Vault Micro-App Protocol v1. Load this skill whenever creating, updating, or running a browser-based local tool inside a vault project.
---

# Vault Micro-Apps — Authoring & Runtime Guide

Use **Vault Micro-App Protocol v1** (`"vault-micro-app"`, version `1`) whenever building or updating small, interactive, browser-based tools inside a vault project.

For the full normative specification (headers, security invariants, CSP, endpoints, status codes, and client JS helpers), read [`references/protocol.md`](references/protocol.md).

---

## 1. When to Build a Micro-App vs. Other Formats

| Use Case | Right Choice |
| --- | --- |
| Interactive workflow UI backed by local project files (audio/video recorder, structured tracker/editor, flashcards, timer, calculator, local dashboard) | **Micro-App** (HTML + JS targeting Vault Micro-App Protocol v1) |
| Static documentation, guides, reference notes | Markdown (`.md`) |
| Data science exploration, one-off analysis, batch scripts | Notebooks or CLI scripts |
| Permanent cross-project desktop/editor infrastructure | Full host extension |

---

## 2. Project Placement & Authoring Rules

1. **Scope to a non-private project folder:** Place each micro-app inside a dedicated project subfolder under `workspace/<project>/` (or `workspace/<project>/app/`). Never mount or target the vault root itself, and never place a micro-app inside a `.vlock-private` subtree.
2. **Never create per-project custom servers or launchers:** Do NOT generate ad-hoc Python/Node HTTP server scripts or `.command` wrapper launchers per project. Always target **Vault Micro-App Protocol v1** (`/_micro_app/info`, `/_fs/*`) so any compliant server (including [`scripts/vault-micro-app-server.mjs`](scripts/vault-micro-app-server.mjs)) can run the app safely.
3. **Zero build step & offline-first:** Author plain static `.html`, `.css`, and `.js` (ES modules) with zero bundler requirement and zero external CDN scripts/styles/fonts. Default CSP blocks outbound network calls (`connect-src 'self' data: blob:`).
4. **Dark theme default:** Default to a dark theme (or offer a clean dark/light toggle) unless the user asks otherwise.
5. **Respect `vault-lock` & secrets:** Never attempt to read, list, write, or delete `.vlock` files, `.vlock-private` subtrees, dotfiles (`.env`, `.git`, etc.), or credentials/API keys.

---

## 3. Protocol Integration Patterns

### 3.1 Progressive Detection at Startup
Always probe `GET /_micro_app/info` with `X-Micro-App: 1` at startup:
- **When detected (`protocol === "vault-micro-app"`):** Enable live folder reads, atomic saves, directory listing, and media streaming via `/_fs/*`.
- **When absent (e.g., opened via `file://`):** Degrade gracefully—show a clear *"Run with Vault Micro-App Server"* notice and, where practical, manual file import/download fallback so the user is never stuck on a broken screen.

### 3.2 Reads, Media Playback, and Writes
- **Required API header:** Send `X-Micro-App: 1` and `credentials: 'same-origin'` on every `/_micro_app/info` and `/_fs/*` request.
- **Media & static assets:** Reference saved assets with standard relative URLs (`./recordings/take-01.webm`, `./images/chart.png`) for `<audio>`, `<video>`, and `<img>` elements—the server supports HTTP `Range` (`206 Partial Content`) on both static routes and `/_fs/*`.
- **Immutable create-only writes (recordings, snapshots, takes):** Use `PUT /_fs/<relPath>` with `If-None-Match: *` so existing files can never be accidentally overwritten (`412 Precondition Failed`).
- **Concurrent / editable state (JSON, CSV, logs):** Read the current `ETag` (from `GET` or `HEAD /_fs/<relPath>`) and pass `If-Match: <etag>` on `PUT /_fs/<relPath>`. On `412`, reload and merge or prompt before saving so external edits are never clobbered.
- **Directories & deletes:** Use `GET /_fs/<dir>/` to list immediate children, `POST /_fs/<dir>?mkdir=1` to create directories, and `DELETE /_fs/<relPath>` to remove a file or empty directory.

---

## 4. Standalone CLI Launch

Run any micro-app directory directly with zero external dependencies (Node.js `>= 20`):

```bash
node <path-to-skill>/scripts/vault-micro-app-server.mjs <app-folder> [--entry index.html] [--open]
```

Common flags:
- `--entry <relPath>` — HTML entry file relative to `<app-folder>` (default: `index.html`)
- `--open` — Mint a single-use launch URL (`/_micro_app/launch?token=...`, 60s TTL) and open it in the default browser
- `--port <n>` — Bind an explicit port on `127.0.0.1` instead of the deterministic-if-free folder port
- `--ephemeral` — Always bind an OS-assigned ephemeral port (`0`)
- `--allow-network` — Expand HTML CSP `connect-src` to allow `https:` and `wss:`
- `--max-file-mb <n>` — Maximum single-file write size in MiB (default: `50`, max: `1024`)
