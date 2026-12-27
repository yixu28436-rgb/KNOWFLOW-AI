import { mockAiUrl } from './env';

/**
 * Control helpers for the test-only mock AI provider started by
 * scripts/e2e/run.mjs. Tests call the mock's control endpoints directly
 * (Node fetch), not through the app; the app only sees a normal
 * openai-compatible local endpoint.
 */

export type MockMode = 'valid' | 'insufficient' | 'fabricated' | 'bad-quote' | 'invalid-json' | 'provider-error';
export type MockExtractionMode = 'rich' | 'minimal' | 'invalid';

export interface MockStats {
  mode: MockMode;
  extractionMode: MockExtractionMode;
  chat: number;
  rag: number;
  extraction: number;
  extractionReduce: number;
  plain: number;
  embedding: number;
  byMode: Record<string, number>;
  byExtractionMode: Record<string, number>;
  validationRetryLike: number;
}

export const mockAiConfig = {
  /** Base URL configured as the model's baseUrl (…/v1). */
  baseUrl: mockAiUrl,
  /** Origin used for control endpoints. */
  origin: mockAiUrl ? new URL(mockAiUrl).origin : '',
  enabled: Boolean(mockAiUrl),
};

async function control<T>(path: string, init?: RequestInit): Promise<T> {
  if (!mockAiConfig.origin) throw new Error('mock AI is not configured (E2E_MOCK_AI_URL is empty)');
  const res = await fetch(`${mockAiConfig.origin}${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
  });
  if (!res.ok) throw new Error(`mock AI ${path} → HTTP ${res.status}`);
  return (await res.json()) as T;
}

export const mockAi = {
  async setMode(mode: MockMode): Promise<void> {
    await control('/__mode', { method: 'POST', body: JSON.stringify({ mode }) });
  },
  async setExtractionMode(mode: MockExtractionMode): Promise<void> {
    await control('/__extraction', { method: 'POST', body: JSON.stringify({ mode }) });
  },
  async reset(): Promise<void> {
    await control('/__reset', { method: 'POST', body: '{}' });
  },
  async stats(): Promise<MockStats> {
    return control<MockStats>('/__stats');
  },
};
