import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createTempVault } from "../../../../../vitest.setup.js";
import { createApp } from "../../../src/app.js";
import { SqliteFtsReadModelStore } from "../../../src/core/sqlite-store.js";

/**
 * v3.0 M23 建图建议器与写入前 1 跳预览镜像单测（VAL-15 / VAL-02）：
 * 共同邻居拓扑分（已确认边独立信号集）、combined_score>0 保留、
 * 判环预览、already_exists、relation_type_allowed 如实标记。
 */

function closeStore(store: ReturnType<typeof createApp>["services"]["store"]): void {
  if (store instanceof SqliteFtsReadModelStore) {
    store.close();
  }
}

async function createNamedConcept(
  services: ReturnType<typeof createApp>["services"],
  name: string,
  domainIds: string[] = [],
) {
  return services.command.createConcept({
    name,
    summary: `${name}的镜像单测简介。`,
    key_points: ["要点一"],
    aliases: [],
    tags: [],
    properties: {},
    allow_duplicate_name: true,
    ...(domainIds.length > 0 ? { domain_ids: domainIds } : {}),
  });
}

function relationInput(
  sourceId: string,
  targetId: string,
  relationType: string,
  rationale: string,
) {
  return {
    source_id: sourceId,
    target_id: targetId,
    relation_type: relationType,
    rationale,
    evidence: [],
  };
}

