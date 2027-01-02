/**
 * Renderer Settings tab (`settings.mjs`) for `piframe-vault-micro-apps`.
 */

import { createStyleManager } from '@piframe/ui/core'
import {
  createBadge,
  createBanner,
  createButton,
  createInput,
  createLoadingState,
  createSegmentedControl,
  createSettingsDivider,
  createSettingsHeader,
  createSettingsRow,
  createSettingsSection,
  createSettingsStack
} from '@piframe/ui/dom'
import {
  DEFAULT_VAULT_MICRO_APPS_SETTINGS,
  EVENT_VAULT_MICRO_APPS_CHANGED,
  SETTING_ALLOW_NETWORK,
  SETTING_DETERMINISTIC_PORTS,
  SETTING_MAX_FILE_MB,
  type MountedMicroAppSummary,
  type SettingsTabExtensionContext,
  type VaultMicroAppsActionResult,
  type VaultMicroAppsSettings,
  type VaultMicroAppsStatus
} from '../shared/types'
import stylesCss from './styles.css?inline'

const STYLE_ID = 'piframe-vault-micro-apps-settings-style'
const MIN_MAX_FILE_MB = 1
const MAX_MAX_FILE_MB = 500

const styleManager = createStyleManager(STYLE_ID, stylesCss)

function normalizeSettings(raw: Record<string, unknown> | undefined): VaultMicroAppsSettings {
  const rec = raw && typeof raw === 'object' ? raw : {}
  const deterministicPorts =
    typeof rec[SETTING_DETERMINISTIC_PORTS] === 'boolean'
      ? rec[SETTING_DETERMINISTIC_PORTS]
      : DEFAULT_VAULT_MICRO_APPS_SETTINGS.deterministicPorts
  const allowNetwork =
    typeof rec[SETTING_ALLOW_NETWORK] === 'boolean'
      ? rec[SETTING_ALLOW_NETWORK]
      : DEFAULT_VAULT_MICRO_APPS_SETTINGS.allowNetwork
  const rawMaxFileMb = rec[SETTING_MAX_FILE_MB]
  const maxFileMb =
    typeof rawMaxFileMb === 'number' && Number.isFinite(rawMaxFileMb)
      ? Math.min(MAX_MAX_FILE_MB, Math.max(MIN_MAX_FILE_MB, rawMaxFileMb))
      : DEFAULT_VAULT_MICRO_APPS_SETTINGS.maxFileMb
  return { deterministicPorts, maxFileMb, allowNetwork }
}

function createSwitchControl(options: {
  checked: boolean
  disabled?: boolean
  ariaLabel: string
  onToggle: (next: boolean) => void
}): HTMLButtonElement {
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.setAttribute('role', 'switch')
  btn.setAttribute('aria-checked', String(options.checked))
  btn.setAttribute('aria-label', options.ariaLabel)
  btn.disabled = Boolean(options.disabled)
  btn.className = options.checked ? 'pf-switch is-checked' : 'pf-switch'

  const thumb = document.createElement('span')
  thumb.className = 'pf-switch-thumb'
  thumb.setAttribute('aria-hidden', 'true')
  btn.appendChild(thumb)

  btn.addEventListener('click', () => {
    if (btn.disabled) return
    options.onToggle(!options.checked)
  })
  return btn
}

function createToggleRow(options: {
  title: string
  description: string
  checked: boolean
  disabled?: boolean
  ariaLabel: string
  onToggle: (next: boolean) => void
}): HTMLDivElement {
  const row = document.createElement('div')
  row.className = 'pf-settings-toggle-row'

  const info = document.createElement('div')
  info.className = 'pf-settings-row-info'

  const titleEl = document.createElement('div')
  titleEl.className = 'pf-settings-row-title'
  titleEl.textContent = options.title

  const descEl = document.createElement('p')
  descEl.className = 'pf-settings-row-desc'
  descEl.textContent = options.description

  info.append(titleEl, descEl)
  row.append(
    info,
    createSwitchControl({
      checked: options.checked,
      disabled: options.disabled,
      ariaLabel: options.ariaLabel,
      onToggle: options.onToggle
    })
  )
  return row
}

function parseMaxFileMbInput(raw: string): { valid: true; value: number } | { valid: false; error: string } {
  const trimmed = raw.trim()
  if (trimmed.length === 0) {
    return { valid: false, error: `Enter a number between ${MIN_MAX_FILE_MB} and ${MAX_MAX_FILE_MB}.` }
  }
  const num = Number(trimmed)
  if (!Number.isFinite(num) || num < MIN_MAX_FILE_MB || num > MAX_MAX_FILE_MB) {
    return { valid: false, error: `Value must be between ${MIN_MAX_FILE_MB} and ${MAX_MAX_FILE_MB} MiB.` }
  }
  return { valid: true, value: num }
}

