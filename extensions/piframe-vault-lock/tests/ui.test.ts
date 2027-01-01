// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import mountPrompt from '../src/renderer/prompt'
import mountSettings from '../src/renderer/settings'
import type { FileLayerPromptContext, SettingsTabExtensionContext } from '../src/shared/types'

describe('piframe-vault-lock renderer UI', () => {
  it('prompt.ts calls vaultLock.unlock and completes on success', async () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const call = vi.fn().mockResolvedValue({ ok: true })
    const onComplete = vi.fn()

    const ctx: FileLayerPromptContext = {
      kind: 'fileLayerPrompt',
      extensionId: 'piframe-vault-lock',
      mode: 'unlock',
      projectPath: '/tmp/vault',
      targetPath: 'journal/note.md',
      theme: { theme: 'bond', effectiveAppearance: 'dark', reducedTransparency: false },
      rpc: { call },
      onComplete
    }

    const unmount = mountPrompt(container, ctx)
    const input = container.querySelector<HTMLInputElement>('input[type="password"]')!
    input.value = 'my-secret'
    container.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }))
    await Promise.resolve()
    await Promise.resolve()

    expect(call).toHaveBeenCalledWith('vaultLock.unlock', { password: 'my-secret' })
    expect(onComplete).toHaveBeenCalledTimes(1)
    unmount()
    container.remove()
  })

  it('settings.ts queries vaultLock.getStatus and displays Vault Lock copy', async () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const call = vi.fn().mockResolvedValue({
      initialized: true,
      locked: false,
      protectedFileCount: 3,
      vaultPath: '/tmp/vault',
      algorithmSummary: 'scrypt (256-bit) + HKDF-SHA-512 + AES-256-GCM (PQ-safe)'
    })

    const ctx: SettingsTabExtensionContext = {
      kind: 'settingsTab',
      extensionId: 'piframe-vault-lock',
      tabId: 'vault-lock',
      tabKey: 'ext:piframe-vault-lock:vault-lock',
      projectPath: '/tmp/vault',
      projectTrusted: true,
      theme: { theme: 'bond', effectiveAppearance: 'dark', reducedTransparency: false },
      rpc: { call, onEvent: () => () => {} },
      onClose: () => {}
    }

    const unmount = mountSettings(container, ctx)
    await Promise.resolve()
    await Promise.resolve()

    expect(call).toHaveBeenCalledWith('vaultLock.getStatus')
    expect(container.textContent).toContain('Vault Lock')
    expect(container.textContent).toContain('.vlock-vault')
    expect(container.textContent).not.toContain('.pifenc')
    expect(container.textContent).not.toContain('.piflock-vault')
    unmount()
    container.remove()
  })
})
