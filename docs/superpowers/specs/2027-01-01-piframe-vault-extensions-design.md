# `piframe-vault-extensions` — Design Specification

**Target repository:** `/Users/sergeikravtsov/Documents/dev/piframe-vault-extensions` (`git@github.com:s3298321/piframe-vault-extensions.git`)  
**Prerequisite alignment in `vault-skills`:** Rename default folder `planner/` → `organizer/` (and `--planner-dir` → `--organizer-dir`, `validate-planner.mjs` → `validate-organizer.mjs`) on `feat/vault-skills` in `/Users/sergeikravtsov/Documents/dev/vault-skills` so both repos share the exact `organizer/` default before skills are vendored.  
**Scope:** Project 2 of 3 in the vault / piframe decoupling architecture (follows Project 1: `vault-skills`; precedes Project 3: `piframe` project-first cleanup & removal of legacy `piframe-organizer` / `piframe-private`).  
*(Amendment: aligned with `vault-skills` — fixed organizer path at `organizer/` removing `organizerDir` / `--organizer-dir`, renamed `goals/` → `strategic-goals/` and `tacticals/` → `tactical-goals/`, removed `activity.jsonl` and `@piframe/activity-log`, and updated `.vlock-private` to default-private folder semantics allowing individual files inside private folders to remain or be made permanently public.)*

---

## 1. Intent & Why

With the **Vault** specification established independently in `vault-skills`, piframe extensions that provide rich local UIs for vaults should live in their own repository (`piframe-vault-extensions`), completely decoupled from `piframe` core while remaining **100% self-contained npm packages** that work out of the box when installed in Pi/piframe.

This repository delivers two independent, publishable extensions built directly on top of `vault-skills`:
1. **`piframe-vault-lock`** (evolved from `piframe-private`): Local post-quantum encryption file layer implementing the exact **Vault Lock v1** spec (`.vlock`, `.vlock-vault`, `.vlock-private`) and bundling the vendored `vault-lock` skill.
2. **`piframe-vault-organizer`** (evolved from `piframe-organizer`): Visual Purposes / Strategic Goals / Tacticals Kanban workspace operating directly on a configurable project-relative folder (default `organizer/`), watching disk changes live so edits by Pi, Antigravity, Codex, or remote sync appear immediately, keeping only 4 pure UI-awareness/navigation Pi tools (zero domain CRUD tools), and bundling the vendored `vault-organizer` skill.

Plus two repo-level utilities:
- `scripts/sync-skills.mjs` — deterministic upstream sync from `vault-skills` into each extension's `skills/` directory, with `--check` drift detection.
- `scripts/migrate-legacy-vault.mjs` — safe, tested, one-time migration CLI converting legacy `.piflock-vault` / `.pifprivate` / `*.pifenc` files and `.pi/piframe-extension-data/piframe-organizer/` data into the new `.vlock` v1 + `organizer/` layout.

---

## 2. Goals, Non-Goals & Anti-Goals

### Goals
- **Two independent, self-contained npm packages** (`piframe-vault-lock` and `piframe-vault-organizer`) installable separately or together in piframe / Pi.
- **Byte-for-byte conformance to `vault-skills`:**
  - `piframe-vault-lock` implements `skills/vault-lock/references/format.md` verbatim (`VLOCK\x00\x00\x01`, `vlock-vault`, `vlock-folder`, `vlock:file:v1`, `AAD = headerAad`, recursive `.vlock-private`).
  - `piframe-vault-organizer` reads/writes `skills/vault-organizer/references/schema.md` verbatim under `<vault>/<organizerDir>/` (default `organizer/`), delegating `.json.vlock` items to `piframe-vault-lock` via the `vault.privacy` cross-extension service.
