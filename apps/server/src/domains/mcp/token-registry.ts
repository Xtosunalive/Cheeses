import crypto from "node:crypto";
import type { AiConsumerAuthContext, McpTokenInfo } from "@cheeses/shared";
import type { AuditChainManager } from "../../core/audit-chain.js";
import {
  type CollabSqliteEngine,
  createMcpToken,
  findActiveMcpTokenByHash,
  getMcpTokenById,
  hashMcpTokenPlaintext,
  listMcpTokens,
  mcpTokenRecordToInfo,
  revokeMcpToken,
  touchMcpTokenLastUsed,
} from "../../core/collab-sqlite-ops.js";
import type { McpTokenRecord } from "../../core/collab-token-ops.js";
import type { LocalSecurityManager } from "../../core/local-security.js";

/**
 * 多命名 Bearer 令牌注册表门面（v2.0 M18 / R19 / AC-R19-01 / ADR-094）：
 * - 认证唯一链路：Bearer 明文 → sha256 → `findActiveMcpTokenByHash`（吊销即失配）→
 *   `AuthContext = { kind: "ai_consumer", token_id, scoped_domain_ids }`，认证通过即
 *   `touchMcpTokenLastUsed`（失败不阻断主流程）；
 * - **向下兼容（仅 stdio）**：collab 库无任何多令牌行时回落旧本机令牌
 *   （`.cheeses/local-security.json` 既有机制，token_id 恒 "default"、scoped 全局开放域）；
 *   **HTTP 服务化网关不回落**（`authenticateHttpBearer` 只读多令牌表，R19 契约口径）；
 * - 路由严禁直引 core 存储（Rule 8b-1）：签发/列表/吊销一律经本门面；明文令牌只在
 *   签发返回值出现一次，库内仅存 sha256 哈希 + 8 字符展示前缀。
 */

export interface McpTokenRegistryDeps {
  readonly collab: CollabSqliteEngine;
  /** 防篡改哈希审计链（HTTP 管理写入必传，单事务绑定落库与记链；stdio 只读可省略）。 */
  readonly auditChain?: AuditChainManager;
  /** stdio 旧令牌回落比对用；HTTP 网关注册表无须提供（不回落）。 */
  readonly localSecurity?: LocalSecurityManager;
}

export interface IssuedMcpToken {
  /** 一次性明文 Bearer 令牌（仅签发响应可见，严禁入日志/审计/真身文件）。 */
  readonly token: string;
  readonly info: McpTokenInfo;
}

export type McpRevokeOutcome = "revoked" | "missing";

export class McpTokenRegistry {
  private readonly collab: CollabSqliteEngine;
  private readonly auditChain?: AuditChainManager;
  private readonly localSecurity?: LocalSecurityManager;

  constructor(deps: McpTokenRegistryDeps) {
    this.collab = deps.collab;
    this.auditChain = deps.auditChain;
    this.localSecurity = deps.localSecurity;
  }

  // --- 认证（网关 / stdio 数据门唯一入口） ---

  /** HTTP 网关认证：只查多令牌表（不回落旧本机令牌）；失配/吊销恒 null（下一次请求即 401）。 */
  authenticateHttpBearer(bearer: string): AiConsumerAuthContext | null {
    const record = this.findActiveByBearer(bearer);
    if (!record) {
      return null;
    }
    this.touchLastUsed(record);
    return toAiConsumerContext(record);
  }

  /**
   * stdio 认证：多令牌优先；库内无任何令牌行时回落旧本机令牌（legacy 身份、全局开放域）；
   * 已配置多令牌但 Bearer 不在其中 → null（fail-closed，绝不静默回落旧令牌）。
   */
  authenticateStdioBearer(
    bearer: string,
  ): { mode: "token" | "legacy"; auth: AiConsumerAuthContext } | null {
    const record = this.findActiveByBearer(bearer);
    if (record) {
      this.touchLastUsed(record);
      return { mode: "token", auth: toAiConsumerContext(record) };
    }
    if (this.hasAnyTokens()) {
      return null;
    }
    if (this.matchesLegacyLocalToken(bearer)) {
      return {
        mode: "legacy",
        auth: { kind: "ai_consumer", token_id: "default", scoped_domain_ids: [] },
      };
    }
    return null;
  }

  /** 库内是否已配置过任何多令牌行（含已吊销；决定 stdio 是否允许旧令牌回落）。 */
  hasAnyTokens(): boolean {
    return listMcpTokens(this.collab).length > 0;
  }

  // --- 管理（routes/mcp-tokens.ts 经 Owner 门消费，严禁直引 core） ---

  listTokenInfos(): McpTokenInfo[] {
    return listMcpTokens(this.collab).map(mcpTokenRecordToInfo);
  }

