import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { AiConfigError, AiProviderError } from '../errors.ts';
import type {
  EmbeddingProvider,
  EmbeddingRequest,
  EmbeddingResponse,
  ProviderConfig,
} from '../types.ts';
import { readNumberParam, readStringParam, resolveProviderSettings } from './common.ts';

/**
 * Built-in local embedding model (evaluated on this device):
 * - model: Xenova/bge-small-zh-v1.5 (BGE-small-zh-v1.5, transformers.js ONNX)
 * - 512 dimensions, CLS pooling + L2 normalization, q8 quantized (~24 MB on disk)
 * - model files are cached under <cacheDir>/Xenova/bge-small-zh-v1.5; on this
 *   device huggingface.co is unreachable, so hf-mirror.com is the default host.
 * Seed the built-in model_configs row with `LOCAL_EMBEDDING_MODEL.id` (same as
 * its `model`), provider 'local', isExternal false, isBuiltin true.
 */
export const LOCAL_EMBEDDING_MODEL = {
  id: 'Xenova/bge-small-zh-v1.5',
  engine: 'transformers.js',
  label: 'BGE Small 中文 v1.5（本地）',
  dimensions: 512,
  dtype: 'q8',
  pooling: 'cls',
  maxTokens: 512,
  approximateCacheBytes: 24 * 1024 * 1024,
  remoteHostDefault: 'https://hf-mirror.com/',
} as const;

export const LOCAL_EMBEDDING_MODEL_ID = LOCAL_EMBEDDING_MODEL.id;
export const LOCAL_EMBEDDING_DEFAULT_REMOTE_HOST = LOCAL_EMBEDDING_MODEL.remoteHostDefault;

const MODEL_ALIASES: Record<string, string> = {
  'bge-small-zh-v1.5': 'Xenova/bge-small-zh-v1.5',
  'BAAI/bge-small-zh-v1.5': 'Xenova/bge-small-zh-v1.5',
  'Xenova/bge-small-zh-v1.5': 'Xenova/bge-small-zh-v1.5',
  'multilingual-e5-small': 'Xenova/multilingual-e5-small',
  'intfloat/multilingual-e5-small': 'Xenova/multilingual-e5-small',
  'Xenova/multilingual-e5-small': 'Xenova/multilingual-e5-small',
};

/** Resolve user-friendly model aliases to the transformers.js repo id. */
export function resolveLocalEmbeddingModelId(model: string): string {
  const trimmed = (model ?? '').trim();
  return MODEL_ALIASES[trimmed] ?? trimmed;
}

/** Cache directory for local model files (params.cacheDir → KNOWFLOW_MODEL_DIR → cwd/storage/models). */
export function resolveLocalModelCacheDir(params: Record<string, unknown> = {}): string {
  const explicit = readStringParam(params, 'cacheDir');
  if (explicit) return path.resolve(explicit);
  if (process.env.KNOWFLOW_MODEL_DIR) return path.resolve(process.env.KNOWFLOW_MODEL_DIR);
  return path.resolve(process.cwd(), 'storage', 'models');
}

const LOCAL_DTYPES = new Set([
  'auto', 'q8', 'fp32', 'fp16', 'int8', 'uint8', 'q4', 'bnb4', 'q4f16', 'q2', 'q2f16', 'q1', 'q1f16',
] as const);
type LocalDtype = 'auto' | 'q8' | 'fp32' | 'fp16' | 'int8' | 'uint8' | 'q4' | 'bnb4' | 'q4f16' | 'q2' | 'q2f16' | 'q1' | 'q1f16';

type FeatureExtractor = (
  texts: string[],
  options: { pooling: string; normalize: boolean; truncation?: boolean; max_length?: number },
) => Promise<{ dims?: number[]; tolist(): number[][] }>;

type PipelineEntry = { promise: Promise<FeatureExtractor> };

/** Runtime pipeline cache keyed by model + cache dir + revision (model files are cached on disk too). */
const pipelineCache = new Map<string, PipelineEntry>();

/**
 * Drop in-memory model pipelines and the embedding cache (model files on disk
 * stay cached). Useful for tests or after changing the cache directory.
 */
export function clearLocalEmbeddingRuntimeCache(): void {
  pipelineCache.clear();
}

function safeError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/\s+/g, ' ').slice(0, 240);
}

