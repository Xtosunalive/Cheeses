import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { API_PATHS, apiPathHelpers } from "@cheeses/shared";
import { afterEach, describe, expect, it } from "vitest";
import { closeSqliteHandlesInDir } from "../../../../vitest.setup.js";
import { createApp } from "../../src/app.js";

/**
 * v1.4 M14b 后端契约测试（ADR-086 / ADR-087）：
 * 1. `POST /api/concepts/pending`：划词 1 击暂存（0 真身落盘、即时进入文档 line_bindings）、
 *    多行幂等追加、撞已确认同名概念返回 matched_certified 不重复建 pending、人工显式覆写
 *    清除旧驳回指纹、VAL-08 拦截伪造摘录；
 * 2. `GET /api/relations/pending` & `POST /api/relations/pending/:id/confirm`
 *    (`cascade_confirm_endpoints: true`)：集中查询带双端 ready 标志、端点缺简介 422 零落盘、
 *    完整草稿单次 Command 队列原子联动落盘概念页 + 关系。
 */

const tmpDirs: string[] = [];

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) {
    closeSqliteHandlesInDir(dir);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeVault(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-m14b-api-"));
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

describe("v1.4 M14b API: 划词暂存（POST /api/concepts/pending）与候选关系集中联动确认", () => {
  it("stashes manual_selection pending with zero disk truth writes, appends idempotently, handles certified collision, and overrides prior rejection", async () => {
    const dir = makeVault();
    fs.mkdirSync(path.join(dir, "notes"), { recursive: true });
    const notePath = path.join(dir, "notes/reading.md");
    const originalMd = [
      "# 阅读流测试",
      "",
      "分布式系统常用背压机制保护消费端稳定性。",
      "流量激增时背压机制会通知上游降速。",
      "此外死信队列负责隔离不可恢复的异常消息。",
      "",
    ].join("\n");
    fs.writeFileSync(notePath, originalMd, "utf8");

    const { app, services } = createApp({ libraryRealDir: dir, watcherEnabled: false });
    try {
      await services.documents.scanLibrary();
      const doc = services.store.listDocuments()[0]!;

      // 预置一个已确认概念「死信队列」（带别名 DLQ）
      await services.ontology.createConcept({
        name: "死信队列",
        aliases: ["DLQ"],
        summary: "隔离消费失败消息的缓冲队列。",
        key_points: ["超出重试次数转入"],
        tags: [],
        properties: {},
      });

      const conceptsDir = path.join(dir, "concepts");
      const filesBefore = fs.existsSync(conceptsDir) ? fs.readdirSync(conceptsDir) : [];

      // 1. 首次 1 击暂存「背压机制」
      const res1 = await app.request(API_PATHS.CONCEPTS_PENDING, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: "背压机制",
          evidence: {
            document_id: doc.document.id,
            relative_path: doc.document.relative_path,
            content_hash: doc.document.content_hash,
            locator: "L3",
            excerpt: "分布式系统常用背压机制保护消费端稳定性。",
          },
        }),
      });
      expect(res1.status).toBe(200);
      const body1 = (await res1.json()) as {
        status: string;
        pending?: { origin: string; evidence: unknown[] };
      };
      expect(body1.status).toBe("created");
      expect(body1.pending?.origin).toBe("manual_selection");
      expect(body1.pending?.evidence).toHaveLength(1);

      // 0 真身改动：concepts/ 文件数未增，用户原 .md 逐字节不变
      expect(fs.readdirSync(conceptsDir)).toEqual(filesBefore);
      expect(fs.readFileSync(notePath, "utf8")).toBe(originalMd);

      // 文档详情接口立刻返回 line_bindings（L3 亮琥珀标注）
      const docRes = await app.request(apiPathHelpers.documentById(doc.document.id));
      const docDetail = (await docRes.json()) as {
        line_bindings: Record<string, Array<{ kind: string; name: string }>>;
      };
      expect(
        docDetail.line_bindings.L3?.some((b) => b.kind === "pending" && b.name === "背压机制"),
      ).toBe(true);

      // 2. 第二行再次暂存同一词 → status=appended 且 evidence 变为 2 条；重复提交同一行幂等仍为 2 条
      const res2 = await app.request(API_PATHS.CONCEPTS_PENDING, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: "背压机制",
          evidence: {
            document_id: doc.document.id,
            relative_path: doc.document.relative_path,
            content_hash: doc.document.content_hash,
            locator: "L4",
            excerpt: "流量激增时背压机制会通知上游降速。",
          },
        }),
      });
      expect(res2.status).toBe(200);
      const body2 = (await res2.json()) as { status: string; pending?: { evidence: unknown[] } };
      expect(body2.status).toBe("appended");
      expect(body2.pending?.evidence).toHaveLength(2);

      const resDup = await app.request(API_PATHS.CONCEPTS_PENDING, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: "背压机制",
          evidence: {
            document_id: doc.document.id,
            relative_path: doc.document.relative_path,
            content_hash: doc.document.content_hash,
            locator: "L4",
            excerpt: "流量激增时背压机制会通知上游降速。",
          },
        }),
      });
      const bodyDup = (await resDup.json()) as { pending?: { evidence: unknown[] } };
      expect(bodyDup.pending?.evidence).toHaveLength(2);

      // 3. 撞同名/别名已确认概念「死信队列」→ 不建重复 pending，返回 matched_certified
      const resCollision = await app.request(API_PATHS.CONCEPTS_PENDING, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: "死信队列",
          evidence: {
            document_id: doc.document.id,
            relative_path: doc.document.relative_path,
            content_hash: doc.document.content_hash,
            locator: "L5",
            excerpt: "此外死信队列负责隔离不可恢复的异常消息。",
          },
        }),
      });
      expect(resCollision.status).toBe(200);
      const bodyCollision = (await resCollision.json()) as {
        status: string;
        matched_concepts?: Array<{ name: string }>;
      };
      expect(bodyCollision.status).toBe("matched_certified");
      expect(bodyCollision.matched_concepts?.[0]?.name).toBe("死信队列");
      expect(services.store.getPendingConcept("死信队列")).toBeUndefined();

      // 4. 忽略后再人工显式暂存 → 清除旧驳回指纹并重新入 pending
      await services.ontology.rejectPendingConcept({ pending_key: "背压机制" });
      expect(services.store.getDecisions().some((d) => d.fingerprint === "concept:背压机制")).toBe(
        true,
      );
      const resOverride = await app.request(API_PATHS.CONCEPTS_PENDING, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: "背压机制",
          evidence: {
            document_id: doc.document.id,
            relative_path: doc.document.relative_path,
            content_hash: doc.document.content_hash,
            locator: "L3",
            excerpt: "分布式系统常用背压机制保护消费端稳定性。",
          },
        }),
      });
      expect(resOverride.status).toBe(200);
      expect(services.store.getPendingConcept("背压机制")).toBeDefined();
      expect(services.store.getDecisions().some((d) => d.fingerprint === "concept:背压机制")).toBe(
        false,
      );

      // 5. VAL-08：伪造摘录必须 422 拦截
      const resBadExcerpt = await app.request(API_PATHS.CONCEPTS_PENDING, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: "假概念",
          evidence: {
            document_id: doc.document.id,
            relative_path: doc.document.relative_path,
            content_hash: doc.document.content_hash,
            locator: "L3",
            excerpt: "这句话在 L3 根本不存在",
          },
        }),
      });
      expect(resBadExcerpt.status).toBe(422);
    } finally {
      closeStoreIfPossible(services.store);
    }
  });

  it("lists centralized pending relations with readiness flags and atomically cascades endpoint confirmation only when all VAL rules pass", async () => {
    const dir = makeVault();
    fs.mkdirSync(path.join(dir, "notes"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "notes/rel.md"),
      "# 关系联动测试\n\n熔断器依赖健康检查并配合降级策略保护上游。\n",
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
        excerpt: "熔断器依赖健康检查并配合降级策略保护上游。",
      };

      const breaker = await services.ontology.createConcept({
        name: "熔断器",
        aliases: [],
        summary: "下游故障率超标时快速失败的保护模式。",
        key_points: ["阻止级联雪崩"],
        tags: [],
        properties: {},
        evidence: [ev],
      });

      // 两个 pending 概念：一个草稿完整（健康检查），一个缺简介（降级策略；要点选填，空要点不算未就绪）
      services.store.upsertPendingConcept({
        pending_key: "健康检查",
        origin: "llm_discovery",
        run_id: "run-1",
        name: "健康检查",
        certification: "pending",
        draft_summary: "周期探测下游节点存活状态的探针机制。",
        draft_key_points: ["为熔断器半开探测提供依据"],
        draft_properties: {},
        evidence: [ev],
      });
      services.store.upsertPendingConcept({
        pending_key: "降级策略",
        origin: "manual_selection",
        run_id: "",
        name: "降级策略",
        certification: "pending",
        draft_summary: "",
        draft_key_points: [],
        draft_properties: {},
        evidence: [ev],
      });

      services.store.insertPendingRelation({
        pending_rel_id: "pr-ready",
        run_id: "run-1",
        source_ref_kind: "concept",
        source_ref: breaker.concept.id,
        source_name: "熔断器",
        target_ref_kind: "pending",
        target_ref: "健康检查",
        target_name: "健康检查",
        relation_type: "DEPENDS_ON",
        rationale: "熔断器依赖健康检查判断下游恢复。",
        evidence: [ev],
        created_at: new Date().toISOString(),
      });
      services.store.insertPendingRelation({
        pending_rel_id: "pr-incomplete",
        run_id: "run-1",
        source_ref_kind: "concept",
        source_ref: breaker.concept.id,
        source_name: "熔断器",
        target_ref_kind: "pending",
        target_ref: "降级策略",
        target_name: "降级策略",
        relation_type: "PAIRS_WITH",
        rationale: "熔断器常与降级策略配合使用。",
        evidence: [ev],
        created_at: new Date().toISOString(),
      });

      // 1. GET /api/relations/pending 返回 2 条并带准确双端 ready 标志
      const listRes = await app.request(API_PATHS.RELATIONS_PENDING);
      expect(listRes.status).toBe(200);
      const listBody = (await listRes.json()) as {
        total: number;
        items: Array<{
          pending_rel_id: string;
          source_ready_to_confirm: boolean;
          target_ready_to_confirm: boolean;
        }>;
      };
      expect(listBody.total).toBe(2);
      const readyItem = listBody.items.find((i) => i.pending_rel_id === "pr-ready");
      const incompleteItem = listBody.items.find((i) => i.pending_rel_id === "pr-incomplete");
      expect(readyItem?.source_ready_to_confirm).toBe(true);
      expect(readyItem?.target_ready_to_confirm).toBe(true);
      expect(incompleteItem?.target_ready_to_confirm).toBe(false);

      // 2. 端点缺简介时走 cascade_confirm_endpoints=true → 422 中止且 0 文件落盘
      const conceptsDir = path.join(dir, "concepts");
      const filesBefore = fs.readdirSync(conceptsDir);
      const badCascade = await app.request(apiPathHelpers.relationPendingConfirm("pr-incomplete"), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ cascade_confirm_endpoints: true }),
      });
      expect(badCascade.status).toBe(422);
      expect(fs.readdirSync(conceptsDir)).toEqual(filesBefore);
      expect(services.store.listRelations()).toHaveLength(0);

      // 3. 完整草稿端点走 cascade_confirm_endpoints=true → 一次性落盘「健康检查」概念页与正式关系
      const okCascade = await app.request(apiPathHelpers.relationPendingConfirm("pr-ready"), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ cascade_confirm_endpoints: true }),
      });
      expect(okCascade.status).toBe(200);
      const okBody = (await okCascade.json()) as {
        relation: { relation_type: string; assertion_origin: string };
        confirmed_concepts?: Array<{ name: string }>;
        ontology_version: number;
      };
      expect(okBody.confirmed_concepts?.map((c) => c.name)).toEqual(["健康检查"]);
      expect(okBody.relation.relation_type).toBe("DEPENDS_ON");
      expect(okBody.relation.assertion_origin).toBe("ai_confirmed");
      expect(services.store.getPendingConcept("健康检查")).toBeUndefined();
      expect(services.store.getPendingRelation("pr-ready")).toBeNull();
      expect(services.store.listRelations()).toHaveLength(1);
    } finally {
      closeStoreIfPossible(services.store);
    }
  });
});
