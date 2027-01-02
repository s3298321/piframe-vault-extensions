# Organizer Routines Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add `routines[]` (`label`, optional date-only `endDate`, `status: "ongoing" | "stopped"`) as lightweight mini-items inside Tactical Goal cards across `vault-skills` and `piframe-vault-organizer`, with Actions-identical UI/UX placed below Actions and green Kanban card status-dot support (with Actions taking precedence).

**Architecture:** Author the schema, workflow guidance, and zero-dependency validator in `vault-skills/skills/vault-organizer/`, then vendor into `piframe-vault-extensions` via `npm run sync-skills`. In `piframe-vault-organizer`, mirror the existing `actions[]` pipeline end-to-end (`types.ts` → `store.ts` → `main/index.ts` → `rpc-client.ts` → `OrganizerApp.tsx` → `ItemDetailModal.tsx`), extracting `AutoGrowTextarea` and `InlineRowTitle` from `ActionsSection.tsx` so `RoutinesSection.tsx` shares identical editing mechanics and styles, and extending `tactical-actions.ts` + `KanbanBoard.tsx` for unified status-dot precedence.

**Tech Stack:** Node.js >= 24 ESM (`node:test` in `vault-skills`), TypeScript 5.9, React 19, `@piframe/ui/react`, Vite 8, Vitest 5 (`jsdom`).

**Spec:** [docs/superpowers/specs/2027-01-02-organizer-routines-design.md](../specs/2027-01-02-organizer-routines-design.md)

## Global Constraints

- **Node version:** Node.js `>= 24.0.0` (prepend `~/.nvm/versions/node/v24.24.0/bin` to `PATH` when default shell resolves Node 18).
- **Backwards compatibility:** `validate-organizer.mjs` validates `routines` strictly when present and allows it to be omitted on legacy tactical goal JSON files; `OrganizerStore` normalizes missing `routines` to `[]` on read and initializes `routines: []` on newly created tactical goals.
- **Zero-dependency skill scripts:** `vault-skills/skills/vault-organizer/scripts/validate-organizer.mjs` uses Node stdlib only and never opens or reads `.vlock` files.
- **No Kanban state automation:** Adding, updating, stopping, or deleting routines MUST NEVER change a Tactical Goal's Kanban `state`.
- **Single source of truth for vendored skills:** Edit `vault-skills/skills/vault-organizer/` first, then run `npm run sync-skills` in `piframe-vault-extensions`.
- **UI/UX parity:** Use `@piframe/ui/react` primitives (`Button`, `DatePicker`, `IconButton`, `Select`), date-only `endDate` (no `TimePicker`, no yellow/red urgency styling on the date), `Ongoing` default status, and muted + strikethrough styling on `Stopped` rows.
- **Branches:** All work stays on `feat/organizer-routines` in both `vault-skills` and `piframe-vault-extensions`.

## Review Focus

1. **Legacy tactical JSON without `routines`:** Neither `validate-organizer.mjs` nor `OrganizerStore` (`getSnapshot`, `addRoutine`, `updateRoutine`, `deleteRoutine`) may fail when an existing tactical goal JSON file on disk omits `routines` (pinned in Task 1 & Task 3).
2. **Invalid `endDate` inputs:** Impossible calendar dates (`"2027-02-30"`) and datetime strings (`"2027-04-01T09:00"`) must be rejected by both `validate-organizer.mjs` and `OrganizerStore`, while whitespace-only `""` normalizes to `null` in `OrganizerStore` (pinned in Task 1 & Task 3).
3. **Ongoing routine with past/today `endDate` vs. action urgency:** An `ongoing` routine whose `endDate` is in the past or today still produces a `'green'` card dot (never yellow/red), and an overdue (`red`) or <24h (`yellow`) planned action always overrides an ongoing routine's green dot (pinned in Task 4).
4. **Clearing `endDate` & preserving Tactical Goal `state`:** Clearing a routine's `endDate` in the UI sends `endDate: null`, and routine mutations never alter `tactical.state` (pinned in Task 3 & Task 5).
5. **Private (`.json.vlock`) tactical goals:** Routine CRUD works on unlocked private tactical goals, persists encrypted to `.json.vlock`, and remains hidden when locked (pinned in Task 3).

