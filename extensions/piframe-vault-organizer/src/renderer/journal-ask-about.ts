import type { ChatQuote, JournalEntry, OrganizerEntityKind } from '../shared/types'

export interface BuildJournalAskQuoteParams {
  selectedText: string
  itemKind: OrganizerEntityKind
  itemId: string
  itemTitle: string
  isPrivate: boolean
  editingEntry: JournalEntry | null
}

function sanitizeSingleLine(value: string): string {
  return value.replace(/[\r\n\s]+/g, ' ').trim()
}

export function buildJournalAskQuote({
  selectedText,
  itemKind,
  itemId,
  itemTitle,
  isPrivate,
  editingEntry
}: BuildJournalAskQuoteParams): ChatQuote {
  const cleanTitle = sanitizeSingleLine(itemTitle) || 'Untitled'
  const escapedTitle = cleanTitle.replaceAll('"', '\\"')
  const label = `Journal · ${cleanTitle}`

  let context: string
  if (isPrivate) {
    const entryPart = editingEntry
      ? `timestamp=${sanitizeSingleLine(editingEntry.timestamp)}`
      : 'draft=new_journal_entry'
    context = `private organizer ${itemKind} title="${escapedTitle}", ${entryPart} (locked .vlock item — only the quoted excerpt is shared; do not attempt to read or open the encrypted file)`
  } else {
    const cleanId = sanitizeSingleLine(itemId)
    const entryPart = editingEntry
      ? `journalEntryId=${sanitizeSingleLine(editingEntry.id)}, timestamp=${sanitizeSingleLine(editingEntry.timestamp)}`
      : 'draft=new_journal_entry'
    context = `organizer ${itemKind} id=${cleanId}, title="${escapedTitle}", ${entryPart}`
  }

  return {
    text: selectedText.trim(),
    source: 'extension',
    meta: {
      label,
      context
    }
  }
}

export function clampAskPillPosition(
  x: number,
  y: number,
  viewportWidth: number = typeof window !== 'undefined' ? window.innerWidth : 1024
): { x: number; y: number } {
  const maxX = Math.max(72, viewportWidth - 72)
  return {
    x: Math.min(Math.max(x, 72), maxX),
    y: Math.max(52, y)
  }
}

const MIRROR_STYLE_PROPS = [
  'boxSizing',
  'width',
  'fontFamily',
  'fontSize',
  'fontWeight',
  'fontStyle',
  'fontVariant',
  'lineHeight',
  'letterSpacing',
  'wordSpacing',
  'textIndent',
  'textTransform',
  'paddingTop',
  'paddingRight',
  'paddingBottom',
  'paddingLeft',
  'borderTopWidth',
  'borderRightWidth',
  'borderBottomWidth',
  'borderLeftWidth',
  'borderStyle',
  'tabSize'
] as const

function getVisibleBounds(
  textarea: HTMLTextAreaElement,
  rect: DOMRect
): { left: number; right: number; top: number; bottom: number } {
  let left = rect.left
  let right = rect.right
  let top = rect.top
  let bottom = rect.bottom

  const container = textarea.closest('.org-journal-editor-body')
  if (container) {
    const containerRect = container.getBoundingClientRect()
    if (containerRect.width > 0 || containerRect.height > 0) {
      left = Math.max(left, containerRect.left)
      right = Math.min(right, containerRect.right)
      top = Math.max(top, containerRect.top)
      bottom = Math.min(bottom, containerRect.bottom)
      if (left > right) {
        left = containerRect.left
        right = containerRect.right
      }
      if (top > bottom) {
        top = containerRect.top
        bottom = containerRect.bottom
      }
    }
  }

  return { left, right, top, bottom }
}

export function measureTextareaSelectionPoint(
  textarea: HTMLTextAreaElement,
  start: number,
  end: number,
  fallbackPoint?: { x: number; y: number } | null
): { x: number; y: number } | null {
  const rect = textarea.getBoundingClientRect()
  const hasRect = rect.width > 0 || rect.height > 0
  const bounds = hasRect ? getVisibleBounds(textarea, rect) : null

  if (typeof document !== 'undefined' && document.body && hasRect && bounds) {
    const mirror = document.createElement('div')
    try {
      const computed = window.getComputedStyle(textarea)
      mirror.style.position = 'fixed'
      mirror.style.top = '0'
      mirror.style.left = '-99999px'
      mirror.style.visibility = 'hidden'
      mirror.style.pointerEvents = 'none'
      mirror.style.whiteSpace = 'pre-wrap'
      mirror.style.wordWrap = 'break-word'
      mirror.style.overflowWrap = 'break-word'

      for (const prop of MIRROR_STYLE_PROPS) {
        mirror.style[prop] = computed[prop]
      }
      mirror.style.width = `${rect.width}px`

      const value = textarea.value
      const safeStart = Math.max(0, Math.min(start, value.length))
      const safeEnd = Math.max(safeStart, Math.min(end, value.length))

      mirror.appendChild(document.createTextNode(value.slice(0, safeStart)))
      const span = document.createElement('span')
      span.textContent = value.slice(safeStart, safeEnd) || '\u200b'
      mirror.appendChild(span)
      mirror.appendChild(document.createTextNode(value.slice(safeEnd)))

      document.body.appendChild(mirror)

      const mirrorRect = mirror.getBoundingClientRect()
      const clientRects = typeof span.getClientRects === 'function' ? span.getClientRects() : null
      const spanRect =
        clientRects && clientRects.length > 0 ? clientRects[0]! : span.getBoundingClientRect()

      if (spanRect.width > 0 || spanRect.height > 0) {
        const rawX =
          rect.left + (spanRect.left - mirrorRect.left) + spanRect.width / 2 - textarea.scrollLeft
        const rawY = rect.top + (spanRect.top - mirrorRect.top) - textarea.scrollTop
        const boundedX = Math.min(Math.max(rawX, bounds.left), bounds.right)
        const boundedY = Math.min(Math.max(rawY, bounds.top), bounds.bottom)
        return { x: boundedX, y: boundedY }
      }
    } catch {
      // Fall back below if mirror measurement fails in limited environments.
    } finally {
      mirror.remove()
    }
  }

  if (fallbackPoint && Number.isFinite(fallbackPoint.x) && Number.isFinite(fallbackPoint.y)) {
    return { x: fallbackPoint.x, y: fallbackPoint.y }
  }

  if (bounds) {
    return {
      x: (bounds.left + bounds.right) / 2,
      y: Math.min(bounds.top + 8, bounds.bottom)
    }
  }

  return null
}