async function getExtractor(options: {
  modelId: string;
  cacheDir: string;
  remoteHost: string;
  dtype: LocalDtype;
  revision?: string;
}): Promise<FeatureExtractor> {
  const key = [options.modelId, options.cacheDir, options.remoteHost, options.dtype, options.revision ?? ''].join('|');
  const existing = pipelineCache.get(key);
  if (existing) return existing.promise;

  const promise = (async (): Promise<FeatureExtractor> => {
    let transformers: typeof import('@huggingface/transformers');
    try {
      transformers = await import('@huggingface/transformers');
    } catch (error) {
      throw new AiProviderError(
        'local_model',
        `本地 Embedding 运行库 @huggingface/transformers 加载失败：${safeError(error)}`,
        { provider: 'local', retryable: false, cause: error },
      );
    }
    try {
      await mkdir(options.cacheDir, { recursive: true });
    } catch (error) {
      throw new AiProviderError(
        'local_model',
        `无法创建本地模型缓存目录 ${options.cacheDir}：${safeError(error)}`,
        { provider: 'local', retryable: false, cause: error },
      );
    }
    // transformers.js reads these globals at model load time.
    const { env, pipeline } = transformers;
    env.cacheDir = options.cacheDir;
    env.remoteHost = options.remoteHost.endsWith('/') ? options.remoteHost : `${options.remoteHost}/`;
    env.allowLocalModels = true;
    env.allowRemoteModels = true;
    env.useFSCache = true;
    try {
      const extractor = await pipeline('feature-extraction', options.modelId, {
        dtype: options.dtype,
        ...(options.revision ? { revision: options.revision } : {}),
      });
      return extractor as unknown as FeatureExtractor;
    } catch (error) {
      throw new AiProviderError(
        'local_model',
        `本地 Embedding 模型加载失败（${options.modelId}）：${safeError(error)}。请检查网络、缓存目录 ${options.cacheDir} 或把模型文件放入缓存目录后重试；不会用哈希等方式伪造向量。`,
        { provider: 'local', retryable: true, cause: error },
      );
    }
  })();

  pipelineCache.set(key, { promise });
  promise.catch(() => {
    if (pipelineCache.get(key)?.promise === promise) pipelineCache.delete(key);
  });
  return promise;
}

/**
 * Local embedding provider (transformers.js + ONNX Runtime, fully offline once
 * the model is cached). Lazy: the model is loaded/downloaded on the first
 * `embed()` call, never at import time. Real semantic embeddings only — no
 * hashing fallback; failures throw `AiProviderError` (code AI_PROVIDER_ERROR).
 *
 * params:
 * - cacheDir?: model cache directory (default: KNOWFLOW_MODEL_DIR or cwd/storage/models)
 * - remoteHost?: model download host (default https://hf-mirror.com/)
 * - dtype?: q8 (default) | fp32 | fp16 | ...
 * - pooling?: cls (default) | mean
 * - maxTokens?: 512 (tokenizer truncation; chunks should already be ≤ 480)
 * - batchSize?: 8
 * - embeddingCacheSize?: 256 (in-memory LRU of identical inputs; 0 disables)
 * - queryInstruction?: optional prefix applied only to purpose='query' (BGE v1.5 does not need one)
 * - revision?: optional model revision
 */
