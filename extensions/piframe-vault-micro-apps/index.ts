/**
 * Minimal Pi extension entry for `piframe-vault-micro-apps` (zero runtime npm dependencies).
 *
 * Intentionally registers ZERO Pi tools so LLM sessions cannot silently launch
 * local HTTP servers or open browser windows without explicit human action.
 * Domain micro-app authoring workflows are provided via the vendored `vault-micro-apps` skill.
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

export default function piframeVaultMicroAppsPiExtension(pi: PiExtensionAPI): void {
  if (typeof pi?.registerCommand === 'function') {
    pi.registerCommand('vault-micro-apps', {
      description: 'Explain how Vault Micro-Apps work in piframe',
      handler: (_args, ctx) => {
        ctx.ui?.notify?.(
          'piframe-vault-micro-apps: Interactive HTML/JS micro-apps run on per-app loopback origins (127.0.0.1:<port>) via the Vault Micro-App Protocol v1 server. Launch or stop them from the file tree context menu or Settings -> Vault Micro-Apps.',
          'info'
        )
      }
    })
  }
}
