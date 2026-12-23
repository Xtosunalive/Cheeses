import { z } from "zod";

export const ErrorCodeSchema = z.enum([
  "CONFIG_ERROR",
  "PATH_FORBIDDEN",
  "NOT_FOUND",
  "CONFLICT_DISK_MODIFIED",
  "PAYLOAD_TOO_LARGE",
  "VALIDATION_ERROR",
  "UNSUPPORTED_SPEC_VERSION",
  "INTERNAL_ERROR",
  // --- v1.0 M8 新增（契约 07 §2.4 状态码语义） ---
  "MCP_UNAUTHORIZED",
  "ROLE_FORBIDDEN",
  "AI_SCOPE_FORBIDDEN",
  "DEFAULT_DOMAIN_LOCKED",
  "PII_PATTERN_INVALID",
  "AI_ENDPOINT_ERROR",
  "AI_ENDPOINT_UNREACHABLE",
  "AI_ENDPOINT_TIMEOUT",
  // --- v1.3 新增（ADR-073：前台单篇 ai.interactive 范围外未带单次确认，契约 07 §2.4） ---
  "AI_CONSENT_REQUIRED",
  // --- v2.0 M15 新增（ADR-088/089/091/092：认证、组织、哈希链、整包容灾） ---
  "UNAUTHORIZED",
  "OIDC_ACCOUNT_UNBOUND",
  "BOOTSTRAP_FORBIDDEN",
  "RATE_LIMITED",
  "LAST_OWNER_LOCKED",
  "BACKUP_INVALID",
  "BACKUP_HASH_MISMATCH",
  "AUDIT_CHAIN_BROKEN",
  // --- v2.0 M16 新增（ADR-094：成员私有目录锁定文档作者） ---
  "AUTHOR_LOCKED_BY_MEMBER_DIR",
  // --- v2.0 M17 新增（ADR-088 / ADR-091：3-Way 合并冲突与变更提案生命周期） ---
  "MERGE_CONFLICT",
  "PROPOSAL_SUPERSEDED",
  "PROPOSAL_NOT_FOUND",
  "PROPOSAL_INVALID_STATE",
  // --- v2.0 M18 新增（ADR-093 / AC-R18-02：Wiki 起草遇模型输出截断，诚实拒绝不静默采纳半截稿） ---
  "AI_OUTPUT_TRUNCATED",
  // --- v3.0 M22 新增（VAL-16 / EC-21：异步批量发现单飞锁冲突 409，details 附当前 job_id） ---
  "DISCOVERY_JOB_ACTIVE",
  // --- v3.4 M31 新增（ADR-109：本机库清单去重、父子嵌套或当前库状态冲突 409） ---
  "LIBRARY_CONFLICT",
  "ACTIVE_LIBRARY_CHANGED",
  // --- v3.7 W2 新增（ADR-118/119：历史证据晚到写入、定位回读与采集补缺，契约 06 §证据留存） ---
  "EVIDENCE_RUNTIME_CLOSED",
  "EVIDENCE_RANGE_INVALID",
  "EVIDENCE_RANGE_CHANGED",
  "EVIDENCE_CAPTURE_PARTIAL",
  // --- v3.7 W3 新增（ADR-120：候选组完成条件与成员硬检，UI-R9-02） ---
  "EVIDENCE_COMPLETION_INVALID",
  "EVIDENCE_GROUP_TOO_SMALL",
  "EVIDENCE_MEMBER_FORGED",
  "EVIDENCE_TARGET_INVALID",
  // --- v3.7 W4 新增（ADR-120：事件候选落库端点硬检，UI-R24-03） ---
  "EVIDENCE_EVENT_GROUP_MISSING",
  "EVIDENCE_EVENT_MEMBER_FORGED",
  "EVIDENCE_EVENT_TARGET_REQUIRED",
  // --- v3.7 W5 新增（ADR-120：知识包投影一致性 fail-closed，knowledge.pack） ---
  "EVIDENCE_PACK_INCONSISTENT",
]);

export type ErrorCode = z.infer<typeof ErrorCodeSchema>;

export const ErrorDetailSchema = z.strictObject({
  file: z.string().optional(),
  line: z.number().int().optional(),
  column: z.number().int().optional(),
  field: z.string().optional(),
  rule: z.string().optional(),
  message: z.string().optional(),
  expected_sha256: z.string().optional(),
  actual_sha256: z.string().optional(),
  job_id: z.string().optional(),
  ours: z.string().optional(),
  theirs: z.string().optional(),
});

export type ErrorDetail = z.infer<typeof ErrorDetailSchema>;

/**
 * 409 并发冲突载荷（契约 07 §2.1/§2.3）：`ours` 为服务端拟写入的完整新内容、
 * `theirs` 为磁盘当前字节、`latest_file_sha256` 为磁盘最新指纹——M5 jsdiff 双栏
 * 合并抽屉消费的最小三元组。
 */
export const ConflictPayloadSchema = z.strictObject({
  ours: z.string(),
  theirs: z.string(),
  latest_file_sha256: z.string().min(1),
});

export type ConflictPayload = z.infer<typeof ConflictPayloadSchema>;

export const ApiErrorBodySchema = z.strictObject({
  code: ErrorCodeSchema,
  message: z.string(),
  details: z.array(ErrorDetailSchema).optional(),
  remediation: z.string().optional(),
  conflict: ConflictPayloadSchema.optional(),
  // v2.1 M19（ARE CORRELATION / ADR-099，契约 07 §2.5）：与响应头 X-Request-Id 同值，供报障与日志检索。
  request_id: z.string().min(1).optional(),
});

export type ApiErrorBody = z.infer<typeof ApiErrorBodySchema>;

export const ApiErrorEnvelopeSchema = z.strictObject({
  ok: z.literal(false),
  error: ApiErrorBodySchema,
});

export type ApiErrorEnvelope = z.infer<typeof ApiErrorEnvelopeSchema>;

export function createErrorEnvelope(
  code: ErrorCode,
  message: string,
  options?: {
    details?: ErrorDetail[];
    remediation?: string;
    conflict?: ConflictPayload;
    requestId?: string;
  },
): ApiErrorEnvelope {
  return {
    ok: false,
    error: {
      code,
      message,
      ...(options?.details && options.details.length > 0 ? { details: options.details } : {}),
      ...(options?.remediation ? { remediation: options.remediation } : {}),
      ...(options?.conflict ? { conflict: options.conflict } : {}),
      ...(options?.requestId ? { request_id: options.requestId } : {}),
    },
  };
}

export class CheesesError extends Error {
  readonly status: number;
  readonly code: ErrorCode;
  readonly details?: ErrorDetail[];
  readonly remediation?: string;
  readonly conflict?: ConflictPayload;

  constructor(
    status: number,
    code: ErrorCode,
    message: string,
    options?: {
      details?: ErrorDetail[];
      remediation?: string;
      conflict?: ConflictPayload;
      cause?: unknown;
    },
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "CheesesError";
    this.status = status;
    this.code = code;
    this.details = options?.details;
    this.remediation = options?.remediation;
    this.conflict = options?.conflict;
  }

  toEnvelope(): ApiErrorEnvelope {
    return createErrorEnvelope(this.code, this.message, {
      details: this.details,
      remediation: this.remediation,
      conflict: this.conflict,
    });
  }
}
