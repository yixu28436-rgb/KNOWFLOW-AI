import { test as base, expect } from '@playwright/test';
import { appendFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { tmpDir } from './env';

/**
 * Custom test fixture with automatic browser diagnostics.
 *
 * Every page created through the default `page` fixture is monitored for:
 *   - uncaught page errors (pageerror) — these FAIL the test;
 *   - console errors — recorded only (the app legitimately logs handled 4xx
 *     API errors such as a 409 NO_CHAT_MODEL while showing a user-facing error).
 *
 * Records are appended to tests/e2e/.tmp/diagnostics/browser.jsonl; the runner
 * prints a summary and it is used for the QA report. The XSS tests assert
 * directly that no payload executed.
 */
export interface BrowserDiagnostics {
  pageErrors: string[];
  consoleErrors: string[];
}

export const test = base.extend<{ diagnostics: BrowserDiagnostics }>({
  diagnostics: [
    async ({ page }, use, testInfo) => {
      const diagnostics: BrowserDiagnostics = { pageErrors: [], consoleErrors: [] };
      const onPageError = (error: Error) => {
        diagnostics.pageErrors.push(error.stack || String(error));
      };
      const onConsole = (message: { type(): string; text(): string }) => {
        if (message.type() === 'error') diagnostics.consoleErrors.push(message.text());
      };
      page.on('pageerror', onPageError);
      page.on('console', onConsole);
      try {
        await use(diagnostics);
      } finally {
        page.off('pageerror', onPageError);
        page.off('console', onConsole);
        try {
          const dir = resolve(tmpDir, 'diagnostics');
          mkdirSync(dir, { recursive: true });
          appendFileSync(
            resolve(dir, 'browser.jsonl'),
            `${JSON.stringify({
              file: testInfo.file.replace(/^.*\/specs\//, ''),
              title: testInfo.title,
              project: testInfo.project.name,
              status: testInfo.status,
              pageErrors: diagnostics.pageErrors,
              consoleErrors: diagnostics.consoleErrors,
            })}\n`,
          );
          if (diagnostics.pageErrors.length > 0) {
            await testInfo.attach('page-errors', {
              body: diagnostics.pageErrors.join('\n\n'),
              contentType: 'text/plain',
            });
          }
          if (diagnostics.consoleErrors.length > 0) {
            await testInfo.attach('console-errors', {
              body: diagnostics.consoleErrors.join('\n'),
              contentType: 'text/plain',
            });
          }
        } catch {
          // Diagnostics collection must never mask a test result.
        }
      }
      // Uncaught JavaScript exceptions are always failures, even if the UI
      // still appears to work.
      expect(diagnostics.pageErrors, 'uncaught page errors during the test').toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };
