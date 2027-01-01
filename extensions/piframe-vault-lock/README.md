# piframe-vault-lock

Post-quantum encrypted files and folders (`.vlock`, `.vlock-vault`, `.vlock-private`) for `piframe`, implementing the open **Vault Lock v1** specification from [`vault-skills`](https://github.com/s3298321/vault-skills).

- **Zero Pi tools:** Ships the vendored `vault-lock` skill so agents respect `.vlock` files and `.vlock-private` folders without ever gaining decryption access.
- **Post-quantum crypto:** Pure `node:crypto` (`scrypt` + `HKDF-SHA-512` + `AES-256-GCM`), in-memory decryption only, zero disk cache.
- **Default-private folders:** Marking a folder private via `.vlock-private` locks all existing files in its subtree and encrypts newly created files by default, while still allowing individual files inside to be permanently made public (non-`.vlock`).
