import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { createTempVault } from "../../../../../vitest.setup.js";
import { createApp } from "../../../src/app.js";
import { SqliteFtsReadModelStore } from "../../../src/core/sqlite-store.js";
import type {
  CleanupItem,
  CleanupKind,
  CleanupScanOptions,
} from "../../../src/domains/assist/index.js";
import { STALE_UPDATED_DAYS, scanCleanupItems } from "../../../src/domains/assist/index.js";

/**
 * v3.0 M24 工程卫生归位：清洁度扫描器 5 类判定单测（AC-R2-12，M23 时暂存于
 * `dedupe-detector.test.ts`，现归位独立文件与被测模块 `cleanup-scanner.ts` 同名同址）。
 */

function closeStore(store: ReturnType<typeof createApp>["services"]["store"]): void {
  if (store instanceof SqliteFtsReadModelStore) {
    store.close();
  }
}

describe("scanCleanupItems 清洁度扫描（AC-R2-12，零模型调用）", () => {
  it("missing_summary / missing_evidence / isolated_node / stale_updated 判定", async () => {
    const vault = createTempVault("cheeses-assist-cleanup-");
    const { services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    // 简介 / 证据空缺属落盘后漂移态，这里以内存投影模拟（扫描器只读 store，不重读磁盘）
    const emptyCreated = await services.command.createConcept({
      name: "空概念",
      summary: "占位简介（内存投影中置空）。",
      key_points: ["要点一"],
      aliases: [],
      tags: [],
      properties: {},
      allow_duplicate_name: true,
    });
    const emptyRuntime = services.store.getConceptById(emptyCreated.concept.id)!;
    services.store.setRuntimeConcept({
      ...emptyRuntime,
      concept: { ...emptyRuntime.concept, summary: "", evidence: [] },
    });
    const empty = { concept: { ...emptyRuntime.concept, summary: "", evidence: [] } };
    const a = await services.command.createConcept({
      name: "概念甲",
      summary: "甲的简介。",
      key_points: ["要点一"],
      aliases: [],
      tags: [],
      properties: {},
      allow_duplicate_name: true,
    });
    const b = await services.command.createConcept({
      name: "概念乙",
      summary: "乙的简介。",
      key_points: ["要点一"],
      aliases: [],
      tags: [],
      properties: {},
      allow_duplicate_name: true,
    });
    const c = await services.command.createConcept({
      name: "概念丙",
      summary: "丙的简介。",
      key_points: ["要点一"],
      aliases: [],
      tags: [],
      properties: {},
      allow_duplicate_name: true,
    });
    // 主分量：甲-乙；丙为孤立点
    await services.command.createRelation({
      source_id: a.concept.id,
      target_id: b.concept.id,
      relation_type: "RELATED_TO",
      rationale: "镜像单测显式关联。",
      evidence: [],
    });

    const items: CleanupItem[] = scanCleanupItems(services.store, {
      now: new Date("2020-01-01T00:00:00Z"),
    });
    const kindsOf = (conceptId: string): CleanupKind[] =>
      items.filter((item) => item.concept_id === conceptId).map((item) => item.kind);
    expect(kindsOf(empty.concept.id)).toEqual(
      expect.arrayContaining(["missing_summary", "missing_evidence", "isolated_node"]),
    );
    expect(kindsOf(a.concept.id)).toContain("missing_evidence");
    expect(kindsOf(c.concept.id)).toContain("isolated_node");
    // 甲-乙构成唯一 size=2 分量即主分量 → 不产 isolated_subgraph
    expect(items.filter((item) => item.kind === "isolated_subgraph")).toHaveLength(0);

    // stale_updated：概念页 mtime 早于注入 now 默认阈值（STALE_UPDATED_DAYS=90）以上
    const staleOptions: CleanupScanOptions = {
      now: new Date(Date.now() + (STALE_UPDATED_DAYS + 10) * 24 * 60 * 60 * 1000),
      libraryRealDir: vault.realDir,
    };
    const staleItems = scanCleanupItems(services.store, staleOptions);
    expect(staleItems.some((item) => item.kind === "stale_updated")).toBe(true);
    closeStore(services.store);
    vault.cleanup();
  });

  it("碎片子图：size=1 孤立点与 size≥2 碎片严格互斥，主分量不上报", async () => {
    const vault = createTempVault("cheeses-assist-cleanup-sub-");
    const { services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    const ids: string[] = [];
    for (const name of ["节点一", "节点二", "节点三", "节点四", "节点五"]) {
      const created = await services.command.createConcept({
        name,
        summary: `${name}的简介。`,
        key_points: ["要点一"],
        aliases: [],
        tags: [],
        properties: {},
        allow_duplicate_name: true,
      });
      ids.push(created.concept.id);
    }
    // 主分量：一-二-三；碎片：四-五（size=2）
    await services.command.createRelation({
      source_id: ids[0]!,
      target_id: ids[1]!,
      relation_type: "RELATED_TO",
      rationale: "主分量边一。",
      evidence: [],
    });
    await services.command.createRelation({
      source_id: ids[1]!,
      target_id: ids[2]!,
      relation_type: "RELATED_TO",
      rationale: "主分量边二。",
      evidence: [],
    });
    await services.command.createRelation({
      source_id: ids[3]!,
      target_id: ids[4]!,
      relation_type: "RELATED_TO",
      rationale: "碎片分量边。",
      evidence: [],
    });

    const items = scanCleanupItems(services.store);
    const subgraphs = items.filter((item) => item.kind === "isolated_subgraph");
    expect(subgraphs).toHaveLength(1);
    expect([ids[3], ids[4]]).toContain(subgraphs[0]!.concept_id);
    expect(items.some((item) => item.kind === "isolated_node")).toBe(false);
    closeStore(services.store);
    vault.cleanup();
  });
});
