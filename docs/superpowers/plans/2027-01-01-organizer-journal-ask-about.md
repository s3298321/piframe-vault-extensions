# Organizer Journal Editor "Ask about this" Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add floating **Ask about this** text-selection quoting to the journal editor in `piframe-vault-organizer`, supporting both public items and unlocked private (`.vlock`) items identically to piframe's locked-file editors.

**Architecture:** Extract pure quote-building and `<textarea>` selection-measurement helpers into `src/renderer/journal-ask-about.ts`, add selection tracking to `JournalEditor` in `JournalTimeline.tsx`, and render `@piframe/ui`'s `<AskAboutPill>` in `ItemDetailModal.tsx` wired to `ctx.chat.askAbout` from `OrganizerApp.tsx`.

**Tech Stack:** TypeScript, React 19, `@piframe/ui/react` (`AskAboutPill`), Vitest + jsdom, Vite 8.

**Spec:** `docs/superpowers/specs/2027-01-01-organizer-journal-ask-about-design.md`

## Global Constraints

- Node.js `>= 24.0.0` required (prepend `/Users/sergeikravtsov/.nvm/versions/node/v24.24.0/bin` to `PATH` when default shell uses an older Node).
- Zero new npm dependencies; use `@piframe/ui/react`'s `<AskAboutPill>`.
- `ChatQuote` uses `source: 'extension'`, no `filePath`, single-line `meta.label` (`Journal · <Item Title>`), and single-line `meta.context` (no embedded `\r` or `\n`).
- Private items must never include unquoted item content or file-read hints in `meta.context`, and must note that the item is a locked `.vlock` item where only the quoted excerpt is shared.
- Any `document`/`window` listener must bail out when the Organizer workspace is parked (`[inert]` or `[aria-hidden="true"]`).
- Verify with `npm run typecheck && npm test && npm run build` inside `extensions/piframe-vault-organizer`.

## Review Focus

- **Multiline / control-character titles in `meta.label` and `meta.context`:** Titles containing newlines or extra whitespace must be collapsed to single-line strings so piframe's JSONL quote parser never breaks.
- **Drag-release outside the textarea & parked workspace guard:** Releasing a drag selection outside the textarea must still show the pill; releasing while the workspace is parked (`[inert]`) must never trigger a pill.
- **Whitespace-only selection, typing, scrolling, blur, and entry/item switching:** Any of these must immediately dismiss the floating pill so stale offers cannot quote wrong text or wrong entries.
- **Vault lock while a private item's journal pill is visible:** Locking the vault must purge the private item, close the modal, and remove the pill with zero lingering DOM or callbacks.
- **Modal stacking & confirmation dialog suppression:** The pill must render outside `.org-detail-dialog` with `z-index: 50` (above `.org-modal-backdrop` at `z-index: 40`) and hide whenever a `ConfirmDialog` is open or the modal is closing.

---

### Task 1: Quote Builder & Textarea Selection Geometry Helper (`journal-ask-about.ts`)

**Files:**
- Create: `extensions/piframe-vault-organizer/src/renderer/journal-ask-about.ts`
- Create: `extensions/piframe-vault-organizer/tests/journal-ask-about.test.tsx`

**Interfaces:**
- Consumes: `ChatQuote`, `JournalEntry`, `OrganizerEntityKind` from `../shared/types`
- Produces:
  - `export interface BuildJournalAskQuoteParams { selectedText: string; itemKind: OrganizerEntityKind; itemId: string; itemTitle: string; isPrivate: boolean; editingEntry: JournalEntry | null }`
  - `export function buildJournalAskQuote(params: BuildJournalAskQuoteParams): ChatQuote`
  - `export function clampAskPillPosition(x: number, y: number, viewportWidth?: number): { x: number; y: number }`
  - `export function measureTextareaSelectionPoint(textarea: HTMLTextAreaElement, start: number, end: number, fallbackPoint?: { x: number; y: number } | null): { x: number; y: number } | null`

- [ ] **Step 1: Write failing unit tests for `buildJournalAskQuote`, `clampAskPillPosition`, and `measureTextareaSelectionPoint`**

