/**
 * Native health probe for a user-supplied KnowFlow server.
 *
 * Uses Network Kit's HTTP client (not ArkWeb) so the onboarding/diagnostics
 * experience can work before the WebView is created. Only reads the public
 * health endpoint; it never sends user credentials or document data.
 */
import { http } from '@kit.NetworkKit';
import { BusinessError } from '@kit.BasicServicesKit';

export interface ServerProbeResult {
  ok: boolean;
  httpCode: number;
  serverVersion: string;
  databaseStatus: string;
  latencyMs: number;
  message: string;
}

interface HealthPayload {
  status?: string;
  database?: string;
  version?: string;
}

const PROBE_TIMEOUT_MS: number = 8000;

export async function probeServer(origin: string): Promise<ServerProbeResult> {
  const request = http.createHttp();
  const startedAt: number = Date.now();
  try {
    const headers: Record<string, string> = { 'Accept': 'application/json' };
    const options: http.HttpRequestOptions = {
      method: http.RequestMethod.GET,
      header: headers,
      expectDataType: http.HttpDataType.STRING,
      connectTimeout: PROBE_TIMEOUT_MS,
      readTimeout: PROBE_TIMEOUT_MS
    };
    const response = await request.request(origin + '/api/health', options);
    const latency: number = Date.now() - startedAt;

    if (response.responseCode !== 200) {
      return {
        ok: false,
        httpCode: response.responseCode,
        serverVersion: '',
        databaseStatus: '',
        latencyMs: latency,
        message: '服务器返回 HTTP ' + response.responseCode + '。请确认地址对应的是 KnowFlow 服务端。'
      };
    }

    const raw: string = typeof response.result === 'string' ? response.result : '';
    if (raw.length === 0) {
      return {
        ok: false,
        httpCode: response.responseCode,
        serverVersion: '',
        databaseStatus: '',
        latencyMs: latency,
        message: '服务器响应为空，无法确认是否为 KnowFlow。'
      };
    }

    const payload: HealthPayload = JSON.parse(raw) as HealthPayload;
    const status: string = payload.status === undefined ? '' : payload.status;
    const database: string = payload.database === undefined ? '' : payload.database;
    const version: string = payload.version === undefined ? '' : payload.version;
    if (status !== 'ok') {
      return {
        ok: false,
        httpCode: response.responseCode,
        serverVersion: version,
        databaseStatus: database,
        latencyMs: latency,
        message: '健康检查未通过（status=' + (status.length > 0 ? status : '未知') + '）。'
      };
    }
    return {
      ok: true,
      httpCode: response.responseCode,
      serverVersion: version,
      databaseStatus: database,
      latencyMs: latency,
      message: '服务器可用'
    };
  } catch (error) {
    const err = error as BusinessError;
    const latency: number = Date.now() - startedAt;
    const detail: string = err.message ? err.message : '未知错误';
    return {
      ok: false,
      httpCode: 0,
      serverVersion: '',
      databaseStatus: '',
      latencyMs: latency,
      message: '无法连接服务器：' + detail + '。请检查服务是否启动、手机与服务器是否在同一网络、地址与端口是否正确。'
    };
  } finally {
    request.destroy();
  }
}