  getTokenInfoById(tokenId: string): McpTokenInfo | null {
    const record = getMcpTokenById(this.collab, tokenId);
    return record ? mcpTokenRecordToInfo(record) : null;
  }

  /** 签发命名令牌：明文只在本返回值出现一次；单事务同时写入哈希审计链（零明文/哈希入链）。 */
  issueToken(input: {
    readonly name: string;
    readonly scopedDomainIds: readonly string[];
    readonly createdByUserId: string;
    readonly actorRole?: string;
    readonly expiresAt?: string | null;
    /** 测试缝：注入固定明文。 */
    readonly tokenPlaintext?: string;
  }): IssuedMcpToken {
    let issued: IssuedMcpToken | null = null;
    let auditHead: { seq: number; entryHash: string } | null = null;
    const tx = this.collab.db.transaction(() => {
      const created = createMcpToken(this.collab, input);
      issued = { token: created.token, info: created.info };
      if (this.auditChain) {
        auditHead = this.auditChain.appendEntryInCurrentTx({
          actorUserId: input.createdByUserId,
          actorRole: input.actorRole ?? "owner",
          actionId: "mcp.token_create",
          riskTier: "L3",
          targetRef: created.info.token_id,
          outcome: "ok",
          detailSummary: `name=${created.info.name}, domains=${created.info.scoped_domain_ids.join(",")}`,
          createdAt: created.info.created_at,
        });
      }
      this.collab.recordSystemChangeCursor({
        family: "mcp_token",
        entityId: created.info.token_id,
        updatedAt: created.info.created_at,
      });
    });
    tx();
    if (auditHead && this.auditChain) {
      const head = auditHead as { seq: number; entryHash: string };
      this.auditChain.flushExternalAnchor(head.seq, head.entryHash);
    }
    return issued as unknown as IssuedMcpToken;
  }

  /** 单独吊销（不影响其他令牌；下一次请求即 401）；单事务同时写入哈希审计链。 */
  revokeById(
    tokenId: string,
    actor?: { readonly userId: string; readonly role: string },
  ): McpRevokeOutcome {
    const now = new Date().toISOString();
    let revoked = false;
    let auditHead: { seq: number; entryHash: string } | null = null;
    const tx = this.collab.db.transaction(() => {
      revoked = revokeMcpToken(this.collab, tokenId);
      if (revoked) {
        if (this.auditChain) {
          auditHead = this.auditChain.appendEntryInCurrentTx({
            actorUserId: actor?.userId ?? "system",
            actorRole: actor?.role ?? "owner",
            actionId: "mcp.token_revoke",
            riskTier: "L3",
            targetRef: tokenId,
            outcome: "ok",
            detailSummary: `token_id=${tokenId}`,
            createdAt: now,
          });
        }
        this.collab.recordSystemChangeCursor({
          family: "mcp_token",
          entityId: tokenId,
          updatedAt: now,
        });
      }
    });
    tx();
    if (auditHead && this.auditChain) {
      const head = auditHead as { seq: number; entryHash: string };
      this.auditChain.flushExternalAnchor(head.seq, head.entryHash);
    }
    return revoked ? "revoked" : "missing";
  }

  // --- 内部 ---

  private findActiveByBearer(bearer: string): McpTokenRecord | null {
    if (bearer.length === 0) {
      return null;
    }
    return findActiveMcpTokenByHash(this.collab, hashMcpTokenPlaintext(bearer));
  }

  private touchLastUsed(record: McpTokenRecord): void {
    try {
      touchMcpTokenLastUsed(this.collab, record.token_id);
    } catch {
      // last_used_at 刷新失败不阻断认证主流程（脱敏元数据展示字段）
    }
  }

  /** 旧本机令牌常数时间比对（仅 stdio 回落路径；长度不等先短路）。 */
  private matchesLegacyLocalToken(bearer: string): boolean {
    const expected = this.localSecurity?.getSecurityFile().mcp_bearer_token;
    if (!expected || expected.length === 0 || bearer.length === 0) {
      return false;
    }
    const provided = Buffer.from(bearer, "utf8");
    const reference = Buffer.from(expected, "utf8");
    if (provided.length !== reference.length) {
      return false;
    }
    return cryptoTimingSafeEqual(provided, reference);
  }
}

function toAiConsumerContext(record: McpTokenRecord): AiConsumerAuthContext {
  return {
    kind: "ai_consumer",
    token_id: record.token_id,
    scoped_domain_ids: [...record.scoped_domain_ids],
  };
}

function cryptoTimingSafeEqual(a: Buffer, b: Buffer): boolean {
  return crypto.timingSafeEqual(a, b);
}