Create `extensions/piframe-vault-organizer/tests/journal-ask-about.test.tsx` asserting:
1. Public existing journal entry produces `source: 'extension'`, no `filePath`, trimmed `text`, `meta.label === 'Journal · Launch Plan'`, and single-line `meta.context` containing `organizer tactical id=tac_1, title="Launch Plan", journalEntryId=j_1, timestamp=2027-01-01T10:00:00.000Z`.
2. Public new-entry draft (`editingEntry: null`) includes `draft=new_journal_entry` in `meta.context`.
3. Private item (`isPrivate: true`) produces `meta.label === 'Journal · Private Reflection'` and single-line `meta.context` marking `private organizer purpose`, containing the title and entry metadata, stating that only the quoted excerpt is shared / not to read or open the encrypted `.vlock` file, and omitting `id=` so Pi is not nudged to call `organizer_open_item`.
4. Multiline/whitespace-heavy titles collapse to single spaces with zero `\n` or `\r` in `meta.label` or `meta.context`, and empty title falls back to `Untitled`.
5. `clampAskPillPosition` clamps `x` to `[72, Math.max(72, viewportWidth - 72)]` and `y` to `>= 52`.
6. `measureTextareaSelectionPoint` falls back cleanly to `fallbackPoint` or textarea rect top-center when mirror rects are zero (jsdom) and returns `null` when both mirror and textarea rect are zero and no fallback point is given.

- [ ] **Step 2: Run test to verify it fails**

Run: `PATH="/Users/sergeikravtsov/.nvm/versions/node/v24.24.0/bin:$PATH" npm --prefix /Users/sergeikravtsov/Documents/dev/piframe-vault-extensions/extensions/piframe-vault-organizer test -- tests/journal-ask-about.test.tsx`
Expected: FAIL (module `../src/renderer/journal-ask-about` does not exist).

- [ ] **Step 3: Implement `extensions/piframe-vault-organizer/src/renderer/journal-ask-about.ts`**

Implement:
- `sanitizeSingleLine(value: string): string` (replaces `[\r\n\s]+` with a single space and trims; quotes inside title escaped or replaced cleanly).
- `buildJournalAskQuote(params: BuildJournalAskQuoteParams): ChatQuote` matching the exact label/context formats in the spec.
- `clampAskPillPosition(x: number, y: number, viewportWidth?: number): { x: number; y: number }`.
- `measureTextareaSelectionPoint(textarea, start, end, fallbackPoint)`:
  - Creates an off-screen mirror `<div>` styled from `getComputedStyle(textarea)` (`boxSizing`, `width`, `font*`, `lineHeight`, `letterSpacing`, `padding*`, `border*`, `whiteSpace: 'pre-wrap'`, `wordWrap: 'break-word'`, `overflowWrap: 'break-word'`, `tabSize`), appends text up to `start`, a `<span>` wrapping the selected slice (or `\u200b`), and remaining text, appends temporarily to `document.body`, measures `span.getBoundingClientRect()` relative to mirror rect + `textarea.getBoundingClientRect()` minus `textarea.scrollTop`/`textarea.scrollLeft`, and removes the mirror in `finally`.
  - If the measured span has non-zero dimensions, returns `{ x: rect.left + (spanRect.left - mirrorRect.left) + spanRect.width / 2 - textarea.scrollLeft, y: rect.top + (spanRect.top - mirrorRect.top) - textarea.scrollTop }` clamped inside the textarea's visible vertical bounds `[rect.top, rect.bottom]`.
  - Otherwise falls back to `fallbackPoint` (if provided and finite) or `{ x: rect.left + rect.width / 2, y: rect.top + 8 }` when `rect.width > 0 || rect.height > 0`, else `null`.

- [ ] **Step 4: Run test to verify it passes**

Run: `PATH="/Users/sergeikravtsov/.nvm/versions/node/v24.24.0/bin:$PATH" npm --prefix /Users/sergeikravtsov/Documents/dev/piframe-vault-extensions/extensions/piframe-vault-organizer test -- tests/journal-ask-about.test.tsx`
Expected: PASS (all unit tests green).

- [ ] **Step 5: Commit Task 1**

```bash
git -C /Users/sergeikravtsov/Documents/dev/piframe-vault-extensions add extensions/piframe-vault-organizer/src/renderer/journal-ask-about.ts extensions/piframe-vault-organizer/tests/journal-ask-about.test.tsx
git -C /Users/sergeikravtsov/Documents/dev/piframe-vault-extensions commit -m "feat(organizer): add journal ask-about quote and selection helpers"
```

