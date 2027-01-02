import { useState, type FormEvent, type JSX } from 'react'
import { Button, DatePicker, IconButton, Select, TimePicker } from '@piframe/ui/react'
import type {
  AddTacticalActionInput,
  TacticalAction,
  TacticalActionStatus,
  UpdateTacticalActionInput
} from '../../shared/types'
import {
  ACTION_STATUS_OPTIONS,
  combineActionDueAt,
  evaluateSingleActionUrgency,
  splitActionDueAt
} from '../tactical-actions'
import { AutoGrowTextarea, InlineRowTitle } from './MiniItemControls'

export interface ActionsSectionProps {
  actions: TacticalAction[]
  onAdd: (input: AddTacticalActionInput) => Promise<boolean | void> | boolean | void
  onUpdate: (
    actionId: string,
    patch: UpdateTacticalActionInput
  ) => Promise<boolean | void> | boolean | void
  onDelete: (actionId: string) => Promise<boolean | void> | boolean | void
}

interface ActionDraft {
  label: string
  date: string
  time: string
  status: TacticalActionStatus
}

const EMPTY_DRAFT: ActionDraft = {
  label: '',
  date: '',
  time: '',
  status: 'planned'
}

export function ActionsSection({
  actions,
  onAdd,
  onUpdate,
  onDelete
}: ActionsSectionProps): JSX.Element {
  const [adding, setAdding] = useState(false)
  const [draft, setDraft] = useState<ActionDraft>(EMPTY_DRAFT)
  const [submitting, setSubmitting] = useState(false)
  const [busyRowId, setBusyRowId] = useState<string | null>(null)

  const openAddForm = (): void => {
    setDraft(EMPTY_DRAFT)
    setAdding(true)
  }

  const closeAddForm = (): void => {
    if (submitting) return
    setAdding(false)
    setDraft(EMPTY_DRAFT)
  }

  const handleDateChange = (nextDate: string): void => {
    setDraft((prev) => ({
      ...prev,
      date: nextDate,
      time: nextDate.trim() ? prev.time : ''
    }))
  }

  const submitAdd = async (): Promise<void> => {
    if (submitting) return
    const trimmedLabel = draft.label.trim()
    if (!trimmedLabel) return

    const dueAt = combineActionDueAt(draft.date, draft.time)
    setSubmitting(true)
    try {
      const ok = await onAdd({
        label: trimmedLabel,
        dueAt,
        status: draft.status
      })
      if (ok !== false) {
        setAdding(false)
        setDraft(EMPTY_DRAFT)
      }
    } finally {
      setSubmitting(false)
    }
  }

  const handleSubmitAdd = (event: FormEvent): void => {
    event.preventDefault()
    void submitAdd()
  }

  const handleUpdateRow = async (
    actionId: string,
    patch: UpdateTacticalActionInput
  ): Promise<boolean | void> => {
    if (busyRowId === actionId) return false
    setBusyRowId(actionId)
    try {
      return await onUpdate(actionId, patch)
    } finally {
      setBusyRowId((curr) => (curr === actionId ? null : curr))
    }
  }

  const handleDeleteRow = async (actionId: string): Promise<void> => {
    if (busyRowId === actionId) return
    setBusyRowId(actionId)
    try {
      await onDelete(actionId)
    } finally {
      setBusyRowId((curr) => (curr === actionId ? null : curr))
    }
  }

  return (
    <section className="org-section" data-field="actions">
      <div className="org-actions-head">
        <div className="org-section-label">Actions</div>
        <div className="org-actions-head-action">
          {adding ? (
            <IconButton
              icon="close"
              size="sm"
              aria-label="Close add action form"
              tooltip="Close"
              onClick={closeAddForm}
            />
          ) : (
            <IconButton
              icon="plus"
              size="sm"
              aria-label="Add action"
              tooltip="Add action"
              onClick={openAddForm}
            />
          )}
        </div>
      </div>

      {adding && (
        <form
          className="org-action-form"
          onSubmit={handleSubmitAdd}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              if (
                event.currentTarget.querySelector(
                  '.pf-date-trigger[aria-expanded="true"], .pf-time-trigger[aria-expanded="true"]'
                ) ||
                document.querySelector('.pf-popover')
              ) {
                return
              }
              event.preventDefault()
              event.stopPropagation()
              closeAddForm()
            }
          }}
        >
          <AutoGrowTextarea
            autoFocus
            ariaLabel="Action label"
            placeholder="Action label…"
            className="org-action-title-input"
            value={draft.label}
            disabled={submitting}
            onChange={(next) =>
              setDraft((prev) => ({ ...prev, label: next.replace(/[\r\n]+/g, ' ') }))
            }
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                event.preventDefault()
                void submitAdd()
              }
            }}
          />

          <div className="org-action-form-schedule">
            <DatePicker
              aria-label="Action date"
              controlSize="sm"
              placeholder="Date (optional)…"
              value={draft.date}
              disabled={submitting}
              onChange={handleDateChange}
            />
            <TimePicker
              controlSize="sm"
              className="org-action-time-input"
              aria-label="Action time"
              placeholder="Time…"
              value={draft.time}
              disabled={submitting || !draft.date.trim()}
              onChange={(nextTime) => setDraft((prev) => ({ ...prev, time: nextTime }))}
            />
          </div>

          <div className="org-action-form-footer">
            <Select
              controlSize="sm"
              aria-label="Action status"
              className="org-action-status-select"
              value={draft.status}
              disabled={submitting}
              onChange={(event) =>
                setDraft((prev) => ({
                  ...prev,
                  status: event.target.value as TacticalActionStatus
                }))
              }
            >
              {ACTION_STATUS_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </Select>

            <div className="org-action-form-buttons">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={submitting}
                onClick={closeAddForm}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                variant="primary"
                size="sm"
                disabled={submitting || !draft.label.trim()}
              >
                Add
              </Button>
            </div>
          </div>
        </form>
      )}

      {actions.length === 0 ? (
        !adding && <div className="org-muted-text">No actions yet.</div>
      ) : (
        <div className="org-actions-list">
          {actions.map((action) => {
            const urgency = evaluateSingleActionUrgency(action)
            const parts = splitActionDueAt(action.dueAt)
            const rowBusy = busyRowId === action.id

            return (
              <div
                key={action.id}
                className={`org-action-row is-status-${action.status}`}
                data-action-id={action.id}
                data-status={action.status}
              >
                <div className="org-action-header">
                  <div className="org-action-title-wrap">
                    <InlineRowTitle
                      value={action.label}
                      ariaLabel={`Title for ${action.label}`}
                      disabled={rowBusy}
                      onSave={(next) => handleUpdateRow(action.id, { label: next })}
                    />
                  </div>
                  <IconButton
                    icon="close"
                    iconSize={11}
                    size="sm"
                    className="org-action-delete-btn"
                    aria-label={`Delete ${action.label}`}
                    tooltip="Delete action"
                    disabled={rowBusy}
                    onClick={() => void handleDeleteRow(action.id)}
                  />
                </div>

                <div
                  className="org-action-schedule-row"
                  data-urgency={urgency ?? undefined}
                >
                  <DatePicker
                    aria-label={`Date for ${action.label}`}
                    controlSize="sm"
                    placeholder="Add date…"
                    value={parts.date}
                    disabled={rowBusy}
                    onChange={(nextDate) =>
                      void handleUpdateRow(action.id, {
                        dueAt: combineActionDueAt(nextDate, nextDate.trim() ? parts.time : '')
                      })
                    }
                  />
                  {parts.date !== '' && (
                    <TimePicker
                      controlSize="sm"
                      className="org-action-time-input"
                      aria-label={`Time for ${action.label}`}
                      placeholder="Time…"
                      value={parts.time}
                      disabled={rowBusy}
                      onChange={(nextTime) =>
                        void handleUpdateRow(action.id, {
                          dueAt: combineActionDueAt(parts.date, nextTime)
                        })
                      }
                    />
                  )}
                </div>

                <div className="org-action-controls">
                  <Select
                    controlSize="sm"
                    className="org-action-row-status"
                    aria-label={`Status for ${action.label}`}
                    value={action.status}
                    disabled={rowBusy}
                    onChange={(event) =>
                      void handleUpdateRow(action.id, {
                        status: event.target.value as TacticalActionStatus
                      })
                    }
                  >
                    {ACTION_STATUS_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </Select>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}
