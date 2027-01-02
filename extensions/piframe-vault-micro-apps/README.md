# piframe-vault-micro-apps

Localhost server manager and **Vault Micro-App Protocol v1** runtime for `piframe`, importing the exact zero-dependency server engine (`skills/vault-micro-apps/scripts/vault-micro-app-server.mjs`) from [`vault-skills`](https://github.com/s3298321/vault-skills).

## Features

- **Per-app origin isolation:** Each mounted micro-app subfolder runs on its own `127.0.0.1:<port>` origin with exact `Host` checking, single-use 60-second launch tokens exchanged for port-qualified `HttpOnly; SameSite=Strict` cookies (`__micro_app_session_<port>`), `X-Micro-App: 1` API header guards, strict `Sec-Fetch-Site: same-origin`, and an offline-only default CSP (`connect-src 'self' data: blob:`).
- **Path-jail & Vault Lock safety:** Refuses mounting the vault root, `.vlock-vault`, `.pi/`, `.piframe/`, `.git/`, dotfiles, `.vlock` files, `.vlock-private` subtrees, or escaping symlinks.
- **Human-triggered launch & management:** Provides **Run Micro-App in Browser** and **Stop Micro-App** context actions in the file tree plus a **Settings → Vault Micro-Apps** tab (`deterministicPorts`, `maxFileMb`, `allowNetwork`, live running app controls, and **Restart** for stale settings).
- **Zero server-launch Pi tools:** Registers only the `/vault-micro-apps` status command and ships the vendored `vault-micro-apps` skill (`skills/vault-micro-apps/`) so agents author portable HTML/JS micro-apps without silently starting servers or opening browser windows.

## Installing

```bash
pi install npm:piframe-vault-micro-apps
```

Or add the local `extensions/piframe-vault-micro-apps` directory in **Settings → Extensions**.

## Cross-Extension Service (`'vault.micro-apps'`)

Other `piframe` extensions (such as a browser pane extension) can control micro-app servers through `ctx.services` without coupling to `piframe` core:

| Method | Params | Returns |
| --- | --- | --- |
| `getStatus` | — | `{ projectOpen, apps }` (`MountedMicroAppSummary[]`, no `sessionToken`) |
| `list` | — | `MountedMicroAppSummary[]` |
| `mount` | `{ path, entry?, allowNetwork? }` | `{ app, launchUrl }` |
| `createLaunchUrl` | `{ appId?, path?, entry? }` | `{ app, launchUrl }` |
| `unmount` | `{ appId?, path? }` | `{ stopped }` |
| `unmountAll` | — | `{ stoppedCount }` |

- `Settings → Vault Micro-Apps` `allowNetwork` acts as a **hard security ceiling**: `mount({ allowNetwork: true })` is rejected when the setting is `false`.
- Running servers keep their startup `allowNetwork` and `maxFileBytes` until stopped or restarted.

## Syncing Upstream Skill Files

`skills/vault-micro-apps/` is mirrored directly from `vault-skills/skills/vault-micro-apps/` via the repository root:

```bash
npm run sync-skills
npm run sync-skills:check
```
