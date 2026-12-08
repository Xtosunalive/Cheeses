import crypto from "node:crypto";
import { MCP_BEARER_TOKEN_BYTES, type McpTokenInfo, type McpTokenStatus } from "@cheeses/shared";
import type { CollabSqliteEngine } from "./collab-sqlite-ops.js";

/**
 * `.cheeses/collab.sqlite#mcp_tokens` 多命名 Bearer 令牌读写操作（M18 / ADR-094 / R19 /
 * 契约 06 §6.1 真身 DDL）。铁律 1：令牌是纯 collab.sqlite 运行态管理数据，不涉真身文件，
 * 直走本层单事务写；**严禁存明文**——仅存 sha256 哈希与展示用前缀，明文只在签发响应
 * 出现一次。`status` 由 `revoked_at` 非空派生（零冗余状态列）。供 Wave 2
 * `domains/mcp/token-registry.ts` 门面消费，路由严禁直引本文件（Rule 8b-1）。
 */

export interface McpTokenRecord {
  readonly token_id: string;
  readonly name: string;
  /** sha256(明文令牌)，唯一索引；绝不可出现在任何 HTTP 响应与日志中。 */
  readonly token_hash: string;
  /** 明文前缀（脱敏展示锚点），非机密但同样不回传给客户端列表。 */
  readonly token_prefix: string;
  readonly scoped_domain_ids: readonly string[];
  readonly status: McpTokenStatus;
  readonly created_by_user_id: string;
  readonly revoked_at: string | null;
  readonly created_at: string;
  readonly last_used_at: string | null;
  readonly expires_at: string | null;
}

export interface CreateMcpTokenInput {
  readonly name: string;
  readonly scopedDomainIds: readonly string[];
  readonly createdByUserId: string;
  /** 可选过期时间（ISO-8601 UTC 字符串或 null；缺省/null 表示永不过期）。 */
  readonly expiresAt?: string | null;
  /** 测试缝：缺省随机生成 32 字节 base64url 明文。 */
  readonly tokenPlaintext?: string;
}

export interface CreatedMcpToken {
  /** 一次性明文 Bearer 令牌（仅签发响应可见）。 */
  readonly token: string;
  readonly info: McpTokenInfo;
}

interface McpTokenRow {
  token_id: string;
  name: string;
  token_hash: string;
  token_prefix: string;
  scoped_domain_ids_json: string;
  created_by_user_id: string;
  revoked_at: string | null;
  created_at: string;
  last_used_at: string | null;
  expires_at: string | null;
}

export function hashMcpTokenPlaintext(token: string): string {
  return crypto.createHash("sha256").update(token, "utf8").digest("hex");
}

export function generateMcpTokenPlaintext(): string {
  return crypto.randomBytes(MCP_BEARER_TOKEN_BYTES).toString("base64url");
}

function parseScopedDomainIds(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === "string" && item.length > 0);
  } catch {
    return [];
  }
}

function rowToRecord(row: McpTokenRow): McpTokenRecord {
  return {
    token_id: row.token_id,
    name: row.name,
    token_hash: row.token_hash,
    token_prefix: row.token_prefix,
    scoped_domain_ids: parseScopedDomainIds(row.scoped_domain_ids_json),
    status: row.revoked_at === null ? "active" : "revoked",
    created_by_user_id: row.created_by_user_id,
    revoked_at: row.revoked_at,
    created_at: row.created_at,
    last_used_at: row.last_used_at,
    expires_at: row.expires_at,
  };
}

/** 脱敏元数据投影（HTTP 响应唯一形态）：剥除哈希/前缀/操作者内部字段，严禁明文回传。 */
export function mcpTokenRecordToInfo(record: McpTokenRecord): McpTokenInfo {
  return {
    token_id: record.token_id,
    name: record.name,
    scoped_domain_ids: [...record.scoped_domain_ids],
    status: record.status,
    created_at: record.created_at,
    ...(record.last_used_at === null ? {} : { last_used_at: record.last_used_at }),
    ...(record.expires_at === null ? {} : { expires_at: record.expires_at }),
  };
}