- **Zero domain-logic Pi tools:** `piframe-vault-organizer` removes all 14 CRUD/query/activity-log Pi tools so Pi edits `organizer/` JSON files directly via built-in file tools + `vault-organizer` skill (full parity with Antigravity/Codex/Drive agents), retaining only the 4 pure UI awareness/navigation tools (`organizer_get_active_item`, `organizer_open_item`, `organizer_close_item`, `organizer_set_filters`). `piframe-vault-lock` keeps zero Pi tools.
- **Live external-edit reactivity:** `piframe-vault-organizer` watches the configured `organizerDir` on disk so edits by Pi, Antigravity, or remote sync refresh the UI automatically without reloading the extension.
- **Published `@piframe/*` dependencies:** Both extensions consume published `@piframe/ui`, `@piframe/navigation`, and `@piframe/activity-log` from npm (no `file:../../packages/...` monorepo links), bundled into `dist/piframe/*.mjs` via Vite `devDependencies`.
- **Safe, atomic legacy migration:** `scripts/migrate-legacy-vault.mjs` converts existing `.pifenc` + `.pi/piframe-extension-data/piframe-organizer` vaults cleanly with `--dry-run`, password verification, and zero data loss on failure.

### Non-Goals
- Removing `extensions/piframe-organizer` or `extensions/piframe-private` from `/Users/sergeikravtsov/Documents/dev/piframe`, renaming "vault" → "project" in `piframe` core, or changing piframe's settings scoping (Project 3).
- Writing to or managing `<vault>/.agents/skills/` from either extension (out of scope for piframe/extensions; managed by the user).
- Dual-format runtime support for legacy `.pifenc` inside `piframe-vault-lock` (handled cleanly once via `scripts/migrate-legacy-vault.mjs`).
- Running the migration against Sergei's live `main-vault` automatically without explicit confirmation.

### Anti-Goals
- Any Pi tool in `piframe-vault-organizer` that wraps JSON reads/writes or hides domain rules.
- Any Pi tool, log line, or active-item payload leaking `.vlock` contents or private Organizer item titles/details into Pi sessions.
- Leaving any `pifenc`, `piflock`, `pifprivate`, or `.pi/piframe-extension-data/piframe-organizer` paths inside `piframe-vault-lock` or `piframe-vault-organizer`.
- Breaking `piframe`'s existing extension host contracts (`apiVersion: 1`, `fileLayer`, `workspaces`, `settingsTabs`, `vault.privacy` service, `organizer.associations` service, `@piframe/ui` Bond/Panda tokens).

---

## 3. Approaches Considered

| Approach | Summary | Tradeoffs |
|---|---|---|
| **1. Two Clean Standalone Packages + Vendored Skill Sync + One-Time Migration Script *(Selected)*** | Separate npm packages (`piframe-vault-lock`, `piframe-vault-organizer`) in npm workspaces, `sync-skills.mjs` vendoring from `vault-skills`, published `@piframe/*` devDeps, clean `.vlock` v1 with standalone migration CLI. | Zero legacy `.pifenc`/`.pi/` bloat in runtime extensions, independent installation, zero git-submodule build pain, deterministic migration script. |
| **2. Dual-Format Runtime Extensions** | Extensions read legacy `.pifenc` and `.pi/piframe-extension-data/` lazily and migrate in-app. | Zero-CLI upgrade, but permanently bloats crypto/store code with legacy format and `.pi/` paths. |
| **3. Single Combined Package (`piframe-vault`)** | Merge lock and organizer into one package. | Removes cross-extension RPC wiring, but breaks decoupling — users cannot install Vault Lock or Organizer independently. |

**Decision:** **Approach 1** was selected.

---

## 4. Prerequisite Alignment in `vault-skills`

Before vendoring skills into `piframe-vault-extensions`, commit one clean update on `feat/vault-skills` in `/Users/sergeikravtsov/Documents/dev/vault-skills`:
- Rename default folder `planner/` → `organizer/` across:
  - `skills/vault-organizer/SKILL.md` & `references/schema.md`
  - `skills/vault-organizer/scripts/init-vault.mjs` (`--organizer-dir`, default `'organizer'`)
  - `skills/vault-organizer/scripts/validate-planner.mjs` → `validate-organizer.mjs` (`--organizer-dir`, default `'organizer'`, export `validateOrganizer`)
  - `skills/vault-remote-sync/SKILL.md`, `scripts/vault-sync.py` (`DEFAULT_ROOTS` uses `'organizer'`), `assets/settings.example.json`
  - `README.md`, `docs/superpowers/specs/2027-01-01-vault-skills-design.md`, and `tests/`
- Verify full `vault-skills` test suite passes (30/30) after rename.

---

## 5. Repository Structure (`piframe-vault-extensions`)

