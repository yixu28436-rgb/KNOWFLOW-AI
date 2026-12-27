/**
 * Cryptographic helpers: password hashing (Argon2id), session/CSRF tokens,
 * AES-256-GCM encryption of model API keys, and setup-address checks.
 */
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { hash as argon2Hash, verify as argon2Verify } from '@node-rs/argon2'

// OWASP-recommended Argon2id parameters (19 MiB memory, 2 iterations, 1 lane).
const ARGON2_OPTIONS = {
  algorithm: 2, // Argon2id (@node-rs/argon2: Argon2d=0, Argon2i=1, Argon2id=2)
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
} as const

const API_KEY_AAD = Buffer.from('knowflow:api-key:v1', 'utf8')
const API_KEY_VERSION = 'v1'

/** Generate a URL-safe random token (default 32 bytes = 256 bits). */
export function generateToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url')
}

/** Generate a CSRF token (hex, 32 bytes). */
export function generateCsrfToken(): string {
  return randomBytes(32).toString('hex')
}

export function sha256Hex(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex')
}

/** HMAC-SHA256; used to store session tokens and CSRF tokens hashed at rest. */
export function hmacHex(secret: string, value: string): string {
  return createHmac('sha256', secret).update(value).digest('hex')
}

/** Constant-time comparison of two strings (hashing first hides length). */
export function safeEqual(a: string, b: string): boolean {
  const left = createHash('sha256').update(a, 'utf8').digest()
  const right = createHash('sha256').update(b, 'utf8').digest()
  return timingSafeEqual(left, right)
}

export async function hashPassword(password: string): Promise<string> {
  return argon2Hash(password, {
    algorithm: ARGON2_OPTIONS.algorithm,
    memoryCost: ARGON2_OPTIONS.memoryCost,
    timeCost: ARGON2_OPTIONS.timeCost,
    parallelism: ARGON2_OPTIONS.parallelism,
  })
}

/** Verify a password against an Argon2id hash; never throws on malformed hashes. */
export async function verifyPassword(passwordHash: string, password: string): Promise<boolean> {
  try {
    return await argon2Verify(passwordHash, password)
  } catch {
    return false
  }
}

/**
 * A fixed dummy hash used to equalise timing when the username does not exist.
 * Computed lazily once so login failures do not reveal account existence.
 */
let dummyHashPromise: Promise<string> | null = null
export async function dummyPasswordVerify(password: string): Promise<false> {
  if (!dummyHashPromise) {
    dummyHashPromise = hashPassword('knowflow-dummy-password-for-timing-only')
  }
  try {
    await argon2Verify(await dummyHashPromise, password)
  } catch {
    // Ignore; result is always false.
  }
  return false
}

// ---------------------------------------------------------------------------
// API key encryption (AES-256-GCM)
// ---------------------------------------------------------------------------

export type EncryptedKey = {
  ciphertext: string
  keyVersion: number
}

/**
 * Encrypt an API key. Format: `v1.<iv>.<authTag>.<ciphertext>` (base64url parts).
 * The master key never leaves the process and is not stored in the database.
 */
export function encryptApiKey(plaintext: string, masterKey: Buffer): EncryptedKey {
  if (masterKey.length !== 32) throw new Error('加密主密钥必须为 32 字节')
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', masterKey, iv)
  cipher.setAAD(API_KEY_AAD)
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  const authTag = cipher.getAuthTag()
  return {
    ciphertext: [API_KEY_VERSION, iv.toString('base64url'), authTag.toString('base64url'), ciphertext.toString('base64url')].join('.'),
    keyVersion: 1,
  }
}

export type DecryptResult = { ok: true; value: string } | { ok: false; reason: 'invalid' | 'undecryptable' }

/**
 * Decrypt an API key. Returns a result object instead of throwing so a changed
 * master key (e.g. after restoring a backup) marks the key unusable instead of
 * crashing requests.
 */
export function decryptApiKey(ciphertext: string | null | undefined, masterKey: Buffer): DecryptResult {
  if (!ciphertext) return { ok: false, reason: 'invalid' }
  try {
    const parts = ciphertext.split('.')
    if (parts.length !== 4 || parts[0] !== API_KEY_VERSION) return { ok: false, reason: 'invalid' }
    const iv = Buffer.from(parts[1] ?? '', 'base64url')
    const authTag = Buffer.from(parts[2] ?? '', 'base64url')
    const encrypted = Buffer.from(parts[3] ?? '', 'base64url')
    if (iv.length !== 12 || authTag.length !== 16) return { ok: false, reason: 'invalid' }
    const decipher = createDecipheriv('aes-256-gcm', masterKey, iv)
    decipher.setAAD(API_KEY_AAD)
    decipher.setAuthTag(authTag)
    const plaintext = Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8')
    return { ok: true, value: plaintext }
  } catch {
    return { ok: false, reason: 'undecryptable' }
  }
}

// ---------------------------------------------------------------------------
// First-run setup address policy
// ---------------------------------------------------------------------------

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split('.')
  if (parts.length !== 4) return null
  let value = 0
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null
    const num = Number(part)
    if (num < 0 || num > 255) return null
    value = value * 256 + num
  }
  return value
}

function isPrivateIpv4(ip: string): boolean {
  const value = ipv4ToInt(ip)
  if (value === null) return false
  const first = Math.floor(value / 16_777_216)
  const second = Math.floor(value / 65_536) % 256
  if (first === 10) return true
  if (first === 127) return true
  if (first === 172 && second >= 16 && second <= 31) return true
  if (first === 192 && second === 168) return true
  return false
}

function isPrivateIpv6(ip: string): boolean {
  const lower = ip.toLowerCase()
  if (lower === '::1') return true
  if (lower.startsWith('fc') || lower.startsWith('fd')) return true // unique local fc00::/7
  if (lower.startsWith('fe8') || lower.startsWith('fe9') || lower.startsWith('fea') || lower.startsWith('feb')) return true
  return false
}

/**
 * True for loopback and private-network addresses. First-run setup without a
 * SETUP_TOKEN is only allowed from these addresses (never from public IPs).
 */
export function isPrivateAddress(ip: string | undefined | null): boolean {
  if (!ip) return false
  let normalized = ip.trim()
  if (normalized.startsWith('::ffff:')) normalized = normalized.slice(7)
  if (normalized.startsWith('[') && normalized.endsWith(']')) normalized = normalized.slice(1, -1)
  // Strip zone id (fe80::1%eth0)
  const zoneIndex = normalized.indexOf('%')
  if (zoneIndex >= 0) normalized = normalized.slice(0, zoneIndex)
  if (normalized.includes(':')) return isPrivateIpv6(normalized)
  return isPrivateIpv4(normalized)
}

/** Hosts where Secure cookies may be omitted in production over plain HTTP. */
export function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  return host === 'localhost' || host === '127.0.0.1' || host === '::1'
}