---

### Task 1: Update `vault-organizer` skill, schema, and validator in `vault-skills`

**Files:**
- Modify: `/Users/sergeikravtsov/Documents/dev/vault-skills/skills/vault-organizer/SKILL.md`
- Modify: `/Users/sergeikravtsov/Documents/dev/vault-skills/skills/vault-organizer/references/schema.md`
- Modify: `/Users/sergeikravtsov/Documents/dev/vault-skills/skills/vault-organizer/scripts/validate-organizer.mjs`
- Test: `/Users/sergeikravtsov/Documents/dev/vault-skills/tests/vault-organizer-scripts.test.mjs`

**Interfaces:**
- Consumes: Existing `isValidDateOnly`, `isValidIsoTimestamp`, `isPlainObject` helpers in `validate-organizer.mjs`.
- Produces: Validated optional `routines?: TacticalGoalRoutine[]` schema (`{ id, label, endDate: null | "YYYY-MM-DD", status: "ongoing" | "stopped", createdAt, updatedAt }`) in `vault-skills/skills/vault-organizer/`.

- [ ] **Step 1: Write failing validator tests in `vault-skills/tests/vault-organizer-scripts.test.mjs`**

Add tests asserting:
1. A tactical goal omitting `routines` (legacy file) passes `validateOrganizer(dir)` with `ok: true` and `errors: []`.
2. A tactical goal with valid `routines` (`{ id: 'rtn_1', label: '30m Zone 2 run', endDate: '2027-04-01', status: 'ongoing', createdAt, updatedAt }` and a second with `endDate: null, status: 'stopped'`) passes `validateOrganizer(dir)` with `ok: true`.
3. Invalid `routines` fail with `INVALID_FIELD` errors for: non-array `routines`, empty `label`, impossible calendar date `endDate: '2027-02-30'`, datetime string `endDate: '2027-04-01T09:00'`, invalid `status: 'paused'`, and invalid `createdAt`/`updatedAt`.

- [ ] **Step 2: Run validator tests to verify RED**

Run: `node --test /Users/sergeikravtsov/Documents/dev/vault-skills/tests/vault-organizer-scripts.test.mjs`
Expected: FAIL (new invalid-routines test passes validation when it should report `INVALID_FIELD` errors).

- [ ] **Step 3: Implement `validateRoutinesArray` in `validate-organizer.mjs` and update `schema.md` + `SKILL.md`**

- In `skills/vault-organizer/scripts/validate-organizer.mjs`:
  - Add `const VALID_ROUTINE_STATUSES = new Set(['ongoing', 'stopped'])`.
  - Add `validateRoutinesArray(routines, relFile, addError)` mirroring `validateActionsArray`: checks `Array.isArray`, non-empty `id` and `label`, `endDate === null || isValidDateOnly(endDate)`, `VALID_ROUTINE_STATUSES.has(status)`, and `isValidIsoTimestamp` for `createdAt` and `updatedAt`.
  - In `validateEntityObject` under `tactical-goals`, call `if (obj.routines !== undefined) validateRoutinesArray(obj.routines, relFile, addError)`.
- In `skills/vault-organizer/references/schema.md`:
  - Add `routines[].endDate` (`null` or valid calendar date `"YYYY-MM-DD"`) to Section 3 (Timestamp & Date Formats).
  - Add `routines` example entry and field row (`TacticalGoalRoutine[]`, optional on legacy files) in Section 4.3 (Tactical Goal).
  - Add `TacticalGoalRoutine` definition under Section 4.4 (Sub-Objects).
- In `skills/vault-organizer/SKILL.md`:
  - Add **Routines** bullet directly below **Actions** under Tier 3 Tactical Goal key fields (`{ id, label, endDate, status }`, `endDate` is `null` or `YYYY-MM-DD`, `status` is `ongoing | stopped`, never auto-changes Kanban `state`).
  - Mention ongoing routines (`routines[]`) alongside `requires_routine` in the Daily check-in and Weekly review guidance.