```text
piframe-vault-extensions/
├── package.json                       # npm workspaces ("extensions/*") + root scripts
├── .gitignore
├── README.md
├── .github/
│   └── workflows/
│       └── publish-extensions.yml     # npm publish workflow for both extensions
├── scripts/
│   ├── sync-skills.mjs                # Syncs skills/ from vault-skills (+ --check drift mode)
│   └── migrate-legacy-vault.mjs       # One-time .pifenc + legacy organizer -> .vlock + organizer/ CLI
├── tests/
│   ├── sync-skills.test.mjs           # Tests sync-skills copy + --check drift detection
│   └── migrate-legacy-vault.test.mjs  # Tests full legacy crypto + organizer migration + --dry-run + rollback safety
└── extensions/
    ├── piframe-vault-lock/
    │   ├── package.json               # name: "piframe-vault-lock", pi.skills + pi.extensions + piframe.fileLayer
    │   ├── index.ts                   # Zero Pi tools; `/vault-lock-status` informational command only
    │   ├── skills/vault-lock/         # Vendored from vault-skills (synced via sync-skills.mjs)
    │   ├── resources/lock-icon.svg
    │   ├── src/
    │   │   ├── shared/types.ts
    │   │   ├── main/{crypto.ts,paths.ts,vault-lock-layer.ts,index.ts}
    │   │   └── renderer/{prompt.ts,settings.ts}
    │   ├── dev-fixtures/seed.mjs      # Updated for .vlock / .vlock-vault / .vlock-private
    │   ├── vite.config.ts, vite.settings.config.ts, vite.main.config.ts, vitest.config.ts, tsconfig.json
    │   └── tests/                     # Crypto v1 spec vectors, recursive .vlock-private, vault.privacy normal paths, UI tests
    └── piframe-vault-organizer/
        ├── package.json               # name: "piframe-vault-organizer", pi.skills + pi.extensions + piframe.workspaces/settingsTabs
        ├── index.ts                   # ONLY 4 pure UI tools (get_active_item, open_item, close_item, set_filters)
        ├── skills/vault-organizer/    # Vendored from vault-skills (synced via sync-skills.mjs)
        ├── resources/organizer-icon.svg
        ├── src/
        │   ├── shared/types.ts
        │   ├── main/{store.ts,activity-log.ts,index.ts}
        │   └── renderer/{OrganizerApp.tsx,SettingsApp.tsx,workspace.tsx,settings.tsx,rpc-client.ts,components/*,...}
        ├── vite.config.ts, vite.settings.config.ts, vite.main.config.ts, vite.pi.config.ts, vitest.config.ts, tsconfig.json
        └── tests/                     # Store under organizer/ + custom organizerDir, .vlock privacy, live watch, 4 UI tools, settings UI
```

---

## 6. Detailed Design

### 6.1 `piframe-vault-lock`

#### Package & Manifest (`extensions/piframe-vault-lock/package.json`)
- `name`: `"piframe-vault-lock"`, `version`: `"0.1.0"`, `publishConfig.access`: `"public"`.
- `pi`:
  ```json
  {
    "extensions": ["./index.ts"],
    "skills": ["./skills"]
  }
  ```
- `piframe`:
  ```json
  {
    "apiVersion": 1,
    "topics": ["Office", "Planning", "Writing", "Research", "Analysis"],
    "main": "./dist/piframe/main.mjs",
    "fileLayer": {
      "id": "vault-lock",
      "label": "Vault Lock",
      "promptEntry": "./dist/piframe/prompt.mjs"
    },
    "settingsTabs": [
      {
        "id": "vault-lock",
        "label": "Vault Lock",
        "icon": "./resources/lock-icon.svg",
        "entry": "./dist/piframe/settings.mjs"
      }
    ]
  }
  ```
- `devDependencies`: `"@piframe/ui": "^0.1.5"`, `"@types/node"`, `"jsdom"`, `"typescript"`, `"vite"`, `"vitest"` (zero runtime `dependencies`).

