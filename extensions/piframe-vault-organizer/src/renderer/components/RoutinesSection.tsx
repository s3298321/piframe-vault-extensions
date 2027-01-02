import { useState, type FormEvent, type JSX } from 'react'
import { Button, DatePicker, IconButton, Select } from '@piframe/ui/react'
import type {
  AddTacticalRoutineInput,
  TacticalRoutine,
  TacticalRoutineStatus,
  UpdateTacticalRoutineInput
} from '../../shared/types'
import { ROUTINE_STATUS_OPTIONS } from '../tactical-actions'
import { AutoGrowTextarea, InlineRowTitle } from './MiniItemControls'

export interface RoutinesSectionProps {
  routines: TacticalRoutine[]
  onAdd: (input: AddTacticalRoutineInput) => Promise<boolean | void> | boolean | void
  onUpdate: (
    routineId: string,
    patch: UpdateTacticalRoutineInput
  ) => Promise<boolean | void> | boolean | void
  onDelete: (routineId: string) => Promise<boolean | void> | boolean | void
}

interface RoutineDraft {
  label: string
  endDate: string
  status: TacticalRoutineStatus
}

const EMPTY_DRAFT: RoutineDraft = {
  label: '',
  endDate: '',
  status: 'ongoing'
}

export function RoutinesSection({
  routines,
  onAdd,
  onUpdate,
  onDelete
}: RoutinesSectionProps): JSX.Element {
  const [adding, setAdding] = useState(false)
  const [draft, setDraft] = useState<RoutineDraft>(EMPTY_DRAFT)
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

  const submitAdd = async (): Promise<void> => {
    if (submitting) return
    const trimmedLabel = draft.label.trim()
    if (!trimmedLabel) return

    const endDate = draft.endDate.trim() || null
    setSubmitting(true)
    try {
      const ok = await onAdd({
        label: trimmedLabel,
        endDate,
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
    routineId: string,
    patch: UpdateTacticalRoutineInput
  ): Promise<boolean | void> => {
    if (busyRowId === routineId) return false
    setBusyRowId(routineId)
    try {
      return await onUpdate(routineId, patch)
    } finally {
      setBusyRowId((curr) => (curr === routineId ? null : curr))
    }
  }

  const handleDeleteRow = async (routineId: string): Promise<void> => {
    if (busyRowId === routineId) return
    setBusyRowId(routineId)
    try {
      await onDelete(routineId)
    } finally {
      setBusyRowId((curr) => (curr === routineId ? null : curr))
    }
  }

  return (
    <section className="org-section" data-field="routines">
      <div className="org-actions-head">
        <div className="org-section-label">Routines</div>
        <div className="org-actions-head-action">
          {adding ? (
            <IconButton
              icon="close"
              size="sm"
              aria-label="Close add routine form"
              tooltip="Close"
              onClick={closeAddForm}
            />
          ) : (
            <IconButton
              icon="plus"
              size="sm"
              aria-label="Add routine"
              tooltip="Add routine"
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
                event.currentTarget.querySelector('.pf-date-trigger[aria-expanded="true"]') ||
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
            ariaLabel="Routine label"
            placeholder="Routine label…"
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
              aria-label="Routine end date"
              controlSize="sm"
              placeholder="End date (optional)…"
              value={draft.endDate}
              disabled={submitting}
              onChange={(nextDate) => setDraft((prev) => ({ ...prev, endDate: nextDate }))}
            />
          </div>

          <div className="org-action-form-footer">
            <Select
              controlSize="sm"
              aria-label="Routine status"
              className="org-action-status-select"
              value={draft.status}
              disabled={submitting}
              onChange={(event) =>
                setDraft((prev) => ({
                  ...prev,
                  status: event.target.value as TacticalRoutineStatus
                }))
              }
            >
              {ROUTINE_STATUS_OPTIONS.map((opt) => (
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

      {routines.length === 0 ? (
        !adding && <div className="org-muted-text">No routines yet.</div>
      ) : (
        <div className="org-actions-list">
          {routines.map((routine) => {
            const rowBusy = busyRowId === routine.id

            return (
              <div
                key={routine.id}
                className={`org-action-row is-status-${routine.status}`}
                data-routine-id={routine.id}
                data-status={routine.status}
              >
                <div className="org-action-header">
                  <div className="org-action-title-wrap">
                    <InlineRowTitle
                      value={routine.label}
                      ariaLabel={`Title for ${routine.label}`}
                      disabled={rowBusy}
                      onSave={(next) => handleUpdateRow(routine.id, { label: next })}
                    />
                  </div>
                  <IconButton
                    icon="close"
                    iconSize={11}
                    size="sm"
                    className="org-action-delete-btn"
                    aria-label={`Delete ${routine.label}`}
                    tooltip="Delete routine"
                    disabled={rowBusy}
                    onClick={() => void handleDeleteRow(routine.id)}
                  />
                </div>

                <div className="org-action-schedule-row">
                  <DatePicker
                    aria-label={`End date for ${routine.label}`}
                    controlSize="sm"
                    placeholder="Add end date…"
                    value={routine.endDate ?? ''}
                    disabled={rowBusy}
                    onChange={(nextDate) =>
                      void handleUpdateRow(routine.id, {
                        endDate: nextDate.trim() || null
                      })
                    }
                  />
                </div>

                <div className="org-action-controls">
                  <Select
                    controlSize="sm"
                    className="org-action-row-status"
                    aria-label={`Status for ${routine.label}`}
                    value={routine.status}
                    disabled={rowBusy}
                    onChange={(event) =>
                      void handleUpdateRow(routine.id, {
                        status: event.target.value as TacticalRoutineStatus
                      })
                    }
                  >
                    {ROUTINE_STATUS_OPTIONS.map((opt) => (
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
