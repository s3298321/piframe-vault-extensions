import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type JSX,
  type KeyboardEvent,
  type MouseEvent
} from 'react'
import { Button, IconButton, SearchInput } from '@piframe/ui/react'
import type { JournalEntry } from '../../shared/types'
import { measureTextareaSelectionPoint } from '../journal-ask-about'

export function formatJournalTimestamp(iso: string): string {
  const parsed = Date.parse(iso)
  if (!Number.isFinite(parsed)) return iso
  try {
    return new Intl.DateTimeFormat(undefined, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    }).format(new Date(parsed))
  } catch {
    return iso
  }
}

export function getJournalPreviewLine(text: string): string {
  const newlineIndex = text.search(/\r?\n/)
  if (newlineIndex === -1) return text
  const firstLine = text.slice(0, newlineIndex).trimEnd()
  return firstLine.length > 0 ? `${firstLine}\u2026` : '\u2026'
}

export function sortJournalNewestFirst(entries: JournalEntry[]): JournalEntry[] {
  return entries
    .map((entry, index) => ({ entry, index, ts: Date.parse(entry.timestamp) }))
    .sort((a, b) => {
      const aFinite = Number.isFinite(a.ts)
      const bFinite = Number.isFinite(b.ts)
      if (aFinite && bFinite && a.ts !== b.ts) return b.ts - a.ts
      return b.index - a.index
    })
    .map((item) => item.entry)
}

export function matchesJournalSearch(entry: JournalEntry, query: string): boolean {
  const needle = query.trim().toLowerCase()
  if (!needle) return true
  if (entry.text.toLowerCase().includes(needle)) return true
  return formatJournalTimestamp(entry.timestamp).toLowerCase().includes(needle)
}

export function formatJournalDateHeading(date: Date = new Date()): string {
  try {
    return new Intl.DateTimeFormat(undefined, {
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric'
    }).format(date)
  } catch {
    return date.toISOString().slice(0, 10)
  }
}

function countWords(text: string): number {
  const trimmed = text.trim()
  if (!trimmed) return 0
  return trimmed.split(/\s+/).length
}

export interface JournalAskSelectionOffer {
  text: string
  x: number
  y: number
  collapse: () => void
}

export interface JournalEditorProps {
  editingEntry: JournalEntry | null
  value: string
  saving: boolean
  dirty?: boolean
  focusSignal?: number
  onChange: (next: string) => void
  onSaveNew: () => Promise<void> | void
  onFlushSave?: () => Promise<void> | void
  onAskSelectionChange?: (offer: JournalAskSelectionOffer | null) => void
}

