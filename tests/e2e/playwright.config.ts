import { defineConfig, devices } from '@playwright/test';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Playwright configuration for the KnowFlow AI E2E suite.
 *
 * The app under test is NOT started here: scripts/e2e/run.mjs resets the
 * dedicated E2E database, starts the mock AI provider and the API (serving the
 * built web app), runs this suite, then tears everything down. That keeps the
 * reset/seed order deterministic and lets CI use the same command.
 *
 * Environment:
 *   E2E_BASE_URL     app origin (default http://127.0.0.1:8791)
 *   E2E_AUTH_STATE   where the setup project stores the authenticated state
 *                    (default tests/e2e/.tmp/auth/owner.json)
 *   E2E_MOCK_AI_URL  local mock provider base URL, e.g. http://127.0.0.1:8792/v1
 *   E2E_MOCK_AI=0    (runner) skip the mock; RAG mock tests then skip
 */

const configDir = dirname(fileURLToPath(import.meta.url));
const baseURL = (process.env.E2E_BASE_URL || 'http://127.0.0.1:8791').replace(/\/+$/, '');
const authStatePath = process.env.E2E_AUTH_STATE
  ? resolve(process.env.E2E_AUTH_STATE)
  : resolve(configDir, '.tmp/auth/owner.json');
const isCI = Boolean(process.env.CI);

/** Chromium must run unsandboxed in the Android proot dev environment; the same args are harmless in CI. */
const launchOptions = { args: ['--no-sandbox', '--disable-dev-shm-usage'] };

const desktop = { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } };

export default defineConfig({
  testDir: './specs',
  outputDir: './.tmp/test-results',
  fullyParallel: false,
  workers: 1,
  forbidOnly: isCI,
  retries: isCI ? 1 : 0,
  timeout: 90_000,
  expect: { timeout: 12_000 },
  // Fail fast instead of retrying a blocked click until the whole test timeout
  // (e.g. a modal overlay intercepting pointer events).
  actionTimeout: 15_000,
  navigationTimeout: 30_000,
  reporter: isCI
    ? [
        ['line'],
        ['html', { outputFolder: './.tmp/playwright-report', open: 'never' }],
        ['json', { outputFile: './.tmp/playwright-report/results.json' }],
      ]
    : [
        ['list'],
        ['html', { outputFolder: './.tmp/playwright-report', open: 'never' }],
        ['json', { outputFile: './.tmp/playwright-report/results.json' }],
      ],
  use: {
    baseURL,
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'off',
    acceptDownloads: true,
    launchOptions,
  },
  projects: [
    {
      // First-run setup: starts logged out, creates the single owner account via
      // the UI and stores the authenticated browser state for the other project.
      name: 'setup',
      testMatch: /00-setup\.spec\.ts/,
      retries: 0,
      use: { ...desktop },
    },
    {
      name: 'chromium',
      testIgnore: /00-setup\.spec\.ts/,
      dependencies: ['setup'],
      use: { ...desktop, storageState: authStatePath },
    },
  ],
});