#### Crypto & On-Disk Format (`src/main/crypto.ts`, `src/main/vault-lock-layer.ts`)
Implements `vault-skills/skills/vault-lock/references/format.md` verbatim:
- `ENC_SUFFIX = '.vlock'`
- `VAULT_KEY_FILE = '.vlock-vault'`
- `FOLDER_MARKER_FILE = '.vlock-private'`
- `ENVELOPE_MAGIC = Buffer.from([0x56, 0x4c, 0x4f, 0x43, 0x4b, 0x00, 0x00, 0x01])` (`"VLOCK\x00\x00\x01"`)
- `FILE_HKDF_INFO = Buffer.from('vlock:file:v1', 'utf8')`
- Vault key header: `format: 'vlock-vault'`, `version: 1`, AAD `"vlock-vault:v1:scrypt:<N>:<r>:<p>:<saltBase64>"`
- Folder marker: `{ "format": "vlock-folder", "version": 1 }`
- Per-file envelope `AAD = headerAad` unconditionally (no `extraAad` parameter — files stay renameable).
- Keep all existing security invariants: in-memory decryption only, `zeroBuffer()` on KEK/DEK/VMK, atomic temp+rename writes, canonical path & symlink escape checks, `PIFRAME_FILE_LAYER_LOCKED:` prefix on locked errors.

#### Recursive `.vlock-private` Folder Protection
- Upgrade `isFolderMarkedPrivate(vaultPath, folderRelPath)` and `isPathInsidePrivateFolder(vaultPath, relPath)` to walk from `folderRelPath` up through **every ancestor directory** up to and including the vault root (case-insensitively on `.vlock-private`) so a `.vlock-private` marker on `journal/` protects `journal/2027/jan.md` even if `2027/` lacks its own marker.
- **Descendant unprotect rule:** If a file or subfolder has an ancestor directory containing `.vlock-private`, block in-place *"Make Non-Private"* / *"Make Folder Non-Private"* on that descendant (return a clear error / disable the action pointing to the private parent folder: move the item out of the private folder or make the parent folder non-private first). This prevents contradictory plaintext files inside a private subtree.
- **Stray plaintext inside a `.vlock-private` subtree:** `transformTree()` propagates `parentPrivate` down recursively and marks stray plaintext files inside a private subtree as protected (`badge: 'lock'`, `protected: true`); writing/saving such a file through `VaultLockLayer` encrypts it in place to `.vlock` (removing the stray plaintext) once unlocked.
- When `VaultLockLayer` creates a nested folder inside a private folder, it also writes `.vlock-private` into the new subfolder so subfolders remain self-describing (`format.md` §3).

#### Cross-Extension `vault.privacy` Service (`src/main/index.ts`)
- Keep service name `'vault.privacy'` and exact method signatures (`getStatus`, `lock`, `isPrivateFile`, `makeFilePrivate`, `makeFilePublic`, `readPrivateText`, `writePrivateText`, `renamePrivateFile`, `deletePrivateFile`) so `piframe-vault-organizer` (and any other extension) communicates cleanly with zero coupling.
- **Path change:** Instead of requiring `.pi/piframe-extension-data/<ext>/` (`resolveExtensionDataPath`), all file methods validate normal project-relative paths via `resolveVaultPath` while **strictly blocking** `.pi/`, `.piframe/`, `.vlock-vault`, `.vlock-private`, traversal, and escaping symlinks.
- Keep RPC method names (`private.getStatus`, `private.setupPassword`, `private.unlock`, `private.lock`, `private.changePassword`) and event `private.statusChanged` (or namespace cleanly inside `piframe-vault-lock` — they are extension-scoped RPCs on `ctx.rpc`, so `vaultLock.*` or `private.*` are internal to `piframe-vault-lock`; using `vaultLock.*` and `vaultLock.statusChanged` is cleanest since nothing external calls them).

#### Pi Entry (`index.ts`)
- Zero Pi tools. Registers only `/vault-lock-status` command explaining that `.vlock` files are human-only and unlocked in the desktop app.

---

### 6.2 `piframe-vault-organizer`

#### Package & Manifest (`extensions/piframe-vault-organizer/package.json`)
- `name`: `"piframe-vault-organizer"`, `version`: `"0.1.0"`, `publishConfig.access`: `"public"`.
- `pi`:
  ```json
  {
    "extensions": ["./dist/piframe/pi-extension.mjs"],
    "skills": ["./skills"]
  }
  ```
