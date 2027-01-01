# Organizer Journal Editor "Ask about this" Design

**Date:** 2027-01-01  
**Repo:** `piframe-vault-extensions` (`extensions/piframe-vault-organizer`)  
**Status:** Approved

---

## 1. Intent & Why

Users writing or reviewing journal entries inside Organizer's `ItemDetailModal` should be able to highlight a passage in the journal editor and send it directly to Pi Side Chat with **Ask about this**, matching the selection-quoting experience in piframe's file editors (`piframe-markdown`, `piframe-text-editor`, `piframe-pdf`, `piframe-office`).

For private/locked Organizer items (`.json.vlock`), **Ask about this** must behave the same way it does for locked `.vlock` files in piframe today: once unlocked and open for the user, selecting text shows the floating **Ask about this** pill and quotes only the explicitly selected excerpt into Pi Side Chat without exposing the rest of the private item or allowing Pi to read the `.vlock` file.

---

## 2. Goals, Non-Goals & Anti-Goals

### Goals
- Show `@piframe/ui`'s floating `<AskAboutPill>` when the user selects non-empty text inside `JournalEditor` (both when editing an existing journal entry and when drafting a new journal entry).
- Support both mouse selections (including drag-release outside the textarea and double/triple-click) and keyboard selections (`Shift+Arrow`, `Cmd/Ctrl+A`, etc.).
- Attach the selected passage via `ctx.chat.askAbout(quote)` using rich `ChatQuote` metadata (`source: 'extension'`, single-line `meta.label`, single-line `meta.context`), then collapse the selection and dismiss the pill.
- Support unlocked private Organizer items identically to unlocked `.vlock` files in piframe.
- Dismiss the pill cleanly on selection collapse, typing, scroll, blur, entry/item switch, modal close, confirmation dialog open, or vault lock.

### Non-Goals
- Replacing `JournalEditor`'s `<textarea>` with CodeMirror or a rich-text editor.
- Adding "Ask about this" to other Organizer fields outside the journal editor.
- Changing piframe core or `piframe-vault-lock`.

### Anti-Goals
- Leaking any unquoted content from a private item (or instructing Pi to read/open a `.vlock` file) in `meta.context`.
- Clipping the floating pill inside `.org-detail-dialog`'s `overflow: hidden` or letting `document` listeners fire while Organizer is parked (`[inert]` / `[aria-hidden="true"]`).
- Introducing newlines in `meta.label` or `meta.context` (which breaks piframe's `extractInlineQuoteFromPrompt` JSONL parser).

---

## 3. Constraints

- Node.js `>= 24.0.0` for TypeScript, Vitest, and Vite builds.
- Zero new npm dependencies; use `@piframe/ui/react`'s `<AskAboutPill>` directly.
- Single-line `meta.label` and single-line `meta.context` on `ChatQuote` (`source: 'extension'`, no `filePath`) so piframe's `SideChatPanel` renders `meta.label` and `session-store.ts` round-trips the quote cleanly.
- Any `document`/`window` listener must bail out when the Organizer workspace is parked (`[inert]` or `[aria-hidden="true"]`).
- Extension CSS overrides must remain minimal and theme-safe across Bond (dark) and Panda (light).

---

## 4. Approaches Considered

1. **Native `<textarea>` selection tracking + `@piframe/ui` `<AskAboutPill>` (Selected):** Keep `JournalEditor`'s lightweight `<textarea>`, compute floating pill coordinates via an off-screen mirror measurement (with pointer/textarea fallbacks), render `<AskAboutPill>` as a sibling after `.org-detail-dialog` inside `.org-modal-backdrop` at `z-index: 50`, and wire `ctx.chat.askAbout(...)`. Zero new dependencies, minimal diff, consistent with every other piframe extension.
2. **Replace `JournalEditor` with CodeMirror 6 (Rejected):** Provides `coordsAtPos` natively, but adds heavy editor dependencies and rewrites a working plain-text journal editor for a single feature.

---

## 5. Design Summary

- **`src/renderer/journal-ask-about.ts`:**
  - `buildJournalAskQuote(...)`: builds `ChatQuote` with `source: 'extension'`, `text: selectedText.trim()`, single-line `meta.label` (`Journal · <Item Title>`), and single-line `meta.context`:
    - Public item: `organizer <kind> id=<id>, title="<title>", <journalEntryId=<entryId>, timestamp=<iso> | draft=new_journal_entry>`
    - Private item: `private organizer <kind> title="<title>", <journalEntryId=<entryId>, timestamp=<iso> | draft=new_journal_entry> (locked .vlock item — only the quoted excerpt is shared; do not attempt to read or open the encrypted file)`
  - `measureTextareaSelectionPoint(textarea, start, end)`: mirrors textarea typography/width/padding off-screen to find the top-center of the selected range adjusted for scroll offset, falling back cleanly when layout rects are zero (e.g. jsdom).
  - `clampAskPillPosition(x, y, viewportWidth)`: clamps `x` to `[72, Math.max(72, viewportWidth - 72)]` and `y` to `Math.max(52, y)`.
- **`JournalEditor` (`src/renderer/components/JournalTimeline.tsx`):**
  - Accepts optional `onAskSelectionChange?: (offer: JournalAskSelectionOffer | null) => void`.
  - Tracks mouse drag/release (including release outside the textarea via parked-safe `document` `mouseup`), double/triple-click, and keyboard selection updates without jittering mid-drag.
  - Clears offer on collapse/whitespace-only selection, text edit, scroll, blur, entry switch, or unmount.
- **`ItemDetailModal` (`src/renderer/components/ItemDetailModal.tsx`), `OrganizerApp` (`src/renderer/OrganizerApp.tsx`), & `src/renderer/styles.css`:**
  - `OrganizerApp` passes `onAskAbout={ctx.chat.askAbout}` to `ItemDetailModal`.
  - `ItemDetailModal` renders `<AskAboutPill className="org-ask-about" ... />` inside `.org-modal-backdrop` after `.org-detail-dialog` when a selection offer is active and the modal is not closing or showing a confirmation dialog.
  - `styles.css` adds `.org-ask-about { z-index: 50; }` so the pill stacks above `.org-modal-backdrop` (`z-index: 40`).
  - Locking the vault while a private item is open already purges private items and closes `ItemDetailModal`, immediately unmounting the pill.
