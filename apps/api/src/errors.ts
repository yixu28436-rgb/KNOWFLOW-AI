/**
 * Uniform API error type. The Fastify error handler renders
 * `{ error: { code, message, details? } }` and never exposes stack traces or
 * upstream/internal details to clients.
 */
import { ERROR_CODES, ERROR_MESSAGES } from '@knowflow/shared'
import type { ErrorCode } from '@knowflow/shared'

export class AppError extends Error {
  readonly code: ErrorCode
  readonly status: number
  readonly details?: unknown

  constructor(code: ErrorCode, message?: string, details?: unknown) {
    super(message ?? ERROR_MESSAGES[code])
    this.name = 'AppError'
    this.code = code
    this.status = ERROR_CODES[code]
    this.details = details
  }
}

export function isAppError(error: unknown): error is AppError {
  return error instanceof AppError
}

export function validationError(message?: string, details?: unknown): AppError {
  return new AppError('VALIDATION_ERROR', message, details)
}

export function notFound(message?: string, details?: unknown): AppError {
  return new AppError('NOT_FOUND', message, details)
}

export function conflict(message?: string, details?: unknown): AppError {
  return new AppError('CONFLICT', message, details)
}

export function duplicate(message?: string, details?: unknown): AppError {
  return new AppError('DUPLICATE', message, details)
}

export function forbidden(message?: string, details?: unknown): AppError {
  return new AppError('FORBIDDEN', message, details)
}

/** Pull a safe, exposure-free message from an unknown error. */
export function safeErrorMessage(error: unknown, maxLength = 300): string {
  const raw = error instanceof Error ? error.message : String(error)
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()
  return cleaned.length > maxLength ? `${cleaned.slice(0, maxLength)}…` : cleaned
}
