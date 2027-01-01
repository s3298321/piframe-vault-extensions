/**
 * Renderer Settings tab (`settings.mjs`) for `piframe-vault-lock`.
 */

import { createStyleManager } from '@piframe/ui/core'
import {
  createBadge,
  createBanner,
  createButton,
  createLoadingState,
  createPasswordInput,
  createSettingsDivider,
  createSettingsHeader,
  createSettingsRow,
  createSettingsSection,
  createSettingsStack
} from '@piframe/ui/dom'
import type {
  PrivateActionRpcResult,
  PrivateRpcStatus,
  SettingsTabExtensionContext
} from '../shared/types'

const STYLE_ID = 'piframe-vault-lock-settings-style'

const STYLES = `
.pf-vlock-settings-form {
  display: flex;
  flex-direction: column;
  gap: 0.55rem;
  margin-top: 0.65rem;
}
.pf-vlock-settings-actions {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  margin-top: 0.15rem;
}
.pf-vlock-banner-slot:empty {
  display: none;
}
`

const styleManager = createStyleManager(STYLE_ID, STYLES)

export default function mount(
  container: HTMLElement,
  ctx: SettingsTabExtensionContext
): () => void {
  const releaseStyles = styleManager.acquire()
  let disposed = false
  let status: PrivateRpcStatus | null = null

  const root = createSettingsStack('pf-vlock-settings')
  container.innerHTML = ''
  container.appendChild(root)

  const render = (): void => {
    if (disposed) return
    root.replaceChildren()

    root.appendChild(
      createSettingsHeader({
        title: 'Vault Lock',
        lead: 'Encrypt individual files or folders in place (.vlock) using the open Vault Lock v1 format so they remain human-only while opening seamlessly in piframe.'
      })
    )

    if (!status) {
      root.appendChild(createLoadingState('Loading Vault Lock status…'))
      return
    }

    const statusSection = createSettingsSection()

    const badge = createBadge({
      label: !status.initialized ? 'Not initialized' : status.locked ? 'Locked' : 'Unlocked',
      tone: !status.initialized ? 'neutral' : status.locked ? 'warn' : 'ok'
    })

    const statusActions: HTMLElement[] = [badge]
    if (status.initialized && !status.locked) {
      const lockBtn = createButton({
        label: 'Lock Now',
        icon: 'lock',
        variant: 'secondary',
        onClick: () => {
          lockBtn.disabled = true
          void ctx.rpc.call<PrivateActionRpcResult>('vaultLock.lock').then((res) => {
            if (res?.status) status = res.status
            render()
          })
        }
      })
      statusActions.push(lockBtn)
    }

    statusSection.append(
      createSettingsRow({
        title: 'Vault Lock status',
        actions: statusActions
      }),
      createSettingsRow({
        title: 'Locked files (.vlock)',
        actions: [createBadge({ label: String(status.protectedFileCount), mono: true })]
      }),
      createSettingsRow({
        title: 'Encryption',
        description: status.algorithmSummary
      })
    )

    root.appendChild(statusSection)

    if (!status.initialized) {
      root.appendChild(
        createBanner({
          tone: 'info',
          message:
            'Right-click any file or folder in the sidebar and choose “Make Private” to set a vault password and start encrypting files as .vlock.'
        })
      )
      return
    }

    if (status.locked) {
      root.appendChild(createSettingsDivider())
      const unlockSection = createSettingsSection()
      const unlockHeading = document.createElement('h4')
      unlockHeading.textContent = 'Unlock Vault'

      const unlockForm = document.createElement('form')
      unlockForm.className = 'pf-vlock-settings-form'

      const pwHandle = createPasswordInput({
        autocomplete: 'current-password',
        placeholder: 'Enter vault password',
        ariaLabel: 'Vault password'
      })

      const unlockMsgSlot = document.createElement('div')
      unlockMsgSlot.className = 'pf-vlock-banner-slot'

      const unlockActions = document.createElement('div')
      unlockActions.className = 'pf-vlock-settings-actions'
      const unlockBtn = createButton({
        type: 'submit',
        variant: 'primary',
        icon: 'unlock',
        label: 'Unlock'
      })
      unlockActions.appendChild(unlockBtn)

      unlockForm.append(pwHandle.element, unlockActions, unlockMsgSlot)
      unlockForm.addEventListener('submit', (e) => {
        e.preventDefault()
        if (!pwHandle.input.value) return
        unlockBtn.disabled = true
        pwHandle.input.disabled = true
        pwHandle.toggleButton.disabled = true
        unlockMsgSlot.replaceChildren()
        void ctx.rpc
          .call<PrivateActionRpcResult>('vaultLock.unlock', { password: pwHandle.input.value })
          .then((res) => {
            unlockBtn.disabled = false
            pwHandle.input.disabled = false
            pwHandle.toggleButton.disabled = false
            if (!res?.ok) {
              unlockMsgSlot.replaceChildren(
                createBanner({
                  tone: 'err',
                  message: res?.error || 'Incorrect vault password.'
                })
              )
              return
            }
            if (res.status) status = res.status
            render()
          })
          .catch((err: unknown) => {
            unlockBtn.disabled = false
            pwHandle.input.disabled = false
            pwHandle.toggleButton.disabled = false
            unlockMsgSlot.replaceChildren(
              createBanner({
                tone: 'err',
                message: err instanceof Error ? err.message : String(err)
              })
            )
          })
      })

      unlockSection.append(unlockHeading, unlockForm)
      root.appendChild(unlockSection)
    }

    root.appendChild(createSettingsDivider())
    const changeSection = createSettingsSection()
    const changeHeading = document.createElement('h4')
    changeHeading.textContent = 'Change Vault Password'
    const changeDesc = document.createElement('p')
    changeDesc.className = 'pf-settings-row-desc'
    changeDesc.textContent =
      'Re-wraps the vault master key in .vlock-vault without needing to re-encrypt existing .vlock files.'

    const form = document.createElement('form')
    form.className = 'pf-vlock-settings-form'

    const currentHandle = createPasswordInput({
      autocomplete: 'current-password',
      placeholder: 'Current password',
      ariaLabel: 'Current password'
    })

    const nextHandle = createPasswordInput({
      autocomplete: 'new-password',
      placeholder: 'New password (at least 4 characters)',
      ariaLabel: 'New password'
    })

    const confirmHandle = createPasswordInput({
      autocomplete: 'new-password',
      placeholder: 'Confirm new password',
      ariaLabel: 'Confirm new password'
    })

    const msgSlot = document.createElement('div')
    msgSlot.className = 'pf-vlock-banner-slot'

    const actions = document.createElement('div')
    actions.className = 'pf-vlock-settings-actions'
    const submitBtn = createButton({
      type: 'submit',
      variant: 'primary',
      icon: 'key',
      label: 'Update Password'
    })
    actions.appendChild(submitBtn)

    const setChangeBusy = (busy: boolean): void => {
      submitBtn.disabled = busy
      for (const h of [currentHandle, nextHandle, confirmHandle]) {
        h.input.disabled = busy
        h.toggleButton.disabled = busy
      }
    }

    form.append(
      currentHandle.element,
      nextHandle.element,
      confirmHandle.element,
      actions,
      msgSlot
    )

    form.addEventListener('submit', (e) => {
      e.preventDefault()
      if (!currentHandle.input.value || !nextHandle.input.value) {
        msgSlot.replaceChildren(
          createBanner({ tone: 'err', message: 'Please fill in all password fields.' })
        )
        return
      }
      if (nextHandle.input.value.length < 4) {
        msgSlot.replaceChildren(
          createBanner({ tone: 'err', message: 'New password must be at least 4 characters.' })
        )
        return
      }
      if (nextHandle.input.value !== confirmHandle.input.value) {
        msgSlot.replaceChildren(
          createBanner({ tone: 'err', message: 'New passwords do not match.' })
        )
        return
      }
      setChangeBusy(true)
      msgSlot.replaceChildren()
      void ctx.rpc
        .call<PrivateActionRpcResult>('vaultLock.changePassword', {
          currentPassword: currentHandle.input.value,
          newPassword: nextHandle.input.value
        })
        .then((res) => {
          setChangeBusy(false)
          if (!res?.ok) {
            msgSlot.replaceChildren(
              createBanner({ tone: 'err', message: res?.error || 'Failed to change password.' })
            )
            return
          }
          if (res.status) status = res.status
          currentHandle.input.value = ''
          nextHandle.input.value = ''
          confirmHandle.input.value = ''
          msgSlot.replaceChildren(
            createBanner({ tone: 'ok', message: 'Vault password updated.' })
          )
        })
        .catch((err: unknown) => {
          setChangeBusy(false)
          msgSlot.replaceChildren(
            createBanner({
              tone: 'err',
              message: err instanceof Error ? err.message : String(err)
            })
          )
        })
    })

    changeSection.append(changeHeading, changeDesc, form)
    root.appendChild(changeSection)
  }

  const refresh = (): void => {
    void ctx.rpc
      .call<PrivateRpcStatus>('vaultLock.getStatus')
      .then((res) => {
        status = res
        render()
      })
      .catch(() => {
        render()
      })
  }

  const offEvent = ctx.rpc.onEvent?.((event) => {
    if (event.event === 'vaultLock.statusChanged' && event.payload) {
      status = event.payload as PrivateRpcStatus
      render()
    }
  })

  render()
  refresh()

  return () => {
    disposed = true
    offEvent?.()
    container.innerHTML = ''
    releaseStyles()
  }
}
