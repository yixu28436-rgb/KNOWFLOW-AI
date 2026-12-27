/**
 * Shared constants for KnowFlow AI (API, database seed, web).
 * Keep this file free of Node.js APIs so it can be imported by the browser.
 */

export const APP_NAME = 'KnowFlow AI'
export const APP_VERSION = '0.1.0'

/** Canonical file extensions accepted by the upload endpoint. */
export const ALLOWED_EXTENSIONS = [
  'pdf',
  'docx',
  'xlsx',
  'pptx',
  'txt',
  'md',
  'csv',
  'png',
  'jpg',
] as const

export type FileExtension = (typeof ALLOWED_EXTENSIONS)[number]

/** Aliases accepted in filenames and normalised to a canonical extension. */
export const EXTENSION_ALIASES: Record<string, FileExtension> = {
  jpeg: 'jpg',
  markdown: 'md',
}

export const EXTENSION_MIME: Record<FileExtension, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  txt: 'text/plain; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
  csv: 'text/csv; charset=utf-8',
  png: 'image/png',
  jpg: 'image/jpeg',
}

/** Human-readable labels used in validation messages. */
export const EXTENSION_LABELS: Record<FileExtension, string> = {
  pdf: 'PDF',
  docx: 'Word 文档',
  xlsx: 'Excel 表格',
  pptx: 'PowerPoint 演示文稿',
  txt: '纯文本',
  md: 'Markdown',
  csv: 'CSV 表格',
  png: 'PNG 图片',
  jpg: 'JPEG 图片',
}

export const DEFAULT_LIMITS = {
  maxUploadMb: 100,
  maxBatchFiles: 20,
  defaultPageSize: 20,
  maxPageSize: 100,
  maxSearchLimit: 50,
  defaultSearchLimit: 20,
  defaultGraphLimit: 120,
  maxGraphLimit: 200,
  maxTitleLength: 300,
  maxFolderNameLength: 120,
  maxCollectionNameLength: 120,
  maxCollectionDescriptionLength: 1000,
  maxTagNameLength: 60,
  maxEntityNameLength: 120,
  maxEntityTypeLength: 60,
  maxRelationTypeLength: 80,
  maxCollectionDepth: 5,
  loginRateLimitMax: 20,
  loginRateLimitWindowMinutes: 5,
  defaultReviewDailyLimit: 20,
  maxReviewDailyLimit: 500,
  maxReviewQueueLimit: 100,
  maxConversationQuestionLength: 4000,
  maxBackupNoteLength: 200,
} as const

/**
 * Preset knowledge taxonomy: 5 top-level categories + 22 children = 27.
 * Seeded idempotently with stable UUIDs derived from the path (see database package).
 */
export const PRESET_COLLECTIONS: ReadonlyArray<{ name: string; children: readonly string[] }> = [
  {
    name: '投资与金融',
    children: ['股票投资', 'ETF', '财务分析', '宏观经济', '资产配置', '风险管理'],
  },
  {
    name: '工作与职业',
    children: ['工作流程', '项目管理', '专业技能', '工作资料'],
  },
  {
    name: '人工智能与技术',
    children: ['人工智能', 'AI Agent', '软件工程', '自动化工具', '编程技术'],
  },
  {
    name: '学习与教育',
    children: ['学习笔记', '专业课程', '读书笔记', '研究资料'],
  },
  {
    name: '生活与个人成长',
    children: ['个人计划', '经验总结', '实用知识'],
  },
]

export const PRESET_COLLECTION_COUNT = 27

/** Built-in local embedding model identity (must match @knowflow/ai-core). */
export const LOCAL_EMBEDDING_MODEL = {
  provider: 'local' as const,
  model: 'Xenova/bge-small-zh-v1.5',
  label: 'BGE Small 中文 v1.5（本地）',
  dimensions: 512,
}

export const SEARCH_MODES = ['keyword', 'semantic', 'hybrid'] as const
export type SearchMode = (typeof SEARCH_MODES)[number]

export const PROCESSING_STATUSES = ['queued', 'processing', 'ready', 'partial', 'failed'] as const
export type ProcessingStatus = (typeof PROCESSING_STATUSES)[number]

export const AI_STATUSES = [
  'not_configured',
  'pending',
  'processing',
  'ready',
  'failed',
  'skipped',
] as const
export type AiStatus = (typeof AI_STATUSES)[number]

export const JOB_TYPES = ['ingest', 'ai', 'embedding', 'backup', 'maintenance'] as const
export type JobType = (typeof JOB_TYPES)[number]

export const JOB_STATUSES = ['queued', 'running', 'succeeded', 'failed', 'canceled'] as const
export type JobStatus = (typeof JOB_STATUSES)[number]

export const MODEL_ROLES = ['chat', 'embedding'] as const
export type ModelRole = (typeof MODEL_ROLES)[number]

export const MODEL_PROVIDERS = ['deepseek', 'openai-compatible', 'ollama', 'local'] as const
export type ModelProvider = (typeof MODEL_PROVIDERS)[number]

export const DEFAULT_DEEPSEEK_BASE_URL = 'https://api.deepseek.com/v1'
export const DEFAULT_OLLAMA_BASE_URL = 'http://127.0.0.1:11434'

export const DEFAULT_BACKUP_CONFIG = {
  enabled: false,
  intervalHours: 24,
  retentionCount: 7,
  lastAutoBackupAt: null as string | null,
}

export const DEFAULT_SETUP_COLLECTION = '未分类'

/** SM-2 style thresholds (days) used by review statistics. */
export const REVIEW_MASTERED_INTERVAL_DAYS = 21
export const REVIEW_AGAIN_DELAY_MINUTES = 10

export const RRF_K = 60
