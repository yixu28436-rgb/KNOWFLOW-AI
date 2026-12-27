/**
 * KnowFlow AI API client.
 *
 * - All requests are same-origin `/api` calls with `credentials: 'include'`
 *   (HttpOnly session cookie; never touched by JavaScript, never persisted).
 * - Every mutating request carries `X-CSRF-Token`. The token lives only in
 *   memory and is refreshed from GET /api/auth/status (or a CSRF cookie
 *   fallback); on `403 CSRF_FAILED` the client refreshes it once and retries.
 * - Errors are decoded from the contract envelope `{ error: { code, message,
 *   details? } }` into `ApiError`.
 * - 401 responses notify the AuthProvider so the UI can redirect to /login.
 */

const API_PREFIX = '/api';

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface ApiErrorInit {
  status?: number;
  code?: string;
  details?: unknown;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: unknown;

  constructor(message: string, init: ApiErrorInit = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = init.status ?? 0;
    this.code = init.code ?? 'UNKNOWN_ERROR';
    this.details = init.details;
    Object.setPrototypeOf(this, ApiError.prototype);
  }

  get isUnauthenticated(): boolean {
    return this.status === 401 || this.code === 'UNAUTHENTICATED';
  }

  get isCsrfFailure(): boolean {
    return this.code === 'CSRF_FAILED';
  }

  get isNetworkError(): boolean {
    return this.code === 'NETWORK_ERROR';
  }
}

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError;
}

/** Human-readable message for any thrown value (never exposes raw server internals). */
export function getErrorMessage(error: unknown, fallback = '操作失败，请稍后重试'): string {
  if (error instanceof ApiError) return error.message || fallback;
  if (error instanceof DOMException && error.name === 'AbortError') return '请求已取消';
  if (error instanceof Error && error.message) return error.message;
  return fallback;
}

/* ------------------------------------------------------------------ */
/* CSRF + auth bridges                                                 */
/* ------------------------------------------------------------------ */

let csrfToken: string | null = null;

export function setCsrfToken(token: string | null): void {
  csrfToken = token;
}

/** Read the non-HttpOnly `kf_csrf` cookie as a fallback for the in-memory token. */
export function readCsrfCookie(): string | null {
  if (typeof document === 'undefined') return null;
  const entry = document.cookie
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith('kf_csrf='));
  if (!entry) return null;
  const raw = entry.slice('kf_csrf='.length);
  try {
    return decodeURIComponent(raw) || null;
  } catch {
    return raw || null;
  }
}

export function getCsrfToken(): string | null {
  return csrfToken ?? readCsrfCookie();
}

export interface AuthHandlers {
  /** Called when an API request returns 401 (except auth bootstrap calls). */
  onUnauthenticated?: () => void;
  /** Refresh the CSRF token (GET /api/auth/status) after 403 CSRF_FAILED. */
  refreshCsrf?: () => Promise<string | null>;
}

let authHandlers: AuthHandlers = {};

