# @knowflow/ai-core

KnowFlow AI's AI engine: fetch-based provider adapters (OpenAI-compatible /
DeepSeek, native Ollama, local embeddings), model health test, structured
knowledge extraction (map-reduce, Zod-validated, one correction retry), and RAG
answer generation with citation verification. Prompts are Chinese and live in
`src/prompts.ts` / `@knowflow/rag`; nothing here touches the database.

```ts
import {
  createChatProvider, createEmbeddingProvider, testModel,
  extractKnowledge, generateRagAnswer,
  LOCAL_EMBEDDING_MODEL, AiProviderError, AiResponseInvalidError, AiConfigError,
} from '@knowflow/ai-core';
```

## Providers

```ts
const chat = createChatProvider({
  provider: 'deepseek',            // 'deepseek' | 'openai-compatible' | 'ollama' | 'local'(chat unsupported)
  model: 'deepseek-chat',
  baseUrl: 'https://api.deepseek.com/v1', // optional for deepseek (default), required for openai-compatible
  apiKey: '…',                     // optional for openai-compatible (no Authorization header when empty)
  isExternal: true,
  params: { temperature: 0.2, maxTokens: 2048, timeoutMs: 60000, maxRetries: 2, retryBaseDelayMs: 250, jsonMode: 'auto' },
});
const embed = createEmbeddingProvider({
  provider: 'local', model: LOCAL_EMBEDDING_MODEL.id, // 'Xenova/bge-small-zh-v1.5'
  params: { cacheDir: '<DATA_DIR>/models' },
});
```

Providers are plain objects: `chat({ messages, temperature?, maxTokens?, responseFormat?: 'text'|'json', signal?, timeoutMs?, maxRetries? })`
→ `{ text, model, provider, usage, finishReason }`; `embed({ input, purpose?: 'query'|'document', signal?, timeoutMs?, maxRetries? })`
→ `{ embeddings, model, provider, dimensions, usage }`. `apiKey` is only ever
placed in the Authorization header; it is never logged or included in errors.
`isExternal` does not gate calls here — the backend enforces consent.

Request shapes:
- OpenAI-compatible / DeepSeek: `POST {baseUrl}/chat/completions` body
  `{ model, messages, stream:false, temperature?, max_tokens?, response_format?: {type:'json_object'} }`;
  reads `choices[0].message.content` (also `choices[0].text`), `model`, `usage.*`,
  `finish_reason`. Embeddings: `POST {baseUrl}/embeddings` `{ model, input: string[] }`
  → `data[].embedding` (sorted by `index`), `usage`.
- Ollama: `POST {baseUrl}/api/chat` `{ model, messages, stream:false, format?:'json', options? }`
  (temperature / `num_predict` from maxTokens; `params.ollamaOptions` merged);
  usage from `prompt_eval_count`/`eval_count`. Embeddings: `POST {baseUrl}/api/embed`
  `{ model, input: string[] }`; falls back to legacy `POST {baseUrl}/api/embeddings`
  `{ model, prompt }` per input on 404/405.
- JSON mode: `responseFormat:'json'` sends `response_format`/`format:'json'`.
  `params.jsonMode` = `'auto'` (default; retry once without the field if the server
  answers 400/422), `'on'` (always send), `'off'` (never send).
- Defaults: deepseek baseUrl `https://api.deepseek.com/v1` (external),
  openai-compatible has no default baseUrl (external unless `isExternal:false`),
  ollama baseUrl `http://127.0.0.1:11434` (local), local baseUrl none (local).
- Retries: `params.maxRetries` (default 2 extra attempts) on network errors,
  timeouts, HTTP 408/409/425/429/5xx and unparseable 2xx bodies, with exponential
  backoff (base 250 ms, `retryBaseDelayMs`) and `Retry-After` (capped 5 s). Auth
  (401/403), other 4xx and caller aborts are not retried.
