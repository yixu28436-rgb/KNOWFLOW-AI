#!/usr/bin/env node
/**
 * Reproducible logic test for the pure ArkTS URL normalisation module.
 *
 * The module under test has no HarmonyOS imports, so Node 24's built-in type
 * stripping can execute a temporary .ts copy. This does not compile or run
 * the HarmonyOS UI; it only protects the address rules shared by onboarding.
 */
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const source = resolve(here, '../entry/src/main/ets/services/ServerUrl.ets');
const temp = mkdtempSync(join(tmpdir(), 'knowflow-harmony-url-'));
const copy = join(temp, 'ServerUrl.ts');
copyFileSync(source, copy);

let failed = 0;
try {
  const module = await import(pathToFileURL(copy).href);
  const cases = [
    ['192.168.1.10:8080', true, 'http://192.168.1.10:8080', true],
    ['192.168.1.10:8080/', true, 'http://192.168.1.10:8080', true],
    ['http://192.168.1.10:8080/path', false],
    ['https://knowflow.example.com', true, 'https://knowflow.example.com', false],
    ['knowflow.example.com', true, 'https://knowflow.example.com', false],
    ['https://knowflow.example.com/?a=1', false],
    ['http://localhost:8787', true, 'http://localhost:8787', true],
    ['localhost:8787', true, 'http://localhost:8787', true],
    ['[::1]:8787', true, 'http://[::1]:8787', true],
    ['https://[2001:db8::1]:443', true, 'https://[2001:db8::1]:443', false],
    ['ftp://example.com', false],
    ['', false],
    ['http://', false],
    ['http://exa mple.com', false],
    ['http://example.com:99999', false],
    ['http://example.com:0', false],
    ['http://user:pass@example.com', false],
    ['http://example.com#frag', false],
    ['https://172.20.0.5', true, 'https://172.20.0.5', false],
    ['172.20.0.5:8787', true, 'http://172.20.0.5:8787', true],
    ['172.32.0.5', true, 'https://172.32.0.5', false],
    ['https://my-nas.local:8443', true, 'https://my-nas.local:8443', false],
    ['my-nas.local:8443', true, 'http://my-nas.local:8443', true],
  ];
  for (const [input, ok, origin, cleartext] of cases) {
    const result = module.normalizeServerUrl(input);
    const pass = result.ok === ok &&
      (origin === undefined || result.origin === origin) &&
      (cleartext === undefined || result.cleartext === cleartext);
    console.log(`${pass ? 'PASS' : 'FAIL'} ${JSON.stringify(input)} → ${JSON.stringify(result)}`);
    if (!pass) failed++;
  }
  const display = module.displayServerOrigin('https://knowflow.example.com');
  if (display !== 'knowflow.example.com') {
    console.error('FAIL displayServerOrigin');
    failed++;
  }
  console.log(`ServerUrl cases: ${cases.length}, failures: ${failed}`);
} finally {
  rmSync(temp, { recursive: true, force: true });
}
process.exit(failed > 0 ? 1 : 0);
