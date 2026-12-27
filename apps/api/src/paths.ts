/**
 * Local data directory layout (DATA_DIR):
 *   objects/   content-addressed originals (via LocalStorageAdapter)
 *   backups/   backup archives (0600)
 *   logs/      reserved for future log files
 *   tmp/       upload staging and backup staging
 *   models/    local embedding model cache + OCR language data
 * Directories are created 0700, files 0600.
 */
import { chmod, mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import type { AppConfig } from './config.ts'

export type DataLayout = {
  dataDir: string
  backupsDir: string
  tmpDir: string
  logsDir: string
  modelsDir: string
  ocrCacheDir: string
}

export function dataLayout(config: AppConfig): DataLayout {
  return {
    dataDir: config.dataDir,
    backupsDir: config.backupsDir,
    tmpDir: config.tmpDir,
    logsDir: config.logsDir,
    modelsDir: config.modelsDir,
    ocrCacheDir: config.ocrCacheDir,
  }
}

async function ensureDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 })
  await chmod(dir, 0o700).catch(() => undefined)
}

/** Create the data directories with restrictive permissions. */
export async function ensureDataLayout(config: AppConfig): Promise<DataLayout> {
  const layout = dataLayout(config)
  for (const dir of [layout.dataDir, layout.backupsDir, layout.tmpDir, layout.logsDir, layout.modelsDir, layout.ocrCacheDir]) {
    await ensureDir(dir)
  }
  return layout
}

/** Create a fresh private temp directory under DATA_DIR/tmp. */
export async function createTempDir(config: AppConfig, prefix: string): Promise<string> {
  await ensureDir(config.tmpDir)
  const dir = resolve(config.tmpDir, `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  return dir
}
