import type { ErrorCode } from "./errors.js";

/**
 * Single source of truth mapping every ErrorCode to its HTTP status code and a
 * user-facing Chinese message (contract 07 §2.3). User messages MUST stay free of
 * internal jargon (sha256 / VAL-* / ReadModel etc.).
 *
 * apps/server/test/core/error-registry.test.ts statically cross-checks every
 * `new CheesesError(<status>, "<code>")` literal pair in apps/server/src against
 * this registry, so any drift turns the gate red.
 */
export const ERROR_REGISTRY: Record<ErrorCode, { status: number; userMessage: string }> = {
  PATH_FORBIDDEN: {
    status: 403,
    userMessage: "没有权限访问该位置，本次请求已被安全拦截。",
  },
  NOT_FOUND: {
    status: 404,
    userMessage: "目标内容不存在或已被移除。",
  },
  CONFLICT_DISK_MODIFIED: {
    status: 409,
    userMessage: "该内容刚被其他窗口修改，请先查看最新版本并合并改动后再保存。",
  },
  PAYLOAD_TOO_LARGE: {
    status: 413,
    userMessage: "文件超过 10 MB 大小限制，请拆分后再导入。",
  },
  VALIDATION_ERROR: {
    status: 422,
    userMessage: "提交的内容未通过检查，请按提示修正后重试。",
  },
  UNSUPPORTED_SPEC_VERSION: {
    status: 422,
    userMessage: "该文件的版本格式不受当前应用支持，请升级应用或调整文件版本标记。",
  },
  CONFIG_ERROR: {
    status: 500,
    userMessage: "本地服务配置有误，无法继续运行，请检查启动配置。",
  },
  INTERNAL_ERROR: {
    status: 500,
    userMessage: "本地服务遇到内部错误，请稍后重试。",
  },
};
