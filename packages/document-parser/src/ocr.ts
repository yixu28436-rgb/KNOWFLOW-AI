import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createWorker } from 'tesseract.js';
import type { OcrOptions } from './types.ts';

export const DEFAULT_OCR_LANGUAGES = ['chi_sim', 'eng'];

/** Default source for Tesseract.js traineddata (reachable from this device). */
export const DEFAULT_OCR_LANG_BASE_URL =
  process.env.KNOWFLOW_OCR_LANG_BASE_URL ?? 'https://tessdata.projectnaptha.com/4.0.0';

/** Resolve the OCR cache directory from an explicit value or env/cwd defaults. */
export function resolveOcrCacheDir(explicit?: string): string {
  if (explicit && explicit.trim()) return path.resolve(explicit);
  if (process.env.KNOWFLOW_OCR_CACHE_DIR) return path.resolve(process.env.KNOWFLOW_OCR_CACHE_DIR);
  const modelDir = process.env.KNOWFLOW_MODEL_DIR
    ? path.resolve(process.env.KNOWFLOW_MODEL_DIR)
    : path.resolve(process.cwd(), 'storage', 'models');
  return path.join(modelDir, 'ocr');
}

async function fileExists(target: string): Promise<boolean> {
  try {
    const info = await stat(target);
    return info.isFile() && info.size > 0;
  } catch {
    return false;
  }
}

export type OcrLanguageSetup = {
  available: string[];
  missing: Array<{ language: string; reason: string }>;
  cacheDir: string;
};

/**
 * Make sure Tesseract language files are available locally. Existing
 * `<lang>.traineddata` (worker cache) or `<lang>.traineddata.gz` (source) files
 * are used as-is; missing files are downloaded from the Tesseract traineddata
 * mirror into `cacheDir`, atomically, with a timeout. Failures are reported per
 * language, never thrown: callers decide whether to OCR with fewer languages or
 * return an honest partial/unavailable result.
 */
export async function ensureOcrLanguages(
  languages: string[],
  options: OcrOptions & { cacheDir: string },
): Promise<OcrLanguageSetup> {
  const cacheDir = options.cacheDir;
  const allowDownload = options.allowDownload !== false;
  const timeoutMs = options.timeoutMs ?? 120_000;
  const missing: Array<{ language: string; reason: string }> = [];
  const available: string[] = [];

  await mkdir(cacheDir, { recursive: true }).catch(() => undefined);

  for (const language of languages) {
    const lang = language.trim();
    if (!lang) continue;
    const decompressed = path.join(cacheDir, `${lang}.traineddata`);
    const compressed = path.join(cacheDir, `${lang}.traineddata.gz`);
    if ((await fileExists(decompressed)) || (await fileExists(compressed))) {
      available.push(lang);
      continue;
    }
    if (!allowDownload) {
      missing.push({
        language: lang,
        reason: `缺少语言数据 ${lang}.traineddata（已禁用下载），请将其放入 ${cacheDir}`,
      });
      continue;
    }
    const baseUrl = DEFAULT_OCR_LANG_BASE_URL.replace(/\/$/, '');
    const url = `${baseUrl}/${encodeURIComponent(lang)}.traineddata.gz`;
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const data = new Uint8Array(await response.arrayBuffer());
      if (data.byteLength === 0) throw new Error('下载内容为空');
      const tmp = `${compressed}.${process.pid}.${Date.now()}.tmp`;
      await writeFile(tmp, data);
      await rename(tmp, compressed);
      available.push(lang);
    } catch (error) {
      missing.push({
        language: lang,
        reason: `无法下载 ${lang} 语言数据（${url}）：${
          error instanceof Error ? error.message : String(error)
        }`,
      });
    }
  }

  return { available, missing, cacheDir };
}

export type OcrRecognition =
  | {
      ok: true;
      text: string;
      confidence: number;
      languages: string[];
      missing: Array<{ language: string; reason: string }>;
    }
  | {
      ok: false;
      reason: 'unavailable' | 'failed' | 'timeout';
      error: string;
      languages: string[];
      missing: Array<{ language: string; reason: string }>;
    };

/**
 * Run local OCR on an image buffer with Tesseract.js. Downloads/caches language
 * data when needed, uses LSTM-only mode, and always terminates the worker.
 * Returns a structured result instead of throwing so callers can produce an
 * honest partial/unavailable parse.
 */
export async function recognizeImage(
  image: Uint8Array,
  options: OcrOptions = {},
): Promise<OcrRecognition> {
  const requested = options.languages && options.languages.length > 0 ? options.languages : DEFAULT_OCR_LANGUAGES;
  const cacheDir = resolveOcrCacheDir(options.cacheDir);
  const timeoutMs = options.timeoutMs ?? 120_000;
  const setup = await ensureOcrLanguages(requested, { ...options, cacheDir, timeoutMs });
  if (setup.available.length === 0) {
    const detail = setup.missing.map((item) => item.reason).join('；') || '没有可用的 OCR 语言数据';
    return {
      ok: false,
      reason: 'unavailable',
      error: detail,
      languages: [],
      missing: setup.missing,
    };
  }

  let worker: Awaited<ReturnType<typeof createWorker>> | null = null;
  let timedOut = false;
  const timeout = new Promise<never>((_, reject) => {
    const timer = setTimeout(() => {
      timedOut = true;
      reject(new Error(`OCR 超时（超过 ${Math.round(timeoutMs / 1000)} 秒）`));
    }, timeoutMs);
    // Do not keep the process alive because of the OCR timer.
    if (typeof timer.unref === 'function') timer.unref();
  });
  timeout.catch(() => undefined);

  const run = async (): Promise<OcrRecognition> => {
    try {
      worker = await createWorker(setup.available, 1, {
        langPath: options.langPath ?? cacheDir,
        cachePath: cacheDir,
        gzip: true,
        logger: () => undefined,
        errorHandler: () => undefined,
      });
      const result = await worker.recognize(Buffer.from(image));
      const text = typeof result.data.text === 'string' ? result.data.text : '';
      const confidence = Number.isFinite(result.data.confidence) ? result.data.confidence : 0;
      return {
        ok: true,
        text,
        confidence,
        languages: setup.available,
        missing: setup.missing,
      };
    } catch (error) {
      return {
        ok: false,
        reason: timedOut ? 'timeout' : 'failed',
        error: error instanceof Error ? error.message : String(error),
        languages: setup.available,
        missing: setup.missing,
      };
    } finally {
      if (worker) {
        try {
          await worker.terminate();
        } catch {
          // Best-effort cleanup; OCR result is already decided.
        }
      }
    }
  };

  try {
    return await Promise.race([run(), timeout]);
  } catch (error) {
    return {
      ok: false,
      reason: timedOut ? 'timeout' : 'failed',
      error: error instanceof Error ? error.message : String(error),
      languages: setup.available,
      missing: setup.missing,
    };
  }
}

/** Read a file from disk (helper for CLI/tests; parseDocument takes buffers). */
export async function readFileBytes(filePath: string): Promise<Uint8Array> {
  return readFile(filePath);
}