/** 签发命名令牌：明文只在本返回值出现一次；库内仅落 sha256 哈希 + 展示前缀。 */
export function createMcpToken(
  collab: CollabSqliteEngine,
  input: CreateMcpTokenInput,
): CreatedMcpToken {
  const token = input.tokenPlaintext ?? generateMcpTokenPlaintext();
  const tokenId = crypto.randomUUID();
  const createdAt = new Date().toISOString();
  const expiresAt = normalizeExpiresAtIso(input.expiresAt);
  collab.db
    .prepare(
      `INSERT INTO mcp_tokens (
         token_id, name, token_hash, token_prefix, scoped_domain_ids_json,
         created_by_user_id, revoked_at, created_at, last_used_at, expires_at
       ) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, NULL, ?)`,
    )
    .run(
      tokenId,
      input.name,
      hashMcpTokenPlaintext(token),
      token.slice(0, 8),
      JSON.stringify([...input.scopedDomainIds]),
      input.createdByUserId,
      createdAt,
      expiresAt,
    );
  return {
    token,
    info: {
      token_id: tokenId,
      name: input.name,
      scoped_domain_ids: [...input.scopedDomainIds],
      status: "active",
      created_at: createdAt,
      ...(expiresAt === null ? {} : { expires_at: expiresAt }),
    },
  };
}

/** 全量令牌列表（含已吊销项，供设置页展示与审计），按创建时间倒序。 */
export function listMcpTokens(collab: CollabSqliteEngine): McpTokenRecord[] {
  const rows = collab.db
    .prepare(
      `SELECT token_id, name, token_hash, token_prefix, scoped_domain_ids_json,
              created_by_user_id, revoked_at, created_at, last_used_at, expires_at
       FROM mcp_tokens ORDER BY created_at DESC, token_id ASC`,
    )
    .all() as McpTokenRow[];
  return rows.map(rowToRecord);
}

export function getMcpTokenById(
  collab: CollabSqliteEngine,
  tokenId: string,
): McpTokenRecord | null {
  const row = collab.db
    .prepare(
      `SELECT token_id, name, token_hash, token_prefix, scoped_domain_ids_json,
              created_by_user_id, revoked_at, created_at, last_used_at, expires_at
       FROM mcp_tokens WHERE token_id = ?`,
    )
    .get(tokenId) as McpTokenRow | undefined;
  return row ? rowToRecord(row) : null;
}

/** Bearer 网关查找（Wave 2 read-gate 消费）：仅 active 且未过期令牌可命中，吊销或过期即失配。 */
export function findActiveMcpTokenByHash(
  collab: CollabSqliteEngine,
  tokenHash: string,
  nowIso: string = new Date().toISOString(),
): McpTokenRecord | null {
  const row = collab.db
    .prepare(
      `SELECT token_id, name, token_hash, token_prefix, scoped_domain_ids_json,
              created_by_user_id, revoked_at, created_at, last_used_at, expires_at
       FROM mcp_tokens
       WHERE token_hash = ?
         AND revoked_at IS NULL
         AND (expires_at IS NULL OR expires_at > ?)`,
    )
    .get(tokenHash, nowIso) as McpTokenRow | undefined;
  return row ? rowToRecord(row) : null;
}

/**
 * 单独吊销（不影响其他令牌）：仅当目标存在且仍 active 时置 `revoked_at` 并返回 true；
 * 不存在或已吊销返回 false（幂等，由 Wave 2 决定 404 语义）。
 */
export function revokeMcpToken(collab: CollabSqliteEngine, tokenId: string): boolean {
  const result = collab.db
    .prepare("UPDATE mcp_tokens SET revoked_at = ? WHERE token_id = ? AND revoked_at IS NULL")
    .run(new Date().toISOString(), tokenId);
  return Number(result.changes) === 1;
}

/** 网关认证通过后刷新 `last_used_at`（失败不阻断主流程，仅供脱敏元数据展示）。 */
export function touchMcpTokenLastUsed(collab: CollabSqliteEngine, tokenId: string): void {
  collab.db
    .prepare("UPDATE mcp_tokens SET last_used_at = ? WHERE token_id = ? AND revoked_at IS NULL")
    .run(new Date().toISOString(), tokenId);
}

/** 统一为 3 位毫秒 UTC ISO 串（`.sssZ`），保证 SQLite TEXT 比较 `expires_at > nowIso` 毫秒级精确。 */
function normalizeExpiresAtIso(raw?: string | null): string | null {
  if (!raw) {
    return null;
  }
  const ms = Date.parse(raw);
  return Number.isNaN(ms) ? raw : new Date(ms).toISOString();
}
