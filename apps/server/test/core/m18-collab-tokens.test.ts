import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { createTempVault } from "../../../../vitest.setup.js";
import {
  CollabSqliteEngine,
  createMcpToken,
  findActiveMcpTokenByHash,
  generateMcpTokenPlaintext,
  getMcpTokenById,
  hashMcpTokenPlaintext,
  listMcpTokens,
  mcpTokenRecordToInfo,
  revokeMcpToken,
  touchMcpTokenLastUsed,
} from "../../src/core/collab-sqlite-ops.js";
import { COLLAB_MIGRATIONS, COLLAB_SCHEMA_VERSION } from "../../src/core/collab-sqlite-schema.js";

/**
 * M18（collab.sqlite 2.0.0 → 2.1.0）`mcp_tokens` 升版与多命名令牌读写操作测试
 * （ADR-094 / R19 / 契约 06 §6.1 真身 DDL）：
 * - 新库直建 `last_used_at` 列并登记 `2.1.0` 迁移账；
 * - 旧 2.0.0 库（无 `last_used_at`）经 pragma 守卫原地无损升版，既有行 100% 存活；
 * - 签发只存 sha256 哈希（严禁明文落库）、Bearer 按 hash 查找、单独吊销、touch 最后使用时间。
 * 全部夹具跑 `os.tmpdir()`。
 */

const engines: CollabSqliteEngine[] = [];
const tmpDirs: string[] = [];