- [ ] **Step 4: Run all `vault-skills` tests to verify GREEN**

Run: `node --test /Users/sergeikravtsov/Documents/dev/vault-skills/tests/*.test.mjs`
Expected: All tests pass, 0 failures.

- [ ] **Step 5: Commit in `vault-skills`**

```bash
git -C /Users/sergeikravtsov/Documents/dev/vault-skills add skills/vault-organizer/ tests/vault-organizer-scripts.test.mjs
git -C /Users/sergeikravtsov/Documents/dev/vault-skills commit -m "feat(vault-organizer): add routines schema, skill guidance, and validator support"
```

---

### Task 2: Sync vendored `vault-organizer` skill into `piframe-vault-extensions`

**Files:**
- Modify: `/Users/sergeikravtsov/Documents/dev/piframe-vault-extensions/extensions/piframe-vault-organizer/skills/vault-organizer/SKILL.md`
- Modify: `/Users/sergeikravtsov/Documents/dev/piframe-vault-extensions/extensions/piframe-vault-organizer/skills/vault-organizer/references/schema.md`
- Modify: `/Users/sergeikravtsov/Documents/dev/piframe-vault-extensions/extensions/piframe-vault-organizer/skills/vault-organizer/scripts/validate-organizer.mjs`

**Interfaces:**
- Consumes: Task 1 changes in `/Users/sergeikravtsov/Documents/dev/vault-skills/skills/vault-organizer/`.
- Produces: In-sync vendored skill verified by `npm run sync-skills:check`.

- [ ] **Step 1: Verify `sync-skills:check` currently reports drift**

Run: `cd /Users/sergeikravtsov/Documents/dev/piframe-vault-extensions && npm run sync-skills:check`
Expected: Non-zero exit reporting `DRIFTED` for `SKILL.md`, `references/schema.md`, and `scripts/validate-organizer.mjs`.

- [ ] **Step 2: Run `npm run sync-skills` and re-verify**

Run: `cd /Users/sergeikravtsov/Documents/dev/piframe-vault-extensions && npm run sync-skills && npm run sync-skills:check && npm run test:scripts`
Expected: Exit 0, vendored skills match upstream, all script tests pass.

- [ ] **Step 3: Commit in `piframe-vault-extensions`**

```bash
git -C /Users/sergeikravtsov/Documents/dev/piframe-vault-extensions add extensions/piframe-vault-organizer/skills/vault-organizer/
git -C /Users/sergeikravtsov/Documents/dev/piframe-vault-extensions commit -m "chore(organizer): sync vault-organizer skill with routines spec"
```

---

### Task 3: Add `routines` types, `OrganizerStore` CRUD, backend RPCs, and renderer RPC client

**Files:**
- Modify: `/Users/sergeikravtsov/Documents/dev/piframe-vault-extensions/extensions/piframe-vault-organizer/src/shared/types.ts`
- Modify: `/Users/sergeikravtsov/Documents/dev/piframe-vault-extensions/extensions/piframe-vault-organizer/src/main/store.ts`
- Modify: `/Users/sergeikravtsov/Documents/dev/piframe-vault-extensions/extensions/piframe-vault-organizer/src/main/index.ts`
- Modify: `/Users/sergeikravtsov/Documents/dev/piframe-vault-extensions/extensions/piframe-vault-organizer/src/renderer/rpc-client.ts`
- Test: `/Users/sergeikravtsov/Documents/dev/piframe-vault-extensions/extensions/piframe-vault-organizer/tests/store.test.ts`

