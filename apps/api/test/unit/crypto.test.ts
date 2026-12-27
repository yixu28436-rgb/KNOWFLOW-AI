/**
 * Unit tests for crypto, password hashing, setup address policy and cookie
 * parsing. DB-free and network-free.
 */
import { randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  decryptApiKey,
  encryptApiKey,
  hashPassword,
  hmacHex,
  isLoopbackHost,
  isPrivateAddress,
  safeEqual,
  sha256Hex,
  verifyPassword,
} from '../../src/security/crypto.ts'
import { parseCookieHeader } from '../../src/auth/cookies.ts'

const key = randomBytes(32)
const otherKey = randomBytes(32)

describe('API key encryption (AES-256-GCM)', () => {
  it('round-trips a key with a random IV and key version', () => {
    const encrypted = encryptApiKey('sk-test-1234567890', key)
    expect(encrypted.keyVersion).toBe(1)
    expect(encrypted.ciphertext.startsWith('v1.')).toBe(true)
    expect(encrypted.ciphertext).not.toContain('sk-test')
    const decrypted = decryptApiKey(encrypted.ciphertext, key)
    expect(decrypted).toEqual({ ok: true, value: 'sk-test-1234567890' })
    const second = encryptApiKey('sk-test-1234567890', key)
    expect(second.ciphertext).not.toBe(encrypted.ciphertext)
  })

  it('fails gracefully with the wrong master key or tampered ciphertext', () => {
    const encrypted = encryptApiKey('sk-secret', key)
    expect(decryptApiKey(encrypted.ciphertext, otherKey)).toEqual({ ok: false, reason: 'undecryptable' })
    const parts = encrypted.ciphertext.split('.')
    const tampered = `${parts[0]}.${parts[1]}.${parts[2]}.${Buffer.from('tampered').toString('base64url')}`
    expect(decryptApiKey(tampered, key).ok).toBe(false)
    expect(decryptApiKey('not-a-ciphertext', key)).toEqual({ ok: false, reason: 'invalid' })
    expect(decryptApiKey(null, key)).toEqual({ ok: false, reason: 'invalid' })
  })
})

describe('password hashing', () => {
  it('hashes with Argon2id and verifies', async () => {
    const hash = await hashPassword('a-strong-password')
    expect(hash.startsWith('$argon2id$')).toBe(true)
    expect(await verifyPassword(hash, 'a-strong-password')).toBe(true)
    expect(await verifyPassword(hash, 'wrong-password')).toBe(false)
    expect(await verifyPassword('$not-a-hash', 'x')).toBe(false)
  })
})

describe('setup address policy', () => {
  it('allows loopback and private LAN addresses only', () => {
    for (const ip of ['127.0.0.1', '::1', '::ffff:127.0.0.1', '10.0.0.5', '172.16.3.4', '172.31.255.255', '192.168.1.20', 'fd12::1', 'fc00::1', 'fe80::1']) {
      expect(isPrivateAddress(ip), ip).toBe(true)
    }
    for (const ip of ['8.8.8.8', '172.32.0.1', '192.169.0.1', '203.0.113.5', '2001:4860:4860::8888', '', null, undefined]) {
      expect(isPrivateAddress(ip), String(ip)).toBe(false)
    }
  })

  it('detects loopback hostnames for cookie policy', () => {
    expect(isLoopbackHost('localhost')).toBe(true)
    expect(isLoopbackHost('127.0.0.1')).toBe(true)
    expect(isLoopbackHost('[::1]')).toBe(true)
    expect(isLoopbackHost('example.com')).toBe(false)
  })
})

describe('token helpers', () => {
  it('compares in constant time and hashes deterministically', () => {
    expect(safeEqual('abc', 'abc')).toBe(true)
    expect(safeEqual('abc', 'abd')).toBe(false)
    expect(safeEqual('abc', 'abcd')).toBe(false)
    expect(hmacHex('secret', 'value')).toBe(hmacHex('secret', 'value'))
    expect(hmacHex('secret', 'value')).not.toBe(hmacHex('other', 'value'))
    expect(sha256Hex('abc')).toHaveLength(64)
  })

  it('parses cookie headers defensively', () => {
    expect(parseCookieHeader('kf_session=abc%3D; kf_csrf=xyz')).toEqual({ kf_session: 'abc=', kf_csrf: 'xyz' })
    expect(parseCookieHeader(undefined)).toEqual({})
    expect(parseCookieHeader('novalue; =empty; a=b; a=c')).toEqual({ a: 'c' })
    expect(parseCookieHeader('bad=%E0%A4%A')).toEqual({ bad: '%E0%A4%A' })
  })
})
