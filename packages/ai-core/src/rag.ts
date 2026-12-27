import {
  RAG_PROMPT_VERSION,
  buildRagCorrectionMessage,
  buildRagPrompt,
  renderRagAnswerMarkdown,
  validateRagAnswer,
  type PromptRole,
  type RagAnswer,
  type RagCitation,
  type RagSource,
  type RagSourceInput,
  type TokenUsage,
} from '@knowflow/rag';
import { AiConfigError, AiResponseInvalidError } from './errors.ts';
import { tryParseModelJson } from './json.ts';
import type { ChatMessage, ChatProvider } from './types.ts';

export type RagHistoryMessage = { role: PromptRole; content: string };

export type GenerateRagAnswerOptions = {
  provider: ChatProvider;
  question: string;
  /** Retrieved chunks in relevance order; markers S1..Sn are assigned in this order. */
  sources: readonly RagSourceInput[];
  mode?: 'qa' | 'compare';
  /** Recent conversation turns (user/assistant), context only — never citable. */
  history?: readonly RagHistoryMessage[];
  /**
   * Require verbatim `quote` for every fact (default true). Set false to accept
   * the contract-only shape (facts with sources but no quote); citations then
   * use chunk-derived excerpts. Facts' sources are still verified against the map.
   */
  requireQuote?: boolean;
  requireQuoteForInferences?: boolean;
  /** Retry once with a correction prompt after invalid output (default true). */
  retryInvalid?: boolean;
  extraInstructions?: string;
  maxCharsPerSource?: number;
  maxTotalSourceChars?: number;
  maxHistoryMessages?: number;
  maxHistoryChars?: number;
  signal?: AbortSignal;
};

export type RagGenerationResult = {
  /** Validated facts/inferences/insufficient/note. */
  answer: RagAnswer;
  /** Verified citations, only from supplied sources. */
  citations: RagCitation[];
  /** Assistant markdown built from the validated answer (facts + inferences + note). */
  markdown: string;
  /** Source map with S# markers and full content used for validation. */
  sources: RagSource[];
  model: string;
  provider: string;
  usage: TokenUsage | null;
  /** Number of chat calls made (1 or 2). */
  attempts: number;
  warnings: string[];
};

function addUsage(total: TokenUsage | null, usage: TokenUsage | null): TokenUsage | null {
  if (!usage) return total;
  const next: TokenUsage = { ...(total ?? {}) };
  if (usage.promptTokens !== undefined) next.promptTokens = (next.promptTokens ?? 0) + usage.promptTokens;
  if (usage.completionTokens !== undefined) {
    next.completionTokens = (next.completionTokens ?? 0) + usage.completionTokens;
  }
  if (usage.totalTokens !== undefined) next.totalTokens = (next.totalTokens ?? 0) + usage.totalTokens;
  return next;
}

/**
 * Generate a grounded RAG answer end-to-end with a chat provider:
 *
 *  1. Build the prompt with @knowflow/rag (S# sources, untrusted-document
 *     delimiting, XML escaping, optional compare mode/history, budget).
 *  2. Ask the chat model for JSON (responseFormat 'json').
 *  3. Parse JSON tolerantly, validate against the supplied source map
 *     (unknown S# rejected; facts need verbatim quotes; quotes must be
 *     substrings of cited chunks), build verified citations and markdown.
 *  4. On invalid JSON/schema/citations: append the raw assistant output plus a
 *     correction instruction and retry ONCE. If still invalid, throw
 *     `AiResponseInvalidError` (code AI_RESPONSE_INVALID) — no bogus answer is
 *     returned. Transport/provider failures throw `AiProviderError`.
 *
 * Callers must NOT call this with zero usable sources (the contract says not to
 * call the model when retrieval is empty); an AiConfigError is thrown instead.
 * This helper never triggers extraction and never writes to the database.
 */
export async function generateRagAnswer(options: GenerateRagAnswerOptions): Promise<RagGenerationResult> {
  const provider = options.provider;
  if (!provider || provider.kind !== 'chat') {
    throw new AiConfigError('generateRagAnswer 需要一个对话模型（ChatProvider）。');
  }
  const question = (options.question ?? '').trim();
  if (!question) throw new AiConfigError('问题不能为空。');
  const usableSources = (options.sources ?? []).filter(
    (source) => source && typeof source.content === 'string' && source.content.trim() !== '',
  );
  if (usableSources.length === 0) {
    throw new AiConfigError('没有可用的检索来源，不能调用对话模型生成回答。');
  }

  let prompt;
  try {
    prompt = buildRagPrompt({
      question,
      sources: usableSources,
      ...(options.mode ? { mode: options.mode } : {}),
      ...(options.history ? { history: options.history.map((message) => ({ ...message })) } : {}),
      ...(options.extraInstructions ? { extraInstructions: options.extraInstructions } : {}),
      ...(options.maxCharsPerSource !== undefined ? { maxCharsPerSource: options.maxCharsPerSource } : {}),
      ...(options.maxTotalSourceChars !== undefined ? { maxTotalSourceChars: options.maxTotalSourceChars } : {}),
      ...(options.maxHistoryMessages !== undefined ? { maxHistoryMessages: options.maxHistoryMessages } : {}),
      ...(options.maxHistoryChars !== undefined ? { maxHistoryChars: options.maxHistoryChars } : {}),
    });
  } catch (error) {
    throw new AiConfigError(`构建 RAG 提示词失败：${error instanceof Error ? error.message : String(error)}`, {
      cause: error,
    });
  }

  const maxAttempts = options.retryInvalid === false ? 1 : 2;
  let messages: ChatMessage[] = prompt.messages.map((message) => ({
    role: message.role,
    content: message.content,
  }));
  let attempts = 0;
  let usage: TokenUsage | null = null;
  let model = provider.model;
  let lastErrors: string[] = [];
  let lastRaw = '';

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const response = await provider.chat({
      messages,
      responseFormat: 'json',
      ...(options.signal ? { signal: options.signal } : {}),
    });
    attempts += 1;
    usage = addUsage(usage, response.usage);
    model = response.model || model;
    lastRaw = response.text;

    const parsed = tryParseModelJson(response.text);
    let errors: string[];
    if (!parsed.ok) {
      errors = [parsed.error];
    } else {
      const validation = validateRagAnswer(parsed.value, prompt.sources, {
        requireQuote: options.requireQuote ?? true,
        requireQuoteForInferences: options.requireQuoteForInferences ?? false,
      });
      if (validation.ok && validation.answer && validation.citations) {
        return {
          answer: validation.answer,
          citations: validation.citations,
          markdown: renderRagAnswerMarkdown(validation.answer),
          sources: prompt.sources,
          model,
          provider: provider.provider,
          usage,
          attempts,
          warnings: validation.warnings,
        };
      }
      errors = validation.errors.length > 0 ? validation.errors : ['回答未通过校验'];
    }
    lastErrors = errors;

    if (attempt < maxAttempts - 1) {
      messages = [
        ...messages,
        { role: 'assistant', content: response.text.slice(0, 8000) },
        { role: 'user', content: buildRagCorrectionMessage(errors) },
      ];
    }
  }

  throw new AiResponseInvalidError(
    `模型回答未通过校验（已重试 ${Math.max(0, attempts - 1)} 次）：${lastErrors[0] ?? '输出格式错误'}`,
    { errors: lastErrors, attempts, raw: lastRaw.slice(0, 4000), usage, model },
  );
}

/** Re-exported so callers can record the prompt version alongside stored answers. */
export { RAG_PROMPT_VERSION };
