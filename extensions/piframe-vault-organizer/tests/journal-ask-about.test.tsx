// @vitest-environment jsdom
;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
import { describe, expect, it } from 'vitest'
import {
  buildJournalAskQuote,
  clampAskPillPosition,
  measureTextareaSelectionPoint
} from '../src/renderer/journal-ask-about'
import type { JournalEntry } from '../src/shared/types'

function makeEntry(overrides: Partial<JournalEntry> = {}): JournalEntry {
  return {
    id: 'j_1',
    timestamp: '2027-01-01T10:00:00.000Z',
    text: 'First line\nSecond line with key detail',
    ...overrides
  }
}

describe('buildJournalAskQuote', () => {
  it('builds a public extension quote for an existing journal entry with single-line metadata', () => {
    const quote = buildJournalAskQuote({
      selectedText: '  Second line with key detail  ',
      itemKind: 'tactical',
      itemId: 'tac_1',
      itemTitle: 'Launch Plan',
      isPrivate: false,
      editingEntry: makeEntry()
    })

    expect(quote).toEqual({
      text: 'Second line with key detail',
      source: 'extension',
      meta: {
        label: 'Journal · Launch Plan',
        context:
          'organizer tactical id=tac_1, title="Launch Plan", journalEntryId=j_1, timestamp=2027-01-01T10:00:00.000Z'
      }
    })
    expect(quote.filePath).toBeUndefined()
  })

  it('marks new journal entry drafts when editingEntry is null', () => {
    const quote = buildJournalAskQuote({
      selectedText: 'Draft thought',
      itemKind: 'goal',
      itemId: 'goal_7',
      itemTitle: 'Ship Q1',
      isPrivate: false,
      editingEntry: null
    })

    expect(quote.meta?.label).toBe('Journal · Ship Q1')
    expect(quote.meta?.context).toBe(
      'organizer goal id=goal_7, title="Ship Q1", draft=new_journal_entry'
    )
  })

  it('builds a privacy-safe quote for unlocked private items without exposing id or file read hints', () => {
    const quote = buildJournalAskQuote({
      selectedText: 'Personal reflection excerpt',
      itemKind: 'purpose',
      itemId: 'pur_secret',
      itemTitle: 'Private Reflection',
      isPrivate: true,
      editingEntry: makeEntry({ id: 'j_priv', timestamp: '2027-01-01T11:30:00.000Z' })
    })

    expect(quote.text).toBe('Personal reflection excerpt')
    expect(quote.source).toBe('extension')
    expect(quote.filePath).toBeUndefined()
    expect(quote.meta?.label).toBe('Journal · Private Reflection')
    const context = String(quote.meta?.context ?? '')
    expect(context).toContain('private organizer purpose')
    expect(context).toContain('title="Private Reflection"')
    expect(context).toContain('timestamp=2027-01-01T11:30:00.000Z')
    expect(context).toContain('.vlock')
    expect(context).not.toContain('pur_secret')
    expect(context).not.toContain('j_priv')
    expect(context).not.toMatch(/[\r\n]/)
  })

  it('sanitizes multiline titles and falls back to Untitled for blank titles', () => {
    const multiline = buildJournalAskQuote({
      selectedText: 'Excerpt',
      itemKind: 'tactical',
      itemId: 'tac_2',
      itemTitle: 'Line 1\n  Line "2"\r\n\tLine 3',
      isPrivate: false,
      editingEntry: null
    })

    const label = String(multiline.meta?.label ?? '')
    const context = String(multiline.meta?.context ?? '')
    expect(label).toBe('Journal · Line 1 Line "2" Line 3')
    expect(label).not.toMatch(/[\r\n]/)
    expect(context).not.toMatch(/[\r\n]/)

    const untitled = buildJournalAskQuote({
      selectedText: 'Excerpt',
      itemKind: 'tactical',
      itemId: 'tac_3',
      itemTitle: '   \n\t  ',
      isPrivate: true,
      editingEntry: null
    })
    expect(untitled.meta?.label).toBe('Journal · Untitled')
    expect(String(untitled.meta?.context ?? '')).toContain('title="Untitled"')
  })
})

describe('clampAskPillPosition', () => {
  it('clamps horizontal and vertical coordinates within viewport bounds', () => {
    expect(clampAskPillPosition(10, 20, 1000)).toEqual({ x: 72, y: 52 })
    expect(clampAskPillPosition(980, 120, 1000)).toEqual({ x: 928, y: 120 })
    expect(clampAskPillPosition(400, 260, 1000)).toEqual({ x: 400, y: 260 })
    expect(clampAskPillPosition(40, 10, 100)).toEqual({ x: 72, y: 52 })
  })
})

describe('measureTextareaSelectionPoint', () => {
  it('uses fallbackPoint when layout mirror dimensions are zero', () => {
    const ta = document.createElement('textarea')
    ta.value = 'Hello world'
    document.body.appendChild(ta)
    try {
      const point = measureTextareaSelectionPoint(ta, 0, 5, { x: 240, y: 180 })
      expect(point).toEqual({ x: 240, y: 180 })
    } finally {
      ta.remove()
    }
  })

  it('falls back to textarea top-center when rect is non-zero and no fallbackPoint is passed', () => {
    const ta = document.createElement('textarea')
    ta.value = 'Hello world'
    ta.getBoundingClientRect = () =>
      ({
        left: 100,
        top: 200,
        right: 500,
        bottom: 400,
        width: 400,
        height: 200,
        x: 100,
        y: 200,
        toJSON: () => ({})
      }) as DOMRect
    document.body.appendChild(ta)
    try {
      const point = measureTextareaSelectionPoint(ta, 0, 5)
      expect(point).toEqual({ x: 300, y: 208 })
    } finally {
      ta.remove()
    }
  })

  it('returns null when textarea rect and mirror are empty and no fallbackPoint is provided', () => {
    const ta = document.createElement('textarea')
    ta.value = 'Hello world'
    document.body.appendChild(ta)
    try {
      expect(measureTextareaSelectionPoint(ta, 0, 5)).toBeNull()
    } finally {
      ta.remove()
    }
  })
})
