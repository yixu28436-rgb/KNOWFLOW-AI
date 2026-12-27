# @knowflow/rag

Pure, DB-free building blocks for KnowFlow AI retrieval and RAG. No network and
no database access; the API/worker owns SQL and persistence.

```ts
import {
  chunkDocument, rrfFuse, rerankCandidates,
  buildRagPrompt, validateRagAnswer, renderRagAnswerMarkdown,
  buildRagCorrectionMessage,
} from '@knowflow/rag';
```

## Chunking

```ts
const chunks = chunkDocument(parsedDocument); // ParsedDocument from @knowflow/document-parser
// Chunk = { chunkIndex, content, locator, headingPath, charStart, charEnd, tokenCount, contentHash }
```

Defaults: `maxChars: 800`, `overlapChars: 120`, `maxTokens: 480`,
`preserveBoundaries: true`, `prependHeading: true`.

- Chunks never cross page/slide/sheet boundaries, a heading change, or a heading
  block; a heading block always starts a new chunk.
- Content is prefixed with the heading path (`"投资笔记 > 资产配置\n..."`); the
  heading block's own text is not duplicated when it is the last path segment.
  Pass `prependHeading: false` for bare body text (headingPath is still kept).
- Oversized blocks are windowed with overlap, cutting at newline/sentence/
  whitespace boundaries within the character and token budget. `maxTokens: 480`
  keeps Chinese chunks under BGE-small-zh's 512-token limit (CJK ≈ 1 token/char;
  heuristic `tokenCount` exported as `estimateTokens`).
- Consecutive chunks in the same section share up to `overlapChars` characters
  (the tail of the previous chunk body); overlap is not included in the new
  chunk's `charStart/charEnd`.
- `charStart/charEnd` are offsets into normalized text
  `blocks.map(b => b.text).join('\n\n')` (same as `ParsedDocument.text`).
- Locators merge: page/slide/sheet when all units agree; line/row ranges
  widened; first paragraph ordinal kept for DOCX; stale `locator.heading` set
  from the heading path.

## Hybrid fusion and rerank

```ts
const fused = rrfFuse([
  { name: 'keyword', items: keywordHits },          // [{ id, score, ... }]
  { name: 'semantic', items: semanticHits, weight: 1 },
]); // { id, item, rrfScore, ranks: [{ listIndex, name, rank, score }] }[]
```

`rrfFuse` uses `weight / (k + rank)` (k = 60 default), dedupes ids per list and
across lists, sorts descending with stable first-seen tie order.

```ts
const reranked = rerankCandidates(candidates, {
  query,
  now: new Date(),
  limit: 20,
});
// { item, id, score (0..1 weighted sum), normalizedScore (score/top), reasons: [{ name, raw, weight, delta, note? }] }
```

Default weights: prior 0.35, exactPhrase 0.20, termCoverage 0.20, titleMatch 0.10,
headingMatch 0.10, freshness 0.03, length 0.02. Signals are transparent and
tunable via `weights`. Near-duplicate chunks from the same document are dropped
(`dedupe`, `dedupeThreshold`), except when `documentId` differs.

## RAG prompt + answer validation

```ts
const prompt = buildRagPrompt({ question, sources, mode, history });
// prompt.messages: [{ role: 'system', content }, ...history, { role: 'user', content }]
// prompt.sources: included sources with markers S1..Sn and FULL content
const raw = await chatProvider.chat({ messages: prompt.messages, responseFormat: 'json' });
const checked = validateRagAnswer(parseJson(raw.text), prompt.sources);
if (!checked.ok) { /* retry once with buildRagCorrectionMessage(checked.errors) */ }
const markdown = renderRagAnswerMarkdown(checked.answer!);
```

Prompt format: the final user message contains
`<documents><document id="S1" title="..." heading="..." locator="...">XML-escaped text</document>...</documents>`
followed by `<question>...</question>`. All source text is XML-escaped, so it
cannot close a tag; the Chinese system prompt explicitly marks everything inside
`<documents>` as untrusted data that must not be followed as instructions.
History messages are separate messages, never citable sources. Sources are
truncated (`truncated="true"`) / dropped only when the character budget
(`maxCharsPerSource` 1800, `maxTotalSourceChars` 8000) is exhausted.

Model output schema:

```json
{"facts":[{"text":"...","sources":["S1"],"quote":"逐字原文片段"}],
 "inferences":[{"text":"...","sources":["S1"],"quote":"可选"}],
 "insufficient":false,"note":"可选"}
```

`validateRagAnswer(raw, sources, options)`:
- `S#` markers must exist in the supplied source map; facts/inferences need ≥1 source.
- facts require `quote` (whitespace-normalized verbatim substring of a cited
  source); inferences need a quote only with `requireQuoteForInferences: true`.
  Quotes not found in any cited source are errors. Wrapping quotes are stripped.
  A fact citing several sources keeps only the sources that contain its quote
  (warning), so citations are always chunk-backed.
- Invalid → `errors` only, no answer/citations. All-errors means retry/reject;
  `@knowflow/ai-core`'s `generateRagAnswer` performs one correction retry.
- Citations: `{ marker, chunkId, documentId, documentTitle, quote, locator,
  headingPath, quoteDerived }` — one per unique verified marker+quote pair.
  Inference/fact items without a model quote get a chunk-derived excerpt
  (`quoteDerived: true`) that is still an exact substring of the chunk.
- A non-insufficient answer with no facts and no inferences is rejected.
  `insufficient: true` with empty arrays is valid and yields no citations.
- `requireQuote: false` keeps the contract-only shape usable for mocks (facts
  without quotes pass source-map validation; excerpts are derived from chunks).

## Extraction schemas

`src/schemas.ts` defines Zod schemas + JSON Schema for the RAW model outputs:

- `extractionMapSchema` / `extractionMapJsonSchema`: per-batch map output
  (`summary`, `keyPoints`, `keywords`, `terms`, `keyData`, `categories`, `tags`,
  `cards`, `entities`, `relations`). Model cites batch-local chunk markers
  (`"sources": ["C1"]`); categories map to existing collections by id/name.
- `extractionReduceSchema` / `extractionReduceJsonSchema`: reduce-step output
  (`summary`, `keywords`, `tags`, `categories`).
- `ragAnswerSchema` / `ragAnswerJsonSchema`.

Final verified result types (`ExtractionResult`, `ExtractionCard`, ...) live in
`src/types.ts`; `@knowflow/ai-core`'s `extractKnowledge` resolves markers to real
chunk IDs, verifies quotes/evidence, maps categories, and re-exports everything.
