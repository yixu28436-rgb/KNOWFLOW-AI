#!/usr/bin/env node
/**
 * Test-only mock AI provider for KnowFlow E2E tests.
 *
 * Emulates the subset of the OpenAI-compatible protocol the app uses:
 *   POST /v1/chat/completions   (RAG JSON answer, extraction JSON, plain chat "OK")
 *   POST /v1/embeddings         (never called by the E2E flow; provided for completeness)
 *
 * It is configured through the normal model-config UI/API as an
 * openai-compatible, non-external (isExternal=false) model, so the app never
 * knows it is a mock and NO production code imports or references this file.
 *
 * Test hooks (not part of the OpenAI protocol):
 *   GET  /health          -> { ok: true }
 *   GET  /__mode          -> { mode }
 *   POST /__mode {mode}   -> switch the RAG response mode:
 *        valid            cited facts with a verbatim quote from source S1
 *        insufficient     valid JSON with insufficient=true, no citations
 *        fabricated       cites an unknown source S99 (must be rejected)
 *        bad-quote        cites S1 with a quote that is not in the source (rejected)
 *        invalid-json     returns non-JSON content (rejected)
 *        provider-error   HTTP 500 (mapped to AI_PROVIDER_ERROR)
 *   GET  /__extraction    -> { mode }
 *   POST /__extraction {mode} -> extraction response mode:
 *        rich             grounded summary/keyPoints/terms/keyData/cards/
 *                         entities/relations + AI category/tag suggestions
 *        minimal          summary only, empty arrays
 *        invalid          non-JSON content (extraction must fail honestly)
 *   POST /__reset         -> reset modes to "valid"/"rich" and stats to zero
 *   GET  /__stats         -> request counters (proves retries happened)
 *
 * The RAG prompt format is the one built by packages/rag/src/prompts.ts:
 *   <documents><document id="S1" ...>content</document>...</documents>
 *   <question>...</question>
 * The mock extracts the first `<document>` block, picks a verbatim line from
 * its content (XML-unescaped) and returns the structured JSON the validator
 * expects, e.g. { facts: [{ text, sources: ["S1"], quote }],
 * inferences: [{ text, sources: ["S1"] }], insufficient: false }.
 *
 * Usage: node scripts/e2e/mock-ai-server.mjs --port 8792
 */
import http from 'node:http';

const portArgIndex = process.argv.indexOf('--port');
const PORT = Number(portArgIndex >= 0 ? process.argv[portArgIndex + 1] : process.env.E2E_MOCK_AI_PORT || 8792);
const MODES = ['valid', 'insufficient', 'fabricated', 'bad-quote', 'invalid-json', 'provider-error'];
const EXTRACTION_MODES = ['rich', 'minimal', 'invalid'];

let mode = 'valid';
let extractionMode = 'rich';
const stats = {
  chat: 0,
  rag: 0,
  extraction: 0,
  extractionReduce: 0,
  plain: 0,
  embedding: 0,
  byMode: {},
  byExtractionMode: {},
  validationRetryLike: 0,
};

function log(message) {
  console.log(`[mock-ai] ${new Date().toISOString()} ${message}`);
}

function sendJson(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
  });
  res.end(text);
}