**Interfaces:**
- Consumes: Task 1 schema (`TacticalRoutine` shape).
- Produces:
  - `src/shared/types.ts`:
    - `export type TacticalRoutineStatus = 'ongoing' | 'stopped'`
    - `export interface TacticalRoutine { id: string; label: string; endDate: string | null; status: TacticalRoutineStatus; createdAt: string; updatedAt: string }`
    - `export interface AddTacticalRoutineInput { label: string; endDate?: string | null; status?: TacticalRoutineStatus }`
    - `export interface UpdateTacticalRoutineInput { label?: string; endDate?: string | null; status?: TacticalRoutineStatus }`
    - `routines: TacticalRoutine[]` on `OrganizerTactical`
  - `src/main/store.ts` (`OrganizerStore`):
    - `addRoutine(tacticalId: string, input: AddTacticalRoutineInput): Promise<TacticalRoutine>`
    - `updateRoutine(tacticalId: string, routineId: string, patch: UpdateTacticalRoutineInput): Promise<TacticalRoutine>`
    - `deleteRoutine(tacticalId: string, routineId: string): Promise<boolean>`
  - `src/main/index.ts` RPCs: `organizer.addRoutine`, `organizer.updateRoutine`, `organizer.deleteRoutine`
  - `src/renderer/rpc-client.ts` (`OrganizerRpcClient`): `addRoutine`, `updateRoutine`, `deleteRoutine`

- [ ] **Step 1: Write failing store tests in `tests/store.test.ts`**

Add tests covering:
1. Full CRUD (`addRoutine` defaulting `status: 'ongoing'` and `endDate: null`, `updateRoutine` updating `label`/`endDate`/`status` and clearing `endDate` via `null` or `""`, `deleteRoutine` returning `true` then `false`), asserting `tactical.state` never changes across all operations.
2. Validation errors: rejects empty `label`, impossible date `'2027-02-30'`, datetime string `'2027-04-01T09:00'`, and invalid `status`.
3. Legacy tactical JSON on disk without `routines` key loads via `getSnapshot()` with `routines: []` and accepts `addRoutine()` cleanly.
4. Private `.json.vlock` tactical goal supports `addRoutine` / `updateRoutine` / `deleteRoutine` while unlocked and hides routines when locked.

- [ ] **Step 2: Run `store.test.ts` to verify RED**

Run: `export PATH="$HOME/.nvm/versions/node/v24.24.0/bin:$PATH" && cd /Users/sergeikravtsov/Documents/dev/piframe-vault-extensions/extensions/piframe-vault-organizer && npx vitest run tests/store.test.ts`
Expected: FAIL (`store.addRoutine is not a function`).

- [ ] **Step 3: Implement types, store methods, backend RPCs, and renderer RPC client**

- `src/shared/types.ts`: add `TacticalRoutineStatus`, `TacticalRoutine`, `AddTacticalRoutineInput`, `UpdateTacticalRoutineInput`, and `routines: TacticalRoutine[]` on `OrganizerTactical`.
- `src/main/store.ts`:
  - Add `VALID_ROUTINE_STATUSES = new Set<TacticalRoutineStatus>(['ongoing', 'stopped'])`, `normalizeOptionalEndDate(value: string | null | undefined): string | null` (valid `YYYY-MM-DD` or `null`, throwing on invalid calendar date or datetime), and `normalizeRoutineStatus(value, fallback)`.
  - In `readEntity`, normalize `!Array.isArray(tacticalEntity.routines)` to `[]` right alongside `actions`.
  - In `createTactical`, initialize `routines: []`.
  - Implement `addRoutine`, `updateRoutine`, and `deleteRoutine` mirroring `addAction`/`updateAction`/`deleteAction` (`runSerialized`, optimistic no-op return when unchanged in `updateRoutine`, bump `tactical.updatedAt`).
- `src/main/index.ts`:
  - Add `VALID_ROUTINE_STATUSES` + `optionalRoutineStatus`.
  - Register `organizer.addRoutine`, `organizer.updateRoutine`, and `organizer.deleteRoutine` (calling `emitChanged()` on add/update and when `deleted` is `true`).
- `src/renderer/rpc-client.ts`:
  - Add `addRoutine`, `updateRoutine`, and `deleteRoutine` to `OrganizerRpcClient` and `createOrganizerRpcClient`.
- Update existing test helpers (`makeTactical` in `tests/workspace-reactivity.test.tsx` and `tests/journal-ask-about.test.tsx`) to include `routines: []` so `tsc --noEmit` stays green.

