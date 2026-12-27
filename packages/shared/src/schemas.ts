/**
 * Zod input schemas shared by the API (request validation) and the web client
 * (form validation). Response shapes live in types.ts.
 */
import { z } from 'zod'
import {
  AI_STATUSES,
  DEFAULT_LIMITS,
  JOB_STATUSES,
  JOB_TYPES,
  MODEL_PROVIDERS,
  MODEL_ROLES,
  PROCESSING_STATUSES,
  SEARCH_MODES,
} from './constants.ts'

export const uuidSchema = z.uuid()
const uuid = uuidSchema

export const entityOriginSchema = z.enum(['user', 'ai'])

// --- Auth -----------------------------------------------------------------

export const usernameSchema = z
  .string()
  .trim()
  .min(3, '用户名长度需为 3–32 个字符')
  .max(32, '用户名长度需为 3–32 个字符')
  .refine((value) => !/[\s\u0000-\u001f\u007f]/u.test(value), '用户名不能包含空白或控制字符')

export const passwordSchema = z
  .string()
  .min(10, '密码至少需要 10 个字符')
  .max(200, '密码过长')
  .refine((value) => !/[\u0000-\u001f]/u.test(value), '密码不能包含控制字符')

export const setupSchema = z.object({
  username: usernameSchema,
  password: passwordSchema,
  setupToken: z.string().max(500).optional(),
})

export const loginSchema = z.object({
  username: z.string().trim().min(1).max(64),
  password: z.string().min(1).max(200),
})

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(200),
  newPassword: passwordSchema,
})

// --- Documents ------------------------------------------------------------

export const documentPatchSchema = z.object({
  title: z.string().trim().min(1, '标题不能为空').max(DEFAULT_LIMITS.maxTitleLength).optional(),
  folderId: uuid.nullable().optional(),
  collectionIds: z.array(uuid).max(50).optional(),
  tagIds: z.array(uuid).max(100).optional(),
})

export const processSchema = z.object({
  mode: z.enum(['full', 'ai', 'embedding']).default('full'),
})

export const permanentDeleteSchema = z.object({
  confirm: z.literal(true, { error: '必须确认彻底删除' }),
})

export const documentsQuerySchema = z.object({
  q: z.string().trim().max(200).optional(),
  folderId: uuid.optional(),
  collectionId: uuid.optional(),
  tagId: uuid.optional(),
  type: z.string().trim().max(20).optional(),
  trash: z.enum(['0', '1']).optional(),
  status: z.enum(PROCESSING_STATUSES).optional(),
  sort: z.enum(['recent', 'title', 'size']).default('recent'),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(DEFAULT_LIMITS.maxPageSize).default(DEFAULT_LIMITS.defaultPageSize),
})

export const exportQuerySchema = z.object({
  format: z.enum(['md', 'json']).default('md'),
})

export const paginationQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(DEFAULT_LIMITS.maxPageSize).default(DEFAULT_LIMITS.defaultPageSize),
})

// --- Folders --------------------------------------------------------------

export const folderCreateSchema = z.object({
  name: z.string().trim().min(1, '文件夹名称不能为空').max(DEFAULT_LIMITS.maxFolderNameLength),
  parentId: uuid.nullable().optional(),
})

export const folderPatchSchema = z.object({
  name: z.string().trim().min(1).max(DEFAULT_LIMITS.maxFolderNameLength).optional(),
  parentId: uuid.nullable().optional(),
})

// --- Collections / tags ---------------------------------------------------

export const collectionCreateSchema = z.object({
  name: z.string().trim().min(1, '分类名称不能为空').max(DEFAULT_LIMITS.maxCollectionNameLength),
  parentId: uuid.nullable().optional(),
  description: z.string().trim().max(DEFAULT_LIMITS.maxCollectionDescriptionLength).optional(),
})

export const collectionPatchSchema = z.object({
  name: z.string().trim().min(1).max(DEFAULT_LIMITS.maxCollectionNameLength).optional(),
  description: z.string().trim().max(DEFAULT_LIMITS.maxCollectionDescriptionLength).optional(),
  parentId: uuid.nullable().optional(),
})

