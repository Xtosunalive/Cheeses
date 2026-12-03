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
]);

export type ErrorCode = z.infer<typeof ErrorCodeSchema>;

export const ErrorDetailSchema = z
  .object({
    file: z.string().optional(),
    line: z.number().int().optional(),
    column: z.number().int().optional(),
    field: z.string().optional(),
    rule: z.string().optional(),
    message: z.string().optional(),
    expected_sha256: z.string().optional(),
    actual_sha256: z.string().optional(),
    ours: z.string().optional(),
    theirs: z.string().optional(),
  })
  .strict();

export type ErrorDetail = z.infer<typeof ErrorDetailSchema>;

/**
 * 409 并发冲突载荷（契约 07 §2.1/§2.3）：`ours` 为服务端拟写入的完整新内容、
 * `theirs` 为磁盘当前字节、`latest_file_sha256` 为磁盘最新指纹——M5 jsdiff 双栏
 * 合并抽屉消费的最小三元组。
 */
export const ConflictPayloadSchema = z
  .object({
    ours: z.string(),
    theirs: z.string(),
    latest_file_sha256: z.string().min(1),
  })
  .strict();

export type ConflictPayload = z.infer<typeof ConflictPayloadSchema>;

export const ApiErrorBodySchema = z
  .object({
    code: ErrorCodeSchema,
    message: z.string(),
    details: z.array(ErrorDetailSchema).optional(),
    remediation: z.string().optional(),
    conflict: ConflictPayloadSchema.optional(),
  })
  .strict();

export type ApiErrorBody = z.infer<typeof ApiErrorBodySchema>;

export const ApiErrorEnvelopeSchema = z
  .object({
    ok: z.literal(false),
    error: ApiErrorBodySchema,
  })
  .strict();

export type ApiErrorEnvelope = z.infer<typeof ApiErrorEnvelopeSchema>;

export function createErrorEnvelope(
  code: ErrorCode,
  message: string,
  options?: {
    details?: ErrorDetail[];
    remediation?: string;
    conflict?: ConflictPayload;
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
