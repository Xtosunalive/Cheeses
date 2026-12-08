import { type ApiErrorEnvelope, type ErrorDetail, createErrorEnvelope } from "@cheeses/shared";
import type { ZodError } from "zod";

/**
 * 统一错误出口的 Zod 校验失败格式化（自 `app.ts` 拆出，守组合根 ≤ 400 行门禁）：
 * `unrecognized_keys` 给出中文化额外字段清单，其余按 Zod issue 原文；
 * `details[].field` 供 `409 → 一键转提案` 等消费方按字段定位（契约 07 §2.4）。
 */
function formatZodIssues(err: ZodError): ErrorDetail[] {
  return err.issues.map((issue) => {
    const field = issue.path.length > 0 ? issue.path.map(String).join(".") : undefined;
    const message =
      issue.code === "unrecognized_keys"
        ? `存在未允许的额外字段：${issue.keys.join(", ")}`
        : issue.message;
    return {
      ...(field ? { field } : {}),
      message,
    };
  });
}

export function zodErrorEnvelope(err: ZodError): ApiErrorEnvelope {
  const details = formatZodIssues(err);
  const firstMessage = details[0]?.message ?? "请求参数校验失败。";
  return createErrorEnvelope("VALIDATION_ERROR", firstMessage, {
    details,
    remediation: "请检查请求参数字段与格式是否符合接口规范。",
  });
}