- `piframe`:
  ```json
  {
    "apiVersion": 1,
    "topics": ["Planning", "Office", "Writing"],
    "main": "./dist/piframe/main.mjs",
    "workspaces": [
      {
        "id": "organizer",
        "label": "Organizer",
        "icon": "./resources/organizer-icon.svg",
        "entry": "./dist/piframe/workspace.mjs",
        "order": 15
      }
    ],
    "settingsTabs": [
      {
        "id": "organizer",
        "label": "Organizer",
        "icon": "./resources/organizer-icon.svg",
        "entry": "./dist/piframe/settings.mjs"
      }
    ]
  }
  ```
- `devDependencies`: `"@piframe/ui": "^0.1.5"`, `"@piframe/navigation": "^0.1.2"`, `"@piframe/activity-log": "^0.1.1"`, `"react"`, `"react-dom"`, `"@vitejs/plugin-react"`, `"@types/node"`, `"@types/react"`, `"@types/react-dom"`, `"jsdom"`, `"typescript"`, `"vite"`, `"vitest"` (zero runtime `dependencies`).

#### Configurable Storage Path (`organizerDir`)
- Default folder: `DEFAULT_ORGANIZER_DIR = 'organizer'` (`<vault>/organizer/{purposes,goals,tacticals}/` and `<vault>/organizer/activity.jsonl`).
- Setting key: `SETTING_ORGANIZER_DIR = 'organizerDir'` stored via `ctx.settings` (project scope with fallback to effective/default `'organizer'`).
- Validation (`normalizeOrganizerDir`): must be a non-empty vault-relative POSIX path with no `..`, no NUL, no leading `/`, and first segment MUST NOT be `.pi` or `.piframe`. Invalid configured values safely fall back to `'organizer'` with a clear error when attempting to save an invalid value in Settings.
- `OrganizerStore` accepts `organizerDir` (re-resolved dynamically whenever settings change) and resolves canonical containment against `<vault>/<organizerDir>/` with full symlink escape protection.
- **Folder-level `.vlock-private` awareness:** `OrganizerStore` checks `<vault>` root, every segment of `organizerDir`, and each collection directory (`purposes`, `goals`, `tacticals`) case-insensitively for `.vlock-private`. If a collection (or `<organizerDir>` / ancestor) is inside a `.vlock-private` subtree:
  - New and edited items in that subtree are forced to save as `.json.vlock` via `vault.privacy` (never plaintext `.json`).
  - Per-item *"Make Non-Private"* is refused with a clear error pointing to the private parent folder.
  - Plaintext `activity.jsonl` writes are suppressed whenever `<organizerDir>` or any of its ancestors has `.vlock-private`.
- Uses `.json.vlock` as the encrypted suffix (replacing `.json.pifenc`) and delegates private operations to `vault.privacy` using `<organizerDir>/<collection>/<safe-title>--<id>.json`.
- **Settings tab (`SettingsApp.tsx`):** Adds a **"Storage Folder"** section (text input + Save/Reset to `organizer`, validated live, showing resolved vault-relative path) alongside the existing **Hierarchy** toggles (`Strategic Goals`, `Purposes`). Changing `organizerDir` is **pointer-only** — it updates the setting and emits `organizer.changed` so the open workspace reloads immediately from the new folder, without moving or deleting files in the previous folder (stated clearly in helper text).

#### Live External-Edit Reactivity (`OrganizerApp.tsx`)
- Subscribe to `ctx.vault.watch((event) => ...)` on mount:
  - When `event.type === 'tree-changed'`, OR when `event.path` equals `organizerDir` or starts with `${organizerDir}/`, schedule a debounced `refreshSnapshot()` (~150ms coalescing so batch agent edits trigger one clean reload).
  - Preserve the existing out-of-order RPC epoch safety invariant (parallel unchanged privacy status checks never bump snapshot epochs or drop in-flight snapshot reads).
  - When an item currently open in a detail modal/drawer is modified externally on disk, update its displayed data cleanly (or show a conflict banner if the user has unsaved edits in the form, matching `AGENTS.md` reactivity rules).
  - Remember to ignore watcher triggers if the component is unmounted (cleanup on unmount).

