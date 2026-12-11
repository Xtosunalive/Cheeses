import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  API_PATHS,
  DocumentDetailResponseSchema,
  ListConceptsResponseSchema,
  normalizeTerm,
} from "@cheeses/shared";
import { afterEach, describe, expect, it } from "vitest";
import { closeSqliteHandlesInDir } from "../../../../vitest.setup.js";
import { createApp } from "../../src/app.js";

/**
 * 已排除目录 × AI 候选隔离（`ADR-071` ②，契约 06 §5.1 / 契约 01 `AC-R1-05` 同口径）：
 * - 前向门禁：`ignore_paths` 目录的 `[[双链]]` 不产待确认（扫描发现输入实时叠加前缀判定，
 *   与 tree.ts AC-R1-05 窗口期红线同源），存量双链行随下次扫描 PRUNE 清退；
 * - 存量隔离：排除前已产出的 `llm_discovery` 候选按证据路径 Fail-Closed 整条隔离——
 *   不进概念库待确认投影 / 计数 / 文档列表 pending_count / 文档详情侧栏 / 归并折叠组，
 *   取消排除即恢复（零删除、可逆，不吞用户已产生的提案数据）。
 */

const tmpDirs: string[] = [];

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) {
    closeSqliteHandlesInDir(dir);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function createTempVault(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-ignore-quarantine-"));
  fs.mkdirSync(path.join(dir, "notes"), { recursive: true });
  fs.mkdirSync(path.join(dir, "archive"), { recursive: true });
  tmpDirs.push(dir);
  return dir;
}

async function jsonRequest(
  app: ReturnType<typeof createApp>["app"],
  method: string,
  urlPath: string,
  body?: unknown,
): Promise<{ status: number; json: unknown }> {
  const init: RequestInit = { method };
  if (body !== undefined) {
    init.headers = { "content-type": "application/json" };
    init.body = JSON.stringify(body);
  }
  const res = await app.request(urlPath, init);
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
}

function seedLlmPending(
  services: ReturnType<typeof createApp>["services"],
  name: string,
  doc: { id: string; relative_path: string; content_hash: string },
  locator: string,
  excerpt: string,
): void {
  services.store.upsertPendingConcept({
    pending_key: normalizeTerm(name),
    origin: "llm_discovery",
    run_id: "run-1",
    name,
    certification: "pending",
    draft_summary: `${name} 简介。`,
    evidence: [
      {
        document_id: doc.id,
        relative_path: doc.relative_path,
        content_hash: doc.content_hash,
        locator,
        excerpt,
      },
    ],
  });
}

describe("已排除目录 × AI 候选隔离（前向门禁 + 存量隔离 + 可逆恢复）", () => {
  it("排除后：双链候选不再产出、LLM 存量候选全投影隔离；移出排除后恢复", async () => {
    const vaultDir = createTempVault();
    fs.writeFileSync(
      path.join(vaultDir, "notes/keep.md"),
      "# 保留笔记\n\n正文提到 [[保留概念]] 双链。\n",
      "utf8",
    );
    fs.writeFileSync(
      path.join(vaultDir, "archive/hidden.md"),
      "# 归档笔记\n\n归档提到 [[隐藏概念]] 双链。\n",
      "utf8",
    );

    const { app, services } = createApp({ libraryRealDir: vaultDir, watcherEnabled: false });
    await services.documents.scanLibrary();

    // 基线：两个 wikilink 候选均产出；再各播种一条 LLM 存量候选（模拟排除前的语义编译产物）
    expect(
      services.store
        .listPendingConcepts()
        .map((p) => p.name)
        .sort(),
    ).toEqual(["保留概念", "隐藏概念"]);
    const docs = new Map(
      services.store.listDocuments().map((d) => [d.document.relative_path, d.document]),
    );
    const keep = docs.get("notes/keep.md")!;
    const hidden = docs.get("archive/hidden.md")!;
    seedLlmPending(services, "可见候选", keep, "L3", "正文提到 [[保留概念]] 双链。");
    seedLlmPending(services, "归档候选", hidden, "L3", "归档提到 [[隐藏概念]] 双链。");
    // 归并组：成员含归档候选（排除后须整组隔离）
    services.store.insertSynonymCluster({
      cluster_id: "cluster-1",
      run_id: "run-1",
      target_mode: "merge_pending" as const,
      primary_key: normalizeTerm("可见候选"),
      member_pending_keys: [normalizeTerm("可见候选"), normalizeTerm("归档候选")],
      rationale: "同义。",
      created_at: new Date().toISOString(),
    });

    // 排除 archive/（触发 blacklist_change 全量同步）
    const addRes = await jsonRequest(app, "POST", API_PATHS.SETTINGS_IGNORE_PATHS, {
      path_prefix: "archive",
    });
    expect(addRes.status).toBe(200);

    // ① 前向门禁：排除目录的 wikilink 候选被 PRUNE 清退；LLM 存量行仍在库（零删除）
    const storePendings = services.store.listPendingConcepts();
    expect(storePendings.some((p) => p.name === "隐藏概念")).toBe(false);
    expect(storePendings.some((p) => p.name === "归档候选")).toBe(true);

    // ② 概念库待确认投影：归档侧双链与 LLM 候选全部隔离，计数只含可见侧
    const listRes = await jsonRequest(app, "GET", `${API_PATHS.CONCEPTS}?status=pending`);
    expect(listRes.status).toBe(200);
    const list = ListConceptsResponseSchema.parse(listRes.json);
    const pendingNames = list.groups
      .flatMap((group) => group.items.map((card) => card.name))
      .sort();
    expect(pendingNames).toContain("保留概念");
    expect(pendingNames).toContain("可见候选");
    expect(pendingNames).not.toContain("隐藏概念");
    expect(pendingNames).not.toContain("归档候选");
    expect(list.counts.pending).toBe(2);
    // ③ 归并折叠组 Fail-Closed：任一成员被隔离即整组隐藏
    expect(list.clusters ?? []).toHaveLength(0);

    // ④ 文档列表 pending_count 同口径（归档文档不进默认列表，可见文档只计可见候选）
    const treeRes = await jsonRequest(app, "GET", API_PATHS.DOCUMENTS_TREE);
    expect(treeRes.status).toBe(200);
    const tree = treeRes.json as { items: Array<{ id: string; pending_count: number }> };
    const keepItem = tree.items.find((item) => item.id === keep.id)!;
    // keep.md 名下两个不同 key 的可见候选：wikilink 保留概念 + LLM 可见候选
    expect(keepItem.pending_count).toBe(2);
    expect(tree.items.some((item) => item.id === hidden.id)).toBe(false);

    // ⑤ 文档详情：排除目录文档不跑发现器、不产候选；可见文档 LLM 候选照常进侧栏
    const hiddenDetailRes = await jsonRequest(
      app,
      "GET",
      `${API_PATHS.DOCUMENT_BY_ID.replace(":id", hidden.id)}`,
    );
    expect(hiddenDetailRes.status).toBe(200);
    const hiddenDetail = DocumentDetailResponseSchema.parse(hiddenDetailRes.json);
    expect(hiddenDetail.wikilinks).toEqual([]);
    expect(hiddenDetail.mentioned_concepts).toHaveLength(0);

    const keepDetailRes = await jsonRequest(
      app,
      "GET",
      `${API_PATHS.DOCUMENT_BY_ID.replace(":id", keep.id)}`,
    );
    expect(keepDetailRes.status).toBe(200);
    const keepDetail = DocumentDetailResponseSchema.parse(keepDetailRes.json);
    const keepPendingNames = keepDetail.mentioned_concepts
      .filter((m) => m.kind === "pending")
      .map((m) => m.name);
    expect(keepPendingNames).toEqual(["保留概念", "可见候选"]);

    // ⑥ 可逆恢复：移出排除 → 自动重扫 → 双链候选重新产出、LLM 存量候选解除隔离
    const removeRes = await jsonRequest(app, "DELETE", API_PATHS.SETTINGS_IGNORE_PATHS, {
      path_prefix: "archive",
    });
    expect(removeRes.status).toBe(200);
    const listAfterRes = await jsonRequest(app, "GET", `${API_PATHS.CONCEPTS}?status=pending`);
    const listAfter = ListConceptsResponseSchema.parse(listAfterRes.json);
    const namesAfter = listAfter.groups
      .flatMap((group) => group.items.map((card) => card.name))
      .sort();
    expect(namesAfter).toContain("隐藏概念");
    expect(namesAfter).toContain("归档候选");
    expect(listAfter.clusters ?? []).toHaveLength(1);
  });
});