---

### Task 2: Wire Selection Tracking in `JournalEditor`, `<AskAboutPill>` in `ItemDetailModal`, `OrganizerApp`, and CSS

**Files:**
- Modify: `extensions/piframe-vault-organizer/src/renderer/components/JournalTimeline.tsx`
- Modify: `extensions/piframe-vault-organizer/src/renderer/components/ItemDetailModal.tsx`
- Modify: `extensions/piframe-vault-organizer/src/renderer/OrganizerApp.tsx`
- Modify: `extensions/piframe-vault-organizer/src/renderer/styles.css`
- Modify: `extensions/piframe-vault-organizer/tests/journal-ask-about.test.tsx`

**Interfaces:**
- Consumes: `buildJournalAskQuote`, `clampAskPillPosition`, `measureTextareaSelectionPoint` from `../journal-ask-about`; `AskAboutPill` from `@piframe/ui/react`
- Produces:
  - `export interface JournalAskSelectionOffer { text: string; x: number; y: number; collapse: () => void }` in `JournalTimeline.tsx`
  - `JournalEditorProps.onAskSelectionChange?: (offer: JournalAskSelectionOffer | null) => void`
  - `ItemDetailModalProps.onAskAbout?: (quote: ChatQuote) => void`
  - `.org-ask-about` rule in `styles.css` (`z-index: 50`)

- [ ] **Step 1: Add failing UI integration tests in `extensions/piframe-vault-organizer/tests/journal-ask-about.test.tsx`**

