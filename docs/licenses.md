# Third-party Dependency License Audit

- Project license: **AGPL-3.0-only** (see [LICENSE](../LICENSE)).
- Audit date: 2026-12-27, in the build environment.
- Method: pnpm 11 license queries against the installed lockfile:
  - `pnpm licenses list --json` (all installed packages)
  - `pnpm --filter @knowflow/api licenses list --prod --json` (API production closure)
  - `pnpm --filter @knowflow/web licenses list --prod --json` (web production closure)
- This is an engineering audit, not legal advice. Re-run the commands after dependency changes
  and before publishing a release; a CI dependency/secret scan is included separately.

## Result summary

### API production dependency closure

| License | Package entries |
| --- | ---: |
| MIT | 100 |
| Apache-2.0 | 25 |
| ISC | 8 |
| BlueOak-1.0.0 | 7 |
| BSD-3-Clause | 4 |
| 0BSD | 1 |
| **Total** | **145 package entries / 147 package versions** |

No GPL/AGPL/LGPL/MPL/SSPL/BUSL/proprietary/unknown licenses in the API production
closure. BlueOak-1.0.0 packages are permissive (`glob`, `minimatch`, `lru-cache`,
`minipass`, `path-scurry`, `tar`, `@isaacs/nonrecursive-glob-match`) and are not copyleft.

### Web production dependency closure

| License | Package entries |
| --- | ---: |
| MIT | 146 |
| ISC | 5 |
| BSD-3-Clause | 1 |
| 0BSD | 1 |
| (MIT OR CC0-1.0) | 1 |
| **Total** | **154 package entries / 155 package versions** |

`type-fest` is offered under `MIT OR CC0-1.0`; MIT is the selected option. No copyleft,
source-available, proprietary or unknown licenses in the web production closure.

### All installed packages (including dev tooling)

11 license groups, 177 package entries / 186 versions:

- MIT (143 packages), Apache-2.0 (11), ISC (10), BSD-2-Clause (3), BSD-3-Clause (3),
  MPL-2.0 (2), LGPL-3.0-or-later (1), 0BSD (1), BlueOak-1.0.0 (1),
  `(MIT AND Zlib)` (1, pako), `(MIT OR GPL-3.0-or-later)` (1, jszip).
- **Dev/build-only notable items**:
  - `@img/sharp-libvips-linux-arm64` — LGPL-3.0-or-later, pulled by `sharp` (root dev
    dependency used for generating PWA icons). Not present in API/web production runtime
    closures. LGPL allows dynamic linking/use; no modification of sharp-libvips is made.
    On non-Android build hosts without sharp, it is not downloaded.
  - `lightningcss` / platform package — MPL-2.0, used by Vite 8 for CSS build/minification
    in the build stage. Not shipped as executable server/client code; MPL-2.0 is
    file-level copyleft and compatible with AGPL-3.0 distribution when obligations are met.
  - `jszip` — dual `MIT OR GPL-3.0-or-later`; **MIT is selected**. JSZip is used by the
    document parser (PPTX/DOCX/XLSX zip reading) and some tests.
  - `@playwright/test`, `docx`, `pptxgenjs`, `pdfkit` — dev/test fixtures only.
- `esbuild` is present in the lockfile as an optional peer/transitive of Vite tooling but
  is not used by scripts/builds here (its native binary hangs in the build proot and its
  postinstall is explicitly disabled in `pnpm-workspace.yaml`).
- `sharp` is a dev dependency for icon generation, not part of runtime images.

## Model and data assets (not vendored)

- Built-in local embedding: `Xenova/bge-small-zh-v1.5` (ONNX conversion of BAAI's
  BGE-small-zh-v1.5), downloaded on first use to `DATA_DIR/models`. The repository does
  not commit model binaries (caches are gitignored); consult the upstream model card and
  license before redistributing model files.
- OCR language data (`eng`, `chi_sim`) is downloaded by Tesseract.js from its language-data
  CDN into local caches and is not committed. Tesseract.js/core are Apache-2.0; upstream
  language-data licensing should be checked before redistribution of cached data.
- No external fonts, images, icons or CDN assets are bundled. The brand mark and PWA icons
  are generated in-repo (`apps/web/scripts/generate-icons.mjs`).

## Selected major dependencies (license references)

| Dependency | Typical license | Use |
| --- | --- | --- |
| React, React DOM, React Router, TanStack Query | MIT | Web |
| Mantine, Tabler Icons, Vite, vite-plugin-pwa | MIT | Web/build |
| Fastify and @fastify/* plugins, Pino, Zod, pg, Drizzle ORM | MIT / Apache-2.0 | API |
| PostgreSQL, pgvector, pg_trgm | PostgreSQL License / PostgreSQL/BSD-like | Database |
| @node-rs/argon2 | MIT | Password hashing |
| Transformers.js / ONNX Runtime | Apache-2.0 / MIT | Local embeddings |
| PDF.js / unpdf, Mammoth, ExcelJS, JSZip, fast-xml-parser | Apache-2.0 / MIT / BSD-2 / MIT | Parsing |
| Tesseract.js / Tesseract.js-core | Apache-2.0 | Local OCR |
| Playwright | Apache-2.0 | E2E tests (dev) |
| Tar | ISC/BlueOak (via npm tar 8) | Backups |

Exact license/version metadata for the installed tree is available via the pnpm commands
above. No dependency has been added whose license requires the project to change its
AGPL-3.0-only license.

## Obligations and release checklist

- Keep the AGPL license text and notices; distribute corresponding source for AGPL-covered
  code when offering the app over a network (AGPL §13). The repository is the source.
- Retain third-party copyright/license notices where required (license texts are in
  `node_modules` at development time and in the Docker build contexts; release archives
  should include a NOTICE/license inventory or an equivalent generated report).
- Do not add dependencies with unclear/forbidden licenses, source-available restrictions,
  anti-AGPL terms, or non-free AI models/data without explicit review.
- Re-run the audit commands and update this document before a release; run dependency and
  secret scanning in CI.
- Model downloads are runtime user choices; do not redistribute downloaded model/data
  caches in the repository or release archives.
- `esbuild`'s postinstall is disabled for this build environment; standard Linux/macOS/
  Windows contributors may enable it if their Vite tooling requires it (not needed for
  current scripts; Vite 8 uses Rolldown/Oxc and API runs via Node 24 native TS).