export function JournalEditor({
  editingEntry,
  value,
  saving,
  dirty = false,
  focusSignal = 0,
  onChange,
  onSaveNew,
  onFlushSave,
  onAskSelectionChange
}: JournalEditorProps): JSX.Element {
  const isEditing = editingEntry !== null
  const editingEntryId = editingEntry?.id ?? null
  const wordCount = countWords(value)
  const bodyRef = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const draggingRef = useRef(false)
  const onAskSelectionChangeRef = useRef(onAskSelectionChange)
  onAskSelectionChangeRef.current = onAskSelectionChange

  const clearAskOffer = useCallback((): void => {
    onAskSelectionChangeRef.current?.(null)
  }, [])

  const emitSelectionOffer = useCallback(
    (fallbackPoint?: { x: number; y: number } | null): void => {
      const cb = onAskSelectionChangeRef.current
      if (!cb) return
      const ta = textareaRef.current
      if (!ta || ta.closest('[inert], [aria-hidden="true"]')) {
        cb(null)
        return
      }
      const start = ta.selectionStart ?? 0
      const end = ta.selectionEnd ?? 0
      if (end <= start) {
        cb(null)
        return
      }
      const selected = ta.value.slice(start, end).trim()
      if (!selected) {
        cb(null)
        return
      }
      const point = measureTextareaSelectionPoint(ta, start, end, fallbackPoint)
      if (!point) {
        cb(null)
        return
      }
      cb({
        text: selected,
        x: point.x,
        y: point.y,
        collapse: () => {
          const current = textareaRef.current
          if (!current) return
          const endPos = current.selectionEnd ?? end
          try {
            current.setSelectionRange(endPos, endPos)
          } catch {
            // Ignore selection errors in unsupported environments.
          }
        }
      })
    },
    []
  )

  useEffect(() => {
    if (bodyRef.current) {
      bodyRef.current.scrollTop = 0
    }
  }, [editingEntryId])

  useEffect(() => {
    clearAskOffer()
  }, [editingEntryId, value, focusSignal, clearAskOffer])

  useEffect(() => {
    const onDocumentMouseUp = (event: globalThis.MouseEvent): void => {
      if (!draggingRef.current) return
      draggingRef.current = false
      const ta = textareaRef.current
      if (!ta || ta.closest('[inert], [aria-hidden="true"]')) {
        clearAskOffer()
        return
      }
      const hasPointer =
        Number.isFinite(event.clientX) &&
        Number.isFinite(event.clientY) &&
        (event.clientX !== 0 || event.clientY !== 0)
      emitSelectionOffer(hasPointer ? { x: event.clientX, y: event.clientY } : null)
    }
    const onSelectionChange = (): void => {
      if (draggingRef.current) return
      const ta = textareaRef.current
      if (!ta || document.activeElement !== ta) return
      emitSelectionOffer(null)
    }
    const ta = textareaRef.current
    const onNativeSelect = (): void => {
      if (draggingRef.current) return
      emitSelectionOffer(null)
    }
    const onDocumentScroll = (event: Event): void => {
      const currentTa = textareaRef.current
      if (!currentTa) return
      if (
        event.target === document ||
        (event.target instanceof Node && event.target.contains(currentTa))
      ) {
        clearAskOffer()
      }
    }
    const onWindowResize = (): void => {
      clearAskOffer()
    }
    const onWindowBlur = (): void => {
      draggingRef.current = false
      clearAskOffer()
    }
    document.addEventListener('mouseup', onDocumentMouseUp)
    document.addEventListener('selectionchange', onSelectionChange)
    document.addEventListener('scroll', onDocumentScroll, true)
    window.addEventListener('resize', onWindowResize)
    window.addEventListener('blur', onWindowBlur)
    ta?.addEventListener('select', onNativeSelect)
    return () => {
      document.removeEventListener('mouseup', onDocumentMouseUp)
      document.removeEventListener('selectionchange', onSelectionChange)
      document.removeEventListener('scroll', onDocumentScroll, true)
      window.removeEventListener('resize', onWindowResize)
      window.removeEventListener('blur', onWindowBlur)
      ta?.removeEventListener('select', onNativeSelect)
      draggingRef.current = false
      clearAskOffer()
    }
  }, [emitSelectionOffer, clearAskOffer])

  useEffect(() => {
    if (focusSignal > 0 && textareaRef.current) {
      if (bodyRef.current) {
        bodyRef.current.scrollTop = 0
      }
      textareaRef.current.focus()
      try {
        textareaRef.current.setSelectionRange(0, 0)
      } catch {
        // Ignore selection errors in unsupported environments.
      }
    }
  }, [focusSignal])

  const handleBodyMouseDown = (event: MouseEvent<HTMLDivElement>): void => {
    const textarea = textareaRef.current
    if (!textarea || event.target === textarea) return
    const body = event.currentTarget
    const rect = body.getBoundingClientRect()
    const clickX = event.clientX - rect.left
    const clickY = event.clientY - rect.top
    if (
      body.clientWidth > 0 &&
      body.clientHeight > 0 &&
      (clickX < body.clientLeft ||
        clickX >= body.clientLeft + body.clientWidth ||
        clickY < body.clientTop ||
        clickY >= body.clientTop + body.clientHeight)
    ) {
      return
    }
    event.preventDefault()
    textarea.focus({ preventScroll: true })
    const end = textarea.value.length
    try {
      textarea.setSelectionRange(end, end)
    } catch {
      // Ignore selection errors in unsupported environments.
    }
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (!isEditing && event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault()
      void onSaveNew()
      return
    }
    if (isEditing && event.key.toLowerCase() === 's' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault()
      void onFlushSave?.()
    }
  }

  return (
    <section className="org-journal-editor" aria-label="Journal editor">
      <div className="org-journal-editor-head">
        <div className="org-journal-editor-heading">
          <span className="org-journal-editor-date">
            {isEditing ? formatJournalTimestamp(editingEntry.timestamp) : formatJournalDateHeading()}
          </span>
          <span className="org-journal-editor-mode">
            {isEditing ? (saving ? 'Saving…' : dirty ? 'Unsaved' : 'Saved') : 'New entry'}
          </span>
        </div>
      </div>

      <div
        ref={bodyRef}
        className="org-journal-editor-body"
        onMouseDown={handleBodyMouseDown}
        onScroll={clearAskOffer}
      >
        <textarea
          ref={textareaRef}
          className="org-journal-editor-textarea"
          aria-label={isEditing ? 'Edit journal entry' : 'New journal entry'}
          placeholder={isEditing ? 'Edit journal entry...' : 'Start writing...'}
          value={value}
          onChange={(event) => {
            clearAskOffer()
            onChange(event.target.value)
          }}
          onMouseDown={(event) => {
            if (event.button !== 0) return
            draggingRef.current = true
            clearAskOffer()
          }}
          onMouseUp={(event) => {
            draggingRef.current = false
            const hasPointer =
              Number.isFinite(event.clientX) &&
              Number.isFinite(event.clientY) &&
              (event.clientX !== 0 || event.clientY !== 0)
            emitSelectionOffer(hasPointer ? { x: event.clientX, y: event.clientY } : null)
          }}
          onDoubleClick={(event) => {
            draggingRef.current = false
            const hasPointer =
              Number.isFinite(event.clientX) &&
              Number.isFinite(event.clientY) &&
              (event.clientX !== 0 || event.clientY !== 0)
            emitSelectionOffer(hasPointer ? { x: event.clientX, y: event.clientY } : null)
          }}
          onSelect={() => {
            if (!draggingRef.current) {
              emitSelectionOffer(null)
            }
          }}
          onKeyDown={handleKeyDown}
          onKeyUp={() => {
            if (!draggingRef.current) {
              emitSelectionOffer(null)
            }
          }}
          onScroll={clearAskOffer}
          onBlur={() => {
            draggingRef.current = false
            clearAskOffer()
          }}
        />
        <div className="org-journal-editor-spacer" aria-hidden="true" />
      </div>

      {!isEditing && (
        <div className="org-journal-editor-footer">
          <span className="org-journal-editor-status">
            {wordCount > 0
              ? `${wordCount} ${wordCount === 1 ? 'word' : 'words'}`
              : 'Cmd/Ctrl + Enter to save'}
          </span>

          <div className="org-journal-compose-actions">
            <Button
              variant="primary"
              size="sm"
              icon="save"
              disabled={!value.trim() || saving}
              onClick={() => void onSaveNew()}
            >
              Save
            </Button>
          </div>
        </div>
      )}
    </section>
  )
}

