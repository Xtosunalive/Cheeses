import fs from "node:fs";
import path from "node:path";
import {
  API_PATHS,
  type ConceptWriteResponse,
  ConceptWriteResponseSchema,
  DEFAULT_DOMAIN_DESCRIPTION,
  DEFAULT_DOMAIN_ID,
  DEFAULT_DOMAIN_NAME,
  type DomainAssetsTreeResponse,
  DomainAssetsTreeResponseSchema,
  type DomainWriteResponse,
  DomainWriteResponseSchema,
  apiPathHelpers,
  normalizeTerm,
} from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import { createTempVault } from "../../../../vitest.setup.js";
import { createApp } from "../../src/app.js";

/**
 * 回归（人工终验缺陷，M23 验收 #55）：「面试」知识域点击后「关联资产」Tab 为空，
 * 但域内概念详情又有资产。根因：文档 `resolved_domain_ids` 的 `concept_ref` 通道
 * （证据文档透传概念 `domain_ids`）只在文档行写入（扫盘/域 CRUD 重算）时计算，
 * `confirmConcept` / `updateConcept` 改概念域后不重算受影响文档投影 → 概念入域后
 * 文档域归属滞留默认域兜底，域资产树按 `resolved_domain_ids` 剪枝即为空。
 * 本测试锁定两个方向：确认概念入域后资产即时可见；移出域后双向即时收敛。
 */

function writeVaultFile(vaultDir: string, relPath: string, content: string): void {
  const abs = path.join(vaultDir, relPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, "utf8");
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
  return { status: res.status, json: await res.json() };
}

function collectFileNames(nodes: DomainAssetsTreeResponse["tree"]): string[] {
  const names: string[] = [];
  const walk = (list: DomainAssetsTreeResponse["tree"]): void => {
    for (const node of list) {
      if (node.kind === "dir") {
        if (node.children && node.children.length > 0) walk(node.children);
      } else {
        names.push(node.name);
      }
    }
  };
  walk(nodes);
  return names;
}

describe("SPEC domain-assets-concept-ref-freshness.test.ts（concept_ref 通道投影保鲜）", () => {
  it("确认概念入域后域关联资产即时可见，移出域后双向即时收敛（修前滞留默认域为空树）", async () => {
    const vault = createTempVault();
    writeVaultFile(
      vault.realDir,
      "notes/interview/panel.md",
      "# 面试记录\n\n候选人围绕 [[结构化面试]] 展开作答，另提及 [[行为面试]]。\n",
    );

    const { app, services } = createApp({ libraryRealDir: vault.realDir });
    await services.system.initializeOnBoot();

    // 1. 扫盘：先有文档行（尚无已确认概念 → 解析落在默认域兜底），后才有概念
    await jsonRequest(app, "POST", API_PATHS.LIBRARY_SCAN);

    // 2. 创建「面试」知识域（纯语义，无 match_tags / linked_dir / linked_doc）
    const domainRes = await jsonRequest(app, "POST", API_PATHS.DOMAINS, { name: "面试" });
    expect(domainRes.status).toBe(200);
    const interviewDomain = DomainWriteResponseSchema.parse(domainRes.json)
      .domain as DomainWriteResponse["domain"];

    // 3. 确认 pending 概念直接归属「面试」域（复现：先扫盘、后确认入域的真实时序）
    const confirmedRes = await jsonRequest(app, "POST", API_PATHS.CONCEPTS_CONFIRM, {
      pending_key: normalizeTerm("结构化面试"),
      name: "结构化面试",
      summary: "以统一维度与题库展开的结构化面试方法。",
      key_points: ["维度统一可比较"],
      domain_ids: [interviewDomain.id],
    });
    expect(confirmedRes.status).toBe(200);
    const confirmed = ConceptWriteResponseSchema.parse(confirmedRes.json) as ConceptWriteResponse;
    expect(confirmed.concept.domain_ids).toContain(interviewDomain.id);

    // 4. 域「关联资产」必须即时包含概念证据文档（修前红：投影滞留默认域，total=0）
    const assetsAfterConfirm = DomainAssetsTreeResponseSchema.parse(
      (await jsonRequest(app, "GET", apiPathHelpers.domainAssetsTree(interviewDomain.id))).json,
    );
    expect(assetsAfterConfirm.total).toBeGreaterThanOrEqual(1);
    expect(collectFileNames(assetsAfterConfirm.tree)).toContain("panel.md");
    // 概念证据文档不再滞留默认域兜底
    const defaultAssetsAfterConfirm = DomainAssetsTreeResponseSchema.parse(
      (await jsonRequest(app, "GET", apiPathHelpers.domainAssetsTree(DEFAULT_DOMAIN_ID))).json,
    );
    expect(collectFileNames(defaultAssetsAfterConfirm.tree)).not.toContain("panel.md");

    // 5. 概念移出「面试」回挂默认域 → 双向即时收敛（修前红：面试仍滞留 / 默认域仍为空）
    const patchRes = await jsonRequest(
      app,
      "PATCH",
      apiPathHelpers.conceptById(confirmed.concept.id),
      {
        name: "结构化面试",
        summary: "以统一维度与题库展开的结构化面试方法。",
        key_points: ["维度统一可比较"],
        domain_ids: [DEFAULT_DOMAIN_ID],
        expected_file_sha256: confirmed.file_sha256,
      },
    );
    expect(patchRes.status).toBe(200);

    const assetsAfterMoveOut = DomainAssetsTreeResponseSchema.parse(
      (await jsonRequest(app, "GET", apiPathHelpers.domainAssetsTree(interviewDomain.id))).json,
    );
    expect(assetsAfterMoveOut.total).toBe(0);
    expect(collectFileNames(assetsAfterMoveOut.tree)).not.toContain("panel.md");

    const defaultAssetsAfterMoveOut = DomainAssetsTreeResponseSchema.parse(
      (await jsonRequest(app, "GET", apiPathHelpers.domainAssetsTree(DEFAULT_DOMAIN_ID))).json,
    );
    expect(collectFileNames(defaultAssetsAfterMoveOut.tree)).toContain("panel.md");

    // 6. 重扫后保持一致（投影与扫描口径同源，零回退）
    await jsonRequest(app, "POST", API_PATHS.LIBRARY_SCAN);
    const assetsAfterRescan = DomainAssetsTreeResponseSchema.parse(
      (await jsonRequest(app, "GET", apiPathHelpers.domainAssetsTree(DEFAULT_DOMAIN_ID))).json,
    );
    expect(collectFileNames(assetsAfterRescan.tree)).toContain("panel.md");
    const interviewAfterRescan = DomainAssetsTreeResponseSchema.parse(
      (await jsonRequest(app, "GET", apiPathHelpers.domainAssetsTree(interviewDomain.id))).json,
    );
    expect(interviewAfterRescan.total).toBe(0);

    // 防御式断言：默认域常量仍为测试假设（域 CRUD 测试已锁定，这里防未来改名静默漂移）
    expect(DEFAULT_DOMAIN_NAME.length).toBeGreaterThan(0);
    expect(DEFAULT_DOMAIN_DESCRIPTION.length).toBeGreaterThan(0);
  });
});
