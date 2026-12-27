# Security Design

This document describes the security model, implementation controls and known limits of
KnowFlow AI v0.1.0. Reporting policy is in [SECURITY.md](../SECURITY.md).

## 1. Threat model

KnowFlow AI is a **single-owner, self-hosted** application. We protect against:

- Unauthenticated or cross-site attackers reaching the API through a browser/network;
- Malicious files/archives supplied as documents;
- Prompt-injection or fabricated citations from untrusted document content sent to AI;
- Leakage of API keys, session cookies, document content or prompts through frontend
  responses, logs, backups, errors or Git;
- Path traversal and unauthorized file read/write through uploads, downloads, previews
  or backups;
- SQL injection/XSS in metadata, taxonomy, AI output and Markdown;
- Accidental public exposure via unsafe defaults;
- Data loss through destructive actions (mitigated by confirmation, trash and backups).

Out of scope: a compromised host/OS, a malicious browser extension or user device,
weak owner passwords, a compromised third-party AI provider, a compromised model itself,
and denial-of-service from someone with host/owner access. See SECURITY.md for the
responsible-disclosure scope.

## 2. Authentication and session security

- Single owner account, created through a guarded first-run setup. Setup is accepted only
  when no user exists, and either:
  - a configured `SETUP_TOKEN` is supplied, or
  - `SETUP_TOKEN` is unset and the request comes from loopback or a private address.
  Public-address setup without a token is refused.
- Passwords are hashed with Argon2id (`@node-rs/argon2`); no password is logged or
  returned. Minimum length 10 characters (validation error otherwise).
- Sessions are server-side. The cookie stores a random token; only its hash is stored in
  the `sessions` table. Cookie flags: `HttpOnly`, `SameSite=Lax`, `Path=/`, and `Secure`
  when served over HTTPS/production.
- Logout deletes the session. Changing the password revokes other sessions. Sessions
  expire (30 days), and session IDs are never reused.
- Login/setup/password endpoints are rate-limited. Authentication failures return a
  generic message.
- CSRF: `GET /api/auth/status` sets a `kf_csrf` cookie and returns the token. Every
  mutating request must send `X-CSRF-Token` equal to the cookie (timing-safe compare).
  Missing/mismatched tokens are rejected with 403. Origin/Referer checks also reject
  cross-origin browser writes when an Origin header is present.
- API routes other than health/auth status/setup/login require an authenticated session.
- The API is same-origin with the web app. There is no wildcard CORS configuration.

## 3. Secrets and API keys

- AI provider API keys are **write-only** from the API's perspective. They are encrypted
  with AES-256-GCM before storage. The encryption key is `APP_ENCRYPTION_KEY` (32 random
  bytes, base64), read from the environment/Docker secret, never from the database.
- The API returns only `hasApiKey` (and never ciphertext); keys are not placed in frontend
  bundles, localStorage, cookies, logs, errors, audit rows or backups.
- Changing `APP_ENCRYPTION_KEY` makes existing encrypted keys undecryptable. The app marks
  such model configurations as unusable (`keyUnusable`) and requires re-entering the key;
  it does not crash or silently fall back to another provider.
- Model tests and calls never log request headers. Pino redaction covers authorization,
  cookies and key-like fields; request bodies are not logged.
- Backups include encrypted keys but **not** the encryption master key or `.env`. Losing
  the master key requires re-entering provider keys after restore.
- `.env`, key files, storage data and local model caches are gitignored and excluded from
  release archives. CI runs a secret scan (e.g. gitleaks) where available.

## 4. File upload, parsing and storage

- Allowed extensions: pdf, docx, xlsx, pptx, txt, md, markdown, csv, png, jpg, jpeg. Type
  detection combines extension, MIME and magic bytes; mismatches/unsupported types are
  rejected with per-file errors.
- Limits: file size (default 100 MB) and batch count (default 20), with streaming request
  handling; oversized files fail without being persisted.
- Files are written to a temporary location, hashed (SHA-256), de-duplicated and moved
  atomically into content-addressed immutable storage under `DATA_DIR/objects`. User
  filenames are never used as filesystem paths, which prevents path traversal.