#### Thin Pi Extension Entry (`index.ts` → `dist/piframe/pi-extension.mjs`)
- **Zero domain CRUD, query, or activity-log tools** (all 14 legacy tools removed!).
- **Exactly 4 pure UI-awareness/navigation tools:**
  1. `organizer_get_active_item`: Returns `{ active: { kind, id, title, filePath } }` where `filePath` is the vault-relative path (e.g. `organizer/tacticals/Build--tac_1.json`) so Pi can immediately inspect/edit it using standard file tools; returns `{ active: null }` when no item is open or when the active item is private (`.vlock`)!
  2. `organizer_open_item`: Opens a non-private item (`entityType`: `purpose|goal|tactical`, `id`) in the Organizer UI via `@piframe/navigation` (`createNavigationTool`). Refuses if the target ID corresponds to a `.json.vlock` file on disk.
  3. `organizer_close_item`: Closes the open item view in Organizer UI.
  4. `organizer_set_filters`: Updates board filters (`purposeFilter`, `goalFilter`, `showArchived`, `clearAll`) in Organizer UI.
- **Note on `"Ask about this"` / active item bridge:** `globalThis.__PIFRAME_ORGANIZER__` exposes `{ vaultPath, organizerDir, getActiveItem, getHierarchySettings }` — where `getActiveItem()` resolves `filePath` and `title` for non-private items and strictly returns `null` for private items.

---

### 6.3 Repo Utilities & CI

