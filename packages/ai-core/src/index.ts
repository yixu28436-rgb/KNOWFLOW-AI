/**
 * @knowflow/ai-core — KnowFlow AI's provider adapters, local embeddings,
 * structured extraction and RAG generation.
 *
 * Quick start:
 *   const chat = createChatProvider({ provider: 'deepseek', model: 'deepseek-chat', apiKey });
 *   const embed = createEmbeddingProvider({ provider: 'local', model: LOCAL_EMBEDDING_MODEL.id,
 *     params: { cacheDir: '<DATA_DIR>/models' } });
 *   const test = await testModel(chat);            // { ok, message, latencyMs }
 *   const extraction = await extractKnowledge({ provider: chat, chunks, collections });
 *   const rag = await generateRagAnswer({ provider: chat, question, sources });
 */

// Errors
export {
  AiConfigError,
  AiProviderError,
  AiResponseInvalidError,
  describeAiError,
  type AiErrorCode,
  type AiProviderErrorReason,
} from './errors.ts';

// Types
export type {
  ChatMessage,
  ChatProvider,
  ChatRequest,
  ChatResponse,
  ChatRole,
  EmbeddingProvider,
  EmbeddingPurpose,
  EmbeddingRequest,
  EmbeddingResponse,
  ModelTestResult,
  ProviderConfig,
  ProviderKind,
  TokenUsage,
} from './types.ts';
export { PROVIDER_KINDS } from './types.ts';

// Providers / factory
export {
  createChatProvider,
  createEmbeddingProvider,
  createProvider,
} from './factory.ts';
export { normalizeProviderKind } from './providers/common.ts';
export {
  LOCAL_EMBEDDING_DEFAULT_REMOTE_HOST,
  LOCAL_EMBEDDING_MODEL,
  LOCAL_EMBEDDING_MODEL_ID,
  clearLocalEmbeddingRuntimeCache,
  createLocalEmbeddingProvider,
  resolveLocalEmbeddingModelId,
  resolveLocalModelCacheDir,
} from './providers/local.ts';
export { DEEPSEEK_DEFAULT_BASE_URL, OLLAMA_DEFAULT_BASE_URL } from './providers/common.ts';

// Health test
export { testModel } from './health.ts';

// JSON parsing helpers
export { parseModelJson, tryParseModelJson, type ModelJsonParseResult } from './json.ts';

// Extraction
export { extractKnowledge, type ExtractKnowledgeOptions } from './extraction.ts';
export {
  EXTRACTION_PROMPT_VERSION,
  buildExtractionCorrectionMessage,
  buildExtractionMapMessages,
  buildExtractionReduceMessages,
  type ExtractionMapPromptInput,
  type ExtractionPrompt,
  type ExtractionPromptChunk,
  type ExtractionReducePromptInput,
} from './prompts.ts';

// RAG generation
export {
  RAG_PROMPT_VERSION,
  generateRagAnswer,
  type GenerateRagAnswerOptions,
  type RagGenerationResult,
  type RagHistoryMessage,
} from './rag.ts';

// Re-export the RAG contracts used by callers of extraction/RAG helpers.
export type {
  CollectionOption,
  ExtractionCard,
  ExtractionCategory,
  ExtractionEntity,
  ExtractionKeyData,
  ExtractionKeyPoint,
  ExtractionRelation,
  ExtractionResult,
  ExtractionSourceChunk,
  ExtractionTerm,
  Locator,
  RagAnswer,
  RagAnswerItem,
  RagCitation,
  RagSource,
  RagSourceInput,
} from '@knowflow/rag';