describe("AssistService.scanRelationSuggestions 建图建议（双路隔离）", () => {
  it("A-B-C 链：A-C 建议命中共同邻居 B，topology.score>0 且 combined_score>0", async () => {
    const vault = createTempVault("cheeses-assist-rel-");
    const { services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    const a = await createNamedConcept(services, "节点甲");
    const b = await createNamedConcept(services, "节点乙");
    const c = await createNamedConcept(services, "节点丙");
    await services.command.createRelation(
      relationInput(a.concept.id, b.concept.id, "RELATED_TO", "甲乙显式关联。"),
    );
    await services.command.createRelation(
      relationInput(b.concept.id, c.concept.id, "RELATED_TO", "乙丙显式关联。"),
    );

    const scan = services.assist.scanRelationSuggestions({ limit: 50 });
    const expectedIds = new Set([a.concept.id, c.concept.id]);
    const suggestion = scan.items.find(
      (item) =>
        expectedIds.has(item.source.concept_id) &&
        expectedIds.has(item.target.concept_id) &&
        item.source.concept_id !== item.target.concept_id,
    );
    expect(suggestion).toBeDefined();
    expect(suggestion!.topology.common_neighbor_count).toBe(1);
    expect(suggestion!.topology.common_neighbor_names).toEqual([b.concept.name]);
    expect(suggestion!.topology.score).toBeGreaterThan(0);
    expect(suggestion!.combined_score).toBeGreaterThan(0);
    expect(suggestion!.recommended_relation_type).toBe("RELATED_TO");
    expect(suggestion!.allowed_relation_types).toContain("RELATED_TO");
    expect(suggestion!.rationale_draft).toContain("已确认共同邻居");
    // 已确认边对（甲-乙 / 乙-丙）绝不复现
    const pairKeys = scan.items.map((item) =>
      [item.source.concept_id, item.target.concept_id].sort().join("|"),
    );
    expect(pairKeys).not.toContain([a.concept.id, b.concept.id].sort().join("|"));
    closeStore(services.store);
    vault.cleanup();
  });

  it("limit 截断与 scanned_at / allowed_relation_types 契约形态", async () => {
    const vault = createTempVault("cheeses-assist-rel-limit-");
    const { services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    const concepts = [];
    for (const name of ["枢纽", "邻居一", "邻居二", "邻居三"]) {
      concepts.push(await createNamedConcept(services, name));
    }
    const hub = concepts[0]!.concept;
    for (const other of concepts.slice(1)) {
      await services.command.createRelation(
        relationInput(hub.id, other.concept.id, "RELATED_TO", "枢纽显式关联。"),
      );
    }
    const scan = services.assist.scanRelationSuggestions({ limit: 1 });
    expect(scan.items.length).toBeLessThanOrEqual(1);
    expect(scan.total).toBeLessThanOrEqual(1);
    expect(scan.allowed_relation_types.length).toBeGreaterThanOrEqual(1);
    expect(scan.scanned_at.length).toBeGreaterThan(0);
    closeStore(services.store);
    vault.cleanup();
  });

  it("domain_id 域剪枝：仅保留任一端点命中目标域的建议，且先剪枝再截断", async () => {
    const vault = createTempVault("cheeses-assist-rel-domain-");
    const { app, services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });

    // 建一个非默认域「专域」，域内丁-枢纽-戊成链产建议；默认域甲-枢纽-乙成链产建议
    const domainRes = await app.request("/api/domains", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "专域" }),
    });
    expect(domainRes.status).toBe(200);
    const domainId = ((await domainRes.json()) as { domain: { id: string } }).domain.id;

    const jiading = await createNamedConcept(services, "域内丁", [domainId]);
    const hub = await createNamedConcept(services, "域内枢纽", [domainId]);
    const wu = await createNamedConcept(services, "域内戊", [domainId]);
    const jia = await createNamedConcept(services, "域外甲");
    const yi = await createNamedConcept(services, "域外乙");
    await services.command.createRelation(
      relationInput(jiading.concept.id, hub.concept.id, "RELATED_TO", "丁枢纽显式关联。"),
    );
    await services.command.createRelation(
      relationInput(hub.concept.id, wu.concept.id, "RELATED_TO", "枢纽戊显式关联。"),
    );
    await services.command.createRelation(
      relationInput(jia.concept.id, hub.concept.id, "RELATED_TO", "甲枢纽跨域显式关联。"),
    );
    await services.command.createRelation(
      relationInput(hub.concept.id, yi.concept.id, "RELATED_TO", "枢纽乙跨域显式关联。"),
    );

    const pairKey = (item: { source: { concept_id: string }; target: { concept_id: string } }) =>
      [item.source.concept_id, item.target.concept_id].sort().join("|");
    const dingWu = [jiading.concept.id, wu.concept.id].sort().join("|");
    const jiaYi = [jia.concept.id, yi.concept.id].sort().join("|");

    // 全量（无 domain_id）：两条建议齐备
    const all = services.assist.scanRelationSuggestions({ limit: 50 });
    const allKeys = all.items.map(pairKey);
    expect(allKeys).toContain(dingWu);
    expect(allKeys).toContain(jiaYi);

    // 限定「专域」：仅保留任一端点命中专域的建议（丁-戊、以及跨域对甲-枢纽/枢纽-乙，
    // 甲乙均在专域枢纽的两侧 —— 即所有含专域端点的对；纯默认域对甲-乙被剪掉）
    const scoped = services.assist.scanRelationSuggestions({ domain_id: domainId, limit: 50 });
    const scopedKeys = scoped.items.map(pairKey);
    expect(scopedKeys).toContain(dingWu);
    expect(scopedKeys).not.toContain(jiaYi);
    for (const item of scoped.items) {
      const touchesDomain =
        item.source.domain_ids.includes(domainId) || item.target.domain_ids.includes(domainId);
      expect(touchesDomain).toBe(true);
    }

    // 先剪枝再截断：limit=1 时仍只返回命中专域的建议
    const scopedCapped = services.assist.scanRelationSuggestions({ domain_id: domainId, limit: 1 });
    expect(scopedCapped.items.length).toBeLessThanOrEqual(1);
    if (scopedCapped.items.length === 1) {
      const item = scopedCapped.items[0]!;
      expect(
        item.source.domain_ids.includes(domainId) || item.target.domain_ids.includes(domainId),
      ).toBe(true);
    }
    closeStore(services.store);
    vault.cleanup();
  });

  it("match_tags 标签入域的概念同样命中域剪枝（#55 复测纠偏：显式 domain_ids 滞留默认域不再漏剪）", async () => {
    const vault = createTempVault("cheeses-assist-rel-matchtag-");
    const { app, services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });

    // 复现人工终验时序：先建带 match_tags 的「面试」域，概念仅靠标签入域（显式 domain_ids 仍默认域）
    const domainRes = await app.request("/api/domains", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "面试域", match_tags: ["面试题"] }),
    });
    expect(domainRes.status).toBe(200);
    const domainId = ((await domainRes.json()) as { domain: { id: string } }).domain.id;

    const createTagged = async (name: string) => {
      const res = await services.command.createConcept({
        name,
        summary: `${name}的标签入域简介。`,
        key_points: ["要点一"],
        aliases: [],
        tags: ["面试题"],
        properties: {},
        allow_duplicate_name: true,
      });
      // 显式 domain_ids 滞留默认域（用户实测场景：靠 match_tags 标签入域）
      expect(res.concept.domain_ids).not.toContain(domainId);
      return res;
    };
    const a = await createTagged("面点甲");
    const b = await createTagged("面枢纽");
    const c = await createTagged("面点乙");
    await services.command.createRelation(
      relationInput(a.concept.id, b.concept.id, "RELATED_TO", "甲枢纽标签链。"),
    );
    await services.command.createRelation(
      relationInput(b.concept.id, c.concept.id, "RELATED_TO", "枢纽乙标签链。"),
    );

    const pairKey = (item: { source: { concept_id: string }; target: { concept_id: string } }) =>
      [item.source.concept_id, item.target.concept_id].sort().join("|");
    const jiaYi = [a.concept.id, c.concept.id].sort().join("|");

    // 限定「面试域」：标签入域概念的建议必须出现（修前按显式 domain_ids 剪枝 → 误判为空）
    const scoped = services.assist.scanRelationSuggestions({ domain_id: domainId, limit: 50 });
    expect(scoped.items.map(pairKey)).toContain(jiaYi);
    for (const item of scoped.items) {
      expect(
        item.source.domain_ids.includes(domainId) || item.target.domain_ids.includes(domainId),
      ).toBe(true);
    }

    // 建议卡端点域展示同步如实：标签入域概念显示「面试域」而非滞留默认域
    const scopedPair = scoped.items.find((item) => pairKey(item) === jiaYi)!;
    expect(scopedPair.source.domain_ids).toContain(domainId);

    // 默认域视角仍可见（多对多成员：显式默认域 ∪ 标签命中域），与知识域树口径一致
    const defaultScoped = services.assist.scanRelationSuggestions({
      domain_id: "d0000001-0000-4000-8000-000000000001",
      limit: 50,
    });
    expect(defaultScoped.items.map(pairKey)).toContain(jiaYi);
    closeStore(services.store);
    vault.cleanup();
  });
});

