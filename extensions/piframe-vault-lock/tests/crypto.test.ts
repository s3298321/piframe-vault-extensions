import { describe, expect, it } from 'vitest'
import {
  CorruptEnvelopeError,
  createVaultKeyHeader,
  decryptFileEnvelope,
  encryptFileEnvelope,
  ENVELOPE_MAGIC,
  FILE_HKDF_INFO,
  InvalidPasswordError,
  parseVaultKeyHeader,
  rewrapVaultKeyHeader,
  unwrapVaultKeyHeader,
  zeroBuffer,
  type ScryptParams
} from '../src/main/crypto'

const FAST_SCRYPT: ScryptParams = {
  N: 1024,
  r: 8,
  p: 1,
  dkLen: 32
}

describe('Vault Lock v1 crypto', () => {
  it('matches normative Vault Lock v1 constants and header format', () => {
    expect(ENVELOPE_MAGIC).toEqual(Buffer.from([0x56, 0x4c, 0x4f, 0x43, 0x4b, 0x00, 0x00, 0x01]))
    expect(FILE_HKDF_INFO.toString('utf8')).toBe('vlock:file:v1')

    const { header, vmk } = createVaultKeyHeader('correct horse battery staple', FAST_SCRYPT)
    try {
      expect(header.format).toBe('vlock-vault')
      expect(header.version).toBe(1)
      expect(header.kdf.alg).toBe('scrypt')
      expect(header.keyWrap.alg).toBe('aes-256-gcm')
      expect(vmk.byteLength).toBe(32)

      const parsed = parseVaultKeyHeader(JSON.stringify(header))
      const unwrapped = unwrapVaultKeyHeader(parsed, 'correct horse battery staple')
      try {
        expect(unwrapped.equals(vmk)).toBe(true)
      } finally {
        zeroBuffer(unwrapped)
      }
    } finally {
      zeroBuffer(vmk)
    }
  })

  it('rejects wrong password and tampered .vlock-vault KDF params', () => {
    const { header, vmk } = createVaultKeyHeader('alpha-secret', FAST_SCRYPT)
    zeroBuffer(vmk)
    expect(() => unwrapVaultKeyHeader(header, 'wrong-password')).toThrow(InvalidPasswordError)

    const tampered = structuredClone(header)
    tampered.kdf.p = 2
    expect(() => unwrapVaultKeyHeader(tampered, 'alpha-secret')).toThrow(InvalidPasswordError)

    const legacyFormat = { ...structuredClone(header), format: 'piframe-private-vault' }
    expect(() => parseVaultKeyHeader(JSON.stringify(legacyFormat))).toThrow(CorruptEnvelopeError)
  })

  it('rewraps VMK under a new password without re-encrypting files', () => {
    const { vmk } = createVaultKeyHeader('old-pw', FAST_SCRYPT)
    const plaintext = Buffer.from('hello post-quantum vault', 'utf8')
    const envelope = encryptFileEnvelope(vmk, plaintext)

    const nextHeader = rewrapVaultKeyHeader(vmk, 'new-pw', FAST_SCRYPT)
    zeroBuffer(vmk)

    expect(() => unwrapVaultKeyHeader(nextHeader, 'old-pw')).toThrow(InvalidPasswordError)
    const nextVmk = unwrapVaultKeyHeader(nextHeader, 'new-pw')
    try {
      expect(decryptFileEnvelope(nextVmk, envelope).equals(plaintext)).toBe(true)
    } finally {
      zeroBuffer(nextVmk)
    }
  })

  it('uses compact VLOCK binary envelope with zero base64 bloat and headerAad-only integrity', () => {
    const { vmk } = createVaultKeyHeader('pw-1234', FAST_SCRYPT)
    try {
      const plaintext = Buffer.from('binary\x00payload\xff\xfe', 'binary')
      const envelope = encryptFileEnvelope(vmk, plaintext)

      // Magic [0..7]
      expect(envelope.subarray(0, 8)).toEqual(
        Buffer.from([0x56, 0x4c, 0x4f, 0x43, 0x4b, 0x00, 0x00, 0x01])
      )
      // Header length [8..11]
      const headerLen = envelope.readUInt32BE(8)
      const headerJson = JSON.parse(envelope.subarray(12, 12 + headerLen).toString('utf8'))
      expect(headerJson.v).toBe(1)
      expect(headerJson.alg).toBe('aes-256-gcm')
      expect(headerJson.hkdf).toBe('sha512')
      // Raw ciphertext length === plaintext length (0% base64 bloat)
      expect(envelope.byteLength - (12 + headerLen + 16)).toBe(plaintext.byteLength)

      // Round-trip decrypt works regardless of filename (AAD = headerAad only)
      expect(decryptFileEnvelope(vmk, envelope).equals(plaintext)).toBe(true)

      // Tampering ciphertext or header fails authentication
      const badCt = Buffer.from(envelope)
      badCt[badCt.byteLength - 1] ^= 0x01
      expect(() => decryptFileEnvelope(vmk, badCt)).toThrow(CorruptEnvelopeError)

      const badMagic = Buffer.from(envelope)
      badMagic[0] = 0x50
      expect(() => decryptFileEnvelope(vmk, badMagic)).toThrow(CorruptEnvelopeError)
    } finally {
      zeroBuffer(vmk)
    }
  })
})
