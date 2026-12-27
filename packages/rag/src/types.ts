/**
 * Public types for @knowflow/rag. Pure functions only — no DB, no network.
 * Locator is structurally identical to the API contract and to
 * @knowflow/document-parser's Locator, so parser output can be passed directly.
 */

export type Locator = {
  page?: number;
  slide?: number;
  sheet?: string;
  rowStart?: number;
  rowEnd?: number;
  lineStart?: number;
  lineEnd?: number;
  paragraph?: number;
  heading?: string;
};

// ---------------------------------------------------------------------------
// Chunking
// ---------------------------------------------------------------------------

export type ChunkableBlock = {
  text: string;
  locator: Locator;
  /** Nearest heading path, e.g. "第一章 > 第二节". */
  heading?: string | null;
  headingLevel?: number;
  /** Parser block type; heading blocks are treated specially (heading starts a section). */
  type?: string;
};

export type Chunk = {
  /** 0-based position in the document's chunk list. */
  chunkIndex: number;
  content: string;
  locator: Locator;
  headingPath: string | null;
  /** Offsets into normalized document text = blocks.map(b => b.text).join('\n\n'). */
  charStart: number;
  charEnd: number;
  /** Heuristic token estimate (CJK ≈ 1 token/char, Latin ≈ 4 chars/token). */
  tokenCount: number;
  /** SHA-256 hex of `content`. */
  contentHash: string;
};

export type ChunkOptions = {
  /** Maximum characters per chunk, including the heading prefix. Default 800. */
  maxChars?: number;
  /** Overlap between consecutive chunks in the same section. Default 120. */
  overlapChars?: number;
  /**
   * Soft token budget per chunk; default 480 so BGE-small-zh's 512-token limit
   * is not silently truncated for Chinese text. Set higher for larger models.
   */
  maxTokens?: number;
  /** Never merge blocks across pages/slides/sheets. Default true. */
  preserveBoundaries?: boolean;
  /** Prefix chunks with their heading path. Default true. */
  prependHeading?: boolean;
};

export const DEFAULT_CHUNK_OPTIONS: Required<ChunkOptions> = {
  maxChars: 800,
  overlapChars: 120,
  maxTokens: 480,
  preserveBoundaries: true,
  prependHeading: true,
};

// ---------------------------------------------------------------------------
// Hybrid fusion (RRF)
// ---------------------------------------------------------------------------

export type FusionList<T extends { id: string } = { id: string }> = {
  name?: string;
  weight?: number;
  items: readonly T[];
};

export type FusionRank = {
  listIndex: number;
  name: string | null;
  /** 1-based rank within the source list. */
  rank: number;
  /** Original score from the source list (if provided). */
  score: number | null;
};

export type FusedItem<T> = {
  id: string;
  item: T;
  rrfScore: number;
  ranks: FusionRank[];
};

export type RrfOptions = {
  /** RRF constant, default 60. */
  k?: number;
  /** Optional maximum number of fused items. */
  limit?: number;
};

// ---------------------------------------------------------------------------
// Heuristic rerank
// ---------------------------------------------------------------------------

export type RerankCandidateInput = {
  id: string;
  content: string;
  title?: string | null;
  headingPath?: string | null;
  locator?: Locator | null;
  documentId?: string;
  /** ISO date string or Date; used by the freshness signal. */
  updatedAt?: string | Date | null;
  /** Prior retrieval score (e.g. RRF score or cosine similarity). */
  rrfScore?: number;
  /** Alias for rrfScore. */
  score?: number;
};

export type RerankSignalName =
  | 'prior'
  | 'exactPhrase'
  | 'termCoverage'
  | 'titleMatch'
  | 'headingMatch'
  | 'freshness'
  | 'length';

export type RerankWeights = Record<RerankSignalName, number>;

export type RerankSignal = {
  name: RerankSignalName;
  /** Signal value in 0..1 before weighting. */
  raw: number;
  weight: number;
  /** Contribution to the final score (raw * weight). */
  delta: number;
  note?: string;
};

export type RerankOptions = {
  query: string;
  /** Default now() for freshness; pass a fixed date in tests. */
  now?: Date | string;
  /** Override individual signal weights (not required to sum to 1). */
  weights?: Partial<RerankWeights>;
  /** Drop near-duplicate contents, keeping the best-scored one. Default true. */
  dedupe?: boolean;
  /** Jaccard similarity threshold for near-duplicate detection. Default 0.9. */
  dedupeThreshold?: number;
  /** Maximum returned results. */
  limit?: number;
  /** Half-life in days for the freshness signal. Default 180. */
  freshnessHalfLifeDays?: number;
};

export type RerankResult<T extends RerankCandidateInput = RerankCandidateInput> = {
  item: T;
  id: string;
  /** Weighted sum of the 0..1 signals (0..1 when weights sum to 1). */
  score: number;
  /** score divided by the best score (0..1; best = 1 when any signal is > 0). */
  normalizedScore: number;
  /** Transparent per-signal breakdown, in the same order as the weights. */
  reasons: RerankSignal[];
};

// ---------------------------------------------------------------------------
// RAG answer, sources, citations
// ---------------------------------------------------------------------------

export type PromptRole = 'system' | 'user' | 'assistant';
export type PromptMessage = { role: PromptRole; content: string };

