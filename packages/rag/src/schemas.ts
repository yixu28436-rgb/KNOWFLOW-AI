import { z } from 'zod';

/**
 * Model-facing structured-output schemas for KnowFlow AI.
 *
 * These schemas validate the RAW JSON the model returns (batch-local chunk
 * markers such as "C1", collection ids/names, quotes). Source markers are
 * resolved to real chunk IDs and evidence/quotes are verified by ai-core
 * (@knowflow/ai-core `extractKnowledge`), which then produces the final
 * `ExtractionResult` / `RagAnswer` + citations declared in types.ts.
 *
 * JSON Schema exports are generated with zod so docs, mock providers and
 * external prompts can reuse the exact same contract.
 */

const chunkSources = z.array(z.string()).default([]);
const textList = (max: number, maxLength: number) =>
  z.array(z.string().trim().min(1).max(maxLength)).max(max).default([]);

// ---------------------------------------------------------------------------
// RAG answer
// ---------------------------------------------------------------------------

export const ragAnswerItemSchema = z.object({
  text: z.string(),
  sources: z.array(z.string()).default([]),
  quote: z.string().optional(),
});

export const ragAnswerSchema = z.object({
  facts: z.array(ragAnswerItemSchema).default([]),
  inferences: z.array(ragAnswerItemSchema).default([]),
  insufficient: z.boolean(),
  note: z.string().optional(),
});

/** JSON Schema (draft 2020-12) of the RAG answer object, for docs/mocks. */
export const ragAnswerJsonSchema = z.toJSONSchema(ragAnswerSchema, { io: 'input' });

// ---------------------------------------------------------------------------
// Extraction (model output, one batch)
// ---------------------------------------------------------------------------

export const extractionCategorySchema = z.object({
  /** Existing collection id copied from the prompt list (preferred). */
  collectionId: z.string().trim().min(1).optional(),
  /** Existing collection name as a fallback when the id is missing. */
  name: z.string().trim().min(1).optional(),
  confidence: z.number().min(0).max(1).optional(),
  reason: z.string().trim().max(300).optional(),
});

export const extractionMapSchema = z.object({
  /** 2-4 sentence summary grounded in this batch. */
  summary: z.string().trim().min(1).max(4000),
  keyPoints: z
    .array(z.object({ text: z.string().trim().min(1).max(1000), sources: chunkSources }))
    .max(12)
    .default([]),
  keywords: textList(20, 60),
  terms: z
    .array(
      z.object({
        term: z.string().trim().min(1).max(80),
        explanation: z.string().trim().max(800).default(''),
        sources: chunkSources,
      }),
    )
    .max(20)
    .default([]),
  keyData: z
    .array(
      z.object({
        label: z.string().trim().min(1).max(120),
        value: z.string().trim().min(1).max(400),
        evidence: z.string().trim().max(800).optional(),
        sources: chunkSources,
      }),
    )
    .max(20)
    .default([]),
  /** Categories must map to an existing collection (id or name from the prompt list). */
  categories: z.array(extractionCategorySchema).max(6).default([]),
  tags: textList(15, 60),
  cards: z
    .array(
      z.object({
        front: z.string().trim().min(1).max(600),
        back: z.string().trim().min(1).max(2000),
        questionType: z.enum(['qa', 'cloze', 'choice']).default('qa'),
        sources: chunkSources,
        quote: z.string().trim().max(1200).optional(),
      }),
    )
    .max(10)
    .default([]),
  entities: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(120),
        entityType: z.string().trim().min(1).max(40).default('concept'),
        description: z.string().trim().max(500).optional(),
        aliases: z.array(z.string().trim().min(1).max(120)).max(8).default([]),
        sources: chunkSources,
        confidence: z.number().min(0).max(1).optional(),
      }),
    )
    .max(25)
    .default([]),
  relations: z
    .array(
      z.object({
        source: z.string().trim().min(1).max(120),
        target: z.string().trim().min(1).max(120),
        relationType: z.string().trim().min(1).max(60),
        evidence: z.string().trim().max(600).optional(),
        sources: chunkSources,
        confidence: z.number().min(0).max(1).optional(),
      }),
    )
    .max(40)
    .default([]),
});

/** Reduce-step output for multi-batch documents: synthesized global fields only. */
export const extractionReduceSchema = z.object({
  summary: z.string().trim().min(1).max(4000),
  keywords: textList(20, 60),
  tags: textList(15, 60),
  categories: z.array(extractionCategorySchema).max(6).default([]),
});

export type RagAnswerRaw = z.infer<typeof ragAnswerSchema>;
export type ExtractionMapOutput = z.infer<typeof extractionMapSchema>;
export type ExtractionReduceOutput = z.infer<typeof extractionReduceSchema>;
export type ExtractionCategorySuggestion = z.infer<typeof extractionCategorySchema>;

export const extractionMapJsonSchema = z.toJSONSchema(extractionMapSchema, { io: 'input' });
export const extractionReduceJsonSchema = z.toJSONSchema(extractionReduceSchema, { io: 'input' });

/** Compact description of the map schema for prompts (kept in Chinese). */
export const EXTRACTION_MAP_SCHEMA_TEXT = `{
  "summary": "string：2-4 句话的摘要，只依据本批资料",
  "keyPoints": [{"text": "string", "sources": ["C1"]}],
  "keywords": ["string"],
  "terms": [{"term": "string", "explanation": "string", "sources": ["C1"]}],
  "keyData": [{"label": "string", "value": "string", "evidence": "可选原文片段", "sources": ["C1"]}],
  "categories": [{"collectionId": "必须来自给定分类列表的 id", "name": "可选", "confidence": "0.0-1.0", "reason": "可选"}],
  "tags": ["string"],
  "cards": [{"front": "问题", "back": "答案", "questionType": "qa|cloze|choice", "sources": ["C1"], "quote": "可选原文片段"}],
  "entities": [{"name": "string", "entityType": "person|organization|concept|term|product|place|event|other", "description": "可选", "aliases": ["string"], "sources": ["C1"]}],
  "relations": [{"source": "实体名", "target": "实体名", "relationType": "string", "evidence": "可选", "sources": ["C1"], "confidence": "0.0-1.0"}]
}`;

export const EXTRACTION_REDUCE_SCHEMA_TEXT = `{
  "summary": "string：全文 2-5 句话的综合摘要",
  "keywords": ["string"],
  "tags": ["string"],
  "categories": [{"collectionId": "必须来自给定分类列表的 id", "name": "可选", "confidence": "0.0-1.0", "reason": "可选"}]
}`;

/** Re-exported for callers that want to validate prompt output themselves. */
export { ragAnswerSchema as ragAnswerValidator };
