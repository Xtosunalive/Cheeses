import { CheesesError } from "./errors.js";

/**
 * v2.0 AuthContext（契约 07 §4.2 / ADR-091）：
 * - `user`: 已登录成员（owner | contributor），携带服务端判定的 `steward_domain_ids[]`
 * - `ai_consumer`: 外部 MCP 只读客户端，携带令牌与受限知识域子集
 * - `anonymous`: 未认证访客（仅可访问公开认证状态与登录入口）
 */
export type SystemRole = "owner" | "contributor";

export type UserAuthContext = {
  readonly kind: "user";
  readonly account_id: string;
  readonly user_id: string;
  readonly system_role: SystemRole;
  readonly steward_domain_ids: readonly string[];
};

export type AiConsumerAuthContext = {
  readonly kind: "ai_consumer";
  readonly token_id: string;
  readonly scoped_domain_ids: readonly string[];
};

export type AnonymousAuthContext = {
  readonly kind: "anonymous";
};

export type AuthContext = UserAuthContext | AiConsumerAuthContext | AnonymousAuthContext;

export const LOCAL_OWNER_AUTH_CONTEXT: UserAuthContext = {
  kind: "user",
  account_id: "local-owner",
  user_id: "local-owner",
  system_role: "owner",
  steward_domain_ids: [],
};

/** MCP / stdio 消费端默认注入的 AIConsumer 身份（只读，0 真身写权）。 */
export const AI_CONSUMER_AUTH_CONTEXT: AiConsumerAuthContext = {
  kind: "ai_consumer",
  token_id: "default",
  scoped_domain_ids: [],
};

export const ANONYMOUS_AUTH_CONTEXT: AnonymousAuthContext = {
  kind: "anonymous",
};

export function isUserAuth(auth: AuthContext | undefined): auth is UserAuthContext {
  return auth?.kind === "user";
}

export function isOwnerAuth(auth: AuthContext | undefined): auth is UserAuthContext {
  return auth?.kind === "user" && auth.system_role === "owner";
}

export function getActorUserId(auth: AuthContext | undefined): string {
  if (!auth) return "system";
  if (auth.kind === "user") return auth.user_id;
  if (auth.kind === "ai_consumer") return `mcp:${auth.token_id}`;
  return "anonymous";
}

export function getActorRole(auth: AuthContext | undefined): string {
  if (!auth) return "system";
  if (auth.kind === "user") return auth.system_role;
  return auth.kind;
}

/**
 * 写门守卫：禁止 `ai_consumer` 与 `anonymous` 发起正式写操作。
 */
export function assertWriteRole(auth: AuthContext): asserts auth is UserAuthContext {
  if (auth.kind === "anonymous") {
    throw new CheesesError(401, "UNAUTHORIZED", "请先登录后再执行该操作。");
  }
  if (auth.kind !== "user") {
    throw new CheesesError(403, "ROLE_FORBIDDEN", "当前身份没有执行该写操作的权限。", {
      remediation: "请使用已登录成员账号从 Web 工作台发起操作；外部 AI 客户端仅有只读权限。",
    });
  }
}
