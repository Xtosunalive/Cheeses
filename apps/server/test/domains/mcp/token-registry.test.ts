import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { closeSqliteHandlesInDir } from "../../../../../vitest.setup.js";
import { CollabSqliteEngine } from "../../../src/core/collab-sqlite-ops.js";
import { LocalSecurityManager } from "../../../src/core/local-security.js";
import { McpTokenRegistry } from "../../../src/domains/mcp/token-registry.js";

/**
 * M18 / R19 / AC-R19-01 多令牌注册表单测：多令牌互相隔离、独立吊销下一次请求即失效、
 * last_used_at 记账、stdio 旧本机令牌向下兼容（仅 collab 库零令牌行时回落）与多令牌
 * 在场时的 fail-closed 拒绝回落。全部 os.tmpdir() 隔离。
 */

const cleanupDirs: string[] = [];

afterEach(() => {
  for (const dir of cleanupDirs.splice(0)) {
    closeSqliteHandlesInDir(dir);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeRegistryWorld() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-mcp-tokens-"));
  cleanupDirs.push(dir);
  const collab = CollabSqliteEngine.open(dir);
  const localSecurity = new LocalSecurityManager(dir);
  return {
    collab,
    localSecurity,
    registry: new McpTokenRegistry({ collab, localSecurity }),
  };
}

describe("McpTokenRegistry（多命名 Bearer 令牌门面）", () => {
  it("签发与 HTTP 网关认证：token_id/scoped 隔离；列表零明文零哈希；last_used_at 记账", () => {
    const { registry, collab } = makeRegistryWorld();
    const issuedA = registry.issueToken({
      name: "A 客户端",
      scopedDomainIds: ["domain-a"],
      createdByUserId: "owner-1",
    });
    const issuedB = registry.issueToken({
      name: "B 客户端",
      scopedDomainIds: ["domain-b", "domain-c"],
      createdByUserId: "owner-1",
    });
    expect(issuedA.token).not.toBe(issuedB.token);
    expect(issuedA.info.token_id).not.toBe(issuedB.info.token_id);

    const authA = registry.authenticateHttpBearer(issuedA.token);
    expect(authA).toMatchObject({
      kind: "ai_consumer",
      token_id: issuedA.info.token_id,
      scoped_domain_ids: ["domain-a"],
    });
    const authB = registry.authenticateHttpBearer(issuedB.token);
    expect(authB?.scoped_domain_ids).toEqual(["domain-b", "domain-c"]);
    // B 令牌看不到 A 的 scoped（互相隔离）
    expect(authB?.scoped_domain_ids.includes("domain-a")).toBe(false);

    // last_used_at 首次认证后记账（null → ISO 时间）
    const touched = registry.getTokenInfoById(issuedA.info.token_id);
    expect(touched?.last_used_at).toBeDefined();

    // 列表只含脱敏元数据：绝无明文/哈希/前缀
    const listJson = JSON.stringify(registry.listTokenInfos());
    expect(listJson).not.toContain(issuedA.token);
    expect(listJson).not.toContain(issuedB.token);
    const rawRowJson = JSON.stringify(collab.db.prepare("SELECT * FROM mcp_tokens").all());
    expect(rawRowJson).not.toContain(issuedA.token);
    expect(collab.db.prepare("SELECT token_hash FROM mcp_tokens").all().length).toBe(2);
  });

  it("独立吊销即时失效：A 吊销后下一次请求即 null，B 不受影响；不存在 → missing", () => {
    const { registry } = makeRegistryWorld();
    const issuedA = registry.issueToken({
      name: "A",
      scopedDomainIds: ["domain-a"],
      createdByUserId: "owner-1",
    });
    const issuedB = registry.issueToken({
      name: "B",
      scopedDomainIds: ["domain-b"],
      createdByUserId: "owner-1",
    });

    expect(registry.revokeById(issuedA.info.token_id)).toBe("revoked");
    expect(registry.authenticateHttpBearer(issuedA.token)).toBeNull(); // 下一次请求即 401
    expect(registry.authenticateHttpBearer(issuedB.token)).not.toBeNull();
    expect(registry.revokeById("nonexistent-id")).toBe("missing");
    // 已吊销再吊销：幂等（不报错）
    expect(registry.revokeById(issuedA.info.token_id)).toBe("missing");
    const info = registry.getTokenInfoById(issuedA.info.token_id);
    expect(info?.status).toBe("revoked");
  });

  it("stdio 向下兼容：零令牌行时回落旧本机令牌（legacy 全局开放域）；多令牌在场时旧令牌 fail-closed 拒绝", () => {
    const { registry, localSecurity } = makeRegistryWorld();
    const legacyToken = localSecurity.getSecurityFile().mcp_bearer_token;

    // collab 库无任何多令牌行 → stdio 回落 legacy（token_id "default"、scoped 空 = 全局开放域）
    const legacySession = registry.authenticateStdioBearer(legacyToken);
    expect(legacySession?.mode).toBe("legacy");
    expect(legacySession?.auth).toMatchObject({
      kind: "ai_consumer",
      token_id: "default",
      scoped_domain_ids: [],
    });

    // 签发一个命名令牌后：legacy 令牌不再回落（fail-closed）
    const issued = registry.issueToken({
      name: "stdio 命名令牌",
      scopedDomainIds: ["domain-a"],
      createdByUserId: "owner-1",
    });
    expect(registry.authenticateStdioBearer(legacyToken)).toBeNull();
    const namedSession = registry.authenticateStdioBearer(issued.token);
    expect(namedSession?.mode).toBe("token");
    expect(namedSession?.auth.scoped_domain_ids).toEqual(["domain-a"]);
    // 命名令牌吊销后 stdio 同样即时失效
    registry.revokeById(issued.info.token_id);
    expect(registry.authenticateStdioBearer(issued.token)).toBeNull();
  });

  it("M20 命名令牌有效期入链：未过期放行、已过期在 HTTP 与 stdio 均即时失效", () => {
    const { registry } = makeRegistryWorld();
    const future = new Date(Date.now() + 3_600_000).toISOString();
    const past = new Date(Date.now() - 60_000).toISOString();

    const active = registry.issueToken({
      name: "未过期令牌",
      scopedDomainIds: ["domain-a"],
      createdByUserId: "owner-1",
      expiresAt: future,
    });
    expect(active.info.expires_at).toBe(future);
    expect(registry.authenticateHttpBearer(active.token)?.token_id).toBe(active.info.token_id);

    const expired = registry.issueToken({
      name: "已过期令牌",
      scopedDomainIds: ["domain-a"],
      createdByUserId: "owner-1",
      expiresAt: past,
    });
    expect(expired.info.expires_at).toBe(past);
    expect(registry.authenticateHttpBearer(expired.token)).toBeNull();
    expect(registry.authenticateStdioBearer(expired.token)).toBeNull();
  });
});
