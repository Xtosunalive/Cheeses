import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { SCHEMA_VERSION } from "../../src/core/sqlite-schema.js";
import { SqliteFtsReadModelStore } from "../../src/core/sqlite-store.js";

/**
 * index.sqlite "2.0.0" → "2.1.0" 原地无损升版单测（v2.1 M19 / `ADR-099`，契约 06 §5.2/§6.1）：
 * - 旧 2.0.0 库（`ai_audit_logs` 无 `correlation_id` 列与串联索引）经启动健康检查
 *   pragma 守卫幂等补列 + 建索引，`schema_meta` 推进到 "2.1.0"；
 * - 运行态表（`ai_audit_logs / wiki_drafts / pending_concepts` 等）既有行 100% 存活；
 * - 升版后审计写入携带关联 ID、按关联 ID 过滤查询可用。
 * 全部夹具跑 `os.tmpdir()`。
 */

const openStores: SqliteFtsReadModelStore[] = [];
const tmpDirs: string[] = [];

afterEach(() => {
  for (const store of openStores.splice(0)) {
    store.close();
  }
  for (const dir of tmpDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeVault(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-upgrade-v20-"));
  tmpDirs.push(dir);
  return fs.realpathSync(dir);
}

function indexPath(vaultRealDir: string): string {
  return path.join(vaultRealDir, ".cheeses", "index.sqlite");
}

describe("index.sqlite 2.0.0 → 2.1.0 原地升版（契约 06 §6.1 / ADR-099）", () => {
  it("pragma 守卫补列 correlation_id + 串联索引，运行态行零丢失", async () => {
    const vault = makeVault();
    // ① 先用现版 DDL 建库并写入运行态行（含草稿与审计流水）。
    const store = new SqliteFtsReadModelStore(vault);
    openStores.push(store);
    store.appendAiAuditLog({
      category: "llm_call",
      operation: "discovery",
      actor: "LocalOwner",
      provider: "legacy.example",
      request_model: "",
      response_model: "",
      input_tokens: 1,
      output_tokens: 1,
      finish_reason: "stop",
      status: "ok",
      ref_ids: [],
      detail_summary: "升版前审计行",
      duration_ms: 5,
    });
    store.upsertWikiDraft({
      draft_id: "draft-legacy",
      concept_id: "c-legacy",
      run_id: "run-legacy",
      draft_markdown: "旧草稿正文",
      draft_sha256: `sha256:${"b".repeat(64)}`,
      base_file_sha256: `sha256:${"c".repeat(64)}`,
      suggested_mode: "fill",
      created_at: new Date().toISOString(),
    });
    store.close();
    openStores.pop();

    // ② 手工降级为 "2.0.0" 形态：摘 correlation_id 列与串联索引、schema_version 回写 2.0.0。
    const raw = new Database(indexPath(vault));
    raw.exec("DROP INDEX IF EXISTS idx_ai_audit_correlation");
    raw.exec("ALTER TABLE ai_audit_logs DROP COLUMN correlation_id");
    raw.prepare("UPDATE schema_meta SET value = '2.0.0' WHERE key = 'schema_version'").run();
    const columnsBefore = (
      raw.pragma("table_info('ai_audit_logs')") as Array<{ name: string }>
    ).map((column) => column.name);
    expect(columnsBefore).not.toContain("correlation_id");
    raw.close();

    // ③ 重新打开：prepareIndexForOpen 命中 UPGRADABLE "2.0.0" → 原地升版。
    const upgraded = new SqliteFtsReadModelStore(vault);
    openStores.push(upgraded);

    const check = new Database(indexPath(vault), { readonly: true });
    const versionRow = check
      .prepare("SELECT value FROM schema_meta WHERE key = 'schema_version'")
      .get() as { value: string };
    expect(versionRow.value).toBe(SCHEMA_VERSION);
    expect(SCHEMA_VERSION).toBe("3.6.0");
    const columnsAfter = (
      check.pragma("table_info('ai_audit_logs')") as Array<{ name: string }>
    ).map((column) => column.name);
    expect(columnsAfter).toContain("correlation_id");
    const indexRow = check
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_ai_audit_correlation'",
      )
      .get();
    expect(indexRow).toBeDefined();
    const auditCount = check.prepare("SELECT COUNT(*) AS n FROM ai_audit_logs").get() as {
      n: number;
    };
    expect(auditCount.n).toBe(1);
    const draftCount = check.prepare("SELECT COUNT(*) AS n FROM wiki_drafts").get() as {
      n: number;
    };
    expect(draftCount.n).toBe(1);
    check.close();

    // ④ 升版后功能可用：显式关联 ID 落库并可按其过滤回读。
    upgraded.appendAiAuditLog({
      category: "mcp_query",
      operation: "search_concepts",
      actor: "AIConsumer",
      provider: "mcp_stdio",
      request_model: "",
      response_model: "",
      input_tokens: null,
      output_tokens: null,
      finish_reason: "",
      correlation_id: "corr_upgrade",
      status: "ok",
      ref_ids: [],
      detail_summary: "升版后审计行",
      duration_ms: 1,
    });
    const filtered = upgraded.listRecentAuditLogs(50, "corr_upgrade");
    expect(filtered).toHaveLength(1);
    expect(filtered[0]?.correlation_id).toBe("corr_upgrade");
  });
});
