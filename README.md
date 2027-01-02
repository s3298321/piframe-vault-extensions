# piframe-vault-extensions

Standalone [`piframe`](https://github.com/s3298321/piframe) extensions built on top of [`vault-skills`](https://github.com/s3298321/vault-skills).

All extensions are self-contained npm packages that bundle their corresponding `vault-skills` skill (`vault-lock`, `vault-organizer`, and `vault-micro-apps`) so installing them in `piframe` or `pi` works out of the box, while keeping all vault files and specs 100% harness-agnostic.

## Extensions

### [`piframe-vault-lock`](./extensions/piframe-vault-lock)
Local post-quantum file & folder encryption for `piframe` implementing the open **Vault Lock v1** format (`scrypt` + `HKDF-SHA-512` + `AES-256-GCM`, `.vlock`, `.vlock-vault`, `.vlock-private`).
- Decrypts strictly in Electron Main memory with zero disk cache and **zero Pi tools** (only `/vault-lock-status`).
- `.vlock-private` folders default new files to `.vlock` (and act as a shortcut to recursively lock existing files), while still allowing individual files inside to be permanently made public (non-`.vlock`).
- Exposes the `'vault.privacy'` cross-extension service on normal project-relative paths (blocking `.pi/` and `.piframe/`).
- Bundles the vendored `vault-lock` skill (`skills/vault-lock/`).

### [`piframe-vault-organizer`](./extensions/piframe-vault-organizer)
Visual Purpose → Strategic Goal → Tactical Goal workspace for `piframe` managing plain JSON (and optional `.json.vlock`) files under `<vault>/organizer/` (`purposes/`, `strategic-goals/`, `tactical-goals/`).
- Live workspace updates via `ctx.project.watch` when external agents edit files on disk, with non-destructive conflict protection for unsaved modal edits.
- `.vlock-private` folder awareness (defaults new items to `.json.vlock`, while allowing individual items inside to be permanently made public).
- Registers **only 4 pure UI awareness/navigation Pi tools** (`organizer_get_active_item`, `organizer_open_item`, `organizer_close_item`, `organizer_set_filters`) — zero domain CRUD tools, leaving file edits to standard agent tools guided by the vendored `vault-organizer` skill (`skills/vault-organizer/`).

### [`piframe-vault-micro-apps`](./extensions/piframe-vault-micro-apps)
Localhost server manager and **Vault Micro-App Protocol v1** runtime for interactive HTML/JS micro-apps in `piframe`, importing the exact vendored `vault-micro-app-server.mjs` engine from `vault-skills`.
- Per-app `127.0.0.1:<port>` origin isolation with single-use launch tokens, port-qualified `HttpOnly; SameSite=Strict` cookies, `X-Micro-App: 1` header guards, offline-only default CSP, and strict `.vlock` / `.vlock-private` / dotfile / `.pi` / `.piframe` path-jail enforcement.
- File-tree context actions (**Run Micro-App in Browser**, **Stop Micro-App**) and **Settings → Vault Micro-Apps** management UI (`deterministicPorts`, `maxFileMb`, `allowNetwork` security ceiling, live running app list, **Open**, **Copy Launch URL**, **Restart**, **Stop**, **Stop All**).
- Exposes the `'vault.micro-apps'` cross-extension service (`getStatus`, `list`, `mount`, `createLaunchUrl`, `unmount`, `unmountAll`) for future browser extensions without modifying `piframe` core.
- Registers **zero server-launch Pi tools** (only `/vault-micro-apps`) and bundles the vendored `vault-micro-apps` skill (`skills/vault-micro-apps/`).

## Installing in `piframe` / `pi`

Install from npm (or from a local checkout path in **Settings → Extensions**):

```bash
pi install npm:piframe-vault-lock
pi install npm:piframe-vault-organizer
pi install npm:piframe-vault-micro-apps
```

## Syncing Upstream Skills from `vault-skills`

The vendored skill folders (`extensions/piframe-vault-lock/skills/vault-lock/`, `extensions/piframe-vault-organizer/skills/vault-organizer/`, and `extensions/piframe-vault-micro-apps/skills/vault-micro-apps/`) are mirrored from `vault-skills`:

```bash
# Sync from ../vault-skills (or override with --source / VAULT_SKILLS_DIR)
npm run sync-skills

# Verify zero drift between vault-skills and vendored copies
npm run sync-skills:check
```

## Migrating a Legacy Vault (`.pifenc` + `.pi/piframe-extension-data/piframe-organizer/`)

Use the zero-dependency two-phase atomic migration script to upgrade an existing legacy vault:

```bash
# 1. Preview changes without touching disk
node scripts/migrate-legacy-vault.mjs /path/to/vault --dry-run

# 2. Run migration (prompts securely for existing vault password)
node scripts/migrate-legacy-vault.mjs /path/to/vault

# Optional flags:
#   --skip-lock            Skip .pifenc -> .vlock conversion
#   --skip-organizer       Skip moving legacy organizer data -> organizer/
#   --skip-settings        Skip copying piframe-organizer.json -> piframe-vault-organizer.json
#   --password-stdin       Read existing password from stdin (for automation; --password is refused)
```

All `.vlock*` outputs are staged and verified in memory before any legacy `.pifenc`/`.pifprivate`/`.piflock-vault` file is removed; any mid-migration error rolls back all staged files and leaves the original vault untouched.

## Compatibility & Publish Order

These `0.3.0` packages target `piframe` host **`apiVersion: 2`** (`ctx.project`, `ctx.projectPath`, `ProjectTreeNode`, `ProjectFileLayerRegistration`, `onProjectClosed`, `globalThis.__PIFRAME__.getProjectPath()`) and depend on **`@piframe/ui@^0.2.0`** and **`@piframe/navigation@^0.2.0`** as `devDependencies`.

Publish `@piframe/{ui,navigation}@0.2.0` from `piframe` before running `npm ci` in `piframe-vault-extensions` CI or publishing `piframe-vault-lock@0.3.0` and `piframe-vault-organizer@0.3.0`.

## Development & Verification

Requires **Node.js `>= 22.19.0`**:

```bash
npm ci
npm run sync-skills:check
npm run typecheck
npm run build
npm test
```
