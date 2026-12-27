# Contributing to KnowFlow AI

Thank you for considering a contribution. KnowFlow AI is a free, open-source,
self-hosted personal knowledge system. Contributions of code, tests, documentation,
translations, bug reports, and UX feedback are welcome.

## Ground rules

- Be respectful and constructive. Harassment or discrimination is not tolerated.
- **Never commit** API keys, passwords, `.env` files, session cookies, real user
  documents, private knowledge data, database dumps, backup archives, or local model
  caches. Use synthetic fixtures under `tests/` only.
- Do not present unfinished features as complete, add fake data or fake AI responses,
  or weaken security checks to make a test pass.
- Security issues: report privately per [SECURITY.md](SECURITY.md), not in a public issue.
- By contributing, you agree your contribution is licensed under **AGPL-3.0-only**
  (the repository license).
- The project is fully free: no paid tiers, feature locking, or mandatory subscriptions.
  AI provider fees (if the user chooses an external provider) are paid by the user.

## Development setup

Requirements: Node.js 24 (Node 22 is not sufficient because the backend runs TypeScript
via Node's native type stripping), pnpm 11, PostgreSQL 16 with `pgvector` and `pg_trgm`,
Git, and optionally Docker.

```bash
git clone <your-fork-url> KnowFlow-AI
cd KnowFlow-AI
pnpm install

# Database: create a role, database and enable extensions (as a PostgreSQL superuser)
#   CREATE DATABASE knowflow OWNER knowflow;
#   CREATE DATABASE knowflow_test OWNER knowflow;
#   \c knowflow
#   CREATE EXTENSION vector;
#   CREATE EXTENSION pg_trgm;
#   (repeat extensions for knowflow_test)

cp .env.example .env
# fill DATABASE_URL, TEST_DATABASE_URL, APP_ENCRYPTION_KEY, SESSION_SECRET
node scripts/setup-env.mjs --out .env   # alternative: generates random secrets
pnpm db:migrate
pnpm db:seed

pnpm dev          # API (8787) + web (5173)
# or: pnpm --filter @knowflow/api start / pnpm --filter @knowflow/web dev
```

Docker Compose (when available on your machine):

```bash
pnpm setup:env      # creates .env with random secrets and prints a setup token
docker compose up -d --build
# open http://localhost:8080 and complete first-run setup with the printed token
```

Docker cannot run inside every sandbox (notably the Android proot environment used for
the initial build); use a normal Linux/macOS/Windows host or CI for container
verification. See [docs/installation.md](docs/installation.md) and
[docs/development.md](docs/development.md).

## Important runtime constraint (Node-native TypeScript)

Backend scripts, worker and tests run TypeScript directly with Node 24. We deliberately
do **not** use `tsx` or esbuild: the esbuild native binary hangs in the Android proot
environment, and Vite 8 already uses Rolldown/Oxc for the frontend.

Therefore in backend/package code:

- Use **explicit `.ts` extensions** in relative imports: `import { x } from './x.ts'`.
- Use `import type` / `export type` for all type-only imports.
- Do **not** use `enum`, `namespace`, constructor parameter properties, or other
  non-erasable TypeScript syntax. Use union types and plain objects. The tsconfig
  enforces this with `erasableSyntaxOnly` and `verbatimModuleSyntax`.
- Vite builds the web frontend; JSX/TSX is fine there.

## Checks

Run from the repository root (some packages appear as they are implemented):

```bash
pnpm typecheck
pnpm test
pnpm --filter @knowflow/api test:integration   # real PostgreSQL test DB
pnpm --filter @knowflow/web build
```

Before opening a pull request, make sure typecheck/build/tests that touch your change
pass, and state which tests you **actually** ran. If an environment-specific item (e.g.
Docker build or real external AI provider) could not be run, say so; do not claim it as
verified.

## Branching, commits and review

- `main`: stable, user-reviewed releases only.
- `develop`: integration branch. Feature branches: `feature/<scope>`, fixes: `fix/<issue>`.
- Use small, focused commits with clear messages (suggested: conventional commit style).
- Do not force-push shared branches. Do not rewrite published history.
- Changes to the HTTP API must update `docs/api-contract.md` and the frontend/backend
  together.
- Changes to the database require a new numbered migration; never edit an applied
  migration in place. Migrations must be tested against a fresh database and an upgrade
  from the previous version where practical.
- Pull requests should include: what changed, why, tests actually run, security/privacy
  impact, and screenshots for UI changes.

## Database and data rules

- Never commit real user data. Tests use temporary data directories and test databases.
- Originals are immutable and stored by content hash; AI output is derived data and must
  never overwrite originals or user-confirmed taxonomy/relations.
- All AI-derived rows keep provenance (`origin`, evidence chunk IDs/locators where
  applicable); user-confirmed rows must be protected from AI writes.
- API keys are encrypted with `APP_ENCRYPTION_KEY`; never log or return them.
- Do not add external network calls without explicit configuration/consent.

## AI features

- Automated tests must use a local mock/stub provider or provider-injected test doubles;
  never call paid external APIs in tests.
- Real provider behavior should be validated manually and documented separately.
- Prompts must treat document content as untrusted data and instruct the model to cite
  only provided source IDs and avoid unsupported claims.
- Citation validation is mandatory: only server-verified chunks may be displayed as
  sources.

## Documentation

Update `README.md` for user-visible features, `docs/user-guide.md` for workflows,
`docs/installation.md` for setup/upgrade, `docs/security.md` for security-relevant
changes, and `CHANGELOG.md` for notable changes. Documentation must describe reality:
mark unverified environment-specific behavior plainly.

## License

AGPL-3.0-only. See [LICENSE](LICENSE). Third-party dependencies keep their own licenses;
new dependencies must be license-compatible and should be justified in the PR. Avoid
dependencies with incompatible or unclear licenses and AGPL-incompatible service terms.
