import fs from "node:fs";
import path from "node:path";
import { API_PATHS, CleanupListResponseSchema } from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import { createTempVault } from "../../../../vitest.setup.js";
import { createApp } from "../../src/app.js";
import { SqliteFtsReadModelStore } from "../../src/core/sqlite-store.js";

/**
 * v3.0 M24 治理清理清单路由镜像测试（AC-R2-12，GET /api/assist/cleanup 只读）：
 * 5 类判定经真实 Command 种子落盘后由端点如实回报（missing_summary / missing_evidence /
 * isolated_node / isolated_subgraph），size=1 与 size≥2 互斥；API 直改简介后下一扫
 * 清单项消失。stale_updated（90 天阈值）对新鲜文件天然不触发，不在本文件重复验证。
 */

function writeVaultFile(vaultDir: string, relPath: string, content: string): void {
  const abs = path.join(vaultDir, relPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, "utf8");
}

function closeStore(store: ReturnType<typeof createApp>["services"]["store"]): void {
  if (store instanceof SqliteFtsReadModelStore) {
    store.close();
  }
}

async function createNamedConcept(
  services: ReturnType<typeof createApp>["services"],
  name: string,
  summary = `${name}的简介。`,
) {
  return services.command.createConcept({
    name,
    summary,
    key_points: ["要点一"],
    aliases: [],
    tags: [],
    properties: {},
    allow_duplicate_name: true,
  });
}

describe("GET /api/assist/cleanup（治理清理清单只读端点）", () => {
  it("5 类种子概念产出清理项且契约形态成立；互斥与排序稳定", async () => {
    const vault = createTempVault("cheeses-assist-cleanup-route-");
    writeVaultFile(vault.realDir, "notes/seed.md", "# 种子\n\n见 [[概念甲]]。\n");
    const { app, services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    await services.documents.scanLibrary();

    // 主分量：甲-乙-丙；碎片：丁-戊（size=2）；己为孤立点
    const ids: string[] = [];
    for (const name of ["概念甲", "概念乙", "概念丙", "概念丁", "概念戊", "概念己"]) {
      ids.push((await createNamedConcept(services, name)).concept.id);
    }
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
    // 内存投影模拟「简介空缺」漂移态（扫描器只读 store，与 cleanup-scanner 单测同纪律）
    const targetRuntime = services.store.getConceptById(ids[5]!)!;
    services.store.setRuntimeConcept({
      ...targetRuntime,
      concept: { ...targetRuntime.concept, summary: "" },
    });

    const res = await app.request(API_PATHS.ASSIST_CLEANUP);
    expect(res.status).toBe(200);
    const body = CleanupListResponseSchema.parse(await res.json());
    expect(body.total).toBe(body.items.length);
    expect(new Date(body.scanned_at).getTime()).toBeGreaterThan(0);

    const kindOf = (conceptId: string) =>
      body.items.filter((item) => item.concept_id === conceptId).map((item) => item.kind);
    expect(kindOf(ids[5]!)).toContain("missing_summary");
    // 全部概念无 evidence → missing_evidence 全覆盖
    expect(body.items.filter((item) => item.kind === "missing_evidence")).toHaveLength(6);
    expect(kindOf(ids[5]!)).toContain("isolated_node");
    // 碎片子图（size=2 < 主分量 3）只报一条，且落丁/戊之一；甲乙丙主分量不上报
    const subgraphs = body.items.filter((item) => item.kind === "isolated_subgraph");
    expect(subgraphs).toHaveLength(1);
    expect([ids[3]!, ids[4]!]).toContain(subgraphs[0]!.concept_id);
    expect(kindOf(ids[0]!)).not.toContain("isolated_subgraph");
    // size=1 孤立点与 size≥2 碎片严格互斥：碎片成员无 isolated_node
    expect(kindOf(ids[3]!)).not.toContain("isolated_node");
    expect(kindOf(ids[4]!)).not.toContain("isolated_node");
    // 新鲜文件不触发 stale_updated
    expect(body.items.some((item) => item.kind === "stale_updated")).toBe(false);
    closeStore(services.store);
    vault.cleanup();
  });

  it("API 直改简介（PATCH concept）后，下一扫 missing_summary 消失", async () => {
    const vault = createTempVault("cheeses-assist-cleanup-fix-");
    const { app, services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    const created = await createNamedConcept(services, "补全概念", "占位");
    const conceptId = created.concept.id;
    const targetRuntime = services.store.getConceptById(conceptId)!;
    services.store.setRuntimeConcept({
      ...targetRuntime,
      concept: { ...targetRuntime.concept, summary: "" },
    });
    const before = CleanupListResponseSchema.parse(
      await (await app.request(API_PATHS.ASSIST_CLEANUP)).json(),
    );
    expect(
      before.items.some((i) => i.concept_id === conceptId && i.kind === "missing_summary"),
    ).toBe(true);

    const detailRes = await app.request(`${API_PATHS.CONCEPT_BY_ID.replace(":id", conceptId)}`);
    expect(detailRes.status).toBe(200);
    const detail = (await detailRes.json()) as { file_sha256: string };
    const patchRes = await app.request(`${API_PATHS.CONCEPT_BY_ID.replace(":id", conceptId)}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "补全概念",
        summary: "已补全的简介。",
        key_points: ["要点一"],
        expected_file_sha256: detail.file_sha256,
      }),
    });
    expect(patchRes.status).toBe(200);

    const after = CleanupListResponseSchema.parse(
      await (await app.request(API_PATHS.ASSIST_CLEANUP)).json(),
    );
    expect(
      after.items.some((i) => i.concept_id === conceptId && i.kind === "missing_summary"),
    ).toBe(false);
    closeStore(services.store);
    vault.cleanup();
  });

  it("未认证访问在 required 模式返回 401（只读端点同样受全局 AuthStack 保护）", async () => {
    const vault = createTempVault("cheeses-assist-cleanup-401-");
    const { app, services } = createApp({
      libraryRealDir: vault.realDir,
      authMode: "required",
      watcherEnabled: false,
    });
    try {
      const res = await app.request(API_PATHS.ASSIST_CLEANUP);
      expect(res.status).toBe(401);
    } finally {
      closeStore(services.store);
      vault.cleanup();
    }
  });
});
