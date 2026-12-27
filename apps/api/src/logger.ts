/**
 * Runtime log ring buffer exposed at GET /api/system/logs. Entries carry only
 * redacted event summaries (IDs, counts, error codes) — never document text,
 * prompts, API keys, cookies or request bodies.
 */
import { randomUUID } from 'node:crypto'
import type { RuntimeLogItem } from '@knowflow/shared'

export type LogFields = Record<string, string | number | boolean | null | undefined>

type Sink = {
  info: (obj: Record<string, unknown>, msg: string) => void
  warn: (obj: Record<string, unknown>, msg: string) => void
  error: (obj: Record<string, unknown>, msg: string) => void
}

const MAX_ENTRIES = 500
const MAX_MESSAGE_LENGTH = 500

function formatFields(fields?: LogFields): string {
  if (!fields) return ''
  const parts: string[] = []
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined || value === null) continue
    // Only accept scalar, short values; they are caller-provided IDs/counts.
    const safeKey = /^[a-zA-Z0-9_.-]{1,40}$/.test(key) ? key : 'field'
    const safeValue =
      typeof value === 'string' ? value.replace(/[\r\n\t]+/g, ' ').slice(0, 120) : String(value)
    parts.push(`${safeKey}=${safeValue}`)
  }
  return parts.length > 0 ? ` ${parts.join(' ')}` : ''
}

export class RuntimeLog {
  private readonly entries: RuntimeLogItem[] = []
  private readonly sink: Sink | null

  constructor(sink?: Sink) {
    this.sink = sink ?? null
  }

  private push(level: RuntimeLogItem['level'], event: string, fields?: LogFields): void {
    const message = `${event}${formatFields(fields)}`.replace(/[\r\n]+/g, ' ').slice(0, MAX_MESSAGE_LENGTH)
    const item: RuntimeLogItem = {
      id: randomUUID(),
      level,
      message,
      createdAt: new Date().toISOString(),
    }
    this.entries.push(item)
    if (this.entries.length > MAX_ENTRIES) this.entries.splice(0, this.entries.length - MAX_ENTRIES)
    if (this.sink) {
      const payload: Record<string, unknown> = { event, ...(fields ?? {}) }
      if (level === 'error') this.sink.error(payload, event)
      else if (level === 'warn') this.sink.warn(payload, event)
      else this.sink.info(payload, event)
    }
  }

  info(event: string, fields?: LogFields): void {
    this.push('info', event, fields)
  }

  warn(event: string, fields?: LogFields): void {
    this.push('warn', event, fields)
  }

  error(event: string, fields?: LogFields): void {
    this.push('error', event, fields)
  }

  /** Most recent entries first, limited to `limit`. */
  list(limit: number): RuntimeLogItem[] {
    return [...this.entries].reverse().slice(0, limit)
  }
}

/** A no-op logger for isolated unit tests. */
export const silentRuntimeLog = new RuntimeLog()
