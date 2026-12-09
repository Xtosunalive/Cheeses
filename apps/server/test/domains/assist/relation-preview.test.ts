import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { CheesesError } from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import { createTempVault } from "../../../../../vitest.setup.js";
import { createApp } from "../../../src/app.js";
import { SqliteFtsReadModelStore } from "../../../src/core/sqlite-store.js";

/**
 * v3.1 M25 多跳影响预览独立镜像单测（ADR-104 / VAL-15，与 relation-suggester.test.ts 拆分
 * 同址被测模块 relation-preview.ts）：2–3 跳 BFS、含环 visited 截断、4+ 跳 truncated、
 * repointed 清单、端点 404、relation_type 不参与 BFS 语义，以及全程 0 写副作用
 * （真身库目录文件哈希前后一致，镜像仓内 pre-file-sha256 手法）。
 */

function closeStore(store: ReturnType<typeof createApp>["services"]["store"]): void {
  if (store instanceof SqliteFtsReadModelStore) {
    store.close();
  }
}

async function createNamedConcept(
  services: ReturnType<typeof createApp>["services"],
  name: string,
) {
  return services.command.createConcept({
    name,
    summary: `${name}的多跳预览镜像单测简介。`,
    key_points: ["要点一"],
    aliases: [],
    tags: [],
    properties: {},
    allow_duplicate_name: true,
  });
}

function relationInput(sourceId: string, targetId: string, rationale: string) {
  return {
    source_id: sourceId,
    target_id: targetId,
    relation_type: "RELATED_TO",
    rationale,
    evidence: [],
  };
}

/** 真身库目录指纹：递归哈希全部文件（排除派生 SQLite / 本机运行态），镜像 pre-file-sha256 手法。 */
function vaultFingerprint(realDir: string): string {
  const SKIP_DIRS = new Set([".cheeses", ".git", ".obsidian"]);
  const entries: string[] = [];
  const walk = (dir: string): void => {
    for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, item.name);
      const rel = path.relative(realDir, abs);
      if (item.isDirectory()) {
        if (!SKIP_DIRS.has(item.name)) walk(abs);
        continue;
      }
      if (item.name.endsWith(".sqlite") || item.name.includes(".sqlite-")) continue;
      const digest = crypto.createHash("sha256").update(fs.readFileSync(abs)).digest("hex");
      entries.push(`${rel}:${digest}`);
    }
  };
  walk(realDir);
  return entries.sort().join("\n");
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
    await services.command.createRelation(relationInput(ids[i]!, ids[i + 1]!, `${i}段显式链。`));
  }
  return ids;
}