export const tagCreateSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, '标签名称不能为空')
    .max(DEFAULT_LIMITS.maxTagNameLength, '标签名称最长 60 个字符'),
})

export const tagPatchSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, '标签名称不能为空')
    .max(DEFAULT_LIMITS.maxTagNameLength, '标签名称最长 60 个字符'),
})

export const forceQuerySchema = z.object({
  force: z
    .union([z.string(), z.boolean()])
    .optional()
    .transform((value) => value === true || value === 'true' || value === '1'),
})

// --- Search ---------------------------------------------------------------

export const searchQuerySchema = z.object({
  q: z.string().max(500).optional(),
  mode: z.enum(SEARCH_MODES).default('hybrid'),
  type: z.string().trim().max(20).optional(),
  collectionId: uuid.optional(),
  tagId: uuid.optional(),
  folderId: uuid.optional(),
  from: z.string().trim().max(40).optional(),
  to: z.string().trim().max(40).optional(),
  limit: z.coerce.number().int().min(1).max(DEFAULT_LIMITS.maxSearchLimit).default(DEFAULT_LIMITS.defaultSearchLimit),
  offset: z.coerce.number().int().min(0).max(10000).default(0),
})

export const searchHistoryQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(10),
})

// --- Models / settings ----------------------------------------------------

export const baseUrlSchema = z
  .string()
  .trim()
  .max(500)
  .refine((value) => {
    try {
      const parsed = new URL(value)
      return parsed.protocol === 'http:' || parsed.protocol === 'https:'
    } catch {
      return false
    }
  }, 'baseUrl 必须是 http/https 地址')

export const modelCreateSchema = z.object({
  role: z.enum(MODEL_ROLES),
  provider: z.enum(MODEL_PROVIDERS),
  label: z.string().trim().min(1, '请填写模型名称').max(80),
  baseUrl: baseUrlSchema.optional().nullable(),
  model: z.string().trim().min(1, '请填写模型 ID').max(200),
  apiKey: z.string().max(1000).optional().nullable(),
  isExternal: z.boolean().optional(),
  params: z.record(z.string(), z.unknown()).optional(),
  isDefault: z.boolean().optional(),
  enabled: z.boolean().optional(),
})

export const modelPatchSchema = z.object({
  label: z.string().trim().min(1).max(80).optional(),
  baseUrl: baseUrlSchema.nullable().optional(),
  model: z.string().trim().min(1).max(200).optional(),
  apiKey: z.string().max(1000).nullable().optional(),
  isExternal: z.boolean().optional(),
  params: z.record(z.string(), z.unknown()).optional(),
  isDefault: z.boolean().optional(),
  enabled: z.boolean().optional(),
})

export const settingsPatchSchema = z.object({
  externalAiConsent: z.boolean().optional(),
})

/**
 * baseUrlSchema is exported for callers that validate after parsing; the
 * create/patch schemas accept any string and the service applies the URL
 * validation with a provider-aware message.
 */
export { baseUrlSchema as modelBaseUrlSchema }

// --- Conversations --------------------------------------------------------

export const conversationCreateSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  mode: z.enum(['qa', 'compare']).default('qa'),
})

export const conversationPatchSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
})

export const conversationMessageSchema = z.object({
  question: z
    .string()
    .trim()
    .min(1, '问题不能为空')
    .max(DEFAULT_LIMITS.maxConversationQuestionLength, '问题最长 4000 个字符'),
  documentIds: z.array(uuid).max(20).optional(),
  mode: z.enum(['qa', 'compare']).optional(),
})

// --- Graph ----------------------------------------------------------------

const aliasSchema = z.string().trim().min(1).max(120)

export const graphEntityCreateSchema = z.object({
  name: z.string().trim().min(1, '实体名称不能为空').max(DEFAULT_LIMITS.maxEntityNameLength),
  entityType: z.string().trim().min(1, '实体类型不能为空').max(DEFAULT_LIMITS.maxEntityTypeLength),
  description: z.string().trim().max(2000).nullable().optional(),
  aliases: z.array(aliasSchema).max(20).optional(),
  origin: z.literal('user').optional(),
})