describe("AssistService.previewRelation 写入前 1 跳预览（零写副作用）", () => {
  it("BROADER 链 A→B→C：预览 C→A would_create_cycle=true、affected_nodes 角色齐备", async () => {
    const vault = createTempVault("cheeses-assist-preview-");
    const { services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    const a = await createNamedConcept(services, "层级甲");
    const b = await createNamedConcept(services, "层级乙");
    const c = await createNamedConcept(services, "层级丙");
    await services.command.createRelation(
      relationInput(a.concept.id, b.concept.id, "BROADER", "甲为乙上位。"),
    );
    await services.command.createRelation(
      relationInput(b.concept.id, c.concept.id, "BROADER", "乙为丙上位。"),
    );

    const preview = services.assist.previewRelation({
      source_id: c.concept.id,
      target_id: a.concept.id,
      relation_type: "BROADER",
    });
    expect(preview.would_create_cycle).toBe(true);
    expect(preview.already_exists).toBe(false);
    expect(preview.relation_type_allowed).toBe(true);
    expect(preview.proposed_edge.is_new).toBe(true);
    const roles = new Map(preview.affected_nodes.map((node) => [node.concept_id, node.role]));
    expect(roles.get(c.concept.id)).toBe("source");
    expect(roles.get(a.concept.id)).toBe("target");
    expect(roles.get(b.concept.id)).toBe("common_neighbor");
    const sourceNode = preview.affected_nodes.find((node) => node.concept_id === c.concept.id)!;
    expect(sourceNode.delta_degree).toBe(1);
    // 一跳边：已确认 2 条（is_new=false）+ 提议 1 条（is_new=true）
    expect(preview.one_hop_edges.filter((edge) => !edge.is_new)).toHaveLength(2);
    expect(preview.one_hop_edges.filter((edge) => edge.is_new)).toHaveLength(1);
    closeStore(services.store);
    vault.cleanup();
  });

  it("already_exists 与 relation_type_allowed=false（未注册类型不抛 422，如实标记）", async () => {
    const vault = createTempVault("cheeses-assist-preview-flag-");
    const { services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    const a = await createNamedConcept(services, "标记甲");
    const b = await createNamedConcept(services, "标记乙");
    await services.command.createRelation(
      relationInput(a.concept.id, b.concept.id, "RELATED_TO", "已存在边。"),
    );

    const existsPreview = services.assist.previewRelation({
      source_id: a.concept.id,
      target_id: b.concept.id,
      relation_type: "RELATED_TO",
    });
    expect(existsPreview.already_exists).toBe(true);

    const unregistered = services.assist.previewRelation({
      source_id: a.concept.id,
      target_id: b.concept.id,
      relation_type: "NOT_REGISTERED",
    });
    expect(unregistered.relation_type_allowed).toBe(false);
    expect(unregistered.already_exists).toBe(false);
    closeStore(services.store);
    vault.cleanup();
  });
});

describe("AssistService.scanRelationSuggestions 行窗口共现（v3.1 M25，ADR-104 / VAL-15）", () => {
  function writeVaultFile(vaultDir: string, relPath: string, content: string): void {
    const abs = path.join(vaultDir, relPath);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, "utf8");
  }

  /** 直接改写运行时概念证据（真身已落盘的镜像投影；扫描器只读 store）。 */
  function setConceptEvidence(
    services: ReturnType<typeof createApp>["services"],
    conceptId: string,
    locators: string[],
  ): void {
    const doc = services.store.listDocuments()[0]!;
    const runtime = services.store.getConceptById(conceptId)!;
    services.store.setRuntimeConcept({
      ...runtime,
      concept: {
        ...runtime.concept,
        evidence: locators.map((locator) => ({
          document_id: doc.document.id,
          relative_path: doc.document.relative_path,
          content_hash: doc.document.content_hash,
          locator,
          excerpt: `窗口摘录（${locator}）`,
        })),
      },
    });
  }

  function findPairSuggestion(
    scan: ReturnType<ReturnType<typeof createApp>["services"]["assist"]["scanRelationSuggestions"]>,
    aId: string,
    bId: string,
  ) {
    return scan.items.find(
      (item) =>
        [item.source.concept_id, item.target.concept_id].includes(aId) &&
        [item.source.concept_id, item.target.concept_id].includes(bId),
    );
  }

  it("同文档 L 行号窗口命中：window_cooccurrence 出 hits（line/locator/excerpt）；combined_score 与无窗口逐字节相等（正交铁律）", async () => {
    const vault = createTempVault("cheeses-assist-rel-window-");
    writeVaultFile(
      vault.realDir,
      "notes/window.md",
      "# 窗口笔记\n\n第一段窗口甲。\n\n第二段窗口乙。\n",
    );
    const { services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    await services.documents.scanLibrary();
    const a = await createNamedConcept(services, "窗口甲");
    const b = await createNamedConcept(services, "窗口乙");

    // 行号 locator：同窗口命中（|3-5| = 2 ≤ 10）
    setConceptEvidence(services, a.concept.id, ["L3"]);
    setConceptEvidence(services, b.concept.id, ["L5"]);
    const withWindow = findPairSuggestion(
      services.assist.scanRelationSuggestions({ limit: 50 }),
      a.concept.id,
      b.concept.id,
    );
    expect(withWindow).toBeDefined();
    expect(withWindow!.window_cooccurrence).toBeDefined();
    const window = withWindow!.window_cooccurrence!;
    expect(window.shared_window_count).toBe(1);
    expect(window.score).toBe(Math.min(1, 1 / 5));
    expect(window.hits).toHaveLength(1);
    expect(window.hits[0]!.line).toBe(3);
    expect(window.hits[0]!.locator).toBe("L3");
    expect(window.hits[0]!.excerpt).toContain("L3");
    expect(window.hits[0]!.relative_path).not.toBe("");
    expect(window.hits[0]!.document_id.length).toBeGreaterThan(0);

    // 正交铁律：换无行号 locator（窗口归零、字段整体省略）后 combined_score 逐字节不变
    setConceptEvidence(services, a.concept.id, ["段落三"]);
    setConceptEvidence(services, b.concept.id, ["段落五"]);
    const withoutWindow = findPairSuggestion(
      services.assist.scanRelationSuggestions({ limit: 50 }),
      a.concept.id,
      b.concept.id,
    );
    expect(withoutWindow).toBeDefined();
    expect("window_cooccurrence" in withoutWindow!).toBe(false);
    expect(withoutWindow!.combined_score).toBe(withWindow!.combined_score);
    expect(withoutWindow!.cooccurrence).toEqual(withWindow!.cooccurrence);
    expect(withoutWindow!.topology).toEqual(withWindow!.topology);
    closeStore(services.store);
    vault.cleanup();
  });

  it("line:3 类非法 locator 安全降级：不参与行窗口计分，文档级共现原样保留", async () => {
    const vault = createTempVault("cheeses-assist-rel-window-badloc-");
    writeVaultFile(
      vault.realDir,
      "notes/badloc.md",
      "# 降级笔记\n\n降级甲相关。\n\n降级乙相关。\n",
    );
    const { services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    await services.documents.scanLibrary();
    const a = await createNamedConcept(services, "降级甲");
    const b = await createNamedConcept(services, "降级乙");
    setConceptEvidence(services, a.concept.id, ["line:3"]);
    setConceptEvidence(services, b.concept.id, ["line:5"]);

    const suggestion = findPairSuggestion(
      services.assist.scanRelationSuggestions({ limit: 50 }),
      a.concept.id,
      b.concept.id,
    );
    expect(suggestion).toBeDefined();
    expect("window_cooccurrence" in suggestion!).toBe(false);
    // 文档级共现未被降级牵连（同一证据文档仍计入共现分）
    expect(suggestion!.cooccurrence.shared_doc_count).toBeGreaterThanOrEqual(1);
    expect(suggestion!.combined_score).toBeGreaterThan(0);
    closeStore(services.store);
    vault.cleanup();
  });

  it("他人视角文档路径脱敏（ADR-094）：非本人非 Owner 扫描时 hits.relative_path 置空", async () => {
    const vault = createTempVault("cheeses-assist-rel-window-mask-");
    writeVaultFile(
      vault.realDir,
      "notes/masked.md",
      "# 脱敏笔记\n\n脱敏甲相关。\n\n脱敏乙相关。\n",
    );
    const { services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    await services.documents.scanLibrary();
    const a = await createNamedConcept(services, "脱敏甲");
    const b = await createNamedConcept(services, "脱敏乙");
    setConceptEvidence(services, a.concept.id, ["L2"]);
    setConceptEvidence(services, b.concept.id, ["L4"]);

    const doc = services.store.listDocuments()[0]!;
    const ownerScan = services.assist.scanRelationSuggestions({ limit: 50 });
    const ownerHit = findPairSuggestion(ownerScan, a.concept.id, b.concept.id)!.window_cooccurrence!
      .hits[0]!;
    expect(ownerHit.relative_path).toBe(doc.document.relative_path);

    const otherActor = { user_id: "u-other", system_role: "contributor" } as const;
    const maskedScan = services.assist.scanRelationSuggestions({ limit: 50 }, otherActor);
    const maskedHit = findPairSuggestion(maskedScan, a.concept.id, b.concept.id)!
      .window_cooccurrence!.hits[0]!;
    expect(maskedHit.relative_path).toBe("");
    expect(maskedHit.title).toBe(doc.document.title);
    expect(maskedHit.line).toBe(2);
    closeStore(services.store);
    vault.cleanup();
  });
});
