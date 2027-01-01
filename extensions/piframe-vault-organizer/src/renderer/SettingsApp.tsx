import { useCallback, useEffect, useState, type FormEvent, type JSX } from 'react'
import {
  Banner,
  Button,
  Input,
  LoadingState,
  SettingsHeader,
  SettingsScopeSwitch,
  SettingsSection,
  SettingsStack,
  SettingsToggleRow
} from '@piframe/ui/react'
import {
  DEFAULT_ORGANIZER_DIR,
  normalizeOrganizerDir,
  SETTING_ORGANIZER_DIR,
  SETTING_PURPOSES_ENABLED,
  SETTING_STRATEGIC_GOALS_ENABLED,
  type SettingsTabExtensionContext
} from '../shared/types'

export function SettingsApp({ ctx }: { ctx: SettingsTabExtensionContext }): JSX.Element {
  const canUseProjectScope = Boolean(ctx.projectPath && ctx.projectTrusted)
  const [scope, setScope] = useState<'user' | 'project'>(() =>
    canUseProjectScope ? 'project' : 'user'
  )
  const [loaded, setLoaded] = useState(false)
  const [strategicGoalsEnabled, setStrategicGoalsEnabled] = useState(false)
  const [purposesEnabled, setPurposesEnabled] = useState(false)
  const [organizerDir, setOrganizerDir] = useState(DEFAULT_ORGANIZER_DIR)
  const [organizerDirDraft, setOrganizerDirDraft] = useState(DEFAULT_ORGANIZER_DIR)
  const [saving, setSaving] = useState(false)
  const [errorMsg, setErrorMsg] = useState('')
  const [okMsg, setOkMsg] = useState('')

  const loadSettings = useCallback(async (): Promise<void> => {
    try {
      const readScope = canUseProjectScope && scope === 'project' ? 'effective' : 'user'
      const [rawGoals, rawPurposes, rawDir] = await Promise.all([
        ctx.settings.get<unknown>(SETTING_STRATEGIC_GOALS_ENABLED, readScope),
        ctx.settings.get<unknown>(SETTING_PURPOSES_ENABLED, readScope),
        ctx.settings.get<unknown>(SETTING_ORGANIZER_DIR, readScope)
      ])
      setStrategicGoalsEnabled(rawGoals === true)
      setPurposesEnabled(rawPurposes === true)
      let resolvedDir = DEFAULT_ORGANIZER_DIR
      if (typeof rawDir === 'string' && rawDir.trim()) {
        try {
          resolvedDir = normalizeOrganizerDir(rawDir)
        } catch {
          resolvedDir = DEFAULT_ORGANIZER_DIR
        }
      }
      setOrganizerDir(resolvedDir)
      setOrganizerDirDraft(resolvedDir)
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : String(err))
    } finally {
      setLoaded(true)
    }
  }, [canUseProjectScope, ctx.settings, scope])

  useEffect(() => {
    void loadSettings()
    const off = ctx.settings.onChange?.(() => {
      void loadSettings()
    })
    return () => {
      off?.()
    }
  }, [ctx.settings, loadSettings])

  const handleToggleStrategicGoals = async (next: boolean): Promise<void> => {
    const prevGoals = strategicGoalsEnabled
    const prevPurposes = purposesEnabled
    setStrategicGoalsEnabled(next)
    if (!next) {
      setPurposesEnabled(false)
    }
    setSaving(true)
    setErrorMsg('')
    setOkMsg('')
    try {
      const targetScope: 'user' | 'project' = canUseProjectScope ? scope : 'user'
      await ctx.settings.set(SETTING_STRATEGIC_GOALS_ENABLED, next, targetScope)
      if (!next && prevPurposes) {
        await ctx.settings.set(SETTING_PURPOSES_ENABLED, false, targetScope)
      }
    } catch (err: unknown) {
      setStrategicGoalsEnabled(prevGoals)
      setPurposesEnabled(prevPurposes)
      setErrorMsg(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  const handleTogglePurposes = async (next: boolean): Promise<void> => {
    if (!strategicGoalsEnabled) return
    setPurposesEnabled(next)
    setSaving(true)
    setErrorMsg('')
    setOkMsg('')
    try {
      const targetScope: 'user' | 'project' = canUseProjectScope ? scope : 'user'
      await ctx.settings.set(SETTING_PURPOSES_ENABLED, next, targetScope)
    } catch (err: unknown) {
      setPurposesEnabled(!next)
      setErrorMsg(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  const saveOrganizerDir = async (rawValue: string): Promise<void> => {
    setErrorMsg('')
    setOkMsg('')
    let normalized: string
    try {
      normalized = normalizeOrganizerDir(rawValue)
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : String(err))
      return
    }
    setSaving(true)
    try {
      const targetScope: 'user' | 'project' = canUseProjectScope ? scope : 'user'
      await ctx.settings.set(SETTING_ORGANIZER_DIR, normalized, targetScope)
      setOrganizerDir(normalized)
      setOrganizerDirDraft(normalized)
      await ctx.rpc.call('organizer.notifyChanged').catch(() => {})
      setOkMsg(`Organizer now points to "${normalized}/".`)
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  const handleStorageSubmit = (event: FormEvent): void => {
    event.preventDefault()
    void saveOrganizerDir(organizerDirDraft)
  }

  const effectivePurposesEnabled = strategicGoalsEnabled && purposesEnabled

  if (!loaded) {
    return <LoadingState label="Loading Organizer settings…" />
  }

  return (
    <SettingsStack>
      <SettingsHeader
        title="Organizer"
        lead="Configure the vault folder and optional hierarchy layers for your Organizer board."
        actions={
          <SettingsScopeSwitch
            value={scope}
            onChange={setScope}
            projectLabel="This Project"
            projectDisabled={!canUseProjectScope}
          />
        }
      />

      {errorMsg && (
        <Banner tone="err" onDismiss={() => setErrorMsg('')}>
          {errorMsg}
        </Banner>
      )}

      {okMsg && (
        <Banner tone="ok" onDismiss={() => setOkMsg('')}>
          {okMsg}
        </Banner>
      )}

      <SettingsSection>
        <h4>Storage Folder</h4>
        <p className="pf-settings-row-desc" style={{ margin: '0 0 8px' }}>
          Vault-relative folder storing <code>purposes/</code>, <code>goals/</code>,{' '}
          <code>tacticals/</code>, and <code>activity.jsonl</code>. Changing the folder points
          Organizer at the new path without moving existing files.
        </p>
        <form
          onSubmit={handleStorageSubmit}
          style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}
        >
          <Input
            aria-label="Organizer folder path"
            value={organizerDirDraft}
            onChange={(e) => setOrganizerDirDraft(e.target.value)}
            placeholder={DEFAULT_ORGANIZER_DIR}
            disabled={saving}
            style={{ flex: '1 1 220px', minWidth: '180px' }}
          />
          <Button
            type="submit"
            variant="primary"
            disabled={saving || organizerDirDraft.trim() === organizerDir}
          >
            Save
          </Button>
          {organizerDir !== DEFAULT_ORGANIZER_DIR && (
            <Button
              type="button"
              variant="secondary"
              disabled={saving}
              onClick={() => void saveOrganizerDir(DEFAULT_ORGANIZER_DIR)}
            >
              Reset
            </Button>
          )}
        </form>
      </SettingsSection>

      <SettingsSection>
        <h4>Hierarchy</h4>
        <SettingsToggleRow
          title="Strategic Goals"
          description="Enable medium-to-long-term Strategic Goals above Tactical Goals."
          ariaLabel="Enable Strategic Goals"
          checked={strategicGoalsEnabled}
          disabled={saving}
          onCheckedChange={(next) => void handleToggleStrategicGoals(next)}
        />
        <SettingsToggleRow
          title="Purposes"
          description="Enable overarching life Purposes above Strategic Goals (requires Strategic Goals)."
          ariaLabel="Enable Purposes"
          checked={effectivePurposesEnabled}
          disabled={saving || !strategicGoalsEnabled}
          onCheckedChange={(next) => void handleTogglePurposes(next)}
        />
      </SettingsSection>
    </SettingsStack>
  )
}