export default function mount(
  container: HTMLElement,
  ctx: SettingsTabExtensionContext
): () => void {
  const releaseStyles = styleManager.acquire()
  const canUseProjectScope = Boolean(ctx.projectPath && ctx.projectTrusted)

  let disposed = false
  let scope: 'project' | 'user' = canUseProjectScope ? 'project' : 'user'
  let statusLoaded = false
  let status: VaultMicroAppsStatus = {
    projectOpen: Boolean(ctx.projectPath),
    apps: []
  }
  let settingsLoaded = false
  let settings: VaultMicroAppsSettings = { ...DEFAULT_VAULT_MICRO_APPS_SETTINGS }
  let maxFileMbDraft = String(settings.maxFileMb)
  let maxFileMbError = ''
  let savingSettings = false
  let busyStopAll = false
  const busyAppIds = new Set<string>()
  let banner: { tone: 'ok' | 'err'; message: string } | null = null
  let statusLoadSeq = 0
  let settingsLoadSeq = 0

  const root = createSettingsStack('pf-vma-settings')
  const bannerSlot = document.createElement('div')
  bannerSlot.className = 'pf-vma-banner-slot'
  const appsSection = createSettingsSection()
  const settingsSection = createSettingsSection()

  const scopeControl = createSegmentedControl<'project' | 'user'>({
    ariaLabel: 'Settings scope',
    value: scope,
    items: [
      { value: 'project', label: 'This Project', icon: 'folder' },
      { value: 'user', label: 'Global', icon: 'globe' }
    ],
    onChange: (next) => {
      if (next === 'project' && !canUseProjectScope) {
        scopeControl.setValue('user')
        return
      }
      scope = next
      maxFileMbError = ''
      void loadSettings()
    }
  })

  const projectRadioBtn =
    scopeControl.element.querySelectorAll<HTMLButtonElement>('[role="radio"]')[0]
  if (projectRadioBtn && !canUseProjectScope) {
    projectRadioBtn.disabled = true
    projectRadioBtn.title = 'Open a trusted project to configure project-scoped settings.'
  }

  const header = createSettingsHeader({
    title: 'Vault Micro-Apps',
    lead: 'Serve local interactive HTML/JS micro-apps on isolated 127.0.0.1 origins via Vault Micro-App Protocol v1.',
    actions: scopeControl.element
  })

  root.append(header, bannerSlot, appsSection, createSettingsDivider(), settingsSection)
  container.innerHTML = ''
  container.appendChild(root)

  const renderBanner = (): void => {
    if (disposed) return
    bannerSlot.replaceChildren()
    if (!banner) return
    const dismissBtn = createButton({
      label: 'Dismiss',
      variant: 'ghost',
      size: 'sm',
      onClick: () => {
        banner = null
        renderBanner()
      }
    })
    bannerSlot.appendChild(
      createBanner({
        tone: banner.tone,
        message: banner.message,
        actions: [dismissBtn]
      })
    )
  }

  const runAppRpc = async (
    appId: string,
    method: string,
    params: Record<string, unknown>,
    fallbackError: string
  ): Promise<VaultMicroAppsActionResult | null> => {
    busyAppIds.add(appId)
    renderApps()
    try {
      const res = await ctx.rpc.call<VaultMicroAppsActionResult>(method, params)
      if (disposed) return null
      if (res?.status) {
        statusLoadSeq += 1
        status = res.status
        statusLoaded = true
      }
      if (!res?.ok) {
        banner = { tone: 'err', message: res?.error || fallbackError }
        renderBanner()
      }
      return res ?? null
    } catch (err) {
      if (disposed) return null
      banner = {
        tone: 'err',
        message: err instanceof Error ? err.message : String(err)
      }
      renderBanner()
      return null
    } finally {
      busyAppIds.delete(appId)
      if (!disposed) renderApps()
    }
  }

  const copyLaunchUrl = async (app: MountedMicroAppSummary): Promise<void> => {
    const res = await runAppRpc(
      app.appId,
      'vaultMicroApps.createLaunchUrl',
      { appId: app.appId },
      'Failed to create launch URL.'
    )
    if (disposed || !res?.ok || !res.launchUrl) return
    try {
      if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') {
        throw new Error('Clipboard access is unavailable.')
      }
      await navigator.clipboard.writeText(res.launchUrl)
      if (disposed) return
      banner = {
        tone: 'ok',
        message: `Copied single-use launch URL for ${app.rootRelPath} (expires in 60s).`
      }
      renderBanner()
    } catch (err) {
      if (disposed) return
      banner = {
        tone: 'err',
        message: `Failed to copy launch URL: ${err instanceof Error ? err.message : String(err)}`
      }
      renderBanner()
    }
  }

  const createAppCard = (app: MountedMicroAppSummary): HTMLDivElement => {
    const card = document.createElement('div')
    card.className = 'pf-vma-app-card'

    const head = document.createElement('div')
    head.className = 'pf-vma-app-head'

    const meta = document.createElement('div')
    meta.className = 'pf-vma-app-meta'

    const titleEl = document.createElement('div')
    titleEl.className = 'pf-vma-app-title'
    titleEl.textContent = app.rootRelPath

    const subEl = document.createElement('div')
    subEl.className = 'pf-vma-app-sub'
    subEl.textContent = `Entry: ${app.defaultEntryRelPath} · Max write: ${Math.round(app.maxFileBytes / (1024 * 1024))} MiB`

    meta.append(titleEl, subEl)

    const badges = document.createElement('div')
    badges.className = 'pf-vma-app-badges'
    badges.appendChild(
      createBadge({
        label: `127.0.0.1:${app.port}`,
        mono: true,
        variant: 'tag'
      })
    )
    if (app.allowNetwork) {
      badges.appendChild(
        createBadge({
          label: 'HTTPS network enabled',
          tone: 'warn'
        })
      )
    }
    if (app.settingsStale) {
      badges.appendChild(
        createBadge({
          label: 'Restart to apply settings',
          tone: 'warn'
        })
      )
    }

    head.append(meta, badges)

    const actions = document.createElement('div')
    actions.className = 'pf-vma-app-actions'
    const isBusy = busyAppIds.has(app.appId) || busyStopAll

    if (app.settingsStale) {
      actions.appendChild(
        createButton({
          label: 'Restart',
          icon: 'restart',
          variant: 'primary',
          size: 'sm',
          disabled: isBusy,
          onClick: () => {
            banner = null
            renderBanner()
            void runAppRpc(
              app.appId,
              'vaultMicroApps.restart',
              { appId: app.appId },
              'Failed to restart micro-app.'
            )
          }
        })
      )
    }

    actions.append(
      createButton({
        label: 'Open',
        icon: 'externalLink',
        variant: 'secondary',
        size: 'sm',
        disabled: isBusy,
        onClick: () => {
          banner = null
          renderBanner()
          void runAppRpc(
            app.appId,
            'vaultMicroApps.openInBrowser',
            { appId: app.appId },
            'Failed to open micro-app in browser.'
          )
        }
      }),
      createButton({
        label: 'Copy Launch URL',
        icon: 'copy',
        variant: 'secondary',
        size: 'sm',
        disabled: isBusy,
        onClick: () => {
          banner = null
          renderBanner()
          void copyLaunchUrl(app)
        }
      }),
      createButton({
        label: 'Stop',
        icon: 'stop',
        variant: 'danger-subtle',
        size: 'sm',
        disabled: isBusy,
        onClick: () => {
          banner = null
          renderBanner()
          void runAppRpc(
            app.appId,
            'vaultMicroApps.stop',
            { appId: app.appId },
            'Failed to stop micro-app.'
          )
        }
      })
    )

    card.append(head, actions)
    return card
  }

  const renderApps = (): void => {
    if (disposed) return
    appsSection.replaceChildren()

    const headRow = document.createElement('div')
    headRow.className = 'pf-vma-section-head'
    const heading = document.createElement('h4')
    heading.textContent = 'Running Micro-Apps'
    headRow.appendChild(heading)

    if (statusLoaded && status.apps.length > 0) {
      const stopAllBtn = createButton({
        label: 'Stop All',
        icon: 'stop',
        variant: 'danger-subtle',
        size: 'sm',
        disabled: busyStopAll,
        onClick: () => {
          banner = null
          renderBanner()
          busyStopAll = true
          renderApps()
          void ctx.rpc
            .call<VaultMicroAppsActionResult>('vaultMicroApps.stopAll')
            .then((res) => {
              if (disposed) return
              if (res?.status) {
                statusLoadSeq += 1
                status = res.status
                statusLoaded = true
              }
              if (!res?.ok) {
                banner = { tone: 'err', message: res?.error || 'Failed to stop all micro-apps.' }
                renderBanner()
              }
            })
            .catch((err) => {
              if (disposed) return
              banner = {
                tone: 'err',
                message: err instanceof Error ? err.message : String(err)
              }
              renderBanner()
            })
            .finally(() => {
              busyStopAll = false
              if (!disposed) renderApps()
            })
        }
      })
      headRow.appendChild(stopAllBtn)
    }

    appsSection.appendChild(headRow)

    if (!statusLoaded) {
      appsSection.appendChild(createLoadingState('Loading running micro-apps…'))
      return
    }

    if (!status.projectOpen) {
      appsSection.appendChild(
        createBanner({
          tone: 'info',
          message: 'Open a vault project to mount and manage local micro-apps.'
        })
      )
      return
    }

    if (status.apps.length === 0) {
      const empty = document.createElement('div')
      empty.className = 'pf-vma-empty'
      empty.textContent =
        'No micro-apps are currently running. Right-click any micro-app folder (containing index.html) or .html file inside a subfolder in the sidebar and choose “Run Micro-App in Browser”.'
      appsSection.appendChild(empty)
      return
    }

    const list = document.createElement('div')
    list.className = 'pf-vma-app-list'
    for (const app of status.apps) {
      list.appendChild(createAppCard(app))
    }
    appsSection.appendChild(list)
  }

  const updateSetting = async <K extends keyof VaultMicroAppsSettings>(
    key: K,
    value: VaultMicroAppsSettings[K]
  ): Promise<void> => {
    const targetScope: 'user' | 'project' = canUseProjectScope ? scope : 'user'
    const prevSettings = { ...settings }
    settings = { ...settings, [key]: value }
    if (key === SETTING_MAX_FILE_MB) {
      maxFileMbDraft = String(value)
      maxFileMbError = ''
    }
    savingSettings = true
    renderSettings()
    try {
      await ctx.settings.set(key, value, targetScope)
    } catch (err) {
      if (disposed) return
      settings = prevSettings
      if (key === SETTING_MAX_FILE_MB) {
        maxFileMbDraft = String(prevSettings.maxFileMb)
      }
      banner = {
        tone: 'err',
        message: err instanceof Error ? err.message : String(err)
      }
      renderBanner()
    } finally {
      savingSettings = false
      if (!disposed) renderSettings()
    }
  }

  const renderSettings = (): void => {
    if (disposed) return
    settingsSection.replaceChildren()

    const heading = document.createElement('h4')
    heading.textContent = 'Server Settings'
    settingsSection.appendChild(heading)

    if (!settingsLoaded) {
      settingsSection.appendChild(createLoadingState('Loading settings…'))
      return
    }

    settingsSection.appendChild(
      createToggleRow({
        title: 'Deterministic ports',
        description:
          'Reuse a stable port per micro-app folder (49152–60999, with ephemeral fallback) so browsers remember microphone permissions across relaunches.',
        checked: settings.deterministicPorts,
        disabled: savingSettings,
        ariaLabel: 'Deterministic ports',
        onToggle: (next) => {
          void updateSetting(SETTING_DETERMINISTIC_PORTS, next)
        }
      })
    )

    const maxFileInput = createInput({
      type: 'number',
      value: maxFileMbDraft,
      ariaLabel: 'Maximum file write size (MiB)',
      mono: true,
      disabled: savingSettings
    })
    maxFileInput.min = String(MIN_MAX_FILE_MB)
    maxFileInput.max = String(MAX_MAX_FILE_MB)
    maxFileInput.step = '1'
    if (maxFileMbError) {
      maxFileInput.setAttribute('aria-invalid', 'true')
    }

    const fieldWrap = document.createElement('div')
    fieldWrap.className = 'pf-vma-number-field'
    const inputWrap = document.createElement('div')
    inputWrap.className = 'pf-vma-number-input-wrap'
    inputWrap.appendChild(maxFileInput)
    fieldWrap.appendChild(inputWrap)

    const fieldErrorEl = document.createElement('div')
    fieldErrorEl.className = 'pf-vma-field-error'
    fieldErrorEl.textContent = maxFileMbError
    if (maxFileMbError) {
      fieldWrap.appendChild(fieldErrorEl)
    }

    maxFileInput.addEventListener('input', () => {
      maxFileMbDraft = maxFileInput.value
      const parsed = parseMaxFileMbInput(maxFileMbDraft)
      if (parsed.valid) {
        maxFileMbError = ''
        maxFileInput.removeAttribute('aria-invalid')
        fieldErrorEl.remove()
      } else {
        maxFileMbError = parsed.error
        maxFileInput.setAttribute('aria-invalid', 'true')
        fieldErrorEl.textContent = parsed.error
        if (!fieldErrorEl.parentElement) fieldWrap.appendChild(fieldErrorEl)
      }
    })

    const commitMaxFileMb = (): void => {
      maxFileMbDraft = maxFileInput.value
      const parsed = parseMaxFileMbInput(maxFileMbDraft)
      if (!parsed.valid) {
        maxFileMbError = parsed.error
        maxFileInput.setAttribute('aria-invalid', 'true')
        fieldErrorEl.textContent = parsed.error
        if (!fieldErrorEl.parentElement) fieldWrap.appendChild(fieldErrorEl)
        return
      }
      maxFileMbError = ''
      maxFileInput.removeAttribute('aria-invalid')
      fieldErrorEl.remove()
      if (parsed.value !== settings.maxFileMb) {
        void updateSetting(SETTING_MAX_FILE_MB, parsed.value)
      }
    }

    maxFileInput.addEventListener('change', commitMaxFileMb)
    maxFileInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault()
        commitMaxFileMb()
      }
    })

    settingsSection.appendChild(
      createSettingsRow({
        title: 'Maximum file write size (MiB)',
        description: `Limit per PUT /_fs/* write (${MIN_MAX_FILE_MB}–${MAX_MAX_FILE_MB} MiB). Running servers keep their startup limit until restarted.`,
        actions: [fieldWrap]
      })
    )

    settingsSection.appendChild(
      createToggleRow({
        title: 'Allow external HTTPS network requests',
        description:
          "Off by default: enforces an offline-only Content Security Policy (connect-src 'self' data: blob:) so micro-apps cannot send local files to external servers. Enabling allows https: and wss: requests and acts as the security ceiling for service callers.",
        checked: settings.allowNetwork,
        disabled: savingSettings,
        ariaLabel: 'Allow external HTTPS network requests',
        onToggle: (next) => {
          void updateSetting(SETTING_ALLOW_NETWORK, next)
        }
      })
    )

    const note = document.createElement('p')
    note.className = 'pf-vma-settings-note'
    note.textContent =
      'Changing maximum file size or network policy does not interrupt running micro-apps; use Restart above to apply updated settings.'
    settingsSection.appendChild(note)
  }

  const loadStatus = async (): Promise<void> => {
    const seq = ++statusLoadSeq
    try {
      const next = await ctx.rpc.call<VaultMicroAppsStatus>('vaultMicroApps.getStatus')
      if (disposed || seq !== statusLoadSeq) return
      status = next
      statusLoaded = true
      renderApps()
    } catch (err) {
      if (disposed || seq !== statusLoadSeq) return
      statusLoaded = true
      banner = {
        tone: 'err',
        message: err instanceof Error ? err.message : String(err)
      }
      renderBanner()
      renderApps()
    }
  }

  const loadSettings = async (): Promise<void> => {
    const seq = ++settingsLoadSeq
    const readScope = canUseProjectScope && scope === 'project' ? 'effective' : 'user'
    try {
      const raw = await ctx.settings.getAll(readScope)
      if (disposed || seq !== settingsLoadSeq) return
      settings = normalizeSettings(raw)
      maxFileMbDraft = String(settings.maxFileMb)
      maxFileMbError = ''
      settingsLoaded = true
      renderSettings()
    } catch (err) {
      if (disposed || seq !== settingsLoadSeq) return
      settingsLoaded = true
      banner = {
        tone: 'err',
        message: err instanceof Error ? err.message : String(err)
      }
      renderBanner()
      renderSettings()
    }
  }

  const offRpcEvent = ctx.rpc.onEvent?.((event) => {
    if (disposed) return
    if (event.event === EVENT_VAULT_MICRO_APPS_CHANGED && event.payload) {
      statusLoadSeq += 1
      status = event.payload as VaultMicroAppsStatus
      statusLoaded = true
      renderApps()
    }
  })

  const offSettingsChange = ctx.settings.onChange?.(() => {
    if (disposed) return
    void loadSettings()
  })

  renderBanner()
  renderApps()
  renderSettings()
  void loadStatus()
  void loadSettings()

  return () => {
    disposed = true
    offRpcEvent?.()
    offSettingsChange?.()
    scopeControl.destroy()
    container.innerHTML = ''
    releaseStyles()
  }
}
