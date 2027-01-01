// Dev-fixture seed script for piframe-vault-lock (Vault Lock v1).
import { createCipheriv, createHash, hkdfSync, scryptSync } from 'node:crypto'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const ENVELOPE_MAGIC = Buffer.from([0x56, 0x4c, 0x4f, 0x43, 0x4b, 0x00, 0x00, 0x01])
const FILE_HKDF_INFO = Buffer.from('vlock:file:v1', 'utf8')

function deterministicBytes(label, length) {
  return createHash('sha256').update(`vlock:dev-fixture:${label}`).digest().subarray(0, length)
}

export function seedVaultLockFixture(vaultDir, password = 'piframe-dev') {
  const params = { N: 131_072, r: 8, p: 1, dkLen: 32 }
  const salt = deterministicBytes('vault-salt', 32)
  const saltB64 = salt.toString('base64')
  const vmk = deterministicBytes('vmk', 32)
  const wrapIv = deterministicBytes('wrap-iv', 12)
  const kek = scryptSync(Buffer.from(password, 'utf8'), salt, 32, {
    N: params.N,
    r: params.r,
    p: params.p,
    maxmem: 256 * 1024 * 1024
  })
  const wrapCipher = createCipheriv('aes-256-gcm', kek, wrapIv)
  wrapCipher.setAAD(Buffer.from(`vlock-vault:v1:scrypt:${params.N}:${params.r}:${params.p}:${saltB64}`, 'utf8'))
  const wrapCt = Buffer.concat([wrapCipher.update(vmk), wrapCipher.final()])
  const wrapTag = wrapCipher.getAuthTag()

  const vaultKeyPath = path.join(vaultDir, '.vlock-vault')
  if (!existsSync(vaultKeyPath)) {
    writeFileSync(
      vaultKeyPath,
      `${JSON.stringify(
        {
          format: 'vlock-vault',
          version: 1,
          kdf: { alg: 'scrypt', ...params, salt: saltB64 },
          keyWrap: {
            alg: 'aes-256-gcm',
            iv: wrapIv.toString('base64'),
            ciphertext: wrapCt.toString('base64'),
            tag: wrapTag.toString('base64')
          }
        },
        null,
        2
      )}\n`,
      'utf8'
    )
  }

  const privateDir = path.join(vaultDir, 'private')
  mkdirSync(privateDir, { recursive: true })
  writeFileSync(
    path.join(privateDir, '.vlock-private'),
    `${JSON.stringify({ format: 'vlock-folder', version: 1 }, null, 2)}\n`,
    'utf8'
  )

  const fileSalt = deterministicBytes('file-salt', 32)
  const fileIv = deterministicBytes('file-iv', 12)
  const headerBytes = Buffer.from(
    JSON.stringify({
      v: 1,
      alg: 'aes-256-gcm',
      hkdf: 'sha512',
      salt: fileSalt.toString('base64'),
      iv: fileIv.toString('base64')
    }),
    'utf8'
  )
  const lenBytes = Buffer.allocUnsafe(4)
  lenBytes.writeUInt32BE(headerBytes.byteLength, 0)
  const headerAad = Buffer.concat([ENVELOPE_MAGIC, lenBytes, headerBytes])
  const dek = Buffer.from(hkdfSync('sha512', vmk, fileSalt, FILE_HKDF_INFO, 32))
  const cipher = createCipheriv('aes-256-gcm', dek, fileIv)
  cipher.setAAD(headerAad)
  const plain = Buffer.from('# Secret Notes\n\nEncrypted with Vault Lock v1 (.vlock).\n', 'utf8')
  const ct = Buffer.concat([cipher.update(plain), cipher.final()])
  const envelope = Buffer.concat([headerAad, cipher.getAuthTag(), ct])
  writeFileSync(path.join(privateDir, 'secret-notes.md.vlock'), envelope)
}
