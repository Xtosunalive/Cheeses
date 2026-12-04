import { CheesesError } from "./errors.js";

// --- 1.0 Auth Context（ADR-050 正式激活双角色：LocalOwner / AIConsumer） ---

export interface AuthContext {
  readonly role: "local_owner" | "contributor" | "ai_consumer";
  readonly actorId: string;
}

export const LOCAL_OWNER_AUTH_CONTEXT: AuthContext = {
  role: "local_owner",
  actorId: "local-owner",
};

/** MCP / stdio 消费端统一注入的 AIConsumer 身份（只读，0 真身写权）。 */
export const AI_CONSUMER_AUTH_CONTEXT: AuthContext = {
  role: "ai_consumer",
  actorId: "ai-consumer",
};

/**
 * 写门守卫（契约 07 §2.1 API 门）：一切正式写动作必须以 `local_owner` 身份发起；
 * 其余角色（如 `ai_consumer`）一律 403 拒绝。M8 由 `CommandService.runExclusive`
 * 临缝接收，Server 步接线后由 routes/middleware 强制传入。
 */
export function assertWriteRole(auth: AuthContext): void {
  if (auth.role !== "local_owner") {
    throw new CheesesError(403, "ROLE_FORBIDDEN", "仅本机所有者（LocalOwner）可以执行写操作。", {
      remediation: "请从本机 Web 工作台发起写操作；外部 AI 客户端仅有只读权限。",
    });
  }
}