describe("buildRelationImpactPreview 多跳影响预览（v3.1 M25，纯只读 0 写副作用）", () => {
  it("2 跳链：端点对 (A,C) 在 A-B-C 下 affected=B（hop1）、hop_distribution 覆盖 1..2、不截断", async () => {
    const vault = createTempVault("cheeses-assist-impact-2hop-");
    const { services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    const [a, , c] = (await createChain(services, ["链甲", "链乙", "链丙"])) as [
      string,
      string,
      string,
    ];

    const preview = services.assist.previewRelationImpact({
      source_id: a,
      target_id: c,
      relation_type: "RELATED_TO",
      max_hops: 2,
    });
    expect(preview.affected_nodes).toHaveLength(1);
    expect(preview.affected_nodes[0]).toMatchObject({ hop: 1 });
    expect(preview.hop_distribution).toEqual([
      { hop: 1, count: 1 },
      { hop: 2, count: 0 },
    ]);
    expect(preview.truncated).toBe(false);
    // 端点本身（hop 0）不出现在下游受影响清单
    const affectedIds = preview.affected_nodes.map((node) => node.concept_id);
    expect(affectedIds).not.toContain(a);
    expect(affectedIds).not.toContain(c);
    closeStore(services.store);
    vault.cleanup();
  });

  it("3 跳链：max_hops=3 时 A-B1-B2-B3-B4 的 B2 落 hop2，双根 BFS 距离取最短", async () => {
    const vault = createTempVault("cheeses-assist-impact-3hop-");
    const { services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    const ids = await createChain(services, ["三跳甲", "三跳乙", "三跳丙", "三跳丁", "三跳戊"]);
    const [a, b1, b2, b3, b4] = ids as [string, string, string, string, string];

    const preview = services.assist.previewRelationImpact({
      source_id: a,
      target_id: b4,
      relation_type: "RELATED_TO",
      max_hops: 3,
    });
    const hopOf = new Map(preview.affected_nodes.map((node) => [node.concept_id, node.hop]));
    expect(hopOf.get(b1)).toBe(1);
    expect(hopOf.get(b3)).toBe(1);
    expect(hopOf.get(b2)).toBe(2);
    expect(preview.affected_nodes).toHaveLength(3);
    // 排序：hop 升序 + concept_id 升序
    const hopsInOrder = preview.affected_nodes.map((node) => node.hop);
    expect([...hopsInOrder].sort((x, y) => x - y)).toEqual(hopsInOrder);
    expect(preview.hop_distribution).toEqual([
      { hop: 1, count: 2 },
      { hop: 2, count: 1 },
      { hop: 3, count: 0 },
    ]);
    expect(preview.truncated).toBe(false);
    closeStore(services.store);
    vault.cleanup();
  });

  it("含环图：显式 visited 截断（三角环 / 四环）BFS 不爆炸、端点不重入", async () => {
    const vault = createTempVault("cheeses-assist-impact-cycle-");
    const { services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    const [a, b, c, d] = (await createChain(services, ["环甲", "环乙", "环丙", "环丁"])) as [
      string,
      string,
      string,
      string,
    ];
    // 三角环 A-B-C-A + 四环补边 C-D-A
    await services.command.createRelation(relationInput(c, a, "三角环闭合。"));
    await services.command.createRelation(relationInput(d, a, "四环闭合。"));

    const preview = services.assist.previewRelationImpact({
      source_id: a,
      target_id: c,
      relation_type: "RELATED_TO",
      max_hops: 3,
    });
    const affectedIds = preview.affected_nodes.map((node) => node.concept_id);
    // A/C 为根（hop 0，预置 visited）→ 不重入；仅 B、D 两个下游
    expect(affectedIds.sort()).toEqual([b, d].sort());
    expect(affectedIds).not.toContain(a);
    expect(affectedIds).not.toContain(c);
    expect(preview.truncated).toBe(false);
    closeStore(services.store);
    vault.cleanup();
  });

  it("4+ 跳截断：7 节点链 max_hops=2 时中段未展开 → truncated=true；max_hops=3 → false", async () => {
    const vault = createTempVault("cheeses-assist-impact-truncated-");
    const { services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    const ids = await createChain(services, [
      "截甲",
      "截乙",
      "截丙",
      "截丁",
      "截戊",
      "截己",
      "截庚",
    ]);
    const a = ids[0]!;
    const g = ids[6]!;

    const capped = services.assist.previewRelationImpact({
      source_id: a,
      target_id: g,
      relation_type: "RELATED_TO",
      max_hops: 2,
    });
    expect(capped.truncated).toBe(true);
    expect(capped.hop_distribution).toEqual([
      { hop: 1, count: 2 },
      { hop: 2, count: 2 },
    ]);

    const extended = services.assist.previewRelationImpact({
      source_id: a,
      target_id: g,
      relation_type: "RELATED_TO",
      max_hops: 3,
    });
    expect(extended.truncated).toBe(false);
    expect(extended.affected_nodes).toHaveLength(5);
    closeStore(services.store);
    vault.cleanup();
  });

  it("repointed 清单：与端点无向相邻的既有边零排除全列出（合并前沿占位类型不误伤真实边）", async () => {
    const vault = createTempVault("cheeses-assist-impact-repoint-");
    const { services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    const [a, b, c, d] = (await createChain(services, [
      "重指甲",
      "重指乙",
      "重指丙",
      "重指丁",
    ])) as [string, string, string, string];
    await services.command.createRelation(relationInput(a, d, "甲丁既有边。"));

    // 拟定对 (A, C)：链上 4 条既有边全部与端点无向相邻（A-B/A-D 邻 A，B-C/C-D 邻 C）
    const preview = services.assist.previewRelationImpact({
      source_id: a,
      target_id: c,
      relation_type: "RELATED_TO",
      max_hops: 2,
    });
    expect(preview.repointed_relations).toHaveLength(4);
    const pairKeys = preview.repointed_relations
      .map((rel) => [rel.source_id, rel.target_id].sort().join("|"))
      .sort();
    expect(pairKeys).toEqual(
      [
        [a, b].sort().join("|"),
        [a, d].sort().join("|"),
        [b, c].sort().join("|"),
        [c, d].sort().join("|"),
      ].sort(),
    );

    // 拟定对 (A, B, RELATED_TO) 与既有边同三元组：合并前沿占位类型下零排除——
    // A-B 既有边如实列入重指清单（终验裁决 #64 硬伤 1：排除会误伤真实边），共 3 条。
    const exactPreview = services.assist.previewRelationImpact({
      source_id: a,
      target_id: b,
      relation_type: "RELATED_TO",
      max_hops: 2,
    });
    expect(exactPreview.repointed_relations).toHaveLength(3);
    expect(
      exactPreview.repointed_relations
        .map((rel) => [rel.source_id, rel.target_id].sort().join("|"))
        .sort(),
    ).toEqual([[a, b].sort().join("|"), [a, d].sort().join("|"), [b, c].sort().join("|")].sort());
    closeStore(services.store);
    vault.cleanup();
  });

  it("relation_type 仅排除同三元组、不参与 BFS 语义：换合法类型受影响节点与跳数分布逐字节不变", async () => {
    const vault = createTempVault("cheeses-assist-impact-type-");
    const { services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    const ids = await createChain(services, ["型甲", "型乙", "型丙"]);
    const [a, , c] = ids as [string, string, string];

    const asRelated = services.assist.previewRelationImpact({
      source_id: a,
      target_id: c,
      relation_type: "RELATED_TO",
      max_hops: 2,
    });
    const asBroader = services.assist.previewRelationImpact({
      source_id: a,
      target_id: c,
      relation_type: "BROADER",
      max_hops: 2,
    });
    expect(asBroader.affected_nodes).toEqual(asRelated.affected_nodes);
    expect(asBroader.hop_distribution).toEqual(asRelated.hop_distribution);
    expect(asBroader.truncated).toBe(asRelated.truncated);
    expect(asBroader.repointed_relations).toEqual(asRelated.repointed_relations);
    closeStore(services.store);
    vault.cleanup();
  });

  it("端点 404（文案镜像既有）与全程 0 写副作用：真身库目录文件哈希前后一致", async () => {
    const vault = createTempVault("cheeses-assist-impact-pure-");
    const { services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    const ids = await createChain(services, ["纯甲", "纯乙", "纯丙"]);
    const fingerprintBefore = vaultFingerprint(vault.realDir);
    const versionBefore = services.store.getMeta().currentOntologyVersion;

    let thrown: unknown = null;
    try {
      services.assist.previewRelationImpact({
        source_id: "ghost-source",
        target_id: ids[1]!,
        relation_type: "RELATED_TO",
        max_hops: 2,
      });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(CheesesError);
    expect((thrown as CheesesError).status).toBe(404);
    expect((thrown as CheesesError).message).toBe("预览端点必须指向已存在且有效的已确认概念。");

    // 多次预览（含 max_hops=3）后真身零变化
    for (const maxHops of [2, 3] as const) {
      const preview = services.assist.previewRelationImpact({
        source_id: ids[0]!,
        target_id: ids[2]!,
        relation_type: "RELATED_TO",
        max_hops: maxHops,
      });
      expect(preview.affected_nodes.length).toBeGreaterThanOrEqual(1);
    }
    expect(vaultFingerprint(vault.realDir)).toBe(fingerprintBefore);
    expect(services.store.getMeta().currentOntologyVersion).toBe(versionBefore);
    closeStore(services.store);
    vault.cleanup();
  });
});
