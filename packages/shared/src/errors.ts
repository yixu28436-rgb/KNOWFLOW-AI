/**
 * Machine-readable API error codes and their default HTTP status.
 * The error envelope is `{ error: { code, message, details? } }`.
 */

export const ERROR_CODES = {
  VALIDATION_ERROR: 400,
  UNAUTHENTICATED: 401,
  CSRF_FAILED: 403,
  FORBIDDEN: 403,
  EXTERNAL_AI_CONSENT_REQUIRED: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  DUPLICATE: 409,
  EMPTY_QUERY: 400,
  NO_CHAT_MODEL: 409,
  NO_EMBEDDING_MODEL: 409,
  MODEL_KEY_UNUSABLE: 409,
  UNSUPPORTED_FILE: 400,
  FILE_TOO_LARGE: 413,
  RATE_LIMITED: 429,
  AI_PROVIDER_ERROR: 502,
  AI_RESPONSE_INVALID: 502,
  INTERNAL_ERROR: 500,
} as const

export type ErrorCode = keyof typeof ERROR_CODES

export const ERROR_MESSAGES: Record<ErrorCode, string> = {
  VALIDATION_ERROR: '请求参数不合法',
  UNAUTHENTICATED: '请先登录',
  CSRF_FAILED: '安全校验失败，请刷新页面后重试',
  FORBIDDEN: '没有权限执行此操作',
  EXTERNAL_AI_CONSENT_REQUIRED: '尚未同意向外部 AI 服务发送文本片段，请先在系统设置中开启外部 AI 同意',
  NOT_FOUND: '资源不存在',
  CONFLICT: '当前状态不允许此操作',
  DUPLICATE: '资源已存在',
  EMPTY_QUERY: '搜索内容不能为空',
  NO_CHAT_MODEL: '尚未配置对话模型，请先在系统设置中添加并启用',
  NO_EMBEDDING_MODEL: '尚未配置 Embedding 模型，无法进行语义检索',
  MODEL_KEY_UNUSABLE: '模型 API Key 无法解密，请重新录入该模型的 API Key',
  UNSUPPORTED_FILE: '不支持的文件类型',
  FILE_TOO_LARGE: '文件大小超出限制',
  RATE_LIMITED: '操作过于频繁，请稍后再试',
  AI_PROVIDER_ERROR: 'AI 服务调用失败',
  AI_RESPONSE_INVALID: 'AI 返回内容未通过校验，未能保存回答',
  INTERNAL_ERROR: '服务器内部错误',
}

export type ErrorEnvelope = {
  error: {
    code: ErrorCode
    message: string
    details?: unknown
  }
}
