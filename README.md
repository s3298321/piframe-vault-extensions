# piframe-vault-extensions

Standalone [`piframe`](https://github.com/s3298321/piframe) extensions built on top of [`vault-skills`](https://github.com/s3298321/vault-skills).

Both extensions are self-contained npm packages that bundle the corresponding `vault-skills` skill (`vault-lock` and `vault-organizer`) so installing them in `piframe` or `pi` works out of the box, while keeping all vault files and specs 100% harness-agnostic.

## Extensions

### [`piframe-vault-lock`](./extensions/piframe-vault-lock)
Local post-quantum file & folder encryption for `piframe` implementing the open **Vault Lock v1** format (`scrypt` + `HKDF-SHA-512` + `AES-256-GCM`, `.vlock`, `.vlock-vault`, recursive `.vlock-private`).
- Decrypts strictly in Electron Main memory with zero disk cache and **zero Pi tools** (only `/vault-lock-status`).
- Exposes the `'vault.privacy'` cross-extension service on normal project-relative paths (blocking `.pi/` and `.piframe/`).
- Bundles the vendored `vault-lock` skill (`skills/vault-lock/`).

### [`piframe-vault-organizer`](./extensions/piframe-vault-organizer)
Visual Purpose → Strategic Goal → Tactical Goal workspace for `piframe` managing plain JSON (and optional `.json.vlock`) files under a configurable vault folder (default `organizer/`).
- Pointer-only **Storage Folder** setting (`organizerDir`, default `organizer`) in **Settings → Organizer**.
- Live workspace updates via `ctx.project.watch` when external agents edit files on disk, with non-destructive conflict protection for unsaved modal edits.
- Folder-level `.vlock-private` awareness (forces `.json.vlock` and suppresses plaintext `activity.jsonl` inside private subtrees).
- Registers **only 4 pure UI awareness/navigation Pi tools** (`organizer_get_active_item`, `organizer_open_item`, `organizer_close_item`, `organizer_set_filters`) — zero domain CRUD tools, leaving file edits to standard agent tools guided by the vendored `vault-organizer` skill (`skills/vault-organizer/`).

## Installing in `piframe` / `pi`

Install from npm (or from a local checkout path in **Settings → Extensions**):

```bash
pi install npm:piframe-vault-lock
pi install npm:piframe-vault-organizer
```

## Syncing Upstream Skills from `vault-skills`

The vendored skill folders (`extensions/piframe-vault-lock/skills/vault-lock/` and `extensions/piframe-vault-organizer/skills/vault-organizer/`) are mirrored from `vault-skills`:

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
#   --organizer-dir <dir>  Custom vault-relative target folder (default: organizer)
#   --skip-lock            Skip .pifenc -> .vlock conversion
#   --skip-organizer       Skip moving legacy organizer data
#   --skip-settings        Skip copying piframe-organizer.json -> piframe-vault-organizer.json
#   --password-stdin       Read existing password from stdin (for automation; --password is refused)
```

All `.vlock*` outputs are staged and verified in memory before any legacy `.pifenc`/`.pifprivate`/`.piflock-vault` file is removed; any mid-migration error rolls back all staged files and leaves the original vault untouched.

## Compatibility & Publish Order

These `0.2.0` packages target `piframe` host **`apiVersion: 2`** (`ctx.project`, `ctx.projectPath`, `ProjectTreeNode`, `ProjectFileLayerRegistration`, `onProjectClosed`, `globalThis.__PIFRAME__.getProjectPath()`) and depend on **`@piframe/ui@^0.2.0`**, **`@piframe/navigation@^0.2.0`**, and **`@piframe/activity-log@^0.2.0`** as `devDependencies`.

Publish `@piframe/{ui,navigation,activity-log}@0.2.0` from `piframe` before running `npm ci` in `piframe-vault-extensions` CI or publishing `piframe-vault-lock@0.2.0` and `piframe-vault-organizer@0.2.0`.

## Development & Verification

Requires **Node.js `>= 22.19.0`**:

```bash
npm ci
npm run sync-skills:check
npm run typecheck
npm run build
npm test
```
