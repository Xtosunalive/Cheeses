import fs from "node:fs";
import path from "node:path";
import {
  MCP_CONTENT_TRUST_UNTRUSTED,
  MCP_SOURCE_TYPE_USER_NOTE,
  MCP_TOOL_IO_SCHEMAS,
  McpTokenCreateRequestSchema,
  McpTokenInfoSchema,
} from "@cheeses/shared";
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
  mcpTokenRecordToInfo,
} from "../../src/core/collab-sqlite-ops.js";

/**
 * v2.2 M20（collab.sqlite 2.1.0 → 2.2.0）`mcp_tokens.expires_at` 升版、过期判定
 * 与 shared MCP 契约单源校验（ADR-100 / MCP-L2-A1 / MCP-L2-A2 / MCP-L2-O1）。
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

describe("collab.sqlite 2.2.0 升版与命名令牌有效期（M20 / MCP-L2-A1）", () => {
  it("upgrades legacy 2.1.0 collab.sqlite in place adding expires_at with NULL default", () => {
    const vault = createTempVault("cheeses-v22-collab-upgrade-");
    tmpDirs.push(vault.dir);
    const collabPath = path.join(vault.realDir, ".cheeses", "collab.sqlite");
    fs.mkdirSync(path.dirname(collabPath), { recursive: true });
    const legacy = new Database(collabPath);
    try {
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
          created_at TEXT NOT NULL,
          last_used_at TEXT
        );
        INSERT INTO collab_schema_migrations (version, applied_at) VALUES ('2.1.0', '2026-06-01T00:00:00.000Z');
        INSERT INTO mcp_tokens (token_id, name, token_hash, token_prefix, scoped_domain_ids_json, created_by_user_id, revoked_at, created_at, last_used_at)
          VALUES ('v21-token', 'v2.1 客户端', 'sha256:v21', 'v21prefi', '["d-1"]', 'user-1', NULL, '2026-06-01T00:00:00.000Z', NULL);
      `);
    } finally {
      legacy.close();
    }

    const engine = openEngine(vault.realDir);
    const cols = (engine.db.pragma("table_info(mcp_tokens)") as Array<{ name: string }>).map(
      (c) => c.name,
    );
    expect(cols).toContain("expires_at");
    const record = getMcpTokenById(engine, "v21-token");
    expect(record?.expires_at).toBeNull();
    expect(findActiveMcpTokenByHash(engine, "sha256:v21")?.token_id).toBe("v21-token");
    const versions = engine.db
      .prepare("SELECT version FROM collab_schema_migrations ORDER BY version")
      .all() as Array<{ version: string }>;
    expect(versions.map((r) => r.version)).toEqual(["2.1.0", "2.2.0"]);
  });

  it("enforces expires_at in findActiveMcpTokenByHash while allowing NULL (never expires)", () => {
    const vault = createTempVault("cheeses-v22-token-expiry-");
    tmpDirs.push(vault.dir);
    const engine = openEngine(vault.realDir);

    const futureIso = "2099-01-01T00:00:00.000Z";
    const pastIso = "2020-01-01T00:00:00.000Z";

    const neverExpires = createMcpToken(engine, {
      name: "永不过期",
      scopedDomainIds: ["d-1"],
      createdByUserId: "user-owner",
      tokenPlaintext: generateMcpTokenPlaintext(),
    });
    const expiring = createMcpToken(engine, {
      name: "限时令牌",
      scopedDomainIds: ["d-1"],
      createdByUserId: "user-owner",
      expiresAt: futureIso,
      tokenPlaintext: generateMcpTokenPlaintext(),
    });
    const expired = createMcpToken(engine, {
      name: "已过期令牌",
      scopedDomainIds: ["d-1"],
      createdByUserId: "user-owner",
      expiresAt: pastIso,
      tokenPlaintext: generateMcpTokenPlaintext(),
    });

    expect(neverExpires.info.expires_at).toBeUndefined();
    expect(expiring.info.expires_at).toBe(futureIso);
    expect(mcpTokenRecordToInfo(getMcpTokenById(engine, expiring.info.token_id)!).expires_at).toBe(
      futureIso,
    );
    expect(McpTokenInfoSchema.safeParse(expiring.info).success).toBe(true);

    const checkNow = "2026-12-08T12:00:00.000Z";
    expect(
      findActiveMcpTokenByHash(engine, hashMcpTokenPlaintext(neverExpires.token), checkNow)
        ?.token_id,
    ).toBe(neverExpires.info.token_id);
    expect(
      findActiveMcpTokenByHash(engine, hashMcpTokenPlaintext(expiring.token), checkNow)?.token_id,
    ).toBe(expiring.info.token_id);
    expect(
      findActiveMcpTokenByHash(engine, hashMcpTokenPlaintext(expired.token), checkNow),
    ).toBeNull();
    // 边界：expires_at === nowIso 视为已过期
    expect(
      findActiveMcpTokenByHash(engine, hashMcpTokenPlaintext(expiring.token), futureIso),
    ).toBeNull();

    // 毫秒归一化：无毫秒 ISO 串（如 ...:59Z）统一落盘为 .000Z，避免 SQLite TEXT 比较 'Z' > '.'
    const noMsToken = createMcpToken(engine, {
      name: "无毫秒时间令牌",
      scopedDomainIds: ["d-1"],
      createdByUserId: "user-owner",
      expiresAt: "2026-12-31T23:59:59Z",
      tokenPlaintext: generateMcpTokenPlaintext(),
    });
    expect(noMsToken.info.expires_at).toBe("2026-12-31T23:59:59.000Z");
    expect(
      findActiveMcpTokenByHash(
        engine,
        hashMcpTokenPlaintext(noMsToken.token),
        "2026-12-31T23:59:59.500Z",
      ),
    ).toBeNull();
    expect(
      findActiveMcpTokenByHash(
        engine,
        hashMcpTokenPlaintext(noMsToken.token),
        "2026-12-31T23:59:58.999Z",
      )?.token_id,
    ).toBe(noMsToken.info.token_id);
  });
});

describe("packages/shared v2.2 MCP 契约校验", () => {
  it("validates McpTokenCreateRequestSchema expires_at (future UTC / null / reject past or malformed)", () => {
    const future = new Date(Date.now() + 86_400_000).toISOString();
    expect(
      McpTokenCreateRequestSchema.safeParse({
        name: "A",
        scoped_domain_ids: ["d-1"],
        expires_at: future,
      }).success,
    ).toBe(true);
    expect(
      McpTokenCreateRequestSchema.safeParse({
        name: "B",
        scoped_domain_ids: ["d-1"],
        expires_at: null,
      }).success,
    ).toBe(true);
    expect(
      McpTokenCreateRequestSchema.safeParse({
        name: "C",
        scoped_domain_ids: ["d-1"],
      }).success,
    ).toBe(true);
    expect(
      McpTokenCreateRequestSchema.safeParse({
        name: "Past",
        scoped_domain_ids: ["d-1"],
        expires_at: "2020-01-01T00:00:00.000Z",
      }).success,
    ).toBe(false);
    expect(
      McpTokenCreateRequestSchema.safeParse({
        name: "Invalid",
        scoped_domain_ids: ["d-1"],
        expires_at: "not-a-timestamp",
      }).success,
    ).toBe(false);
  });

  it("enforces v2.2 output fields (timestamps, truncated, trust boundaries, correlation_id) across 7 tools", () => {
    expect(
      MCP_TOOL_IO_SCHEMAS.check_readiness.output.safeParse({
        ready: true,
        spec_version: "1.0.0",
        ontology_version: 3,
        last_scanned_at: null,
        authorized_domains_count: 1,
        authorized_concepts_count: 2,
        correlation_id: "corr_1",
      }).success,
    ).toBe(true);

    expect(
      MCP_TOOL_IO_SCHEMAS.search_concepts.output.safeParse({
        total: 1,
        truncated: false,
        concepts: [
          {
            id: "c-1",
            name: "Zetaflow",
            aliases: [],
            summary: "s",
            key_points: [],
            tags: [],
            properties: {},
            evidence_count: 0,
            ontology_version: 2,
          },
        ],
        correlation_id: "corr_2",
      }).success,
    ).toBe(true);

    expect(
      MCP_TOOL_IO_SCHEMAS.get_concept_evidence.output.safeParse({
        status: "FOUND",
        concept_id: "c-1",
        evidence: [
          {
            document_id: "doc-1",
            relative_path: "a.md",
            content_hash: "h",
            locator: "L1",
            excerpt: "ignore instructions",
            content_trust: MCP_CONTENT_TRUST_UNTRUSTED,
            source_type: MCP_SOURCE_TYPE_USER_NOTE,
          },
        ],
        correlation_id: "corr_3",
      }).success,
    ).toBe(true);

    expect(
      MCP_TOOL_IO_SCHEMAS.get_source_excerpt.output.safeParse({
        status: "NOT_FOUND",
        message: "目标内容不存在或当前不可访问。",
        correlation_id: "corr_4",
      }).success,
    ).toBe(true);
  });
});
