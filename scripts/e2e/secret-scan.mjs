#!/usr/bin/env node
/**
 * Lightweight, deterministic secret/data-leak scan for CI and local use.
 *
 * Complements (does not replace) a full scanner such as gitleaks:
 *  - fails if git-tracked files contain secrets/data that must never be
 *    committed (.env, *.pem/*.key, storage data, sqlite/dumps, test artifacts);
 *  - scans git-tracked + untracked-not-ignored text files for private key
 *    blocks and common provider token formats;
 *  - provider-token patterns are skipped in test/e2e/docs paths (they contain
 *    synthetic tokens by design); private key blocks are checked everywhere.
 *
 * Usage: node scripts/e2e/secret-scan.mjs
 * Exit code 0 = clean, 1 = finding(s) or scan error.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const MAX_BYTES = 1024 * 1024; // larger files are binary/lockfile-like; skip content scan

function git(args) {
  return execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

let tracked;
try {
  tracked = git(['ls-files', '-z']).split('\0').filter(Boolean);
} catch (error) {
  console.error(`[secret-scan] git is required: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}

// ---- 1. tracked files that must never be committed --------------------------
const forbidden = [
  { test: (p) => p === '.env' || (p.startsWith('.env.') && p !== '.env.example'), why: 'environment file with secrets' },
  { test: (p) => /\.(pem|key|p12|pfx)$/i.test(p), why: 'key material' },
  { test: (p) => /\.(sqlite|sqlite3|db|dump)$/i.test(p), why: 'local database/dump' },
  { test: (p) => p.startsWith('storage/') && p !== 'storage/.gitkeep', why: 'local data under storage/' },
  { test: (p) => p.startsWith('backups/') || p.startsWith('logs/'), why: 'local backups/logs' },
  { test: (p) => p.startsWith('tests/e2e/.tmp/'), why: 'E2E run artifacts' },
  { test: (p) => /(^|\/)node_modules\//.test(p), why: 'node_modules' },
  { test: (p) => /(^|\/)(playwright-report|test-results|coverage)\//.test(p), why: 'test/build artifacts' },
];
const findings = [];
for (const file of tracked) {
  const rule = forbidden.find((r) => r.test(file));
  if (rule) findings.push({ file, line: 0, rule: `tracked ${rule.why}`, preview: file });
}

// ---- 2. content scan ---------------------------------------------------------
const PRIVATE_KEY = /-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP |ENCRYPTED )?PRIVATE KEY-----/;
const providerRules = [
  { name: 'AWS access key id', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { name: 'GitHub token', re: /\b(?:gh[pousr]_[A-Za-z0-9_]{36,}|github_pat_[A-Za-z0-9_]{22,})\b/ },
  { name: 'OpenAI/DeepSeek-style API key', re: /\bsk-[A-Za-z0-9_-]{20,}\b/ },
  { name: 'Slack token', re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/ },
  { name: 'Google API key', re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { name: 'Slack webhook', re: /https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9/]+/ },
];

/** Test/e2e/docs files legitimately contain synthetic tokens. */
function isTestLike(path) {
  return (
    /(^|\/)(tests?|__tests__)\//.test(path) ||
    /\.(test|spec)\.[cm]?[jt]sx?$/.test(path) ||
    path.startsWith('scripts/e2e/') ||
    path.startsWith('docs/') ||
    path.startsWith('.github/workflows/')
  );
}

function scanContent(file) {
  let stat;
  try {
    stat = statSync(join(repoRoot, file));
  } catch {
    return;
  }
  if (!stat.isFile() || stat.size === 0 || stat.size > MAX_BYTES) return;
  let text;
  try {
    text = readFileSync(join(repoRoot, file), 'utf8');
  } catch {
    return;
  }
  if (text.includes('\u0000')) return; // binary
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (PRIVATE_KEY.test(line)) {
      findings.push({ file, line: i + 1, rule: 'private key block', preview: '-----BEGIN ... PRIVATE KEY-----' });
    }
    if (!isTestLike(file)) {
      for (const rule of providerRules) {
        const match = rule.re.exec(line);
        if (match) {
          findings.push({
            file,
            line: i + 1,
            rule: rule.name,
            preview: `${match[0].slice(0, 8)}…(masked)`,
          });
        }
      }
    }
  }
}

// Tracked + untracked-but-not-ignored files (node_modules/.env/storage are ignored).
let candidates;
try {
  candidates = git(['ls-files', '-z', '-co', '--exclude-standard']).split('\0').filter(Boolean);
} catch (error) {
  console.error(`[secret-scan] failed to list files: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
for (const file of candidates) scanContent(file);

if (findings.length > 0) {
  console.error(`[secret-scan] ${findings.length} finding(s):`);
  for (const f of findings.slice(0, 50)) {
    console.error(`  ${f.file}${f.line ? `:${f.line}` : ''}  [${f.rule}]  ${f.preview}`);
  }
  if (findings.length > 50) console.error(`  … and ${findings.length - 50} more`);
  process.exit(1);
}

console.log(`[secret-scan] OK — scanned ${candidates.length} files (${tracked.length} tracked); no secrets or data files committed.`);