export interface JournalHistoryProps {
  entries: JournalEntry[]
  editingId: string | null
  onSelect: (entry: JournalEntry) => void
  onNewEntry: () => void
  onDelete: (entryId: string) => Promise<boolean | void> | boolean | void
}

export function JournalHistory({
  entries,
  editingId,
  onSelect,
  onNewEntry,
  onDelete
}: JournalHistoryProps): JSX.Element {
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const searchInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const input = searchInputRef.current
    if (!input) return
    if (searchOpen) {
      input.focus()
      const end = input.value.length
      try {
        input.setSelectionRange(end, end)
      } catch {
        // Ignore selection errors on unsupported input environments.
      }
    } else if (document.activeElement === input) {
      input.blur()
    }
  }, [searchOpen])

  const sortedEntries = sortJournalNewestFirst(entries)
  const trimmedQuery = searchQuery.trim()
  const isFiltering = searchOpen && trimmedQuery.length > 0
  const visibleEntries = isFiltering
    ? sortedEntries.filter((entry) => matchesJournalSearch(entry, trimmedQuery))
    : sortedEntries

  return (
    <section className="org-journal-history" aria-label="Journal entries">
      <div className="org-journal-history-head">
        <span className="org-section-label">Journal Entries</span>
        <div className="org-journal-history-actions">
          <IconButton
            icon="search"
            size="sm"
            active={searchOpen}
            aria-pressed={searchOpen}
            aria-expanded={searchOpen}
            aria-label="Search journal entries"
            tooltip={searchOpen ? 'Close search' : 'Search journal entries'}
            onClick={() => setSearchOpen((open) => !open)}
          />
          <IconButton
            icon="plus"
            size="sm"
            aria-label="New journal entry"
            tooltip="New journal entry"
            onClick={onNewEntry}
          />
        </div>
      </div>

      <div
        className="org-journal-search-shell"
        data-open={String(searchOpen)}
        aria-hidden={!searchOpen || undefined}
        inert={!searchOpen || undefined}
      >
        <div className="org-journal-search-shell-inner">
          <SearchInput
            ref={searchInputRef}
            value={searchQuery}
            onValueChange={setSearchQuery}
            onClear={() => searchInputRef.current?.focus()}
            placeholder="Search journal entries…"
            aria-label="Search journal entries"
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault()
                event.stopPropagation()
                setSearchOpen(false)
              }
            }}
          />
        </div>
      </div>

      {visibleEntries.length === 0 ? (
        <div className="org-journal-empty">
          {isFiltering ? 'No matching journal entries.' : 'No journal entries yet.'}
        </div>
      ) : (
        <div className="org-journal-list">
          {visibleEntries.map((entry) => {
            const isEditing = editingId === entry.id
            return (
              <div
                key={entry.id}
                role="button"
                tabIndex={0}
                aria-pressed={isEditing}
                className={`org-journal-entry${isEditing ? ' is-editing' : ''}`}
                onClick={() => onSelect(entry)}
                onKeyDown={(event) => {
                  if (event.target !== event.currentTarget) return
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault()
                    onSelect(entry)
                  }
                }}
              >
                <div className="org-journal-entry-head">
                  <span className="org-journal-entry-time">
                    {formatJournalTimestamp(entry.timestamp)}
                    {entry.updatedAt ? ' (edited)' : ''}
                  </span>
                  <div
                    className="org-journal-entry-actions"
                    onClick={(event) => event.stopPropagation()}
                  >
                    <IconButton
                      icon="trash"
                      variant="danger"
                      size="sm"
                      aria-label="Delete entry"
                      onClick={() => void onDelete(entry.id)}
                    />
                  </div>
                </div>
                <p className="org-journal-entry-text">{getJournalPreviewLine(entry.text)}</p>
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}