- [ ] **Step 4: Run `typecheck` and `tests/store.test.ts` to verify GREEN**

Run: `export PATH="$HOME/.nvm/versions/node/v24.24.0/bin:$PATH" && cd /Users/sergeikravtsov/Documents/dev/piframe-vault-extensions/extensions/piframe-vault-organizer && npm run typecheck && npx vitest run tests/store.test.ts`
Expected: Typecheck clean, all `store.test.ts` tests pass.

- [ ] **Step 5: Commit**

```bash
git -C /Users/sergeikravtsov/Documents/dev/piframe-vault-extensions add extensions/piframe-vault-organizer/src/shared/types.ts extensions/piframe-vault-organizer/src/main/store.ts extensions/piframe-vault-organizer/src/main/index.ts extensions/piframe-vault-organizer/src/renderer/rpc-client.ts extensions/piframe-vault-organizer/tests/
git -C /Users/sergeikravtsov/Documents/dev/piframe-vault-extensions commit -m "feat(organizer): add routines data model, store CRUD, and RPC handlers"
```

---

### Task 4: Kanban card status-dot evaluation with routine support and action precedence

**Files:**
- Modify: `/Users/sergeikravtsov/Documents/dev/piframe-vault-extensions/extensions/piframe-vault-organizer/src/renderer/tactical-actions.ts`
- Modify: `/Users/sergeikravtsov/Documents/dev/piframe-vault-extensions/extensions/piframe-vault-organizer/src/renderer/components/KanbanBoard.tsx`
- Test: `/Users/sergeikravtsov/Documents/dev/piframe-vault-extensions/extensions/piframe-vault-organizer/tests/routines-status-dot.test.ts`

**Interfaces:**
- Consumes: `TacticalRoutine`, `TacticalRoutineStatus`, `OrganizerTactical.routines` from Task 3.
- Produces:
  - `src/renderer/tactical-actions.ts`:
    - `export const ROUTINE_STATUS_OPTIONS: readonly { value: TacticalRoutineStatus; label: string }[]` (`Ongoing`, `Stopped`)
    - `export interface TacticalStatusDot { color: TacticalActionUrgency; label: string }`
    - `export function evaluateTacticalStatusDot(actions: readonly Pick<TacticalAction, 'dueAt' | 'status'>[] | undefined, routines: readonly Pick<TacticalRoutine, 'status'>[] | undefined, nowMs?: number): TacticalStatusDot | null`
  - `src/renderer/components/KanbanBoard.tsx`: renders `.org-card-action-dot` from `evaluateTacticalStatusDot(tactical.actions, tactical.routines, nowMs)`.

- [ ] **Step 1: Write failing unit tests in `tests/routines-status-dot.test.ts`**

Test `evaluateTacticalStatusDot`:
1. No actions and no routines → `null`.
2. Only `stopped` routines → `null`.
3. `ongoing` routine (with `endDate: null`, future `endDate`, today `endDate`, or past `endDate`) and no planned actions → `{ color: 'green', label: 'Ongoing routine' }`.
4. `ongoing` routine + future planned action (`green`) → `{ color: 'green', label: 'Planned action scheduled' }`.
5. `ongoing` routine + planned action due within 24h (`yellow`) → `{ color: 'yellow', label: 'Planned action due within 24 hours' }`.
6. `ongoing` routine + overdue planned action (`red`) → `{ color: 'red', label: 'Planned action overdue' }`.
7. `ongoing` routine + `done`/`cancelled` actions → `{ color: 'green', label: 'Ongoing routine' }`.

- [ ] **Step 2: Run test to verify RED**

Run: `export PATH="$HOME/.nvm/versions/node/v24.24.0/bin:$PATH" && cd /Users/sergeikravtsov/Documents/dev/piframe-vault-extensions/extensions/piframe-vault-organizer && npx vitest run tests/routines-status-dot.test.ts`
Expected: FAIL (`evaluateTacticalStatusDot` not exported).

- [ ] **Step 3: Implement `ROUTINE_STATUS_OPTIONS` and `evaluateTacticalStatusDot` and wire into `KanbanBoard.tsx`**

