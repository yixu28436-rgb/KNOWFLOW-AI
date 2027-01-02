/**
 * Server address validation and normalisation.
 *
 * The client is a thin client: users point it at a KnowFlow server they run
 * themselves. This file intentionally accepts only an origin (scheme + host +
 * optional port). Paths, query strings and fragments are rejected because the
 * web UI and API both assume they are served from the origin root.
 */
export interface ServerUrlResult {
  ok: boolean;
  origin: string;
  error: string;
  cleartext: boolean;
}

const PRIVATE_SUFFIXES: string[] = ['.local', '.lan', '.home.arpa', '.internal'];

function isPrivateHost(host: string): boolean {
  const h: string = host.toLowerCase();
  if (h === 'localhost' || h === '127.0.0.1' || h === '0.0.0.0' || h === '::1' || h === '[::1]') {
    return true;
  }
  if (h.startsWith('10.') || h.startsWith('192.168.')) {
    return true;
  }
  if (h.startsWith('172.')) {
    const parts: string[] = h.split('.');
    if (parts.length === 4) {
      const second: number = Number.parseInt(parts[1], 10);
      if (second >= 16 && second <= 31) {
        return true;
      }
    }
  }
  for (let i = 0; i < PRIVATE_SUFFIXES.length; i++) {
    if (h.endsWith(PRIVATE_SUFFIXES[i])) {
      return true;
    }
  }
  return false;
}

function isBracketedHost(authority: string): boolean {
  return authority.startsWith('[') && authority.indexOf(']') > 1;
}

function extractCandidateHost(candidate: string): string {
  if (candidate.startsWith('[')) {
    const close: number = candidate.indexOf(']');
    if (close > 0) {
      return candidate.substring(0, close + 1);
    }
    return candidate;
  }
  const colon: number = candidate.indexOf(':');
  if (colon >= 0) {
    return candidate.substring(0, colon);
  }
  return candidate;
}

function validPort(port: string): boolean {
  if (port.length === 0 || port.length > 5) {
    return false;
  }
  for (let i = 0; i < port.length; i++) {
    const code: number = port.charCodeAt(i);
    if (code < 48 || code > 57) {
      return false;
    }
  }
  const value: number = Number.parseInt(port, 10);
  return value >= 1 && value <= 65535;
}

function validAuthority(authority: string): boolean {
  if (authority.length === 0 || authority.length > 255) {
    return false;
  }
  if (authority.indexOf('@') >= 0 || authority.indexOf(' ') >= 0 ||
    authority.indexOf('/') >= 0 || authority.indexOf('\\') >= 0) {
    return false;
  }

  let host: string = authority;
  let port: string = '';

  if (isBracketedHost(authority)) {
    const close: number = authority.indexOf(']');
    host = authority.substring(1, close);
    const rest: string = authority.substring(close + 1);
    if (rest.length > 0) {
      if (!rest.startsWith(':') || rest.length < 2) {
        return false;
      }
      port = rest.substring(1);
    }
    if (host.length === 0) {
      return false;
    }
    if (!/^[0-9a-fA-F:.]+$/.test(host)) {
      return false;
    }
  } else {
    const colon: number = authority.indexOf(':');
    if (colon >= 0) {
      if (authority.indexOf(':', colon + 1) >= 0) {
        return false;
      }
      host = authority.substring(0, colon);
      port = authority.substring(colon + 1);
      if (port.length === 0) {
        return false;
      }
    }
    if (host.length === 0) {
      return false;
    }
    if (!/^[A-Za-z0-9.-]+$/.test(host)) {
      return false;
    }
    if (host.startsWith('-') || host.endsWith('-') || host.startsWith('.') ||
      host.endsWith('.') || host.indexOf('..') >= 0) {
      return false;
    }
  }

  if (port.length > 0 && !validPort(port)) {
    return false;
  }
  return true;
}

/**
 * Validate the user's server address. If no scheme is supplied, private/LAN
 * hosts default to http:// and public hosts default to https://. The caller
 * must still show the cleartext warning before connecting over http://.
 */
export function normalizeServerUrl(input: string): ServerUrlResult {
  const raw: string = input.trim();
  if (raw.length === 0) {
    return { ok: false, origin: '', error: '请输入 KnowFlow 服务器地址。', cleartext: false };
  }
  if (raw.indexOf(' ') >= 0 || raw.indexOf('\t') >= 0 || raw.indexOf('\n') >= 0) {
    return { ok: false, origin: '', error: '地址中不能包含空格、换行或制表符。', cleartext: false };
  }

  let value: string = raw;
  const lowerRaw: string = value.toLowerCase();
  if (!lowerRaw.startsWith('http://') && !lowerRaw.startsWith('https://')) {
    if (lowerRaw.indexOf('://') >= 0) {
      return { ok: false, origin: '', error: '仅支持 http:// 或 https:// 服务器地址。', cleartext: false };
    }
    let candidate: string = value;
    const slash: number = candidate.indexOf('/');
    if (slash >= 0) {
      candidate = candidate.substring(0, slash);
    }
    const candidateHost: string = extractCandidateHost(candidate);
    value = (isPrivateHost(candidateHost) ? 'http://' : 'https://') + value;
  }

  const schemeEnd: number = value.indexOf('://');
  if (schemeEnd <= 0) {
    return { ok: false, origin: '', error: '地址格式无效。', cleartext: false };
  }
  const scheme: string = value.substring(0, schemeEnd).toLowerCase();
  if (scheme !== 'http' && scheme !== 'https') {
    return { ok: false, origin: '', error: '仅支持 http:// 或 https:// 服务器地址。', cleartext: false };
  }

  let rest: string = value.substring(schemeEnd + 3);
  if (rest.length === 0) {
    return { ok: false, origin: '', error: '缺少服务器主机名。', cleartext: false };
  }
  if (rest.indexOf('#') >= 0) {
    return { ok: false, origin: '', error: '服务器地址不能包含 # 片段。', cleartext: false };
  }
  if (rest.indexOf('?') >= 0) {
    return { ok: false, origin: '', error: '服务器地址不能包含查询参数。', cleartext: false };
  }

  const slash: number = rest.indexOf('/');
  if (slash >= 0) {
    const path: string = rest.substring(slash);
    if (path !== '/') {
      return {
        ok: false,
        origin: '',
        error: '请填写服务器根地址（不要带 / 路径）。KnowFlow Web 和 API 需要部署在域名根路径。',
        cleartext: false
      };
    }
    rest = rest.substring(0, slash);
  }

  if (!validAuthority(rest)) {
    return {
      ok: false,
      origin: '',
      error: '服务器地址格式无效。示例：https://knowflow.example.com 或 http://192.168.1.10:8080',
      cleartext: false
    };
  }

  return {
    ok: true,
    origin: scheme + '://' + rest.toLowerCase(),
    error: '',
    cleartext: scheme === 'http'
  };
}

/** Host label shown in the native top bar. */
export function displayServerOrigin(origin: string): string {
  return origin.replace('https://', '').replace('http://', '');
}