function readBody(req, limitBytes = 4 * 1024 * 1024) {
  return new Promise((resolveBody, rejectBody) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limitBytes) {
        rejectBody(new Error('request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolveBody(Buffer.concat(chunks).toString('utf8')));
    req.on('error', rejectBody);
  });
}

function xmlUnescape(text) {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

/** All textual content of the chat messages (string form). */
function messageText(body) {
  const messages = Array.isArray(body?.messages) ? body.messages : [];
  return messages
    .map((m) => {
      if (typeof m?.content === 'string') return m.content;
      if (Array.isArray(m?.content)) {
        return m.content.map((part) => (typeof part?.text === 'string' ? part.text : '')).join('\n');
      }
      return '';
    })
    .join('\n\n');
}

/** Extract sources from the RAG prompt's <documents> block. */
function extractSources(text) {
  const matches = [...text.matchAll(/<document\s+id="(S\d+)"[^>]*>\s*([\s\S]*?)\s*<\/document>/g)];
  return matches.map((m) => ({ id: m[1], contentXml: m[2] ?? '' }));
}

/** Pick a verbatim, quote-friendly line from XML-escaped source content. */
function pickQuote(contentXml) {
  const raw = xmlUnescape(contentXml);
  const candidates = raw
    .split(/\n+/)
    .map((line) => line.replace(/^[#>*\-\s]+/, '').trim())
    .filter((line) => line.length >= 12 && line.length <= 160 && !/[<>]/.test(line));
  // Prefer the longest (usually the sentence with the fact), avoiding pure
  // heading lines that end with ':'.
  candidates.sort((a, b) => b.length - a.length);
  const picked = candidates.find((line) => !/[:：]$/.test(line)) ?? candidates[0] ?? raw.trim().slice(0, 80);
  // The picked line is an exact substring of the raw chunk text (only line
  // prefixes like markdown bullets/headings were stripped, so the remainder is
  // still verbatim). Fall back to the raw trimmed content if needed.
  const verbatim = picked && raw.includes(picked) ? picked : raw.trim().slice(0, 80);
  return verbatim;
}

function ragContent(text, sources) {
  const first = sources[0];
  const quote = first ? pickQuote(first.contentXml) : '';

  if (mode === 'provider-error') return null; // handled before this
  if (mode === 'invalid-json') return '抱歉，这不是一个合法的 JSON 响应。';

  if (mode === 'fabricated') {
    return JSON.stringify({
      facts: [
        {
          text: 'E2E 伪造来源测试：该事实引用不存在的来源 S99。',
          sources: ['S99'],
          quote: quote || '不存在的引文',
        },
      ],
      inferences: [],
      insufficient: false,
      note: 'mock fabricated source',
    });
  }
  if (mode === 'bad-quote') {
    return JSON.stringify({
      facts: [
        {
          text: 'E2E 篡改引文测试：来源存在，但引文不在原文中。',
          sources: [first?.id ?? 'S1'],
          quote: '这段引文并不存在于原始资料中（E2E 篡改测试）。',
        },
      ],
      inferences: [],
      insufficient: false,
      note: 'mock bad quote',
    });
  }
  if (mode === 'insufficient') {
    return JSON.stringify({
      facts: [],
      inferences: [],
      insufficient: true,
      note: '提供的资料不足以回答该问题。',
    });
  }

  // Default 'valid': one grounded fact + one labelled inference, with a
  // verbatim quote from the first source so every citation validates.
  return JSON.stringify({
    facts: [
      {
        text: '根据资料，KnowFlow E2E 再平衡规则在股票仓位偏离目标超过 5 个百分点时触发再平衡。',
        sources: [first?.id ?? 'S1'],
        quote,
      },
    ],
    inferences: [
      {
        text: '推论：该规则优先通过新增资金完成再平衡，以降低交易成本。',
        sources: [first?.id ?? 'S1'],
      },
    ],
    insufficient: false,
    note: 'E2E mock 回答',
  });
}

/** Extract batch-local chunk markers from an extraction prompt. */
function extractPromptChunks(text) {
  const matches = [...text.matchAll(/<chunk\s+id="(C\d+)"[^>]*>\s*([\s\S]*?)\s*<\/chunk>/g)];
  return matches.map((m) => ({ id: m[1], contentXml: m[2] ?? '' }));
}

/** Extract the collections offered in the prompt (id + name + optional path). */
function extractPromptCollections(text) {
  const matches = [...text.matchAll(/^- id:\s*([^\s|]+)\s*\|\s*name:\s*([^|\n]+)/gm)];
  return matches.map((m) => ({ id: m[1].trim(), name: m[2].trim() }));
}

function pickCategories(text) {
  const collections = extractPromptCollections(text);
  const wanted = ['资产配置', '人工智能'];
  const picked = [];
  for (const name of wanted) {
    const found = collections.find((c) => c.name === name);
    if (found && !picked.some((p) => p.collectionId === found.id)) {
      picked.push({ collectionId: found.id, name: found.name, confidence: 0.9, reason: 'E2E mock 分类建议' });
    }
  }
  if (picked.length === 0 && collections[0]) {
    picked.push({ collectionId: collections[0].id, name: collections[0].name, confidence: 0.8, reason: 'E2E mock 分类建议' });
  }
  return picked;
}

/**
 * Rich, schema-compatible extraction map output. Sources are the prompt's
 * batch-local C# markers; card quotes are verbatim substrings of C1 so the
 * server-side quote verification passes and cards stay source-backed.
 */
function richExtractionContent(text) {
  const chunks = extractPromptChunks(text);
  const first = chunks[0];
  const quote = first ? pickQuote(first.contentXml) : '';
  const source = first?.id ?? 'C1';
  const categories = pickCategories(text);
  return JSON.stringify({
    summary:
      '本批资料围绕 KnowFlow E2E 的知识管理流程展开：资料导入后会被解析、切分并建立来源定位，再通过检索与引用回溯原文。资料同时强调用户确认与外部 AI 授权的边界。',
    keyPoints: [
      { text: '资料导入后会解析、切分并保留来源定位，引用可以回到原文片段。', sources: [source] },
      { text: 'AI 结果需要用户确认，外部 AI 调用需要显式授权。', sources: [source] },
    ],
    keywords: ['知识管理', '再平衡', '资产配置', '来源引用', '间隔复习'],
    terms: [{ term: '再平衡', explanation: '当实际仓位偏离目标仓位时调整持仓比例。', sources: [source] }],
    keyData: [
      { label: '再平衡阈值', value: '5 个百分点', evidence: quote, sources: [source] },
      { label: '检查频率', value: '每月最后一个交易日', sources: [source] },
    ],
    categories,
    tags: ['E2E-AI标签', 'AI知识提取'],
    cards: [
      {
        front: 'KnowFlow E2E 再平衡规则的触发阈值是多少？',
        back: '当股票仓位偏离目标超过 5 个百分点时触发再平衡。',
        questionType: 'qa',
        sources: [source],
        quote,
      },
      {
        front: '再平衡操作优先采用什么方式完成？',
        back: '优先通过新增资金补足低配资产，以降低交易成本。',
        questionType: 'qa',
        sources: [source],
        quote,
      },
    ],
    entities: [
      {
        name: 'KnowFlow E2E 知识库',
        entityType: 'product',
        description: 'KnowFlow E2E 测试资料中的个人知识中枢。',
        aliases: ['KnowFlow 知识库'],
        sources: [source],
        confidence: 0.9,
      },
      {
        name: '再平衡规则',
        entityType: 'concept',
        description: '当股票仓位偏离目标超过 5 个百分点时触发再平衡的规则。',
        aliases: ['再平衡阈值'],
        sources: [source],
        confidence: 0.85,
      },
    ],
    relations: [
      {
        source: 'KnowFlow E2E 知识库',
        target: '再平衡规则',
        relationType: '包含',
        evidence: quote,
        sources: [source],
        confidence: 0.8,
      },
    ],
  });
}

/** Reduce-step output for long documents (not used for the short E2E fixtures). */
function richExtractionReduceContent(text) {
  return JSON.stringify({
    summary:
      '全文摘要：资料说明了 KnowFlow E2E 的知识管理、再平衡规则与来源引用方式，并强调用户确认与外部 AI 授权的边界。',
    keywords: ['知识管理', '再平衡', '资产配置', '来源引用', '间隔复习'],
    tags: ['E2E-AI标签', 'AI知识提取'],
    categories: pickCategories(text),
  });
}

/** Minimal extraction-shaped JSON (summary only; used by the "minimal" mode). */
function extractionContent() {
  return JSON.stringify({
    summary: 'E2E 测试摘要（mock）。',
    keyPoints: [],
    keywords: [],
    terms: [],
    keyData: [],
    categories: [],
    tags: [],
    cards: [],
    entities: [],
    relations: [],
    language: 'zh',
  });
}

function chatCompletion(res, { model, content }) {
  sendJson(res, 200, {
    id: `chatcmpl-e2e-${Date.now()}`,
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: model || 'e2e-mock-chat',
    choices: [
      {
        index: 0,
        message: { role: 'assistant', content },
        finish_reason: 'stop',
      },
    ],
    usage: { prompt_tokens: 120, completion_tokens: 60, total_tokens: 180 },
  });
}

async function handleChat(req, res, body) {
  stats.chat += 1;
  const text = messageText(body);
  const sources = extractSources(text);
  const isRag = sources.length > 0 && text.includes('<question>');
  const wantsJson = body?.response_format?.type === 'json_object';

  if (isRag) {
    stats.rag += 1;
    stats.byMode[mode] = (stats.byMode[mode] ?? 0) + 1;
    log(`chat/rag mode=${mode} sources=${sources.map((s) => s.id).join(',')} messages=${body.messages?.length ?? 0}`);
    if (mode === 'provider-error') {
      sendJson(res, 500, { error: { message: 'mock provider failure', type: 'server_error', code: 'mock_error' } });
      return;
    }
    chatCompletion(res, { model: body.model, content: ragContent(text, sources) });
    return;
  }

  const isExtractionMap = text.includes('【本批抽取任务】') || /<chunks>[\s\S]*<chunk\s/.test(text);
  const isExtractionReduce = text.includes('【全文汇总任务】') || text.includes('<partials>');

  if (isExtractionMap || isExtractionReduce || wantsJson) {
    stats.extraction += 1;
    stats.byExtractionMode[extractionMode] = (stats.byExtractionMode[extractionMode] ?? 0) + 1;
    const kind = isExtractionReduce ? 'reduce' : isExtractionMap ? 'map' : 'json';
    if (isExtractionReduce) stats.extractionReduce += 1;
    log(`chat/extraction/${kind} mode=${extractionMode} messages=${body.messages?.length ?? 0}`);
    let content;
    if (extractionMode === 'invalid') content = '抱歉，这不是一个合法的 JSON 抽取结果。';
    else if (extractionMode === 'minimal') content = extractionContent();
    else if (isExtractionReduce) content = richExtractionReduceContent(text);
    else if (isExtractionMap) content = richExtractionContent(text);
    else content = extractionContent();
    chatCompletion(res, { model: body.model, content });
    return;
  }

  stats.plain += 1;
  log(`chat/plain messages=${body.messages?.length ?? 0}`);
  chatCompletion(res, { model: body.model, content: 'OK' });
}

async function handleEmbeddings(req, res, body) {
  stats.embedding += 1;
  const inputs = Array.isArray(body?.input) ? body.input : [body?.input ?? ''];
  log(`embeddings count=${inputs.length}`);
  sendJson(res, 200, {
    object: 'list',
    model: body?.model || 'e2e-mock-embedding',
    data: inputs.map((input, index) => ({
      object: 'embedding',
      index,
      embedding: Array.from({ length: 8 }, (_, j) => Math.round(Math.sin((index + 1) * (j + 1)) * 1000) / 1000),
    })),
    usage: { prompt_tokens: inputs.length * 8, total_tokens: inputs.length * 8 },
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://127.0.0.1:${PORT}`);
  try {
    if (req.method === 'GET' && url.pathname === '/health') {
      sendJson(res, 200, { ok: true, mode });
      return;
    }
    if (req.method === 'GET' && url.pathname === '/__mode') {
      sendJson(res, 200, { mode });
      return;
    }
    if (req.method === 'GET' && url.pathname === '/__stats') {
      sendJson(res, 200, { mode, extractionMode, ...stats });
      return;
    }
    if (req.method === 'GET' && url.pathname === '/__extraction') {
      sendJson(res, 200, { extractionMode });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/__extraction') {
      const body = JSON.parse((await readBody(req)) || '{}');
      if (!EXTRACTION_MODES.includes(body.mode)) {
        sendJson(res, 400, { error: `unknown extraction mode; expected one of ${EXTRACTION_MODES.join(', ')}` });
        return;
      }
      extractionMode = body.mode;
      log(`extraction mode -> ${extractionMode}`);
      sendJson(res, 200, { extractionMode });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/__mode') {
      const body = JSON.parse((await readBody(req)) || '{}');
      if (!MODES.includes(body.mode)) {
        sendJson(res, 400, { error: `unknown mode; expected one of ${MODES.join(', ')}` });
        return;
      }
      mode = body.mode;
      log(`mode -> ${mode}`);
      sendJson(res, 200, { mode });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/__reset') {
      mode = 'valid';
      extractionMode = 'rich';
      for (const key of Object.keys(stats)) {
        if (key === 'byMode') stats.byMode = {};
        else if (key === 'byExtractionMode') stats.byExtractionMode = {};
        else stats[key] = 0;
      }
      sendJson(res, 200, { mode, extractionMode, ...stats });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/v1/chat/completions') {
      const body = JSON.parse((await readBody(req)) || '{}');
      await handleChat(req, res, body);
      return;
    }
    if (req.method === 'POST' && url.pathname === '/v1/embeddings') {
      const body = JSON.parse((await readBody(req)) || '{}');
      await handleEmbeddings(req, res, body);
      return;
    }
    sendJson(res, 404, { error: { message: `mock-ai: no route for ${req.method} ${url.pathname}`, type: 'invalid_request_error' } });
  } catch (error) {
    log(`error: ${error instanceof Error ? error.message : String(error)}`);
    if (!res.headersSent) sendJson(res, 500, { error: { message: 'mock provider internal error', type: 'server_error' } });
    else res.end();
  }
});

server.listen(PORT, '127.0.0.1', () => {
  log(`listening on http://127.0.0.1:${PORT} (test-only; mode=${mode})`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 500).unref();
  });
}
