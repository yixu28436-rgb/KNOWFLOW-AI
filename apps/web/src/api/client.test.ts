import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  apiRequest,
  buildQuery,
  getErrorMessage,
  setAuthHandlers,
  setCsrfToken,
} from './client';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function callAt(mock: ReturnType<typeof vi.fn>, index: number): [string, RequestInit] {
  return mock.mock.calls[index] as unknown as [string, RequestInit];
}

describe('apiRequest', () => {
  beforeEach(() => {
    setCsrfToken(null);
    setAuthHandlers({});
    // Reset the non-HttpOnly CSRF cookie fallback between tests.
    document.cookie = 'kf_csrf=; Max-Age=0; path=/';
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    setAuthHandlers({});
    setCsrfToken(null);
  });

  it('sends GET requests with cookies and decodes JSON', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ ok: true, items: [1, 2] }));
    vi.stubGlobal('fetch', fetchMock);

    const data = await apiRequest<{ ok: boolean; items: number[] }>('/auth/status');

    expect(data).toEqual({ ok: true, items: [1, 2] });
    const [url, init] = callAt(fetchMock, 0);
    expect(url).toBe('/api/auth/status');
    expect(init.credentials).toBe('include');
    expect(init.method).toBe('GET');
    expect((init.headers as Record<string, string>)['X-CSRF-Token']).toBeUndefined();
  });

  it('attaches the CSRF token and JSON body to mutations', async () => {
    setCsrfToken('csrf-123');
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ ok: true }));
    vi.stubGlobal('fetch', fetchMock);

    await apiRequest('/documents/abc', { method: 'PATCH', json: { title: '新标题' } });

    const [url, init] = callAt(fetchMock, 0);
    expect(url).toBe('/api/documents/abc');
    expect(init.method).toBe('PATCH');
    const headers = init.headers as Record<string, string>;
    expect(headers['X-CSRF-Token']).toBe('csrf-123');
    expect(headers['Content-Type']).toBe('application/json');
    expect(init.body).toBe(JSON.stringify({ title: '新标题' }));
    expect(init.credentials).toBe('include');
  });

  it('decodes the error envelope into ApiError and triggers the 401 handler', async () => {
    const onUnauthenticated = vi.fn();
    setAuthHandlers({ onUnauthenticated });
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        jsonResponse({ error: { code: 'UNAUTHENTICATED', message: '登录状态已失效，请重新登录' } }, 401),
      );
    vi.stubGlobal('fetch', fetchMock);

    const error = await apiRequest('/documents').catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      status: 401,
      code: 'UNAUTHENTICATED',
      message: '登录状态已失效，请重新登录',
    });
    expect(onUnauthenticated).toHaveBeenCalledTimes(1);
    expect(getErrorMessage(error, 'fallback')).toBe('登录状态已失效，请重新登录');
  });

  it('does not call the global 401 handler for skipAuthHandler requests', async () => {
    const onUnauthenticated = vi.fn();
    setAuthHandlers({ onUnauthenticated });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(jsonResponse({ error: { code: 'UNAUTHENTICATED', message: '用户名或密码错误' } }, 401)),
    );

    await expect(
      apiRequest('/auth/login', { method: 'POST', json: { username: 'a', password: 'b' }, skipAuthHandler: true }),
    ).rejects.toMatchObject({ status: 401 });

    expect(onUnauthenticated).not.toHaveBeenCalled();
  });

  it('refreshes the CSRF token once and retries on 403 CSRF_FAILED', async () => {
    setCsrfToken('old-token');
    const refreshCsrf = vi.fn(async () => 'new-token');
    setAuthHandlers({ refreshCsrf });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ error: { code: 'CSRF_FAILED', message: 'CSRF 校验失败' } }, 403))
      .mockResolvedValueOnce(jsonResponse({ ok: true }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await apiRequest<{ ok: boolean }>('/documents/abc', {
      method: 'DELETE',
      json: { confirm: true },
    });

    expect(result).toEqual({ ok: true });
    expect(refreshCsrf).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const first = callAt(fetchMock, 0);
    const second = callAt(fetchMock, 1);
    expect((first[1].headers as Record<string, string>)['X-CSRF-Token']).toBe('old-token');
    expect((second[1].headers as Record<string, string>)['X-CSRF-Token']).toBe('new-token');
  });

  it('gives up after one CSRF retry when the CSRF error persists', async () => {
    setCsrfToken('old-token');
    const refreshCsrf = vi.fn(async () => 'new-token');
    setAuthHandlers({ refreshCsrf });
    const fetchMock = vi
      .fn()
      .mockResolvedValue(jsonResponse({ error: { code: 'CSRF_FAILED', message: 'CSRF 校验失败' } }, 403));
    vi.stubGlobal('fetch', fetchMock);

    await expect(apiRequest('/documents/abc', { method: 'DELETE' })).rejects.toMatchObject({
      status: 403,
      code: 'CSRF_FAILED',
    });
    expect(refreshCsrf).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('maps network failures to a friendly NETWORK_ERROR ApiError', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));

    await expect(apiRequest('/documents')).rejects.toMatchObject({
      status: 0,
      code: 'NETWORK_ERROR',
      message: '无法连接到服务器，请检查网络或确认后端服务已启动。',
    });
  });

  it('rejects invalid JSON responses from successful requests', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('not-json', { status: 200 })));

    await expect(apiRequest('/documents')).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
  });

  it('returns undefined for empty successful bodies (e.g. 204)', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 204 })));

    await expect(apiRequest('/documents/abc')).resolves.toBeUndefined();
  });

  it('falls back to a readable message for non-envelope errors', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('boom', { status: 500 })));

    await expect(apiRequest('/documents')).rejects.toMatchObject({
      status: 500,
      code: 'HTTP_500',
      message: '服务器内部错误，请稍后重试。',
    });
  });
});

describe('buildQuery', () => {
  it('skips empty values and encodes the rest', () => {
    expect(
      buildQuery({
        q: 'ETF 配置',
        page: 2,
        empty: '',
        none: undefined,
        nil: null,
        flag: false,
        zero: 0,
      }),
    ).toBe('?q=ETF+%E9%85%8D%E7%BD%AE&page=2&flag=false&zero=0');
    expect(buildQuery({})).toBe('');
  });
});
