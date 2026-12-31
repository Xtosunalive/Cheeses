import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { closeSqliteHandlesInDir, createTempVault } from "../../../../vitest.setup.js";
import { createApp } from "../../src/app.js";
import { getVaultRuntimePaths } from "../../src/boot/sandbox.js";
import { VectorsSqliteEngine } from "../../src/core/vectors-sqlite-ops.js";
import { VectorsSummaryOps } from "../../src/core/vectors-summary-ops.js";

function fixture() {
  const { realDir } = createTempVault();
  const { cheesesDir, vectorsSqlitePath } = getVaultRuntimePaths(realDir);
  fs.mkdirSync(cheesesDir, { recursive: true });
  const backups = () =>
    fs.readdirSync(cheesesDir).filter((name) => name.startsWith("vectors.sqlite.corrupt-"));
  return { realDir, cheesesDir, file: vectorsSqlitePath, backups };
}

describe("vectors.sqlite 启动恢复", () => {
  it("坏库只读降级，可写启动隔离原件并恢复两类派生表，重启不重复隔离", () => {
    const { realDir, cheesesDir, file, backups } = fixture();
    const original = Buffer.alloc(4096, 65);
    fs.writeFileSync(file, original);
    const note = path.join(realDir, "source.md");
    fs.writeFileSync(note, "# 保留原文");
    const before = fs.readdirSync(cheesesDir);
    expect(VectorsSqliteEngine.openReadOnly(realDir)).toBeNull();
    expect(fs.readdirSync(cheesesDir)).toEqual(before);
    expect(fs.readFileSync(file)).toEqual(original);
    const { services } = createApp({ libraryRealDir: realDir, watcherEnabled: false });
    expect(services.vectors.countEmbeddings()).toBe(0);
    expect(
      services.vectors.db.prepare("SELECT COUNT(*) FROM passage_summaries").pluck().get(),
    ).toBe(0);
    expect(backups()).toHaveLength(1);
    expect(fs.readFileSync(path.join(cheesesDir, backups()[0]!, "vectors.sqlite"))).toEqual(
      original,
    );
    expect(fs.readFileSync(note, "utf8")).toBe("# 保留原文");
    services.embeddingQueue.dispose();
    closeSqliteHandlesInDir(realDir);
    VectorsSqliteEngine.open(realDir).close();
    expect(backups()).toHaveLength(1);
  });
  it("遇到 SQL 结构错误保留原库并抛错", () => {
    const { file, realDir, backups } = fixture();
    const db = new Database(file);
    db.exec("CREATE TABLE passage_embeddings (legacy TEXT)");
    db.close();
    expect(() => VectorsSqliteEngine.open(realDir)).toThrow(/no such column/);
    expect(backups()).toEqual([]);
    const check = new Database(file, { readonly: true });
    try {
      expect(check.prepare("SELECT legacy FROM passage_embeddings").all()).toEqual([]);
    } finally {
      check.close();
    }
  });
  it("隔离失败时回退已移动的日志文件，不覆盖原件", () => {
    const { file, realDir, backups } = fixture();
    fs.writeFileSync(file, "bad database");
    fs.writeFileSync(`${file}-wal`, "original log");
    fs.mkdirSync(`${file}-shm`);
    expect(() => VectorsSqliteEngine.open(realDir)).toThrow();
    expect(fs.readFileSync(file, "utf8")).toBe("bad database");
    expect(fs.readFileSync(`${file}-wal`, "utf8")).toBe("original log");
    expect(backups()).toEqual([]);
  });
  it("旧库重开只移除冗余索引，保留摘要，兼容重复打开", () => {
    const { realDir } = fixture();
    const vectors = VectorsSqliteEngine.open(realDir);
    const ops = new VectorsSummaryOps(vectors);
    ops.upsertSummary({
      passageId: "p",
      documentId: "d",
      contentHash: "h",
      passageHash: "h",
      startLine: 1,
      endLine: 2,
      modelId: "m",
      promptVer: "v1",
      piiPolicyHash: "old",
      l0Text: "保留",
      l1Facts: [],
      status: "ready",
    });
    vectors.db.exec(
      "CREATE INDEX idx_passage_summaries_content ON passage_summaries(content_hash)",
    );
    vectors.close();
    for (let i = 0; i < 2; i++) {
      const reopened = VectorsSqliteEngine.open(realDir);
      const summaries = new VectorsSummaryOps(reopened);
      expect(summaries.getLatestSummaryForPassage("p")?.l0_text).toBe("保留");
      expect(
        reopened.db
          .prepare("SELECT name FROM sqlite_master WHERE name='idx_passage_summaries_content'")
          .get(),
      ).toBeUndefined();
      reopened.close();
    }
  });
});
