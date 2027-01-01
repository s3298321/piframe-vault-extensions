# piframe-vault-organizer

Visual Purposes, Strategic Goals, and Tactical Goals Kanban workspace for `piframe`, built on top of the open **`vault-organizer`** specification from [`vault-skills`](https://github.com/s3298321/vault-skills).

- **Portable vault storage:** Reads and writes plain JSON files in `<vault>/organizer/` (`purposes/`, `strategic-goals/`, `tactical-goals/`), never inside `.pi/`.
- **Live external-edit sync:** Watches `organizer/` on disk so edits by Pi, Antigravity, Codex, or remote sync appear immediately while protecting unsaved form drafts.
- **Zero domain-logic Pi tools:** Ships the vendored `vault-organizer` skill so Pi edits JSON directly with built-in file tools at parity with any other agent, plus 4 pure UI tools (`organizer_get_active_item`, `organizer_open_item`, `organizer_close_item`, `organizer_set_filters`).
- **Vault Lock compatible:** Delegates `.json.vlock` items to `piframe-vault-lock` via `'vault.privacy'`; `.vlock-private` folders default new items to `.json.vlock` while still allowing individual items to be made public.
