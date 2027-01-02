declare module '*vault-micro-app-server.mjs' {
  export interface VaultMicroAppServerOptions {
    rootDir: string
    entry?: string
    port?: number
    deterministicPort?: boolean
    maxFileBytes?: number
    allowNetwork?: boolean
    launchTokenTtlMs?: number
    extraBlockedSegments?: string[]
    onActivity?: () => void
  }

  export interface VaultMicroAppServerInstance {
    readonly rootDir: string
    readonly entry: string
    readonly port: number
    readonly origin: string
    readonly cookieName: string
    readonly allowNetwork: boolean
    readonly maxFileBytes: number
    createLaunchUrl: (entryOverride?: string) => string
    close: () => Promise<void>
  }

  export function computeDeterministicPort(realRootDir: string): number
  export function createVaultMicroAppServer(
    options: VaultMicroAppServerOptions
  ): Promise<VaultMicroAppServerInstance>
  export function openInBrowser(url: string): Promise<void>
}