- In `src/renderer/tactical-actions.ts`: export `ROUTINE_STATUS_OPTIONS`, `TacticalStatusDot`, and `evaluateTacticalStatusDot(actions, routines, nowMs)`.
- In `src/renderer/components/KanbanBoard.tsx`: replace `evaluateTacticalActionUrgency(tactical.actions, nowMs)` with `evaluateTacticalStatusDot(tactical.actions, tactical.routines, nowMs)`, setting `data-urgency={statusDot.color}`, `aria-label={statusDot.label}`, and `title={statusDot.label}`.

- [ ] **Step 4: Run tests to verify GREEN**

Run: `export PATH="$HOME/.nvm/versions/node/v24.24.0/bin:$PATH" && cd /Users/sergeikravtsov/Documents/dev/piframe-vault-extensions/extensions/piframe-vault-organizer && npx vitest run tests/routines-status-dot.test.ts`
Expected: PASS (all cases).

- [ ] **Step 5: Commit**

```bash
git -C /Users/sergeikravtsov/Documents/dev/piframe-vault-extensions add extensions/piframe-vault-organizer/src/renderer/tactical-actions.ts extensions/piframe-vault-organizer/src/renderer/components/KanbanBoard.tsx extensions/piframe-vault-organizer/tests/routines-status-dot.test.ts
git -C /Users/sergeikravtsov/Documents/dev/piframe-vault-extensions commit -m "feat(organizer): show green Kanban status dot for ongoing routines with action precedence"
```

---

### Task 5: Build `RoutinesSection` UI, extract shared mini-item controls, wire into `ItemDetailModal` & `OrganizerApp`, and verify end-to-end

**Files:**
- Create: `/Users/sergeikravtsov/Documents/dev/piframe-vault-extensions/extensions/piframe-vault-organizer/src/renderer/components/MiniItemControls.tsx`
- Create: `/Users/sergeikravtsov/Documents/dev/piframe-vault-extensions/extensions/piframe-vault-organizer/src/renderer/components/RoutinesSection.tsx`
- Modify: `/Users/sergeikravtsov/Documents/dev/piframe-vault-extensions/extensions/piframe-vault-organizer/src/renderer/components/ActionsSection.tsx`
- Modify: `/Users/sergeikravtsov/Documents/dev/piframe-vault-extensions/extensions/piframe-vault-organizer/src/renderer/components/ItemDetailModal.tsx`
- Modify: `/Users/sergeikravtsov/Documents/dev/piframe-vault-extensions/extensions/piframe-vault-organizer/src/renderer/OrganizerApp.tsx`
- Modify: `/Users/sergeikravtsov/Documents/dev/piframe-vault-extensions/extensions/piframe-vault-organizer/src/renderer/styles.css`
- Test: `/Users/sergeikravtsov/Documents/dev/piframe-vault-extensions/extensions/piframe-vault-organizer/tests/routines-ui.test.tsx`

**Interfaces:**
- Consumes: `TacticalRoutine`, `AddTacticalRoutineInput`, `UpdateTacticalRoutineInput` (Task 3), `ROUTINE_STATUS_OPTIONS` and `evaluateTacticalStatusDot` (Task 4).
- Produces:
  - `MiniItemControls.tsx`: `AutoGrowTextarea`, `InlineRowTitle`
  - `RoutinesSection.tsx`: `RoutinesSectionProps`, `RoutinesSection`
  - `ItemDetailModalProps`: `onAddRoutine`, `onUpdateRoutine`, `onDeleteRoutine`

- [ ] **Step 1: Write failing UI integration tests in `tests/routines-ui.test.tsx`**

