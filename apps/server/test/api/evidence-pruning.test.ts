import fs from "node:fs";
import path from "node:path";
import {
  API_PATHS,
  type ConceptDetailResponse,
  type ConceptWriteResponse,
  type DocumentDetailResponse,
  type PendingConceptDetailResponse,
  apiPathHelpers,
} from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import { createTempVault } from "../../../../vitest.setup.js";
import { createApp } from "../../src/app.js";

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
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
}

describe("AC-R4-06 evidence pruning on confirm and update", () => {
  it("confirms pending concept with a selected subset of evidence and leaves excluded line unbound", async () => {
    const { dir } = createTempVault();
    const content = [
      "[文档库]-开发负责人[[张三]]",
      "[概念库]-开发负责人李思",
      "",
      "",
      "[产品推广]-销售负责人[[张三]]",
    ].join("\n");
    writeVaultFile(dir, "notes/team.md", `${content}\n`);

    const { app, services } = createApp({ libraryRealDir: dir });
    await services.system.initializeOnBoot();
    await jsonRequest(app, "POST", API_PATHS.LIBRARY_SCAN);

    const pendingRes = await jsonRequest(app, "GET", apiPathHelpers.conceptPendingByKey("张三"));
    expect(pendingRes.status).toBe(200);
    const pending = pendingRes.json as PendingConceptDetailResponse;
    expect(pending.evidence).toHaveLength(2);
    const l1 = pending.evidence.find((ev) => ev.locator === "L1")!;
    expect(l1).toBeDefined();

    // 1) Reject forged evidence not belonging to pending.evidence (422, zero side effects)
    const forgedRes = await jsonRequest(app, "POST", API_PATHS.CONCEPTS_CONFIRM, {
      pending_key: pending.pending_key,
      name: "张三",
      summary: "文档库开发负责人",
      key_points: ["负责文档库核心研发"],
      evidence: [
        {
          document_id: l1.document_id,
          relative_path: l1.relative_path,
          content_hash: l1.content_hash,
          locator: "L99",
          excerpt: "伪造的出处摘录",
        },
      ],
    });
    expect(forgedRes.status).toBe(422);
    const conceptsDir = path.join(dir, "concepts");
    expect(fs.existsSync(conceptsDir) ? fs.readdirSync(conceptsDir) : []).toHaveLength(0);

    // 2) Reject empty evidence array (422, zero side effects)
    const emptyRes = await jsonRequest(app, "POST", API_PATHS.CONCEPTS_CONFIRM, {
      pending_key: pending.pending_key,
      name: "张三",
      summary: "文档库开发负责人",
      key_points: ["负责文档库核心研发"],
      evidence: [],
    });
    expect(emptyRes.status).toBe(422);
    expect(fs.existsSync(conceptsDir) ? fs.readdirSync(conceptsDir) : []).toHaveLength(0);

    // 3) Confirm keeping only L1
    const confirmRes = await jsonRequest(app, "POST", API_PATHS.CONCEPTS_CONFIRM, {
      pending_key: pending.pending_key,
      name: "张三",
      summary: "文档库开发负责人",
      key_points: ["负责文档库核心研发"],
      evidence: [
        {
          document_id: l1.document_id,
          relative_path: l1.relative_path,
          content_hash: l1.content_hash,
          locator: l1.locator,
          excerpt: l1.excerpt,
        },
      ],
    });
    expect(confirmRes.status).toBe(200);
    const confirmed = confirmRes.json as ConceptWriteResponse;
    expect(confirmed.concept.evidence).toHaveLength(1);
    expect(confirmed.concept.evidence[0]?.locator).toBe("L1");

    // Document detail: L1 is bound via evidence, while L5 is NOT bound via evidence
    const docRes = await jsonRequest(app, "GET", apiPathHelpers.documentById(l1.document_id));
    expect(docRes.status).toBe(200);
    const docDetail = docRes.json as DocumentDetailResponse;
    expect(docDetail.line_bindings?.L1?.[0]).toMatchObject({
      concept_id: confirmed.concept.id,
      match_source: "evidence",
    });
    expect(docDetail.line_bindings?.L5?.some((b) => b.match_source === "evidence")).toBeFalsy();

    // Creating a second homonymous 张三 bound to L5 cleanly separates L1 vs L5
    const l5 = pending.evidence.find((ev) => ev.locator === "L5")!;
    const secondRes = await jsonRequest(app, "POST", API_PATHS.CONCEPTS, {
      name: "张三",
      summary: "产品推广销售负责人",
      key_points: ["负责产品渠道推广与销售"],
      evidence: [
        {
          document_id: l5.document_id,
          relative_path: l5.relative_path,
          content_hash: l5.content_hash,
          locator: l5.locator,
          excerpt: l5.excerpt,
        },
      ],
    });
    expect(secondRes.status).toBe(200);
    const second = secondRes.json as ConceptWriteResponse;

    const docAfterRes = await jsonRequest(app, "GET", apiPathHelpers.documentById(l1.document_id));
    const docAfter = docAfterRes.json as DocumentDetailResponse;
    expect(docAfter.line_bindings?.L1?.map((b) => b.concept_id)).toEqual([confirmed.concept.id]);
    expect(docAfter.line_bindings?.L5?.map((b) => b.concept_id)).toEqual([second.concept.id]);
  });

  it("removes wrong evidence via PATCH remove_evidence down to 0 while protecting free body and 409 CAS", async () => {
    const { dir } = createTempVault();
    writeVaultFile(
      dir,
      "notes/team.md",
      "[文档库]-开发负责人[[张三]]\n\n\n\n[产品推广]-销售负责人[[张三]]\n",
    );

    const { app, services } = createApp({ libraryRealDir: dir });
    await services.system.initializeOnBoot();
    await jsonRequest(app, "POST", API_PATHS.LIBRARY_SCAN);

    // Confirm with all 2 evidences first
    const confirmRes = await jsonRequest(app, "POST", API_PATHS.CONCEPTS_CONFIRM, {
      pending_key: "张三",
      name: "张三",
      summary: "文档库开发负责人",
      key_points: ["负责文档库核心研发"],
    });
    expect(confirmRes.status).toBe(200);
    const created = confirmRes.json as ConceptWriteResponse;
    expect(created.concept.evidence).toHaveLength(2);
    const l1 = created.concept.evidence.find((ev) => ev.locator === "L1")!;
    const l5 = created.concept.evidence.find((ev) => ev.locator === "L5")!;

    // Append custom free body on disk and rescan to verify block-patcher preserves it
    const noteAbs = path.join(dir, created.concept.note_path);
    const originalMd = fs.readFileSync(noteAbs, "utf8");
    const customFreeNote = "个人手写备注：这是研发部张三，不是销售部张三。";
    fs.writeFileSync(noteAbs, `${originalMd}\n${customFreeNote}\n`, "utf8");

    // Stale sha256 must trigger 409 without overwriting disk
    const conflictRes = await jsonRequest(
      app,
      "PATCH",
      apiPathHelpers.conceptById(created.concept.id),
      {
        name: created.concept.name,
        summary: created.concept.summary,
        key_points: created.concept.key_points,
        remove_evidence: [
          { document_id: l5.document_id, locator: l5.locator, excerpt: l5.excerpt },
        ],
        expected_file_sha256: created.file_sha256,
      },
    );
    expect(conflictRes.status).toBe(409);

    // Reload latest sha256 after rescan
    await jsonRequest(app, "POST", API_PATHS.LIBRARY_SCAN);
    const detail1 = (await jsonRequest(app, "GET", apiPathHelpers.conceptById(created.concept.id)))
      .json as ConceptDetailResponse;

    // Remove L5 only
    const patch1 = await jsonRequest(app, "PATCH", apiPathHelpers.conceptById(created.concept.id), {
      name: detail1.concept.name,
      summary: detail1.concept.summary,
      key_points: detail1.concept.key_points,
      remove_evidence: [{ document_id: l5.document_id, locator: l5.locator, excerpt: l5.excerpt }],
      expected_file_sha256: detail1.file_sha256,
    });
    expect(patch1.status).toBe(200);
    const updated1 = patch1.json as ConceptWriteResponse;
    expect(updated1.concept.evidence.map((ev) => ev.locator)).toEqual(["L1"]);
    expect(fs.readFileSync(noteAbs, "utf8")).toContain(customFreeNote);

    // Remove remaining L1 -> allowed down to 0 evidences (independent concept)
    const patch2 = await jsonRequest(app, "PATCH", apiPathHelpers.conceptById(created.concept.id), {
      name: updated1.concept.name,
      summary: updated1.concept.summary,
      key_points: updated1.concept.key_points,
      remove_evidence: [{ document_id: l1.document_id, locator: l1.locator, excerpt: l1.excerpt }],
      expected_file_sha256: updated1.file_sha256,
    });
    expect(patch2.status).toBe(200);
    const updated2 = patch2.json as ConceptWriteResponse;
    expect(updated2.concept.evidence).toHaveLength(0);
    expect(fs.readFileSync(noteAbs, "utf8")).toContain(customFreeNote);
  });

  it("同一目标完全重复或已不存在时，不得整组移除或空写版本", async () => {
    const { dir } = createTempVault();
    writeVaultFile(dir, "notes/test.md", "[[试运行]]从小流量开始。");
    const { app, services } = createApp({ libraryRealDir: dir });
    await services.system.initializeOnBoot();
    await jsonRequest(app, "POST", API_PATHS.LIBRARY_SCAN);
    const fields = { name: "试运行", summary: "上线阶段", key_points: [] };
    const confirmed = (
      await jsonRequest(app, "POST", API_PATHS.CONCEPTS_CONFIRM, {
        ...fields,
        pending_key: fields.name,
      })
    ).json as ConceptWriteResponse;
    const entry = confirmed.concept.evidence[0]!;
    const duplicate = (
      await jsonRequest(app, "POST", API_PATHS.CONCEPTS, {
        ...fields,
        name: "双份摘录",
        evidence: [entry, entry],
      })
    ).json as ConceptWriteResponse;
    expect(duplicate.concept.evidence).toHaveLength(2);
    for (const item of [confirmed, duplicate]) {
      const { document_id, locator, excerpt } = entry;
      const file = path.join(dir, item.concept.note_path);
      const before = fs.readFileSync(file, "utf8");
      const res = await jsonRequest(app, "PATCH", apiPathHelpers.conceptById(item.concept.id), {
        ...fields,
        name: item.concept.name,
        expected_file_sha256: item.file_sha256,
        remove_evidence: [
          { document_id, locator, excerpt: item === confirmed ? "已不存在" : excerpt },
        ],
      });
      expect(res.status).toBe(422);
      expect(fs.readFileSync(file, "utf8")).toBe(before);
    }
  });

  it("字段含分隔符时不混淆位置与摘录，合并移除不清理未选的历史记录", async () => {
    const { dir } = createTempVault();
    writeVaultFile(dir, "notes/test.md", "[[试运行]]::开始。\n第二阶段。");
    const { app, services } = createApp({ libraryRealDir: dir });
    await services.system.initializeOnBoot();
    await jsonRequest(app, "POST", API_PATHS.LIBRARY_SCAN);
    const fields = { name: "试运行", summary: "上线阶段", key_points: [] };
    const confirmed = (
      await jsonRequest(app, "POST", API_PATHS.CONCEPTS_CONFIRM, {
        ...fields,
        pending_key: fields.name,
      })
    ).json as ConceptWriteResponse;
    const entry = confirmed.concept.evidence[0]!;
    const { document_id, locator, excerpt } = entry;
    const collision = await jsonRequest(
      app,
      "PATCH",
      apiPathHelpers.conceptById(confirmed.concept.id),
      {
        ...fields,
        expected_file_sha256: confirmed.file_sha256,
        remove_evidence: [{ document_id, locator: `${locator}::[[试运行]]`, excerpt: "开始。" }],
      },
    );
    expect.soft(collision.status).toBe(422);
    const other = { ...entry, locator: "L2", excerpt: "第二阶段。" };
    const data = { ...fields, name: "试运行流程" };
    const base = (
      await jsonRequest(app, "POST", API_PATHS.CONCEPTS, {
        ...data,
        evidence: [other, other, entry],
      })
    ).json as ConceptWriteResponse;
    const url = apiPathHelpers.conceptById(base.concept.id);
    const patch = { ...data, expected_file_sha256: base.file_sha256 };
    const concurrent = await jsonRequest(app, "PATCH", url, { ...patch, summary: "另一人的修改" });
    expect(concurrent.status).toBe(200);
    const res = await jsonRequest(app, "PATCH", url, {
      ...patch,
      remove_evidence: [{ document_id, locator, excerpt }],
    });
    expect(res.status).toBe(200);
    expect((res.json as ConceptWriteResponse).concept).toMatchObject({
      summary: "另一人的修改",
      evidence: [other, other],
    });
  });
});
