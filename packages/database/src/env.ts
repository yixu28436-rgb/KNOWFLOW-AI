/**
 * Environment loading for DB CLIs and the API. The repo-root `.env` is loaded
 * only when present; variables already set in the process environment win
 * (so containers / tests can override any value). Secrets are never logged.
 */
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Walk up from `startDir` until the pnpm workspace root is found. */
export function findRepoRoot(startDir?: string): string {
  let dir = startDir ?? dirname(fileURLToPath(import.meta.url))
  for (let i = 0; i < 10; i += 1) {
    if (existsSync(resolve(dir, 'pnpm-workspace.yaml'))) return dir
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  // Fallback: packages/database/src -> repo root.
  return resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
}

/**
 * Load the root `.env` (or KNOWFLOW_ENV_FILE) if it exists.
 * Returns the path that was loaded, or null when no file was found.
 */
export function loadRootEnv(): string | null {
  const explicit = process.env.KNOWFLOW_ENV_FILE
  const envPath = explicit ? resolve(explicit) : resolve(findRepoRoot(), '.env')
  if (!existsSync(envPath)) return null
  process.loadEnvFile(envPath)
  return envPath
}

/** Read a required environment variable without printing its value. */
export function requireEnv(name: string): string {
  const value = process.env[name]
  if (!value || value.trim() === '') {
    throw new Error(`缺少必需的环境变量 ${name}（请在 .env 或容器环境中配置）`)
  }
  return value
}
