# Security Policy

KnowFlow AI stores personal knowledge, documents and AI provider credentials. We take
security reports seriously.

## Supported versions

| Version | Supported |
| --- | --- |
| 0.1.x (current) | ✅ |

## Reporting a vulnerability

Please **do not open a public issue** for a security problem. Use GitHub's private
vulnerability reporting:

1. Open the repository's **Security** tab → **Report a vulnerability** (GitHub Security
   Advisories), or contact the maintainers privately through the repository's listed
   security contact.
2. Include: affected version, deployment mode (Docker/local), reproduction steps,
   impact, and any suggested fix.
3. Use **synthetic test data**. Do not include real documents, passwords, API keys,
   session cookies, `.env` files, database dumps, or personal knowledge data. Redact
   logs before sharing.

If you are unsure whether something is a vulnerability, report it privately first.
We will acknowledge reports on a best-effort basis and coordinate disclosure after a
fix is available. This is a volunteer open-source project; no bug-bounty payment is
offered.

## What is in scope

- The KnowFlow AI API, web app, database migrations, document parsers, AI/RAG pipeline,
  backup/restore logic, and Docker/CI configuration in this repository.
- Vulnerabilities that allow, for example: authentication bypass, CSRF/session theft,
  API key/ciphertext exposure, path traversal, arbitrary file read/write, SQL injection,
  stored/reflected XSS, SSRF through app features, prompt-injection that causes
  unauthorized actions or data disclosure, leaking private document content into logs,
  backup archive path traversal, or denial of service caused by a malicious uploaded
  file or crafted input.

## Out of scope / important boundaries

- **Third-party AI providers.** DeepSeek, OpenAI-compatible servers, Ollama, and other
  configured providers are governed by their own terms and security. A compromised or
  malicious user-configured provider receiving text chunks is outside our control.
  KnowFlow AI asks for explicit consent before using external providers and never sends
  original files to them by default.
- **Host compromise.** Anyone who can read the server's `.env`, data directory, or
  database credentials can access the instance's data and encrypted API keys. Protect
  the host and back up the encryption key/master secret separately; the master secret is
  intentionally not stored in backups.
- **Self-inflicted exposure.** Running the app publicly without HTTPS, exposing
  PostgreSQL, or sharing the owner account credentials are deployment issues. The
  default configuration binds to loopback.
- **Old plugin repository.** `Personal-knowledge-hub` (a separate DeepSeek Harness
  plugin) is not part of KnowFlow AI. Report issues there against that repository.
- **Social engineering, physical access, and vulnerabilities in upstream dependencies**
  with no demonstrated impact on this application.

## Security model (summary)

- Single-owner local-first deployment; password hashing with Argon2id; server-side
  sessions; HttpOnly cookies; CSRF double-submit token; same-origin/Origin checks.
- API keys are encrypted at rest with AES-256-GCM using a master key from the
  environment/secret store. Keys are write-only, never returned by the API and redacted
  from logs.
- External AI use requires an explicit settings consent; only relevant text chunks and
  the user's question are sent, never original binaries. Documents are treated as
  untrusted data; the model has no tool/file/database access.
- Uploads are validated by extension/MIME/magic bytes and size limits, stored under
  hashed paths, and never executed. Office/PDF archives have decompression limits.
- The original file store is immutable; versions and AI-derived results are separate.
- Audit logs and operational logs avoid document contents, prompts, API keys, and
  cookies. No telemetry is sent by the application.
- Backups contain private data and encrypted key material; protect them accordingly.
- API keys encrypted under a different `APP_ENCRYPTION_KEY` after a restore cannot be
  decrypted; re-enter them in Settings.
- See [docs/security.md](docs/security.md) for the full implementation notes and
  [docs/development-brief.md](docs/development-brief.md) for the architecture decisions.

## Safe harbor

We will not pursue legal action against good-faith security research that respects this
policy, avoids privacy violations and service disruption, and gives us reasonable time
to fix the issue before public disclosure. Do not access data that is not yours, do not
run destructive tests against instances you do not own, and do not use real user data.

Thank you for helping keep KnowFlow AI users safe.