export function createLocalEmbeddingProvider(config: ProviderConfig): EmbeddingProvider {
  const settings = resolveProviderSettings('local', 'embedding', config);
  const modelId = resolveLocalEmbeddingModelId(settings.model);
  const params = settings.params;
  const cacheDir = resolveLocalModelCacheDir(params);
  const remoteHost = readStringParam(params, 'remoteHost') ?? LOCAL_EMBEDDING_DEFAULT_REMOTE_HOST;
  const rawDtype = readStringParam(params, 'dtype') ?? LOCAL_EMBEDDING_MODEL.dtype;
  if (!LOCAL_DTYPES.has(rawDtype as LocalDtype)) {
    throw new AiConfigError(`本地 Embedding 的 dtype 不受支持：${rawDtype}（可选 q8、fp32、fp16、int8 等）`);
  }
  const dtype = rawDtype as LocalDtype;
  const revision = readStringParam(params, 'revision');
  const poolingParam = readStringParam(params, 'pooling') ?? (modelId === LOCAL_EMBEDDING_MODEL.id ? 'cls' : 'mean');
  if (poolingParam !== 'cls' && poolingParam !== 'mean') {
    throw new AiConfigError(`本地 Embedding 的 pooling 只支持 cls 或 mean，收到：${poolingParam}`);
  }
  const pooling = poolingParam;
  const maxTokens = Math.max(32, Math.floor(readNumberParam(params, 'maxTokens') ?? LOCAL_EMBEDDING_MODEL.maxTokens));
  const batchSize = Math.min(64, Math.max(1, Math.floor(readNumberParam(params, 'batchSize') ?? 8)));
  const cacheLimit = Math.max(0, Math.floor(readNumberParam(params, 'embeddingCacheSize') ?? 256));
  const queryInstruction = readStringParam(params, 'queryInstruction') ?? '';
  const isBge = modelId === LOCAL_EMBEDDING_MODEL.id;

  let dimensions: number | undefined = isBge ? LOCAL_EMBEDDING_MODEL.dimensions : undefined;
  const embeddingCache = new Map<string, number[]>();

  const cacheGet = (key: string): number[] | undefined => {
    if (cacheLimit === 0) return undefined;
    const value = embeddingCache.get(key);
    if (!value) return undefined;
    embeddingCache.delete(key);
    embeddingCache.set(key, value);
    return value;
  };
  const cacheSet = (key: string, value: number[]): void => {
    if (cacheLimit === 0) return;
    embeddingCache.set(key, value);
    if (embeddingCache.size > cacheLimit) {
      const oldest = embeddingCache.keys().next().value;
      if (oldest !== undefined) embeddingCache.delete(oldest);
    }
  };

  return {
    kind: 'embedding',
    provider: 'local',
    model: modelId,
    isExternal: false,
    baseUrl: null,
    get dimensions(): number | undefined {
      return dimensions;
    },
    async embed(request: EmbeddingRequest): Promise<EmbeddingResponse> {
      const input = (request.input ?? []).map((text) => String(text ?? ''));
      if (input.length === 0) {
        return {
          embeddings: [],
          model: modelId,
          provider: 'local',
          dimensions: dimensions ?? 0,
          usage: null,
        };
      }
      const prepared = input.map((text) =>
        request.purpose === 'query' && queryInstruction ? `${queryInstruction}${text}` : text,
      );
      const vectors: Array<number[] | undefined> = new Array(input.length);
      const pendingKeys: string[] = [];
      const pendingTexts: string[] = [];
      const pendingIndexes: number[] = [];
      for (let index = 0; index < prepared.length; index += 1) {
        const key = `${request.purpose ?? 'document'}\u0000${prepared[index]}`;
        const cached = cacheGet(key);
        if (cached) {
          vectors[index] = [...cached];
        } else {
          pendingKeys.push(key);
          pendingTexts.push(prepared[index] ?? '');
          pendingIndexes.push(index);
        }
      }

      if (pendingTexts.length > 0) {
        let extractor: FeatureExtractor;
        try {
          extractor = await getExtractor({ modelId, cacheDir, remoteHost, dtype, ...(revision ? { revision } : {}) });
        } catch (error) {
          if (error instanceof AiProviderError) throw error;
          throw new AiProviderError('local_model', `本地 Embedding 模型加载失败：${safeError(error)}`, {
            provider: 'local',
            retryable: true,
            cause: error,
          });
        }
        for (let start = 0; start < pendingTexts.length; start += batchSize) {
          const batch = pendingTexts.slice(start, start + batchSize);
          let output: { dims?: number[]; tolist(): number[][] };
          try {
            output = await extractor(batch, {
              pooling,
              normalize: true,
              truncation: true,
              max_length: maxTokens,
            });
          } catch (error) {
            throw new AiProviderError('local_model', `本地 Embedding 推理失败：${safeError(error)}`, {
              provider: 'local',
              retryable: true,
              cause: error,
            });
          }
          let list: number[][];
          try {
            list = output.tolist();
          } catch (error) {
            throw new AiProviderError('local_model', `本地 Embedding 输出无法解析：${safeError(error)}`, {
              provider: 'local',
              retryable: true,
              cause: error,
            });
          }
          if (!Array.isArray(list) || list.length !== batch.length) {
            throw new AiProviderError('local_model', '本地 Embedding 输出数量与输入不一致。', {
              provider: 'local',
              retryable: true,
            });
          }
          for (let offset = 0; offset < list.length; offset += 1) {
            const vector = list[offset];
            if (!Array.isArray(vector) || vector.length === 0) {
              throw new AiProviderError('local_model', '本地 Embedding 返回了空向量。', {
                provider: 'local',
                retryable: true,
              });
            }
            if (dimensions === undefined) dimensions = vector.length;
            vectors[pendingIndexes[start + offset] as number] = vector;
            cacheSet(pendingKeys[start + offset] as string, vector);
          }
        }
      }

      const embeddings = vectors.map((vector, index) => {
        if (!vector) throw new AiProviderError('local_model', `本地 Embedding 缺少第 ${index + 1} 条结果。`, {
          provider: 'local',
          retryable: true,
        });
        return vector;
      });
      dimensions = dimensions ?? embeddings[0]?.length ?? 0;
      return {
        embeddings,
        model: modelId,
        provider: 'local',
        dimensions,
        usage: null,
      };
    },
  };
}