- Downloads/previews require authentication; responses include safe MIME types,
  `X-Content-Type-Options: nosniff`, and RFC 5987-encoded attachment filenames.
  `Range` requests are supported for PDFs. Raw PDFs/images are served only to the
  authenticated owner.
- Office files are ZIP containers: decompression size and entry count are bounded to
  limit zip bombs; parsing is bounded by time/size limits. No uploaded file is executed.
  Parser dependencies stay pinned and are updated. Built-in checks are the default;
  external antivirus scanning (for example ClamAV in a separate service/container) is
  not bundled and can be added by operators with a stricter threat model.
- OCR runs locally with Tesseract.js. Language data is a local cache, not user content.
- Originals are immutable; renames/moves change metadata. New versions create new
  immutable objects. AI never writes to original storage.
- Deletion enters the trash first; permanent deletion requires explicit confirmation and
  removes derived rows, embeddings, cards and unreferenced objects. Remaining bytes in
  backups are governed by backup retention.

## 5. AI-specific security

### 5.1 External services and data disclosure

- AI calls are opt-in: a model configuration is required, and for `isExternal` models the
  app setting `externalAiConsent` must be explicitly enabled in Settings after the UI
  explains what is sent. The server returns `EXTERNAL_AI_CONSENT_REQUIRED` otherwise.
- Only the question, retrieved/selected text chunks and fixed instructions are sent to
  the provider; original binaries are never sent. Local models (built-in local embedding,
  Ollama) do not require external consent.
- The app has no telemetry and never sends documents to any provider by default. Users
  choose and pay for their own AI providers. Provider calls happen server-side, not from
  the browser, so API keys never reach the client.
- Provider base URLs are admin-only. URL parsing restricts schemes to http/https and
  rejects embedded credentials; link-local/cloud-metadata targets are blocked. Private/
  loopback targets are allowed for local providers by design.

### 5.2 Prompt injection and unsafe model output

- Document text is untrusted data. Prompts delimit it and explicitly instruct the model
  not to follow instructions inside documents. The model has **no tools**, no filesystem
  or database access; it only returns text/JSON through the provider API.
- AI cannot write to the database directly. Backend code validates structured output with
  Zod, maps content to verified chunks/IDs, and only then persists derived rows.
- AI-originated taxonomy/relations are marked `origin='ai', confirmed=false`. User edits
  set `confirmed=true`; AI writes are constrained to unconfirmed rows and never replace
  user-confirmed relations/cards/content. Tests cover this protection.
- RAG answers must be structured JSON. The server validates source markers against the
  supplied source map and verifies quoted excerpts against chunk text. Only verified
  citations are stored and displayed. Invalid/fabricated output triggers one correction
  retry, then a visible `AI_RESPONSE_INVALID` failure; no fabricated source is shown.
- The assistant is told to distinguish facts from inferences and to say when evidence is
  insufficient. The UI labels facts/inferences separately. Model output is rendered as
  sanitized Markdown (no raw HTML).
- All model responses are untrusted text: they pass through the same sanitization as any
  other Markdown content and never get executable HTML/HTML attributes.

### 5.3 Local embeddings and OCR

- Local embeddings run in-process with ONNX runtime/Transformers.js using a small
  multilingual/Chinese model. Model files are cached under the data directory, are not
  executed as code, and are not committed. Query/document text stays local.
- OCR language data is cached locally and not uploaded. OCR failure is reported honestly.

## 6. Web/XSS and SQL injection

- React escapes values by default. Markdown is rendered with `react-markdown` +
  `remark-gfm` + `rehype-sanitize`; raw HTML is not rendered.
- A strict Content-Security-Policy is sent by the API/nginx (`default-src 'self'`,
  `script-src 'self'`, no external CDNs; `frame-src 'self'`/`object-src 'none'` etc.).
  PDF previews are served same-origin and displayed only in the authenticated app. The
  CSP is adjusted as needed for the browser PDF viewer, but no third-party origins are
  whitelisted.