Mount `OrganizerApp` with a mock RPC harness and test:
1. Opening a Tactical Goal card shows `[data-field="routines"]` positioned directly after `[data-field="actions"]` with `No routines yet.` empty state.
2. Clicking `Add routine`, filling label, optionally setting end date (verifying no `TimePicker` is rendered in the routines section), keeping default `Ongoing`, and submitting calls `organizer.addRoutine` with `{ tacticalId, label, endDate, status: 'ongoing' }` and renders the new routine row + green `.org-card-action-dot` on the Kanban card.
3. Inline editing the routine label, changing status to `Stopped` (adds `is-status-stopped` class and removes green card dot when no other ongoing routine/planned action exists), clearing `endDate` sends `endDate: null`, and deleting calls `organizer.deleteRoutine`.
4. With an overdue action (`red`) + an ongoing routine on the same card, the Kanban card dot renders `data-urgency="red"`.
5. `styles.css` applies muted + `line-through` styling to `.org-action-row.is-status-stopped .org-inline-text.org-action-label` (asserted via `fs.readFileSync` per repo CSS test rule).

- [ ] **Step 2: Run `tests/routines-ui.test.tsx` to verify RED**

Run: `export PATH="$HOME/.nvm/versions/node/v24.24.0/bin:$PATH" && cd /Users/sergeikravtsov/Documents/dev/piframe-vault-extensions/extensions/piframe-vault-organizer && npx vitest run tests/routines-ui.test.tsx`
Expected: FAIL (`[data-field="routines"]` not found).

- [ ] **Step 3: Implement `MiniItemControls.tsx`, `RoutinesSection.tsx`, refactor `ActionsSection.tsx`, and wire `ItemDetailModal.tsx`, `OrganizerApp.tsx`, and `styles.css`**

- Extract `AutoGrowTextarea` and `InlineRowTitle` (renamed from `ActionInlineTitle`) into `MiniItemControls.tsx` and import them in `ActionsSection.tsx` without changing `ActionsSection` behavior.
- Create `RoutinesSection.tsx` mirroring `ActionsSection.tsx` with:
  - `data-field="routines"`, heading `Routines`, `Add routine` / `Close add routine form` buttons, empty state `No routines yet.`
  - Add form: `AutoGrowTextarea` (`Routine label…`), `DatePicker` (`End date (optional)…`, no `TimePicker`), `Select` (`Ongoing` / `Stopped`, default `ongoing`), `Cancel` / `Add`.
  - Row: `className={\`org-action-row is-status-${routine.status}\`}`, `data-routine-id={routine.id}`, `data-status={routine.status}`, `InlineRowTitle`, delete `IconButton`, `DatePicker` (`Add end date…`, passing `endDate: nextDate.trim() || null` on change, no `data-urgency`), status `Select` (`Ongoing` / `Stopped`).
- In `ItemDetailModal.tsx`: add `onAddRoutine`, `onUpdateRoutine`, `onDeleteRoutine` props and render `<div className="org-left-divider" role="separator" />` + `<RoutinesSection key={\`routines-section:${tactical.id}\`} routines={tactical.routines ?? []} ... />` immediately below `<ActionsSection />`.
- In `OrganizerApp.tsx`: wire `onAddRoutine`, `onUpdateRoutine`, `onDeleteRoutine` via `runMutation(() => rpc.*Routine(...))`.
- In `styles.css`: add `.org-action-row.is-status-stopped .org-inline-text.org-action-label` alongside the `.is-status-done` / `.is-status-cancelled` rule.

- [ ] **Step 4: Run full verification across BOTH repos**

Run:
- `node --test /Users/sergeikravtsov/Documents/dev/vault-skills/tests/*.test.mjs`
- `export PATH="$HOME/.nvm/versions/node/v24.24.0/bin:$PATH" && cd /Users/sergeikravtsov/Documents/dev/piframe-vault-extensions && npm run sync-skills:check && npm run typecheck && npm test && npm run build`

Expected: All commands exit 0 with 0 failures and freshly built `dist/piframe/*.mjs` bundles.

- [ ] **Step 5: Commit**

```bash
git -C /Users/sergeikravtsov/Documents/dev/piframe-vault-extensions add extensions/piframe-vault-organizer/src/ extensions/piframe-vault-organizer/tests/routines-ui.test.tsx
git -C /Users/sergeikravtsov/Documents/dev/piframe-vault-extensions commit -m "feat(organizer): add RoutinesSection UI below Actions in tactical goal cards"
```
