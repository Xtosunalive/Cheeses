import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { describe, expect, it, vi } from "vitest";
import { closeSqliteHandlesInDir, createTempVault } from "../../../../vitest.setup.js";
import { createApp } from "../../src/app.js";
import { createMcpStdioPassageManager } from "../../src/boot/mcp-stdio-services.js";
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

// 在连接尚未关闭时复制，模拟上次进程退出后留下未检查点的真实 WAL。
function walFixture(damaged: boolean) {
  const source = fixture();
  const target = fixture();
  const live = VectorsSqliteEngine.open(source.realDir);
  try {
    live.db.pragma("wal_checkpoint(TRUNCATE)");
    const pageSize = live.db.pragma("page_size", { simple: true }) as number;
    const rootPage = live.db
      .prepare("SELECT rootpage FROM sqlite_master WHERE name = 'passage_embeddings'")
      .pluck()
      .get() as number;
    live.db.exec(
      "CREATE TABLE writes_in_wal (value TEXT); INSERT INTO writes_in_wal VALUES ('kept')",
    );
    for (const suffix of ["", "-wal"]) fs.copyFileSync(source.file + suffix, target.file + suffix);
    if (damaged) {
      const bytes = fs.readFileSync(target.file);
      bytes[(rootPage - 1) * pageSize] = 0xff;
      fs.writeFileSync(target.file, bytes);
    }
  } finally {
    live.close();
  }
  return target;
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
  it.each([true, false])("只读检查保留真实 WAL 和主库原件，内部页损坏=%s", (damaged) => {
    const { file, realDir, cheesesDir, backups } = walFixture(damaged);
    const original = fs.readFileSync(file);
    const wal = fs.readFileSync(`${file}-wal`);
    expect(wal.length).toBeGreaterThan(32);
    const files = fs.readdirSync(cheesesDir);
    const reader = VectorsSqliteEngine.openReadOnly(realDir);
    try {
      if (damaged) expect(reader).toBeNull();
      else {
        expect(reader?.isReadOnly()).toBe(true);
        expect(reader?.db.prepare("SELECT value FROM writes_in_wal").pluck().get()).toBe("kept");
      }
    } finally {
      reader?.close();
    }
    expect(fs.readdirSync(cheesesDir)).toEqual(files);
    expect(fs.readFileSync(file)).toEqual(original);
    expect(fs.readFileSync(`${file}-wal`)).toEqual(wal);
    const writable = VectorsSqliteEngine.open(realDir);
    try {
      expect(writable.db.pragma("quick_check", { simple: true })).toBe("ok");
      if (damaged) {
        expect(backups()).toHaveLength(1);
        const backup = path.join(cheesesDir, backups()[0]!, "vectors.sqlite");
        expect(fs.readFileSync(backup)).toEqual(original);
        expect(fs.readFileSync(`${backup}-wal`)).toEqual(wal);
      } else {
        expect(backups()).toHaveLength(0);
        expect(writable.db.prepare("SELECT value FROM writes_in_wal").pluck().get()).toBe("kept");
      }
    } finally {
      writable.close();
    }
  });

  it("内部页损坏且隔离受阻时恢复真实 WAL 和原件", () => {
    const { file, realDir, backups } = walFixture(true);
    const original = fs.readFileSync(file);
    const wal = fs.readFileSync(`${file}-wal`);
    fs.mkdirSync(`${file}-shm`);
    expect(() => VectorsSqliteEngine.open(realDir)).toThrow();
    expect(fs.readFileSync(file)).toEqual(original);
    expect(fs.readFileSync(`${file}-wal`)).toEqual(wal);
    expect(backups()).toEqual([]);
  });

  it.each(["库变更", "强制刷新"])("MCP %s失败保留原连接，文件不再变化也可重试", (reason) => {
    const { realDir, file } = fixture();
    const { services } = createApp({ libraryRealDir: realDir, watcherEnabled: false });
    const { store, collab, localSecurity } = services;
    const open = vi.spyOn(VectorsSqliteEngine, "openReadOnly");
    try {
      const manager = createMcpStdioPassageManager({
        libraryRealDir: realDir,
        store,
        collab,
        localSecurity,
      });
      const previous = manager.current;
      const oldReader = open.mock.results[0]?.value as VectorsSqliteEngine;
      expect(oldReader.isClosed()).toBe(false);
      if (reason === "库变更") fs.utimesSync(file, 12345, 12345);
      open.mockImplementationOnce(() => {
        throw Object.assign(new Error("no space"), { code: "ENOSPC" });
      });
      expect(() => manager.refreshIfNeeded(localSecurity, reason === "强制刷新")).toThrow(
        "no space",
      );
      expect(manager.current).toBe(previous);
      expect(oldReader.isClosed()).toBe(false);
      const refreshed = manager.refreshIfNeeded(localSecurity);
      expect(refreshed).not.toBeNull();
      expect(manager.current).toBe(refreshed);
      expect(oldReader.isClosed()).toBe(true);
      expect(manager.refreshIfNeeded(localSecurity)).toBeNull();
      expect(open).toHaveBeenCalledTimes(3);
    } finally {
      open.mockRestore();
      services.embeddingQueue.dispose();
      closeSqliteHandlesInDir(realDir);
    }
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