- Other headers: `X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options`/frame
  ancestors where suitable, HSTS behind HTTPS, Permissions-Policy. The app does not need
  camera/microphone/geolocation.
- SQL is always parameterized (Drizzle/`pg` parameters or quoted identifiers for known
  DDL). No user input is interpolated into SQL. All path parameters are validated IDs.
- Zod validation/app-level checks reject malformed payloads; errors return a generic
  message and never SQL/stack details in production.

## 7. Logging, audit and privacy

- Application logs are structured (Pino) and redact authorization/cookie/key fields. They
  do not include document contents, chunk text, prompts, model responses, API keys or
  session tokens. Errors from parsers/providers are sanitized before display/logging.
- Audit rows contain action, entity type/ID, timestamps, user and small metadata (e.g.
  provider label, document ID, byte counts) — never document text or secrets.
- `/api/system/logs` (where enabled) exposes a bounded, redacted view; full logs remain
  on the server/Docker.
- The browser PWA service worker caches only static app assets. `/api/**` is NetworkOnly;
  authenticated data is never put in Cache Storage. Offline mode shows the app shell with
  no private data.
- No analytics/telemetry. User search history is local to the instance and can be cleared.

## 8. Backups and restore

- Backups are `.tar.gz` files containing JSON snapshots of application tables, original
  files and a manifest with versions/checksums. They contain private data and encrypted
  API keys. File creation uses restrictive permissions; logs only record size/hash/ID.
- Manual backup creation requires an authenticated owner; automatic backups run in the
  job runner with retention (only automatic backups are pruned automatically).
- Restore requires explicit confirmation, validates the archive manifest/checksums, creates
  a pre-restore backup, applies data, and invalidates sessions. Invalid/corrupt archives
  are rejected. Archive extraction checks paths against traversal.
- The encryption master key is intentionally not in backups; the restore UI warns when
  stored keys cannot be decrypted with the current key.
- Backups are stored under `DATA_DIR/backups` (or downloaded by the owner); protect them
  like the live database.

## 9. Deployment hardening

- Default bind is `127.0.0.1`. Docker publishes the web port only on loopback by default;
  PostgreSQL is not published. Use HTTPS for any LAN/public access and set `WEB_ORIGIN`
  accordingly; do not expose the API or database directly.
- Run Docker containers as non-root where possible, mount only required volumes, and keep
  secrets in `.env`/Docker secrets with 0600 permissions. Never bake `.env` into images.
- Use strong, unique secrets generated by `scripts/setup-env.mjs`/`setup-env.sh`. Rotate
  credentials if exposed. Change `APP_ENCRYPTION_KEY` only with a plan to re-enter keys.
- Keep Node.js, PostgreSQL, and dependencies patched. CI runs dependency/secret checks;
  review Dependabot/updates.
- For public deployments, consider adding a reverse proxy with TLS, HSTS, request-size
  limits and IP rate limits. KnowFlow AI's single-owner model is not designed for
  untrusted multi-tenant exposure.
- If antivirus scanning is required in your threat model, add ClamAV as a separate
  service/container step and document the added resource cost; it is not bundled.

## 10. Verification and residual risks

Security controls are covered by automated tests and manual checks where feasible; the
actual test evidence and any unverified environment-dependent controls are in
[test-report.md](test-report.md). Notable residual risks:

- A user-configured external AI provider receives the text chunks selected for a task;
  provider-side retention, training policies and jurisdiction are outside this project's
  control. Use local models or a trusted provider for sensitive material.
- Malicious content can still cause denial of service (CPU/memory) within allowed size
  limits; resource limits/timeouts mitigate but do not eliminate this. Set container
  limits and upload quotas.
- No built-in multi-user isolation: do not share one owner account with untrusted users.
- AI answer quality and hallucinations are reduced by citation/quote validation and
  prompts, but not eliminated; treat inferences as untrusted and review sources.
- Local OCR/embedding models have their own accuracy/performance limits.
- Browser/OS/JVM-level 0-days and compromised dependencies are out of scope.
- Docker/CI runtime, HTTPS proxies and real provider behavior must be verified in the
  target deployment; this repository's test report records what was actually executed in
  the build environment.