export const graphEntityPatchSchema = z.object({
  name: z.string().trim().min(1).max(DEFAULT_LIMITS.maxEntityNameLength).optional(),
  entityType: z.string().trim().min(1).max(DEFAULT_LIMITS.maxEntityTypeLength).optional(),
  description: z.string().trim().max(2000).nullable().optional(),
  aliases: z.array(aliasSchema).max(20).optional(),
})

export const graphEntityMergeSchema = z.object({
  targetId: uuid,
})

export const graphEntityListQuerySchema = z.object({
  q: z.string().trim().max(120).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
})

export const graphRelationCreateSchema = z.object({
  sourceEntityId: uuid,
  targetEntityId: uuid,
  relationType: z.string().trim().min(1, '关系类型不能为空').max(DEFAULT_LIMITS.maxRelationTypeLength),
  origin: z.literal('user').optional(),
})

export const graphRelationPatchSchema = z.object({
  relationType: z.string().trim().min(1).max(DEFAULT_LIMITS.maxRelationTypeLength).optional(),
  confirmed: z.boolean().optional(),
})

export const graphRelationListQuerySchema = z.object({
  entityId: uuid.optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
})

export const graphQuerySchema = z.object({
  q: z.string().trim().max(120).optional(),
  collectionId: uuid.optional(),
  documentId: uuid.optional(),
  limit: z.coerce.number().int().min(1).max(DEFAULT_LIMITS.maxGraphLimit).default(DEFAULT_LIMITS.defaultGraphLimit),
})

// --- Review ---------------------------------------------------------------

export const reviewCardCreateSchema = z.object({
  documentId: uuid,
  front: z.string().trim().min(1, '正面内容不能为空').max(2000),
  back: z.string().trim().min(1, '背面内容不能为空').max(5000),
  sourceQuote: z.string().trim().max(1000).optional(),
  chunkId: uuid.optional(),
})

export const reviewCardPatchSchema = z.object({
  front: z.string().trim().min(1).max(2000).optional(),
  back: z.string().trim().min(1).max(5000).optional(),
})

export const reviewCardListQuerySchema = z.object({
  documentId: uuid.optional(),
  collectionId: uuid.optional(),
  q: z.string().trim().max(120).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(DEFAULT_LIMITS.maxPageSize).default(DEFAULT_LIMITS.defaultPageSize),
})

export const reviewPlanCreateSchema = z.object({
  name: z.string().trim().min(1, '计划名称不能为空').max(80),
  collectionIds: z.array(uuid).max(100).optional(),
  dailyLimit: z
    .number()
    .int()
    .min(1, '每日上限至少为 1')
    .max(DEFAULT_LIMITS.maxReviewDailyLimit)
    .optional(),
})

export const reviewPlanPatchSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  collectionIds: z.array(uuid).max(100).optional(),
  dailyLimit: z.number().int().min(1).max(DEFAULT_LIMITS.maxReviewDailyLimit).optional(),
})

export const reviewDueQuerySchema = z.object({
  planId: uuid.optional(),
  limit: z.coerce.number().int().min(1).max(DEFAULT_LIMITS.maxReviewQueueLimit).optional(),
})

export const reviewRateSchema = z.object({
  rating: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
})

// --- Jobs / backups / system ---------------------------------------------

export const jobsQuerySchema = z.object({
  status: z.enum(JOB_STATUSES).optional(),
  documentId: uuid.optional(),
  type: z.enum(JOB_TYPES).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
})

export const backupCreateSchema = z.object({
  note: z.string().trim().max(DEFAULT_LIMITS.maxBackupNoteLength).optional(),
})

export const backupConfigPatchSchema = z.object({
  enabled: z.boolean().optional(),
  intervalHours: z.number().int().min(1).max(168).optional(),
  retentionCount: z.number().int().min(1).max(50).optional(),
})

export const backupRestoreSchema = z.object({
  confirm: z.literal('RESTORE', { error: '请输入 RESTORE 以确认恢复' }),
})

export const auditQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(500).default(100),
})

export const logsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(500).default(200),
})

export const aiStatusSchema = z.enum(AI_STATUSES)