- Timeouts: 60 s default (per role, `params.timeoutMs`), per-request override.
- Errors (Chinese messages, no secrets/prompts):
  - `AiProviderError`: `.code='AI_PROVIDER_ERROR'`, `.reason` (`timeout|network|http|auth|rate_limit|invalid_response|aborted|local_model`),
    `.retryable`, `.status?`.
  - `AiResponseInvalidError`: `.code='AI_RESPONSE_INVALID'`, `.errors[]`,
    `.attempts`, `.retryable=false`, `.usage`, `.raw?` (truncated) — thrown when
    model output still fails validation after the correction retry.
  - `AiConfigError`: `.code='AI_CONFIG_ERROR'` — bad baseUrl/model/role/provider.
- `testModel(provider)` → `{ ok, message, latencyMs }`: a tiny real chat call
  (`/chat/completions` or `/api/chat`, max 8 tokens, no retries) or embedding
  call using the same adapter. Local embedding may load/download the model on
  its first test call.

## Local embeddings (verified on this device)

`LOCAL_EMBEDDING_MODEL = { id:'Xenova/bge-small-zh-v1.5', engine:'transformers.js',
label:'BGE Small 中文 v1.5（本地）', dimensions:512, dtype:'q8', pooling:'cls', maxTokens:512, ... }`.

- Real BGE-small-zh-v1.5 ONNX (q8, ~24 MB cached under
  `<cacheDir>/Xenova/bge-small-zh-v1.5`); no hashing fallback.
- `cacheDir`: `params.cacheDir` → `KNOWFLOW_MODEL_DIR` → `<cwd>/storage/models`.
  `remoteHost`: `params.remoteHost` → default `https://hf-mirror.com/`
  (huggingface.co times out on this device; the cache works offline afterwards).
  Nothing downloads at import time; the model loads on the first embed/test.
- Measured here: 512 dims, L2-normalized; cold load incl. download ≈5 s, warm
  load ≈0.4 s; 4 short texts ≈40–110 ms, 16 short texts ≈0.75 s; 3 texts incl.
  an 880-char passage ≈1.1 s. Semantic check: sim(股票市场波动, 证券交易行情)=0.64
  vs sim(股票市场波动, 今天中午吃什么)=0.29.
- Batch size 8 (`params.batchSize`); optional in-memory LRU for identical inputs
  (`params.embeddingCacheSize`, default 256; 0 disables); `clearLocalEmbeddingRuntimeCache()`.
- Tokenizer truncation at 512 (`params.maxTokens`); `@knowflow/rag` chunks are
  capped at ~480 tokens so Chinese chunks are not silently truncated.
- `purpose:'query'` supports optional `params.queryInstruction` (BGE v1.5 does
  not require an instruction; default none). `params.pooling` `'cls'` (default
  for BGE) or `'mean'`; other HF ONNX models can be passed via `model`/`dtype`.
- Failures throw `AiProviderError` (`.reason='local_model'`); tests
  `test/local-embeddings.test.ts` run the real model (cache or hf-mirror needed).

## Extraction — `extractKnowledge`

```ts
const result = await extractKnowledge({
  provider: chat,
  chunks: [{ chunkId, content, locator?, headingPath? }],
  title, language, collections: [{ id, name, path }], existingTags,
  maxCharsPerBatch: 6000, maxChunksPerBatch: 12, signal,
});
```

- Batches (default ≤6000 chars / 12 chunks) → map prompt per batch; a single
  batch needs one call, longer documents add a reduce call that merges
  summary/keywords/tags/categories. Evidence fields (keyPoints, terms, keyData,
  cards, entities, relations) are unioned/de-duplicated across batches. If the
  reduce output is still invalid after its retry, the summary falls back to
  concatenated batch summaries and keywords/tags/categories to the merged batch
  values, with a warning (map failures still throw).