#### `scripts/sync-skills.mjs`
- Usage:
  - `node scripts/sync-skills.mjs [--source <path-to-vault-skills>]` — mirrors `skills/vault-lock/` → `extensions/piframe-vault-lock/skills/vault-lock/` and `skills/vault-organizer/` → `extensions/piframe-vault-organizer/skills/vault-organizer/` (clean replace so deleted upstream files don't linger).
  - `node scripts/sync-skills.mjs --check [--source <path-to-vault-skills>]` — exits `0` if vendored copies are byte-for-byte identical to upstream `vault-skills`, exits `1` listing drifted/extra/missing files.
- Default `--source`: `process.env.VAULT_SKILLS_DIR` or sibling `../vault-skills`.

#### `scripts/migrate-legacy-vault.mjs`
- Zero-dependency Node ESM script (`node >= 20`) to migrate a legacy vault safely with **two-phase commit rollback**:
  - Usage: `node scripts/migrate-legacy-vault.mjs <vault-dir> [--organizer-dir organizer] [--dry-run] [--skip-lock] [--skip-organizer] [--skip-settings]`
  - **Preflight (before writing a single byte):**
    - Validates `vault-dir` and `organizerDir` (non-empty relative path, no traversal/symlinks, not under `.pi/` or `.piframe/`).
    - Scans for `.piflock-vault`, `.pifprivate` markers, `*.pifenc` files (excluding `.git/` and `node_modules/`, including `.pi/piframe-extension-data/piframe-organizer/` when not skipped), and legacy `.pi/piframe-extension-data/piframe-organizer/`.
    - Verifies no destination collisions exist (no pre-existing `.vlock-vault`, `.vlock-private`, target `*.vlock`, or non-empty `<vault>/<organizerDir>/`).
    - If `.piflock-vault` exists (and `--skip-lock` is not set), prompts for the existing vault passphrase securely (hidden TTY input, or `--password-stdin` for automated tests; never a CLI flag) and unwraps the 256-bit VMK upfront to verify the password.
    - In `--dry-run` mode: prints the complete migration plan and exits `0` without touching disk.
  - **Phase 1 — Two-phase Vault Lock migration (`.pifenc` → `.vlock`):**
    1. **Stage & verify (all legacy files stay untouched):** Write `.vlock-vault` (`format: "vlock-vault"`, `vlock-vault:v1:scrypt:...` AAD); for every `*.pifenc`, decrypt in memory with legacy `PIFPRIV\x01` + `"piframe-private:file:v1"`, encrypt into `<base>.vlock` with `VLOCK\x00\x00\x01` + `"vlock:file:v1"` atomically, and verify decrypt round-trip in memory; write `.vlock-private` (`{ "format": "vlock-folder", "version": 1 }`) alongside every `.pifprivate`. Track every newly created path.
    2. **Rollback on any failure:** If ANY file fails decryption, encryption, write, or verification during Stage, unlink every newly created `.vlock*` file and exit non-zero — leaving the original `.piflock-vault` / `.pifprivate` / `*.pifenc` vault 100% intact.
    3. **Commit cleanup:** Only after 100% of `.vlock` files verify cleanly, unlink the legacy `*.pifenc`, `.pifprivate`, and `.piflock-vault` files. Always zero `vmk` in `finally`.
  - **Phase 2 — Organizer data & settings migration:**
    - Moves `{purposes,goals,tacticals,activity.jsonl}` (already `.json` / `.json.vlock` after Phase 1) from `<vault>/.pi/piframe-extension-data/piframe-organizer/` into `<vault>/<organizerDir>/` and removes the now-empty legacy directory.
    - Unless `--skip-settings` is set: if `<vault>/.piframe/extension-settings/piframe-organizer.json` exists and `piframe-vault-organizer.json` does not, copies `strategicGoalsEnabled`/`purposesEnabled` into `piframe-vault-organizer.json` (and sets `organizerDir` if a non-default `--organizer-dir` was requested).
    - Prints a clear reminder to update `.vaultignore` (`*.pifenc*`/`.pifprivate`/`.piflock*` → `*.vlock*`/`.vlock-private`/`.vlock-vault*`) and `vault-sync` `settings.json` (`roots` including `<organizerDir>`).

#### `.github/workflows/publish-extensions.yml`
- Mirrors `piframe`'s publish workflow: triggers on `workflow_dispatch` or version tags / changes under `extensions/piframe-vault-lock/**` and `extensions/piframe-vault-organizer/**`, runs `npm ci`, `typecheck`, `test`, `build`, and publishes bumped versions to npm (`NPM_TOKEN` / OIDC provenance).

---

## 7. Explicit Design Calls & Items Left to Builder

### Calls Made in This Design (for human verification)
1. **Default folder alignment in `vault-skills`:** Update `vault-skills` (`planner/` → `organizer/`, `validate-planner.mjs` → `validate-organizer.mjs`, `--organizer-dir`) as Task 1 before vendoring skills into `piframe-vault-extensions`.
2. **Recursive `.vlock-private` descendant rules:** Block in-place *"Make Non-Private"* / *"Make Folder Non-Private"* on descendants inside a `.vlock-private` ancestor (user must move the item out or unprotect the parent folder); mark stray plaintext files inside a private subtree as protected and encrypt them on save.
3. **Folder-level `.vlock-private` on `organizerDir`:** If `organizer/` (or an ancestor/collection) contains `.vlock-private`, `OrganizerStore` forces items in that subtree to save as `.json.vlock`, blocks per-item *"Make Non-Private"*, and suppresses plaintext `activity.jsonl` writes.
4. **Pointer-only `organizerDir` setting:** Changing **Storage Folder** in Organizer Settings updates the path and reloads without moving files in the old folder.
5. **Two-phase commit migration & settings copy:** `migrate-legacy-vault.mjs` preflights all checks, stages & verifies all `.vlock*` outputs before deleting any legacy `.pifenc*` file (rolling back cleanly on any failure), reads passphrases via masked TTY or `--password-stdin`, and optionally copies `<vault>/.piframe/extension-settings/piframe-organizer.json` → `piframe-vault-organizer.json` (skippable via `--skip-settings`).
6. **Namespace internal Vault Lock RPCs to `vaultLock.*`:** Cross-extension service stays `'vault.privacy'`; internal renderer-to-main RPCs and status event use `vaultLock.*` / `vaultLock.statusChanged`.
7. **Keep `piframe-vault-organizer`'s `organizer.associations` service & file-tree context menu:** Preserves right-click *"Associate to tactical goal"* in piframe's file tree without adding Pi tools.
8. **Live watcher debounce & conflict safety:** Debounce `ctx.vault.watch` refreshes (~150ms) on `organizerDir` changes without clobbering unsaved modal edits.

### Left to the Builder
- Exact UI copy polish for `piframe-vault-lock` (replacing "Private Files" / `.pifenc` labels with "Vault Lock" / `.vlock`) and `piframe-vault-organizer` Settings tab storage folder input.
- Exact test fixture structures and Vitest / `node:test` helper organization.
- Exact GitHub Actions workflow step details in `publish-extensions.yml`.
