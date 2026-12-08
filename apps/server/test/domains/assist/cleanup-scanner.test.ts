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
import {
  FAR_CLUSTER_HINT_CAP,
  STALE_UPDATED_DAYS,
  scanCleanupItems,
  scanFarClusterHints,
} from "../../../src/domains/assist/index.js";

/**
 * v3.0 M24 工程卫生归位：清洁度扫描器 5 类判定单测（AC-R2-12，M23 时暂存于
 * `dedupe-detector.test.ts`，现归位独立文件与被测模块 `cleanup-scanner.ts` 同名同址）。
 * v3.1 M25（ADR-104）补图谱只读洞察：独立分量投影与最大分量内远簇提示（graph-insights.ts）。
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

describe("AssistService 图谱只读洞察（v3.1 M25，ADR-104 / VAL-15，纯只读）", () => {
  async function createNamedConcept(
    services: ReturnType<typeof createApp>["services"],
    name: string,
  ) {
    return services.command.createConcept({
      name,
      summary: `${name}的图谱洞察镜像单测简介。`,
      key_points: ["要点一"],
      aliases: [],
      tags: [],
      properties: {},
      allow_duplicate_name: true,
    });
  }

  async function createChain(
    services: ReturnType<typeof createApp>["services"],
    names: readonly string[],
  ): Promise<string[]> {
    const ids: string[] = [];
    for (const name of names) {
      ids.push((await createNamedConcept(services, name)).concept.id);
    }
    for (let i = 0; i + 1 < ids.length; i++) {
      await services.command.createRelation({
        source_id: ids[i]!,
        target_id: ids[i + 1]!,
        relation_type: "RELATED_TO",
        rationale: "洞察链显式关联。",
        evidence: [],
      });
    }
    return ids;
  }

  it("分量投影：size 降序 + 最小 concept_id 升序排序、component_id 1 起序号、最大分量 is_largest", async () => {
    const vault = createTempVault("cheeses-assist-insights-components-");
    const { services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    const ids = await createChain(services, ["分量一", "分量二", "分量三"]);
    // 碎片对（size=2）与两个孤立点（size=1）
    const [fragA, fragB, soloA, soloB] = await Promise.all([
      createNamedConcept(services, "碎片甲"),
      createNamedConcept(services, "碎片乙"),
      createNamedConcept(services, "孤点甲"),
      createNamedConcept(services, "孤点乙"),
    ]);
    await services.command.createRelation({
      source_id: fragA.concept.id,
      target_id: fragB.concept.id,
      relation_type: "RELATED_TO",
      rationale: "碎片对显式关联。",
      evidence: [],
    });

    const components = services.assist.scanGraphComponents();
    expect(components.component_count).toBe(4);
    expect(components.largest_size).toBe(3);
    expect(components.components.map((component) => component.size)).toEqual([3, 2, 1, 1]);
    expect(components.components[0]).toMatchObject({
      component_id: 1,
      is_largest: true,
      concept_ids: [...ids].sort(),
    });
    expect(components.components[1]).toMatchObject({
      component_id: 2,
      is_largest: false,
      concept_ids: [fragA.concept.id, fragB.concept.id].sort(),
    });
    const soloIds = [soloA.concept.id, soloB.concept.id].sort();
    expect(components.components[2]).toMatchObject({
      component_id: 3,
      size: 1,
      is_largest: false,
    });
    expect(components.components[2]!.concept_ids[0]).toBe(soloIds[0]);
    expect(components.components[3]).toMatchObject({
      component_id: 4,
      size: 1,
      is_largest: false,
    });
    expect(components.components[3]!.concept_ids[0]).toBe(soloIds[1]);
    // 恰好一个分量 is_largest
    expect(components.components.filter((component) => component.is_largest)).toHaveLength(1);
    closeStore(services.store);
    vault.cleanup();
  });

  it("远簇提示：>4 跳才出（阈值内不出）、仅最大分量、确定性排序、cap 截断与 total 全量", async () => {
    const vault = createTempVault("cheeses-assist-insights-far-");
    const { services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    const ids = await createChain(services, [
      "远甲",
      "远乙",
      "远丙",
      "远丁",
      "远戊",
      "远己",
      "远庚",
      "远辛",
    ]);
    const isolated = await createNamedConcept(services, "远孤点");

    const hints = services.assist.scanFarClusterHints();
    expect(hints.threshold_hops).toBe(4);
    // 8 节点链中 shortest_path_hops > 4 的对恰 6 个（d=5:3、d=6:2、d=7:1），孤立点不参与
    expect(hints.total).toBe(6);
    expect(hints.items).toHaveLength(6);
    expect(hints.items.every((hint) => hint.shortest_path_hops >= 5)).toBe(true);
    expect(
      hints.items.every(
        (hint) =>
          hint.left_concept_id !== isolated.concept.id &&
          hint.right_concept_id !== isolated.concept.id,
      ),
    ).toBe(true);
    // 阈值内的对（如 d=4 的 1-5）不出
    expect(
      hints.items.some(
        (hint) =>
          new Set([hint.left_concept_id, hint.right_concept_id]).has(ids[0]!) &&
          new Set([hint.left_concept_id, hint.right_concept_id]).has(ids[4]!),
      ),
    ).toBe(false);
    // 排序：hops 降序 + (left_id, right_id) 升序
    const sortedKeys = hints.items.map((hint) => [
      -hint.shortest_path_hops,
      hint.left_concept_id,
      hint.right_concept_id,
    ]);
    const expectKeys = [...sortedKeys].sort((a, b) =>
      a[0]! !== b[0]!
        ? (a[0] as number) - (b[0] as number)
        : (a[1] as string).localeCompare(b[1] as string) ||
          (a[2] as string).localeCompare(b[2] as string),
    );
    expect(sortedKeys).toEqual(expectKeys);
    // 最远对（d=7）：链两端（left/right 方向随 id 序，不假设创建序）
    const farthest = hints.items[0]!;
    expect(farthest.shortest_path_hops).toBe(7);
    expect(new Set([farthest.left_concept_id, farthest.right_concept_id])).toEqual(
      new Set([ids[0], ids[7]]),
    );

    // cap 截断仅作用于 items，total 恒为截断前全量；缺省常量为 50
    expect(FAR_CLUSTER_HINT_CAP).toBe(50);
    const capped = scanFarClusterHints(services.store, 4, 3);
    expect(capped.items).toHaveLength(3);
    expect(capped.total).toBe(6);
    closeStore(services.store);
    vault.cleanup();
  });
});
