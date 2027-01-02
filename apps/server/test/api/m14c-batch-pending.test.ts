import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { API_PATHS, apiPathHelpers } from "@cheeses/shared";
import { afterEach, describe, expect, it } from "vitest";
import { closeSqliteHandlesInDir } from "../../../../vitest.setup.js";
import { createApp } from "../../src/app.js";

/**
 * v1.4 M14c 批量确认与批量忽略 API 集成测试（ADR-085 / 契约 07 §2.1）：
 * - `POST /api/concepts/batch-confirm`：完整草稿逐条转正落盘，草稿未就绪（缺简介——要点选填 `ADR-096`）/不存在项记入 `skipped[]`
 *   而不中断其余合法条目；
 * - `POST /api/concepts/batch-reject`：单次原子写 `ontology/decisions.yaml`（不递增版本）
 *   并级联清理 `pending_concepts / synonym_clusters / pending_relations`；
 * - 列表投影 `GET /api/concepts?status=pending` 如实带出 `ready_to_confirm` 布尔位；
 * - 边界校验：空数组与 >50 条一律 422。
 */

const tmpDirs: string[] = [];

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) {
    closeSqliteHandlesInDir(dir);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeVault(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-m14c-api-"));
  tmpDirs.push(dir);
  return fs.realpathSync(dir);
}

function closeStoreIfPossible(store: unknown): void {
  if (
    store &&
    typeof store === "object" &&
    "close" in store &&
    typeof (store as { close?: unknown }).close === "function"
  ) {
    (store as { close: () => void }).close();
  }
}

describe("v1.4 M14c API: 批量确认与批量忽略（POST /api/concepts/batch-confirm|batch-reject）", () => {
  it("batch-confirms valid drafts while skipping incomplete/missing keys, and batch-rejects atomically with cascade cleanup", async () => {
    const dir = makeVault();
    fs.mkdirSync(path.join(dir, "notes"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "notes/batch.md"),
      "# 批量测试\n\n缓存层常用布隆过滤器、滑动窗口、零拷贝与待补全词。\n",
      "utf8",
    );

    const { app, services } = createApp({ libraryRealDir: dir, watcherEnabled: false });
    try {
      await services.documents.scanLibrary();
      const doc = services.store.listDocuments()[0]!;
      const ev = {
        document_id: doc.document.id,
        relative_path: doc.document.relative_path,
        content_hash: doc.document.content_hash,
        locator: "L3",
        excerpt: "缓存层常用布隆过滤器、滑动窗口、零拷贝与待补全词。",
      };

      services.store.upsertPendingConcept({
        pending_key: "布隆过滤器",
        origin: "llm_discovery",
        run_id: "run-1",
        name: "布隆过滤器",
        certification: "pending",
        draft_summary: "低内存拦截不存在键的概率型数据结构。",
        draft_key_points: ["绝不漏判不存在", "常用于缓存穿透前置拦截"],
        draft_properties: { 类别: "数据结构" },
        evidence: [ev],
      });
      services.store.upsertPendingConcept({
        pending_key: "滑动窗口",
        origin: "llm_discovery",
        run_id: "run-1",
        name: "滑动窗口",
        certification: "pending",
        draft_summary: "按细粒度时间片统计并发请求率的限流算法。",
        draft_key_points: ["消除固定窗口边界突发毛刺"],
        draft_properties: {},
        evidence: [ev],
      });
      services.store.upsertPendingConcept({
        pending_key: "零拷贝",
        origin: "llm_discovery",
        run_id: "run-1",
        name: "零拷贝",
        certification: "pending",
        draft_summary: "减少内核态到用户态内存拷贝的高吞吐机制。",
        draft_key_points: ["依赖 sendfile 或 mmap"],
        draft_properties: {},
        evidence: [ev],
      });
      services.store.upsertPendingConcept({
        pending_key: "待补全词",
        origin: "manual_selection",
        run_id: "",
        name: "待补全词",
        certification: "pending",
        draft_summary: "",
        draft_key_points: [],
        draft_properties: {},
        evidence: [{ ...ev, excerpt: "   " }],
      });
      // 要点选填（ADR-096）：有简介、无要点的候选同样就绪——列表与详情同一判据
      services.store.upsertPendingConcept({
        pending_key: "仅简介词",
        origin: "llm_discovery",
        run_id: "run-1",
        name: "仅简介词",
        certification: "pending",
        draft_summary: "只有简介、不填要点的候选。",
        draft_key_points: [],
        draft_properties: {},
        evidence: [ev],
      });

      // 1. 列表接口带出 ready_to_confirm
      const listRes = await app.request(`${API_PATHS.CONCEPTS}?status=pending`);
      const listBody = (await listRes.json()) as {
        items: Array<{ name: string; ready_to_confirm?: boolean }>;
      };
      expect(listBody.items.find((i) => i.name === "布隆过滤器")?.ready_to_confirm).toBe(true);
      expect(listBody.items.find((i) => i.name === "仅简介词")?.ready_to_confirm).toBe(true);
      expect(listBody.items.find((i) => i.name === "待补全词")?.ready_to_confirm).toBe(false);
      // 详情接口的就绪位与列表同一判据（修前详情仍按「要点必填」计算，与列表不一致）
      for (const [name, expected] of [
        ["仅简介词", true],
        ["布隆过滤器", true],
        ["待补全词", false],
      ] as const) {
        const detailRes = await app.request(apiPathHelpers.conceptPendingByKey(name));
        expect(detailRes.status).toBe(200);
        const detailBody = (await detailRes.json()) as { ready_to_confirm: boolean };
        expect(detailBody.ready_to_confirm, name).toBe(expected);
      }

      // 2. 批量确认：2 条合法 + 1 条缺简介（要点选填，空要点不影响就绪） + 1 条不存在
      const confirmRes = await app.request(API_PATHS.CONCEPTS_BATCH_CONFIRM, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          pending_keys: ["布隆过滤器", "滑动窗口", "待补全词", "不存在的词"],
        }),
      });
      expect(confirmRes.status).toBe(200);
      const confirmBody = (await confirmRes.json()) as {
        confirmed: Array<{ name: string }>;
        skipped: Array<{ pending_key: string; reason: string }>;
        ontology_version: number;
      };
      expect(confirmBody.confirmed.map((c) => c.name)).toEqual(["布隆过滤器", "滑动窗口"]);
      expect(confirmBody.skipped.map((s) => s.pending_key)).toEqual(["待补全词", "不存在的词"]);
      expect(services.store.getPendingConcept("布隆过滤器")).toBeUndefined();
      expect(services.store.getPendingConcept("滑动窗口")).toBeUndefined();
      expect(services.store.getPendingConcept("待补全词")).toBeDefined();

      const versionBeforeReject = confirmBody.ontology_version;

      // 3. 批量忽略：单次原子写 decisions.yaml（不递增版本）并级联清 pending_relations
      const rejectRes = await app.request(API_PATHS.CONCEPTS_BATCH_REJECT, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          pending_keys: ["零拷贝", "待补全词", "已消失词"],
        }),
      });
      expect(rejectRes.status).toBe(200);
      const rejectBody = (await rejectRes.json()) as {
        rejected_keys: string[];
        skipped: Array<{ pending_key: string }>;
      };
      expect(rejectBody.rejected_keys).toEqual(["零拷贝", "待补全词"]);
      expect(rejectBody.skipped.map((s) => s.pending_key)).toEqual(["已消失词"]);
      expect(services.store.getMeta().currentOntologyVersion).toBe(versionBeforeReject);
      expect(services.store.getDecisions().some((d) => d.fingerprint === "concept:零拷贝")).toBe(
        true,
      );
      expect(services.store.getDecisions().some((d) => d.fingerprint === "concept:待补全词")).toBe(
        true,
      );

      // 4. 边界校验：空数组与 >50 条返回 422
      const emptyRes = await app.request(API_PATHS.CONCEPTS_BATCH_CONFIRM, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ pending_keys: [] }),
      });
      expect(emptyRes.status).toBe(422);

      const overLimitRes = await app.request(API_PATHS.CONCEPTS_BATCH_REJECT, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          pending_keys: Array.from({ length: 51 }, (_, i) => `k-${i}`),
        }),
      });
      expect(overLimitRes.status).toBe(422);
    } finally {
      closeStoreIfPossible(services.store);
    }
  });

  it("unlocks ready_to_confirm and batch-confirms model-free pending via first-sentence fallback while skipping quarantined candidates", async () => {
    const dir = makeVault();
    fs.mkdirSync(path.join(dir, "notes"), { recursive: true });
    fs.mkdirSync(path.join(dir, "blocked"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "notes/fallback.md"),
      "# 无模型兜底\n\n使用 [[兜底候选词]] 可降低重复请求。第二句不入摘要。\n",
      "utf8",
    );
    fs.writeFileSync(
      path.join(dir, "blocked/secret.md"),
      "# 排除目录\n\n包含 [[隔离候选词]] 的排除摘录。\n",
      "utf8",
    );

    const { app, services } = createApp({ libraryRealDir: dir, watcherEnabled: false });
    try {
      await services.documents.scanLibrary();
      const blockedDoc = services.store
        .listDocuments()
        .find((d) => d.document.relative_path === "blocked/secret.md")!;
      services.store.upsertPendingConcept({
        pending_key: "隔离候选词",
        origin: "llm_discovery",
        run_id: "run-1",
        name: "隔离候选词",
        certification: "pending",
        draft_summary: "已有简介但位于排除目录。",
        draft_key_points: [],
        draft_properties: {},
        evidence: [
          {
            document_id: blockedDoc.document.id,
            relative_path: blockedDoc.document.relative_path,
            content_hash: blockedDoc.document.content_hash,
            locator: "L3",
            excerpt: "包含 [[隔离候选词]] 的排除摘录。",
          },
        ],
      });

      const ignoreRes = await app.request(API_PATHS.SETTINGS_IGNORE_PATHS, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ source_root: "default", path_prefix: "blocked" }),
      });
      expect(ignoreRes.status).toBe(200);

      const listRes = await app.request(`${API_PATHS.CONCEPTS}?status=pending`);
      expect(listRes.status).toBe(200);
      const listBody = (await listRes.json()) as {
        items: Array<{ name: string; ready_to_confirm?: boolean }>;
      };
      expect(listBody.items.find((i) => i.name === "兜底候选词")?.ready_to_confirm).toBe(true);

      const confirmRes = await app.request(API_PATHS.CONCEPTS_BATCH_CONFIRM, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          pending_keys: ["兜底候选词", "隔离候选词"],
        }),
      });
      expect(confirmRes.status).toBe(200);
      const confirmBody = (await confirmRes.json()) as {
        confirmed: Array<{ name: string; concept_id: string }>;
        skipped: Array<{ pending_key: string; reason: string }>;
      };
      expect(confirmBody.confirmed.map((c) => c.name)).toEqual(["兜底候选词"]);
      expect(confirmBody.skipped.map((s) => s.pending_key)).toEqual(["隔离候选词"]);
      const confirmedConcept = services.store.getConceptById(confirmBody.confirmed[0]!.concept_id);
      expect(confirmedConcept?.concept.summary).toBe("使用 兜底候选词 可降低重复请求。");

      const rejectRes = await app.request(API_PATHS.CONCEPTS_BATCH_REJECT, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          pending_keys: ["隔离候选词"],
        }),
      });
      expect(rejectRes.status).toBe(200);
      const rejectBody = (await rejectRes.json()) as {
        rejected_keys: string[];
        skipped: Array<{ pending_key: string; reason: string }>;
      };
      expect(rejectBody.rejected_keys).toEqual([]);
      expect(rejectBody.skipped).toEqual([
        { pending_key: "隔离候选词", reason: "来源目录已被排除，无法批量忽略" },
      ]);
    } finally {
      closeStoreIfPossible(services.store);
    }
  });
});
