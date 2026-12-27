/**
 * @knowflow/rag — pure, DB-free building blocks for KnowFlow AI retrieval and RAG:
 * structure-aware chunking, RRF fusion, transparent heuristic rerank, RAG prompt
 * building with untrusted-document delimiting, structured answer validation and
 * citation verification, extraction schemas, and text utilities.
 */

export * from './types.ts';

export {
  chunkBlocks,
  chunkDocument,
  type ChunkableDocument,
} from './chunking.ts';

export { rrfFuse, rankedList } from './rrf.ts';
export { DEFAULT_RERANK_WEIGHTS, rerankCandidates } from './rerank.ts';

export {
  cleanAnswerText,
  deriveExcerpt,
  normalizeRagSources,
  ragCitationMarkers,
  renderRagAnswerMarkdown,
  validateRagAnswer,
} from './answer.ts';

export {
  RAG_COMPARE_MODE_RULES,
  RAG_PROMPT_VERSION,
  RAG_SYSTEM_PROMPT_BASE,
  buildRagCorrectionMessage,
  buildRagPrompt,
  buildRagSystemPrompt,
  escapePromptAttribute,
  escapePromptXml,
  ragHistoryFromAnswer,
  sourceMarkers,
} from './prompts.ts';

export {
  EXTRACTION_MAP_SCHEMA_TEXT,
  EXTRACTION_REDUCE_SCHEMA_TEXT,
  extractionCategorySchema,
  extractionMapJsonSchema,
  extractionMapSchema,
  extractionReduceJsonSchema,
  extractionReduceSchema,
  ragAnswerItemSchema,
  ragAnswerJsonSchema,
  ragAnswerSchema,
  ragAnswerValidator,
  type ExtractionCategorySuggestion,
  type ExtractionMapOutput,
  type ExtractionReduceOutput,
  type RagAnswerRaw,
} from './schemas.ts';

export {
  clip,
  countOccurrences,
  describeLocator,
  estimateTokens,
  extractQueryTerms,
  extractSourceMarkers,
  isCjkChar,
  jaccardSimilarity,
  normalizeWhitespace,
  termSet,
} from './text.ts';
