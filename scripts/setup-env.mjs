#!/usr/bin/env node
/**
 * Generate a new .env for a local or Docker installation.
 * - Never overwrites an existing .env.
 * - Generates strong random secrets (DB password, encryption key, session secret,
 *   first-run setup token).
 * - Prints the one-time setup token so the owner can complete first-run setup.
 *
 * Usage: node scripts/setup-env.mjs [--out .env] [--no-token]
 */
import { randomBytes } from 'node:crypto'
import { existsSync, writeFileSync, chmodSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const args = process.argv.slice(2)
const outArg = args.indexOf('--out')
const outPath = resolve(outArg >= 0 ? (args[outArg + 1] ?? '.env') : '.env')
const noToken = args.includes('--no-token')

if (existsSync(outPath)) {
  console.error(`Refusing to overwrite existing ${outPath}. Move it away or pass --out with a new path.`)
  process.exit(1)
}
if (args.includes('--help') || args.includes('-h')) {
  console.log('Usage: node scripts/setup-env.mjs [--out .env] [--no-token]')
  process.exit(0)
}

const dbPassword = randomBytes(24).toString('base64url')
const setupToken = randomBytes(12).toString('hex')
const encryptionKey = randomBytes(32).toString('base64')
const sessionSecret = randomBytes(32).toString('hex')

let template = readFileSync(new URL('../.env.example', import.meta.url), 'utf8')
template = template
  .replaceAll('REPLACE_WITH_STRONG_PASSWORD', dbPassword)
  .replaceAll('REPLACE_WITH_32_BYTE_BASE64_KEY', encryptionKey)
  .replaceAll('REPLACE_WITH_64_HEX_CHARS', sessionSecret)
if (noToken) {
  template = template.replace(/^SETUP_TOKEN=.*$/m, 'SETUP_TOKEN=')
} else {
  template = template.replace(/^SETUP_TOKEN=.*$/m, `SETUP_TOKEN=${setupToken}`)
}
// docker compose uses these names; keep local DB URL defaults aligned with them
writeFileSync(outPath, template, { mode: 0o600 })
chmodSync(outPath, 0o600)

console.log(`\nCreated ${outPath} (mode 0600).`)
console.log('Secrets were generated automatically; do NOT commit this file.\n')
if (!noToken) {
  console.log('First-run setup token (you will need this once):')
  console.log(`  ${setupToken}\n`)
}
console.log('Next steps:')
console.log('  Docker:  docker compose up -d --build   → open http://localhost:8080')
console.log('  Local:   edit DATABASE_URL/TEST_DATABASE_URL in .env to point at your local PostgreSQL, then:')
console.log('           pnpm install && pnpm db:migrate && pnpm db:seed && pnpm build')
console.log('           pnpm --filter @knowflow/api start  (or set SERVE_WEB=true and build web)')
console.log('\nIf using Docker, POSTGRES_PASSWORD/DATABASE credentials are already set in this .env.')