Test full `OrganizerApp` rendering with realistic RPC/fileLayer mocks:
1. **Public existing journal entry:** Open tactical item, select an existing journal entry, select text in the journal editor textarea (`selectionStart`/`selectionEnd` + `mouseup`), assert `button.pf-ask-about.org-ask-about` renders outside `.org-detail-dialog` inside `.org-modal-backdrop` with text `"Ask about this"`. Click it, assert `ctx.chat.askAbout` is called once with expected public `ChatQuote`, selection is collapsed (`selectionStart === selectionEnd`), and the pill disappears.
2. **New journal entry draft & keyboard selection:** Type into a new journal entry draft, select text via keyboard (`select`/`keyup` with `Shift`), assert pill appears, click it, assert `meta.context` contains `draft=new_journal_entry`.
3. **Drag-release outside textarea & parked workspace guard:** Dispatch `mousedown` on textarea, set selection, dispatch `mouseup` on `document` -> pill appears. Then mark container `inert` / `aria-hidden="true"` and repeat -> pill does NOT appear.
4. **Dismissal conditions:** Assert pill disappears on whitespace-only selection, on typing (`onChange`), on scrolling `.org-journal-editor-body`, on textarea `blur`, on switching journal entries, and when a `ConfirmDialog` opens (e.g. clicking Delete or closing with unsaved changes).
5. **Private (unlocked) item parity & lock cleanup:** Mount `OrganizerApp` with unlocked privacy status and a `private: true` item containing a journal entry. Open it, select text in the journal editor, assert pill appears and clicking it calls `ctx.chat.askAbout` with the selected text and privacy-safe `meta.context` (matching locked files behavior). Then select text again so the pill is visible, trigger `fileLayer.onStatusChanged({ ..., locked: true })`, and assert the modal and pill are immediately removed from the DOM.
6. **Stylesheet z-index check:** Read `src/renderer/styles.css` via `fs.readFileSync` and assert `.org-ask-about` sets `z-index: 50` (higher than `.org-modal-backdrop`'s `z-index: 40`).

- [ ] **Step 2: Run test to verify new UI tests fail**

Run: `PATH="/Users/sergeikravtsov/.nvm/versions/node/v24.24.0/bin:$PATH" npm --prefix /Users/sergeikravtsov/Documents/dev/piframe-vault-extensions/extensions/piframe-vault-organizer test -- tests/journal-ask-about.test.tsx`
Expected: FAIL (no `.pf-ask-about` rendered yet).

- [ ] **Step 3: Implement `JournalEditor`, `ItemDetailModal`, `OrganizerApp`, and `styles.css` changes**

1. **`JournalTimeline.tsx`:**
   - Export `JournalAskSelectionOffer`.
   - Add `onAskSelectionChange?: (offer: JournalAskSelectionOffer | null) => void` to `JournalEditorProps`.
   - Track `draggingRef` (set true on textarea `onMouseDown`, cleared on `document` `mouseup`), `onAskSelectionChangeRef`.
   - Helper `emitSelectionOffer(fallbackPoint?: { x: number; y: number } | null)`:
     - Bail out (`onAskSelectionChangeRef.current?.(null)`) if textarea is missing or inside `[inert], [aria-hidden="true"]`.
     - Read `selectionStart`/`selectionEnd`; if empty or `slice.trim().length === 0`, emit `null`.
     - Measure point via `measureTextareaSelectionPoint(ta, start, end, fallbackPoint)`; if `null`, emit `null`.
     - Emit `{ text: selected, x: point.x, y: point.y, collapse: () => { try { const endPos = ta.selectionEnd ?? end; ta.setSelectionRange(endPos, endPos) } catch {} } }`.
   - Wire `onMouseDown`, `onMouseUp`, `onDoubleClick`, `onSelect`, `onKeyUp`, `onBlur`, `onScroll` on `<textarea>` and `onScroll` on `.org-journal-editor-body`.
   - Attach a `document` `mouseup` listener (only acting when `draggingRef.current` is true) so drag-releases outside the textarea still emit the offer, and bailing out when parked.
   - Clear offer on `onChange`, on `editingEntryId` change, on `focusSignal` change, and on unmount.
2. **`ItemDetailModal.tsx`:**
   - Import `AskAboutPill` from `@piframe/ui/react`, `buildJournalAskQuote` and `clampAskPillPosition` from `../journal-ask-about`, and `JournalAskSelectionOffer` from `./JournalTimeline`.
   - Add optional `onAskAbout?: (quote: ChatQuote) => void` prop.
   - Add `journalAskOffer` state; clear it on `activeItem` change, `journalEditingId` change, `isClosing`, and when `confirmState !== null`.
   - Pass `onAskSelectionChange={onAskAbout ? setJournalAskOffer : undefined}` to `<JournalEditor>`.
   - Render `<AskAboutPill className="org-ask-about" x={clamped.x} y={clamped.y} onAsk={handleAttachJournalQuote} />` inside `.org-modal-backdrop` as a sibling after `.org-detail-dialog` (and before `ConfirmDialog`), gated on `Boolean(onAskAbout && journalAskOffer && !isClosing && confirmState === null)`.
   - `handleAttachJournalQuote`: builds quote via `buildJournalAskQuote({ selectedText: offer.text, itemKind: activeItem.kind, itemId: currentItem.id, itemTitle: currentItem.title, isPrivate: currentItem.private, editingEntry: editingJournalEntry })`, clears `journalAskOffer`, calls `offer.collapse()`, and calls `onAskAbout(quote)`.
3. **`OrganizerApp.tsx`:**
   - Pass `onAskAbout={ctx.chat.askAbout}` to `<ItemDetailModal>`.
4. **`styles.css`:**
   - Add `.org-ask-about { z-index: 50; }` alongside modal styles.

- [ ] **Step 4: Run full verification suite (`typecheck`, `test`, `build`)**

Run: `PATH="/Users/sergeikravtsov/.nvm/versions/node/v24.24.0/bin:$PATH" bash -c 'cd /Users/sergeikravtsov/Documents/dev/piframe-vault-extensions/extensions/piframe-vault-organizer && npm run typecheck && npm test && npm run build'`
Expected: Exit code 0, all tests in all test files pass, build produces clean bundles.

- [ ] **Step 5: Commit Task 2**

```bash
git -C /Users/sergeikravtsov/Documents/dev/piframe-vault-extensions add extensions/piframe-vault-organizer/src/renderer/components/JournalTimeline.tsx extensions/piframe-vault-organizer/src/renderer/components/ItemDetailModal.tsx extensions/piframe-vault-organizer/src/renderer/OrganizerApp.tsx extensions/piframe-vault-organizer/src/renderer/styles.css extensions/piframe-vault-organizer/tests/journal-ask-about.test.tsx
git -C /Users/sergeikravtsov/Documents/dev/piframe-vault-extensions commit -m "feat(organizer): add Ask about this selection pill to journal editor"
```
