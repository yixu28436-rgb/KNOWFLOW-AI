import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';

/** Absolute paths and shared constants for the E2E suite. */
const e2eDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const repoRoot = resolve(e2eDir, '../..');
export const fixturesDir = resolve(e2eDir, 'fixtures');
export const artifactsDir = resolve(e2eDir, 'artifacts');
export const tmpDir = resolve(e2eDir, '.tmp');
export const baseURL = (process.env.E2E_BASE_URL || 'http://127.0.0.1:8791').replace(/\/+$/, '');
export const authStatePath = process.env.E2E_AUTH_STATE
  ? resolve(process.env.E2E_AUTH_STATE)
  : resolve(tmpDir, 'auth/owner.json');
export const mockAiUrl = (process.env.E2E_MOCK_AI_URL || '').replace(/\/+$/, '');

/** The single owner account created by 00-setup.spec.ts (synthetic test credentials only). */
export const owner = {
  username: process.env.E2E_OWNER_USERNAME || 'e2e-owner',
  password: process.env.E2E_OWNER_PASSWORD || 'e2e-owner-password-123',
};

export interface FixtureEntry {
  key: string;
  file: string;
  extension: string;
  token: string;
  title: string;
}

export interface InvalidFixtureEntry {
  key: string;
  file: string;
  extension: string;
  reason: string;
}

export interface FixtureManifest {
  generatedBy: string;
  note: string;
  valid: FixtureEntry[];
  invalid: InvalidFixtureEntry[];
}

export function loadManifest(): FixtureManifest {
  return JSON.parse(readFileSync(resolve(fixturesDir, 'manifest.json'), 'utf8')) as FixtureManifest;
}

/** Absolute path of a fixture listed in manifest.json (valid or invalid). */
export function fixturePath(entry: { file: string }): string {
  return resolve(fixturesDir, entry.file);
}

export function fixtureByKey(key: string): FixtureEntry {
  const entry = loadManifest().valid.find((f) => f.key === key);
  if (!entry) throw new Error(`unknown fixture key: ${key}`);
  return entry;
}

/** Global agent/message helpers for deterministic E2E labels. */
export const e2e = {
  folderName: 'E2E 资料库',
  childFolderName: 'E2E 子目录',
  tagName: 'E2E标签',
  secondTagName: 'E2E-备份标记',
  collectionName: '人工智能',
  reviewPlanName: 'E2E 复习计划',
  conversationTitle: 'E2E 知识问答',
  entityName: 'KnowFlowE2E实体',
  entityType: '概念',
  relationType: '相关',
};
