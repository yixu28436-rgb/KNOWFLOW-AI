import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  AiConfigError,
  LOCAL_EMBEDDING_MODEL,
  LOCAL_EMBEDDING_MODEL_ID,
  clearLocalEmbeddingRuntimeCache,
  createEmbeddingProvider,
  createProvider,
  resolveLocalEmbeddingModelId,
  resolveLocalModelCacheDir,
  testModel,
  type EmbeddingProvider,
} from '../src/index.ts';

/**
 * Real local model test on this device: Xenova/bge-small-zh-v1.5 (q8 ONNX,
 * 512 dims). Model files are cached under the gitignored storage/models dir
 * (or downloaded on first use from hf-mirror.com). If the cache is missing and
 * the network is unavailable, this test fails loudly rather than faking it.
 */
const MODEL_CACHE_DIR = fileURLToPath(new URL('../../../storage/models', import.meta.url));

function makeProvider(
  params: Record<string, unknown> = {},
  model: string = LOCAL_EMBEDDING_MODEL.id,
): EmbeddingProvider {
  return createEmbeddingProvider({
    provider: 'local',
    baseUrl: null,
    apiKey: null,
    model,
    isExternal: false,
    params: { cacheDir: MODEL_CACHE_DIR, ...params },
  });
}

const dot = (a: number[], b: number[]): number => a.reduce((sum, value, index) => sum + value * (b[index] ?? 0), 0);

describe('LOCAL_EMBEDDING_MODEL constants', () => {
  it('exposes the seeded built-in model identity', () => {
    expect(LOCAL_EMBEDDING_MODEL).toMatchObject({
      id: 'Xenova/bge-small-zh-v1.5',
      engine: 'transformers.js',
      dimensions: 512,
      dtype: 'q8',
      pooling: 'cls',
      maxTokens: 512,
    });
    expect(LOCAL_EMBEDDING_MODEL_ID).toBe('Xenova/bge-small-zh-v1.5');
    expect(resolveLocalEmbeddingModelId('bge-small-zh-v1.5')).toBe('Xenova/bge-small-zh-v1.5');
    expect(resolveLocalEmbeddingModelId('BAAI/bge-small-zh-v1.5')).toBe('Xenova/bge-small-zh-v1.5');
    expect(resolveLocalEmbeddingModelId('Xenova/multilingual-e5-small')).toBe(
      'Xenova/multilingual-e5-small',
    );
    expect(resolveLocalEmbeddingModelId('custom/model')).toBe('custom/model');
    expect(resolveLocalModelCacheDir({ cacheDir: '/tmp/custom-models' })).toBe('/tmp/custom-models');
  });

  it('builds a local embedding provider with expected identity and validates params', () => {
    const provider = createProvider('embedding', {
      provider: 'local',
      model: 'bge-small-zh-v1.5',
      baseUrl: null,
      isExternal: false,
      params: { cacheDir: MODEL_CACHE_DIR },
    });
    expect(provider.kind).toBe('embedding');
    expect(provider.provider).toBe('local');
    expect(provider.model).toBe('Xenova/bge-small-zh-v1.5');
    expect(provider.isExternal).toBe(false);
    expect(provider.baseUrl).toBeNull();
    expect(provider.dimensions).toBe(512);

    expect(() => makeProvider({ pooling: 'max' })).toThrow(AiConfigError);
    expect(() => makeProvider({ dtype: 'weird' })).toThrow(AiConfigError);
    expect(() =>
      createEmbeddingProvider({ provider: 'local', baseUrl: null, model: '', params: { cacheDir: MODEL_CACHE_DIR } }),
    ).toThrow(/缺少 model/);
  });
});

describe('local BGE embeddings (real model, real inference)', () => {
  it('produces 512-dim normalized vectors with meaningful Chinese semantics', async () => {
    const provider = makeProvider();
    const texts = ['股票市场的波动让投资者感到不安', '证券交易和股市行情分析', '今天中午吃什么比较好'];
    const response = await provider.embed({ input: texts, purpose: 'document' });
    expect(response.provider).toBe('local');
    expect(response.model).toBe('Xenova/bge-small-zh-v1.5');
    expect(response.dimensions).toBe(512);
    expect(response.usage).toBeNull();
    expect(response.embeddings).toHaveLength(3);
    for (const vector of response.embeddings) {
      expect(vector).toHaveLength(512);
      expect(vector.every((value) => Number.isFinite(value))).toBe(true);
      expect(Math.hypot(...vector)).toBeCloseTo(1, 4);
    }
    expect(provider.dimensions).toBe(512);

    const [stock, market, lunch] = response.embeddings as [number[], number[], number[]];
    const stockMarket = dot(stock, market);
    const stockLunch = dot(stock, lunch);
    // Real semantic separation, not hash noise: finance texts are closer than lunch.
    expect(stockMarket).toBeGreaterThan(0.5);
    expect(stockMarket - stockLunch).toBeGreaterThan(0.2);
  }, 180_000);

  it('caches embeddings for identical inputs and handles purpose/queryInstruction', async () => {
    const provider = makeProvider({ embeddingCacheSize: 32 });
    const first = await provider.embed({ input: ['资产配置需要分散风险。'], purpose: 'document' });
    const second = await provider.embed({ input: ['资产配置需要分散风险。'], purpose: 'document' });
    expect(second.embeddings).toEqual(first.embeddings);

    // No query instruction by default: query and document embeddings match.
    const asQuery = await provider.embed({ input: ['资产配置需要分散风险。'], purpose: 'query' });
    expect(asQuery.embeddings[0]).toEqual(first.embeddings[0]);

    // Optional BGE query instruction changes only query-purpose embeddings.
    const instructed = makeProvider({
      embeddingCacheSize: 0,
      queryInstruction: '为这个句子生成表示以用于检索相关文章：',
    });
    const instructedQuery = await instructed.embed({ input: ['资产配置'], purpose: 'query' });
    const instructedDocument = await instructed.embed({ input: ['资产配置'], purpose: 'document' });
    expect(instructedQuery.embeddings[0]).toHaveLength(512);
    expect(instructedQuery.embeddings[0]).not.toEqual(instructedDocument.embeddings[0]);
    expect(instructedDocument.embeddings[0]).toHaveLength(512);
  }, 180_000);

  it('supports model aliases, batch input and semantic testModel health check', async () => {
    const provider = makeProvider({}, 'bge-small-zh-v1.5');
    expect(provider.model).toBe('Xenova/bge-small-zh-v1.5');
    const texts = Array.from({ length: 6 }, (_, index) => `第 ${index + 1} 条：投资组合与风险管理的内容。`);
    const response = await provider.embed({ input: texts });
    expect(response.embeddings).toHaveLength(6);
    expect(response.embeddings.every((vector) => vector.length === 512)).toBe(true);

    const health = await testModel(provider);
    expect(health.ok).toBe(true);
    expect(health.message).toContain('Embedding 模型连接成功');
    expect(health.message).toContain('512 维');
    expect(health.latencyMs).toBeGreaterThanOrEqual(0);
  }, 180_000);

  it('can clear the in-memory runtime cache and still embed afterwards', async () => {
    clearLocalEmbeddingRuntimeCache();
    const provider = makeProvider();
    const response = await provider.embed({ input: ['清除缓存后仍然可用。'] });
    expect(response.embeddings[0]).toHaveLength(512);
  }, 180_000);
});
