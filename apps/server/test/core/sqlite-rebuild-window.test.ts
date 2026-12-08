import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { normalizeTerm } from "@cheeses/shared";
import { afterEach, describe, expect, it } from "vitest";
import { SqliteFtsReadModelStore } from "../../src/core/sqlite-store.js";

/** 候选列表投影按「证据文档存在性」过滤（契约 06 §5.1 / ADR-071 隔离口径）：
 * 窗口读测前须注册证据文档，使列表投影与详情读同口径可见。 */
function registerEvidenceDoc(
  store: SqliteFtsReadModelStore,
  docId: string,
  relativePath: string,
): void {
  store.setRuntimeDocument({
    document: {
      id: docId,
      relative_path: relativePath,
      title: "窗口证据文档",
      content_hash: `sha256:${"a".repeat(64)}`,
      acknowledged_hash: `sha256:${"a".repeat(64)}`,
      status: "synced",
      source_root: "default",
      mount_status: "mounted",
      excluded_by_blacklist: false,
      ingested_at: new Date().toISOString(),
      acknowledged_at: new Date().toISOString(),
    },
    wikilinks: [],
  });
}

/**
 * 扫盘重建窗口原子替换回归（v2.1 M19 / `ADR-097`，契约 06 §5.3）：
 * - 重建（`rebuildFromDisk`）不清空 wikilink 候选——SQLite 行与内存镜像全程保留，
 *   模拟「① 重建 → ② sources.yaml 让出事件循环 → ③ 重发现」时序中窗口期并发读
 *   候选详情 / 列表 0 次 404（ADR-097 缺陷现场：窗口内 462/480 次 404）；
 * - 重发现（`setPendingConcepts`）在同一事务内差量原子替换：重发现集外 wikilink 行
 *   同事务清除、`llm_discovery / manual_selection` 零触碰，最终状态与旧「清空重扫」一致。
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-rebuild-window-"));
  tmpDirs.push(dir);
  return fs.realpathSync(dir);
}

function wikilinkCandidate(name: string, docId: string, locator: string) {
  return {
    pending_key: normalizeTerm(name),
    origin: "wikilink" as const,
    name,
    certification: "pending" as const,
    evidence: [
      {
        document_id: docId,
        relative_path: "notes/window.md",
        content_hash: `sha256:${"a".repeat(64)}`,
        locator,
        excerpt: `${name} 原文摘录`,
      },
    ],
  };
}

describe("扫盘重建窗口原子替换（契约 06 §5.3 / ADR-097）", () => {
  it("重建不清空 wikilink 候选：SQLite 行与内存镜像全程保留", async () => {
    const store = new SqliteFtsReadModelStore(makeVault());
    openStores.push(store);
    await store.rebuildFromDisk();

    store.upsertPendingConcept(wikilinkCandidate("窗口候选", "doc-1", "L2"));
    store.upsertPendingConcept({
      ...wikilinkCandidate("另窗口候选", "doc-1", "L6"),
      origin: "llm_discovery",
    } as Parameters<typeof store.upsertPendingConcept>[0]);

    await store.rebuildFromDisk();

    expect(store.getPendingConcept(normalizeTerm("窗口候选"))).toBeDefined();
    expect(store.getPendingConcept(normalizeTerm("另窗口候选"))).toBeDefined();
    const rows = store.listAllPendingRows();
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => row.origin === "wikilink" || row.origin === "llm_discovery")).toBe(
      true,
    );
  });

  it("重建→窗口→重发现时序中并发读候选 0 次 404、列表不缺失", async () => {
    const store = new SqliteFtsReadModelStore(makeVault());
    openStores.push(store);
    await store.rebuildFromDisk();
    store.upsertPendingConcept(wikilinkCandidate("并发候选", "doc-2", "L3"));

    // 模拟 scanLibraryCore 时序：① rebuildFromDisk → ② sources.yaml 异步写让出事件循环
    // → ③ refreshDiscoveryForAllActiveDocuments 原子替换。窗口期内并发读必须全部命中。
    await store.rebuildFromDisk();
    registerEvidenceDoc(store, "doc-2", "notes/window.md");
    let detailMisses = 0;
    let listMisses = 0;
    const readers = Array.from({ length: 50 }, async () => {
      await new Promise((resolve) => setTimeout(resolve, 1));
      if (!store.getPendingConcept(normalizeTerm("并发候选"))) {
        detailMisses += 1;
      }
      if (store.listPendingConcepts().length === 0) {
        listMisses += 1;
      }
    });
    // 与读者并发推进「窗口」：await 让出事件循环后再进入重发现。
    await (async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      await Promise.resolve();
    })();
    await Promise.all(readers);
    store.setPendingConcepts([wikilinkCandidate("并发候选", "doc-2", "L3")]);

    expect(detailMisses).toBe(0);
    expect(listMisses).toBe(0);
    expect(store.getPendingConcept(normalizeTerm("并发候选"))).toBeDefined();
  });

  it("重发现单事务差量替换：消失行清除、重发现行回插、llm/manual 零触碰", async () => {
    const store = new SqliteFtsReadModelStore(makeVault());
    openStores.push(store);
    await store.rebuildFromDisk();

    store.upsertPendingConcept(wikilinkCandidate("保留候选", "doc-3", "L1"));
    store.upsertPendingConcept(wikilinkCandidate("消失候选", "doc-3", "L9"));
    store.upsertPendingConcept({
      ...wikilinkCandidate("LLM草稿候选", "doc-3", "L12"),
      origin: "llm_discovery",
    } as Parameters<typeof store.upsertPendingConcept>[0]);
    store.upsertPendingConcept({
      ...wikilinkCandidate("手动暂存候选", "doc-3", "L15"),
      origin: "manual_selection",
    } as Parameters<typeof store.upsertPendingConcept>[0]);

    // 重发现集仅含「保留候选」+ 新发现的「新发现候选」；「消失候选」不在集内。
    store.setPendingConcepts([
      wikilinkCandidate("保留候选", "doc-3", "L1"),
      wikilinkCandidate("新发现候选", "doc-3", "L18"),
    ]);

    const keys = new Set(store.listAllPendingRows().map((row) => row.pending_key));
    expect(keys.has(normalizeTerm("保留候选"))).toBe(true);
    expect(keys.has(normalizeTerm("新发现候选"))).toBe(true);
    expect(keys.has(normalizeTerm("消失候选"))).toBe(false);
    expect(keys.has(normalizeTerm("LLM草稿候选"))).toBe(true);
    expect(keys.has(normalizeTerm("手动暂存候选"))).toBe(true);
    expect(store.listAllPendingRows()).toHaveLength(4);
  });
});
