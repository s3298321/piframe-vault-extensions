/**
 * Standard Pi extension entry for `piframe-vault-lock`.
 *
 * Intentionally registers ZERO Pi tools so LLM sessions (embedded or standalone TUI)
 * have no access to vault keys or decrypted `.vlock` contents.
 */

export interface PiExtensionAPI {
  registerCommand?: (
    name: string,
    options: {
      description?: string
      handler: (
        args: string,
        ctx: { ui?: { notify?: (message: string, type?: 'info' | 'warning' | 'error') => void } }
      ) => void
    }
  ) => void
}

export default function piframeVaultLockPiExtension(pi: PiExtensionAPI): void {
  if (typeof pi?.registerCommand === 'function') {
    pi.registerCommand('vault-lock-status', {
      description: 'Explain how Vault Lock (.vlock) encrypted files work',
      handler: (_args, ctx) => {
        ctx.ui?.notify?.(
          'piframe-vault-lock: Vault Lock (.vlock) files can only be unlocked and viewed by the human inside the piframe desktop app; Pi sessions cannot decrypt them.',
          'info'
        )
      }
    })
  }
}