export type RagSourceInput = {
  chunkId: string;
  documentId: string;
  documentTitle?: string | null;
  /** Full chunk text. The prompt builder may truncate only the copy it sends. */
  content: string;
  locator?: Locator | null;
  headingPath?: string | null;
};

export type RagSource = {
  /** "S1".."Sn", assigned in input order. */
  marker: string;
  chunkId: string;
  documentId: string;
  documentTitle: string;
  content: string;
  locator: Locator | null;
  headingPath: string | null;
};

export type RagAnswerItem = {
  text: string;
  /** Markers of verified, chunk-backed sources ("S1", ...). */
  sources: string[];
  /** Verbatim excerpt from a cited source (whitespace-normalized). */
  quote?: string;
};

export type RagAnswer = {
  facts: RagAnswerItem[];
  inferences: RagAnswerItem[];
  insufficient: boolean;
  note?: string;
};

export type RagCitation = {
  marker: string;
  chunkId: string;
  documentId: string;
  documentTitle: string;
  /** Whitespace-normalized verbatim substring of the chunk content. */
  quote: string;
  locator: Locator | null;
  headingPath: string | null;
  /** True when no model quote was given and the excerpt was derived from the chunk. */
  quoteDerived: boolean;
};

export type RagValidationOptions = {
  /** Require a verbatim quote for facts. Default true. */
  requireQuote?: boolean;
  /** Require a verbatim quote for inferences too. Default false. */
  requireQuoteForInferences?: boolean;
  /** Reject facts/inferences whose `sources` is empty. Default true. */
  requireSources?: boolean;
  /** Reject a non-insufficient answer with no facts and no inferences. Default true. */
  requireContent?: boolean;
};

export type RagValidationResult = {
  ok: boolean;
  answer?: RagAnswer;
  citations?: RagCitation[];
  errors: string[];
  warnings: string[];
};

export type RagPromptInput = {
  question: string;
  sources: RagSourceInput[];
  mode?: 'qa' | 'compare';
  /** Last few conversation turns. Never citable; capped by builder options. */
  history?: Array<{ role: PromptRole; content: string }>;
  /** Max characters kept per source in the prompt. Default 1800. */
  maxCharsPerSource?: number;
  /** Total character budget for all source text. Default 8000. */
  maxTotalSourceChars?: number;
  /** Max history messages kept. Default 6. */
  maxHistoryMessages?: number;
  /** Max characters per history message. Default 1200. */
  maxHistoryChars?: number;
  /** Extra trusted instructions appended to the system prompt. */
  extraInstructions?: string;
};

export type RagPromptResult = {
  messages: PromptMessage[];
  system: string;
  user: string;
  /** Included sources with assigned markers, in prompt order. */
  sources: RagSource[];
  /** Markers whose content was truncated to fit the prompt budget. */
  truncatedMarkers: string[];
  /** Sources excluded entirely because the budget was exhausted. */
  droppedSourceIds: string[];
  /** True if the prompt still contains literal "</document" sequences from history. */
  historyTruncated: boolean;
};

// ---------------------------------------------------------------------------
// Extraction result (final, verified chunk IDs; model-facing schemas live in schemas.ts)
// ---------------------------------------------------------------------------

export type ExtractionKeyPoint = { text: string; sourceChunkIds: string[] };
export type ExtractionTerm = {
  term: string;
  explanation: string;
  sourceChunkIds: string[];
};
export type ExtractionKeyData = {
  label: string;
  value: string;
  evidence?: string;
  sourceChunkIds: string[];
};
export type ExtractionCategory = {
  collectionId: string;
  name: string;
  confidence: number;
  reason?: string;
};
export type ExtractionCard = {
  front: string;
  back: string;
  questionType: 'qa' | 'cloze' | 'choice';
  sourceChunkIds: string[];
  /** Verified verbatim excerpt from a cited chunk, if the model supplied one. */
  sourceQuote?: string;
};
export type ExtractionEntity = {
  name: string;
  entityType: string;
  description?: string;
  aliases: string[];
  sourceChunkIds: string[];
  confidence?: number;
};
export type ExtractionRelation = {
  source: string;
  target: string;
  relationType: string;
  evidence?: string;
  sourceChunkIds: string[];
  confidence?: number;
};

export type TokenUsage = {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
};

export type ExtractionResult = {
  summary: string;
  keyPoints: ExtractionKeyPoint[];
  keywords: string[];
  terms: ExtractionTerm[];
  keyData: ExtractionKeyData[];
  categories: ExtractionCategory[];
  tags: string[];
  cards: ExtractionCard[];
  entities: ExtractionEntity[];
  relations: ExtractionRelation[];
  language: string | null;
  model: string;
  provider: string;
  usage: TokenUsage | null;
  warnings: string[];
  /** Number of model calls used (map + reduce). */
  batches: number;
};

/** A collection the model may map categories to. */
export type CollectionOption = {
  id: string;
  name: string;
  /** Human-readable path, e.g. "投资与金融 / 股票投资". */
  path?: string | null;
};

/** The model-facing extraction source chunk. */
export type ExtractionSourceChunk = {
  chunkId: string;
  content: string;
  locator?: Locator | null;
  headingPath?: string | null;
};