export function setAuthHandlers(handlers: AuthHandlers): void {
  authHandlers = handlers;
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

export function apiPath(path: string): string {
  const normalized = path.startsWith('/') ? path : `/${path}`;
  return `${API_PREFIX}${normalized}`;
}

export type QueryValue = string | number | boolean | null | undefined;

/** Build a query string from params, skipping empty values. */
export function buildQuery(params: Record<string, QueryValue>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') continue;
    search.set(key, String(value));
  }
  const query = search.toString();
  return query ? `?${query}` : '';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function defaultMessageForStatus(status: number): string {
  switch (status) {
    case 0:
      return '无法连接到服务器，请检查网络或确认后端服务已启动。';
    case 400:
      return '请求内容有误，请检查后重试。';
    case 401:
      return '登录状态已失效，请重新登录。';
    case 403:
      return '没有执行此操作的权限。';
    case 404:
      return '请求的内容不存在或已被删除。';
    case 409:
      return '当前操作与数据状态冲突，请刷新后重试。';
    case 413:
      return '文件过大，超过服务器允许的上限。';
    case 429:
      return '操作过于频繁，请稍后再试。';
    case 500:
      return '服务器内部错误，请稍后重试。';
    case 502:
      return 'AI 服务返回异常，请稍后重试。';
    default:
      return `请求失败（HTTP ${status}）。`;
  }
}

function apiErrorFromBody(status: number, data: unknown): ApiError {
  if (isRecord(data) && isRecord(data.error)) {
    const code = typeof data.error.code === 'string' ? data.error.code : `HTTP_${status}`;
    const message =
      typeof data.error.message === 'string' && data.error.message.trim()
        ? data.error.message
        : defaultMessageForStatus(status);
    return new ApiError(message, { status, code, details: data.error.details });
  }
  return new ApiError(defaultMessageForStatus(status), { status, code: `HTTP_${status}`, details: data });
}

/* ------------------------------------------------------------------ */
/* JSON requests                                                       */
/* ------------------------------------------------------------------ */

export interface ApiRequestOptions {
  method?: HttpMethod;
  /** JSON request body (serialized with JSON.stringify). */
  json?: unknown;
  signal?: AbortSignal;
  headers?: Record<string, string>;
  /** Do not invoke the global unauthenticated handler (used by auth bootstrap calls). */
  skipAuthHandler?: boolean;
  /** Internal: prevents infinite CSRF retry loops. */
  _csrfRetried?: boolean;
}

const MUTATING_METHODS: ReadonlySet<HttpMethod> = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export async function apiRequest<T>(path: string, options: ApiRequestOptions = {}): Promise<T> {
  const method: HttpMethod = options.method ?? 'GET';
  const headers: Record<string, string> = { Accept: 'application/json', ...(options.headers ?? {}) };
  let body: BodyInit | undefined;

  if (options.json !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(options.json);
  }
  if (MUTATING_METHODS.has(method)) {
    const token = getCsrfToken();
    if (token) headers['X-CSRF-Token'] = token;
  }

  let response: Response;
  try {
    response = await fetch(apiPath(path), {
      method,
      headers,
      body,
      credentials: 'include',
      signal: options.signal,
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    throw new ApiError('无法连接到服务器，请检查网络或确认后端服务已启动。', { status: 0, code: 'NETWORK_ERROR' });
  }

  const rawText = await response.text();
  let data: unknown;
  if (rawText) {
    try {
      data = JSON.parse(rawText) as unknown;
    } catch {
      data = undefined;
    }
  }

  if (!response.ok) {
    const apiError = apiErrorFromBody(response.status, data);
    if (response.status === 401 && !options.skipAuthHandler) {
      authHandlers.onUnauthenticated?.();
    }
    if (
      apiError.code === 'CSRF_FAILED' &&
      MUTATING_METHODS.has(method) &&
      !options._csrfRetried &&
      !options.skipAuthHandler &&
      authHandlers.refreshCsrf
    ) {
      try {
        const nextToken = await authHandlers.refreshCsrf();
        if (nextToken) {
          setCsrfToken(nextToken);
          return await apiRequest<T>(path, { ...options, _csrfRetried: true });
        }
      } catch {
        /* fall through and surface the original CSRF error */
      }
    }
    throw apiError;
  }

  if (!rawText) return undefined as T;
  if (data === undefined) {
    throw new ApiError('服务返回了无法解析的数据，请稍后重试。', {
      status: response.status,
      code: 'INVALID_RESPONSE',
    });
  }
  return data as T;
}

/* ------------------------------------------------------------------ */
/* Multipart uploads (XHR for progress events)                         */
/* ------------------------------------------------------------------ */

export interface UploadOptions {
  onProgress?: (percent: number) => void;
  signal?: AbortSignal;
  /** Override the CSRF-retry behaviour (not normally needed). */
  skipAuthHandler?: boolean;
}

/**
 * POST multipart/form-data with upload progress. Shares the CSRF header,
 * cookie credentials, error-decoding and one-time CSRF retry with apiRequest.
 */
export function uploadForm<T>(path: string, formData: FormData, options: UploadOptions = {}): Promise<T> {
  const { signal, skipAuthHandler = false } = options;
  return new Promise<T>((resolve, reject) => {
    let settled = false;

    const cleanup = (): void => {
      signal?.removeEventListener('abort', onAbort);
    };
    const finishResolve = (value: T): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(value);
    };
    const finishReject = (error: unknown): void => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };
    const onAbort = (): void => {
      finishReject(new DOMException('请求已取消', 'AbortError'));
    };

    if (signal?.aborted) {
      reject(new DOMException('请求已取消', 'AbortError'));
      return;
    }
    signal?.addEventListener('abort', onAbort);

    const run = (attempt: number): void => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', apiPath(path));
      xhr.withCredentials = true;
      xhr.setRequestHeader('Accept', 'application/json');
      const token = getCsrfToken();
      if (token) xhr.setRequestHeader('X-CSRF-Token', token);

      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable && event.total > 0) {
          options.onProgress?.(Math.min(99, Math.round((event.loaded / event.total) * 100)));
        }
      };
      xhr.onerror = () => {
        finishReject(
          new ApiError('无法连接到服务器，请检查网络或确认后端服务已启动。', {
            status: 0,
            code: 'NETWORK_ERROR',
          }),
        );
      };
      xhr.onabort = () => {
        finishReject(new DOMException('请求已取消', 'AbortError'));
      };
      xhr.onload = () => {
        if (settled) return;
        let data: unknown;
        try {
          data = xhr.responseText ? (JSON.parse(xhr.responseText) as unknown) : undefined;
        } catch {
          data = undefined;
        }
        if (xhr.status >= 200 && xhr.status < 300) {
          options.onProgress?.(100);
          if (data === undefined && xhr.responseText) {
            finishReject(
              new ApiError('服务返回了无法解析的数据，请稍后重试。', {
                status: xhr.status,
                code: 'INVALID_RESPONSE',
              }),
            );
            return;
          }
          finishResolve(data as T);
          return;
        }
        const apiError = apiErrorFromBody(xhr.status, data);
        if (xhr.status === 401 && !skipAuthHandler) authHandlers.onUnauthenticated?.();
        if (apiError.code === 'CSRF_FAILED' && attempt === 0 && !skipAuthHandler && authHandlers.refreshCsrf) {
          authHandlers
            .refreshCsrf()
            .then((nextToken) => {
              if (settled) return;
              if (nextToken) {
                setCsrfToken(nextToken);
                run(1);
              } else {
                finishReject(apiError);
              }
            })
            .catch(() => finishReject(apiError));
          return;
        }
        finishReject(apiError);
      };
      xhr.send(formData);
    };

    run(0);
  });
}
