/**
 * AI-related error type that preserves retryability for the job runner.
 */
import { AppError } from '../errors.ts'

export type AiErrorCode = 'AI_PROVIDER_ERROR' | 'AI_RESPONSE_INVALID'

export class AiCallError extends AppError {
  readonly retryable: boolean

  constructor(code: AiErrorCode, message?: string, retryable = true, details?: unknown) {
    super(code, message, details)
    this.name = 'AiCallError'
    this.retryable = retryable
  }

  /** Errors that are not retryable: invalid model output after correction retry. */
  static invalid(message = 'AI 返回内容未通过校验'): AiCallError {
    return new AiCallError('AI_RESPONSE_INVALID', message, false)
  }

  static provider(message = 'AI 服务调用失败', retryable = true): AiCallError {
    return new AiCallError('AI_PROVIDER_ERROR', message, retryable)
  }
}