afterEach(() => {
  for (const engine of engines.splice(0)) {
    engine.close();
  }
  for (const dir of tmpDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function openEngine(vaultRealDir: string): CollabSqliteEngine {
  const engine = CollabSqliteEngine.open(vaultRealDir);
  engines.push(engine);
  return engine;
}

function mcpTokensColumns(engine: CollabSqliteEngine): string[] {
  return (engine.db.pragma("table_info(mcp_tokens)") as Array<{ name: string }>).map(
    (column) => column.name,
  );
}

describe("collab.sqlite 2.1.0 升版（M18 / mcp_tokens.last_used_at）", () => {
  it("creates fresh v2.3.0 databases with last_used_at and expires_at and records the migration row", () => {
    expect(COLLAB_SCHEMA_VERSION).toBe("2.3.0");
    expect(COLLAB_MIGRATIONS.map((migration) => migration.version)).toContain("2.1.0");
    expect(COLLAB_MIGRATIONS.map((migration) => migration.version)).toContain("2.2.0");
    const vault = createTempVault("cheeses-m18-collab-fresh-");
    tmpDirs.push(vault.dir);
    const engine = openEngine(vault.realDir);
    expect(mcpTokensColumns(engine)).toContain("last_used_at");
    expect(mcpTokensColumns(engine)).toContain("expires_at");
    const versions = engine.db
      .prepare("SELECT version FROM collab_schema_migrations ORDER BY version")
      .all() as Array<{ version: string }>;
    expect(versions.map((row) => row.version)).toContain("2.3.0");
  });

  it("upgrades a legacy 2.0.0 collab.sqlite in place without losing existing token rows", () => {
    const vault = createTempVault("cheeses-m18-collab-legacy-");
    tmpDirs.push(vault.dir);
    const collabPath = path.join(vault.realDir, ".cheeses", "collab.sqlite");
    fs.mkdirSync(path.dirname(collabPath), { recursive: true });
    const legacy = new Database(collabPath);
    try {
      // 旧 2.0.0 形态：mcp_tokens 无 last_used_at，迁移账仅 2.0.0
      legacy.exec(`
        CREATE TABLE collab_schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL);
        CREATE TABLE mcp_tokens (
          token_id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          token_hash TEXT NOT NULL UNIQUE,
          token_prefix TEXT NOT NULL,
          scoped_domain_ids_json TEXT NOT NULL DEFAULT '[]',
          created_by_user_id TEXT NOT NULL,
          revoked_at TEXT,
          created_at TEXT NOT NULL
        );
        INSERT INTO collab_schema_migrations (version, applied_at) VALUES ('2.0.0', '2026-01-01T00:00:00.000Z');
        INSERT INTO mcp_tokens (token_id, name, token_hash, token_prefix, scoped_domain_ids_json, created_by_user_id, revoked_at, created_at)
          VALUES ('legacy-token', '旧客户端', 'sha256:legacy', 'legacypr', '["d-1"]', 'user-1', NULL, '2026-01-01T00:00:00.000Z');
      `);
    } finally {
      legacy.close();
    }

    const engine = openEngine(vault.realDir);
    expect(mcpTokensColumns(engine)).toContain("last_used_at");
    const legacyRow = engine.db
      .prepare(
        "SELECT token_id, name, last_used_at FROM mcp_tokens WHERE token_id = 'legacy-token'",
      )
      .get() as { token_id: string; name: string; last_used_at: string | null };
    expect(legacyRow.name).toBe("旧客户端");
    expect(legacyRow.last_used_at).toBeNull();
    const versions = engine.db
      .prepare("SELECT version FROM collab_schema_migrations ORDER BY version")
      .all() as Array<{ version: string }>;
    expect(versions.map((row) => row.version)).toEqual(["2.0.0", "2.3.0"]);
    // 升版后旧行仍可经门面读取并正常吊销 / touch
    const record = getMcpTokenById(engine, "legacy-token");
    expect(record?.status).toBe("active");
    expect(record?.scoped_domain_ids).toEqual(["d-1"]);
    expect(revokeMcpToken(engine, "legacy-token")).toBe(true);
    expect(getMcpTokenById(engine, "legacy-token")?.status).toBe("revoked");
  });
});

describe("mcp_tokens 多命名令牌读写操作（Wave 2 token-registry 消费面）", () => {
  it("creates tokens storing only the sha256 hash (never plaintext) and returns one-time plaintext", () => {
    const vault = createTempVault("cheeses-m18-tokens-");
    tmpDirs.push(vault.dir);
    const engine = openEngine(vault.realDir);
    const created = createMcpToken(engine, {
      name: "只读客户端 A",
      scopedDomainIds: ["d-1", "d-2"],
      createdByUserId: "user-owner",
    });
    expect(created.token.length).toBeGreaterThan(20);
    expect(created.info.status).toBe("active");
    expect(created.info.last_used_at).toBeUndefined();

    // 库内只存哈希与前缀，明文绝不落库
    const row = engine.db
      .prepare("SELECT token_hash, token_prefix FROM mcp_tokens WHERE token_id = ?")
      .get(created.info.token_id) as { token_hash: string; token_prefix: string };
    expect(row.token_hash).toBe(hashMcpTokenPlaintext(created.token));
    expect(row.token_prefix).toBe(created.token.slice(0, 8));
    const plaintextHits = engine.db
      .prepare("SELECT COUNT(*) AS n FROM mcp_tokens WHERE token_hash = ?")
      .get(created.token) as { n: number };
    expect(plaintextHits.n).toBe(0);

    // 列表与脱敏投影：剥除哈希/前缀/创建者
    const records = listMcpTokens(engine);
    expect(records).toHaveLength(1);
    const info = mcpTokenRecordToInfo(records[0]!);
    expect(info).toEqual(created.info);
    expect("token_hash" in info).toBe(false);
    expect("token_prefix" in info).toBe(false);
  });

  it("finds only active tokens by hash and revokes one token without affecting others", () => {
    const vault = createTempVault("cheeses-m18-tokens-revoke-");
    tmpDirs.push(vault.dir);
    const engine = openEngine(vault.realDir);
    const tokenA = createMcpToken(engine, {
      name: "A",
      scopedDomainIds: ["d-1"],
      createdByUserId: "user-owner",
      tokenPlaintext: generateMcpTokenPlaintext(),
    });
    const tokenB = createMcpToken(engine, {
      name: "B",
      scopedDomainIds: ["d-2"],
      createdByUserId: "user-owner",
      tokenPlaintext: generateMcpTokenPlaintext(),
    });

    const hashA = hashMcpTokenPlaintext(tokenA.token);
    expect(findActiveMcpTokenByHash(engine, hashA)?.token_id).toBe(tokenA.info.token_id);
    expect(findActiveMcpTokenByHash(engine, "sha256:not-a-real-hash")).toBeNull();

    // touch 最后使用时间（仅 active 生效）
    touchMcpTokenLastUsed(engine, tokenA.info.token_id);
    expect(getMcpTokenById(engine, tokenA.info.token_id)?.last_used_at).not.toBeNull();
    expect(getMcpTokenById(engine, tokenB.info.token_id)?.last_used_at).toBeNull();

    // 单独吊销 A：B 完全不受影响；重复吊销幂等返 false；吊销后按 hash 查不到
    expect(revokeMcpToken(engine, tokenA.info.token_id)).toBe(true);
    expect(revokeMcpToken(engine, tokenA.info.token_id)).toBe(false);
    expect(findActiveMcpTokenByHash(engine, hashA)).toBeNull();
    expect(findActiveMcpTokenByHash(engine, hashMcpTokenPlaintext(tokenB.token))?.token_id).toBe(
      tokenB.info.token_id,
    );
    expect(getMcpTokenById(engine, tokenB.info.token_id)?.status).toBe("active");
    // 吊销后 touch 不复活/不刷新
    touchMcpTokenLastUsed(engine, tokenA.info.token_id);
    expect(getMcpTokenById(engine, tokenA.info.token_id)?.status).toBe("revoked");
    expect(revokeMcpToken(engine, "missing-token-id")).toBe(false);
  });
});