- Model cites batch-local markers `C1..Cn`; they are mapped back to REAL chunk
  IDs. Unknown markers are ignored (warning); evidence items with no valid
  source are dropped (warning); card quotes are kept only when verbatim
  (whitespace-normalized) in a cited chunk; categories map to supplied existing
  collections by id or name (unknown → dropped + warning); tags are trimmed,
  `#`-stripped, de-duplicated, max 60 chars; self-relations dropped.
- JSON parsed tolerantly (fences/prose) and validated with
  `extractionMapSchema` / `extractionReduceSchema` from `@knowflow/rag`; one
  correction retry; then `AiResponseInvalidError`.
- Result (`ExtractionResult`): `{ summary, keyPoints: [{text, sourceChunkIds}],
  keywords, terms:[{term, explanation, sourceChunkIds}], keyData:[{label, value,
  evidence?, sourceChunkIds}], categories:[{collectionId, name, confidence,
  reason?}], tags, cards:[{front, back, questionType, sourceChunkIds,
  sourceQuote?}], entities:[{name, entityType, description?, aliases,
  sourceChunkIds, confidence?}], relations:[{source, target, relationType,
  evidence?, sourceChunkIds, confidence?}], language, model, provider, usage,
  warnings, batches }`. Caps: keyPoints 10, keywords 20, terms 15, keyData 15,
  categories 6, tags 15, cards 8, entities 30, relations 40 (warnings emitted).
  `batches` = actual model calls (maps + reduce + retries). `usage` aggregates
  all calls including failed reduce attempts.
- Prompts: `buildExtractionMapMessages`, `buildExtractionReduceMessages`,
  `buildExtractionCorrectionMessage`; `EXTRACTION_PROMPT_VERSION`.

## RAG — `generateRagAnswer`

```ts
const rag = await generateRagAnswer({
  provider: chat, question,
  sources: [{ chunkId, documentId, documentTitle?, content, locator?, headingPath? }],
  mode: 'qa' | 'compare', history: [{ role:'user'|'assistant', content }],
  requireQuote: true, retryInvalid: true, signal,
});
// { answer, citations, markdown, sources, model, provider, usage, attempts, warnings }
```

- Uses `buildRagPrompt` from `@knowflow/rag` (S1..Sn markers, XML-escaped
  `<documents><document …>` delimiters, Chinese untrusted-content system prompt,
  optional compare-mode rules, history capped and declared non-citable).
- Model output: `{"facts":[{"text","sources":["S1"],"quote":"逐字原文"}],
  "inferences":[{"text","sources":["S1"],"quote":"可选"}],"insufficient":false,"note":"可选"}`.
  Facts require a verbatim quote; unknown S#/non-substring quotes/empty sources
  are rejected; citations are only built from verified chunk+quote pairs
  (inference quotes optional; missing ones get a chunk-derived excerpt).
- Invalid JSON/schema/citations → append the raw assistant output and a
  correction instruction → retry ONCE. Then `AiResponseInvalidError`
  (if `retryInvalid:false`, no retry). Provider failures propagate as
  `AiProviderError`. No sources / empty question → `AiConfigError` and the model
  is never called. `attempts` = chat calls; `usage` includes both.
- `markdown` is built from validated facts/inferences with only verified `[S#]`
  markers: `### 基于资料的事实`, `### 推论（基于资料的推断，非原文直接陈述）`,
  `> 说明：…` / `> 资料不足：…`.
- The helper never triggers extraction and never writes the DB.

## Honest limits

- No streaming (v1); non-OpenAI provider dialects are not implemented.
- Extraction quality depends on the configured model; missing evidence is
  dropped with warnings rather than invented (a sparse result is possible).
- `testModel` only checks connectivity/response, not answer quality.
- The local embedding model is Chinese-focused (BGE-small-zh, 512 dims); for
  other languages configure another HF ONNX model or an HTTP embedding provider.
- `batches` counts retries; a document can therefore show more model calls than
  prompt batches.
- HTTP provider tests use a local mock server; real external providers were not
  called with real keys in this repo (no keys were available or used).
