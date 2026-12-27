import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { API_PATHS, ListConceptsResponseSchema, apiPathHelpers } from "@cheeses/shared";
import { afterEach, describe, expect, it } from "vitest";
import { closeSqliteHandlesInDir } from "../../../../../vitest.setup.js";
import { createApp } from "../../../src/app.js";
import { enrichConceptCardsFreshness } from "../../../src/domains/ontology/evidence-freshness-service.js";

const tmpDirs: string[] = [];

function makeTempLibrary(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-v314-w2-cards-"));
  tmpDirs.push(dir);
  return fs.realpathSync(dir);
}

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) {
    closeSqliteHandlesInDir(dir);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("v3.14 W2 (#274) concept card first-evidence locator projection (UI-R5-01)", () => {
  it("projects resolved/initial first-evidence locators, hides them for other authors, and keeps warnings after acknowledge", async () => {
    const libDir = makeTempLibrary();
    const docPath = path.join(libDir, "arch.md");
    fs.writeFileSync(
      docPath,
      "# 架构说明\n\n所有正式知识落盘经单一串行队列原子执行。\n重复示警句子。\n待改写原句。\n",
      "utf8",
    );

    const { app, services } = createApp({ libraryRealDir: libDir, watcherEnabled: false });
    try {
      expect((await app.request(API_PATHS.LIBRARY_SCAN, { method: "POST" })).status).toBe(200);
      const doc = services.store
        .listDocuments()
        .find((d) => d.document.relative_path === "arch.md")!;

      const domRes = await app.request(API_PATHS.DOMAINS, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "架构域" }),
      });
      const { domain } = (await domRes.json()) as { domain: { id: string } };

      const createConcept = async (name: string, locator: string, excerpt: string) => {
        const res = await app.request(API_PATHS.CONCEPTS, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            name,
            summary: `${name}简介`,
            key_points: ["要点"],
            domain_ids: [domain.id],
            evidence: [
              {
                document_id: doc.document.id,
                relative_path: "arch.md",
                content_hash: doc.document.content_hash,
                locator,
                excerpt,
              },
            ],
          }),
        });
        expect(res.status).toBe(200);
        return ((await res.json()) as { concept: { id: string } }).concept.id;
      };

      const shiftedId = await createConcept(
        "串行落盘",
        "L3",
        "所有正式知识落盘经单一串行队列原子执行。",
      );
      const dupId = await createConcept("重复句概念", "L4", "重复示警句子。");

      // 未变更：首条证据初始位置投影、无 resolved（与初始相同不重复投影）
      const before = enrichConceptCardsFreshness(
        services.store,
        ListConceptsResponseSchema.parse(
          await (await app.request(`${API_PATHS.CONCEPTS}?status=certified`)).json(),
        ),
      );
      expect(before.items.find((c) => c.id === shiftedId)?.first_evidence_locator).toBe("L3");
      expect(before.items.find((c) => c.id === shiftedId)?.first_evidence_resolved_locator).toBe(
        "L3",
      );

      // 文首插入 2 行并复制重复句
      fs.writeFileSync(
        docPath,
        "新增前言第一行\n新增前言第二行\n# 架构说明\n\n所有正式知识落盘经单一串行队列原子执行。\n重复示警句子。\n重复示警句子。\n待改写原句。\n",
        "utf8",
      );
      expect((await app.request(API_PATHS.LIBRARY_SCAN, { method: "POST" })).status).toBe(200);

      // 唯一平移：初始 L3 + 新 L5；重复句：仅初始 L4、无 resolved，并亮灯
      const shifted = enrichConceptCardsFreshness(
        services.store,
        ListConceptsResponseSchema.parse(
          await (await app.request(`${API_PATHS.CONCEPTS}?status=certified`)).json(),
        ),
      );
      const shiftedCard = shifted.items.find((c) => c.id === shiftedId);
      expect(shiftedCard?.first_evidence_locator).toBe("L3");
      expect(shiftedCard?.first_evidence_resolved_locator).toBe("L5");
      expect(shiftedCard?.freshness).toBe("fresh");

      const dupCard = shifted.items.find((c) => c.id === dupId);
      expect(dupCard?.first_evidence_locator).toBe("L4");
      expect(dupCard?.first_evidence_resolved_locator).toBeUndefined();
      expect(dupCard?.freshness).toBe("source_changed");

      // 防掩盖：acknowledge 只刷新文档基线，重复句卡片仍保留 source_changed 与初始位置
      const ackRes = await app.request(apiPathHelpers.documentAcknowledge(doc.document.id), {
        method: "POST",
      });
      expect(ackRes.status).toBe(200);
      const afterAck = enrichConceptCardsFreshness(
        services.store,
        ListConceptsResponseSchema.parse(
          await (await app.request(`${API_PATHS.CONCEPTS}?status=certified`)).json(),
        ),
      );
      const dupAfterAck = afterAck.items.find((c) => c.id === dupId);
      expect(dupAfterAck?.freshness).toBe("source_changed");
      expect(dupAfterAck?.first_evidence_locator).toBe("L4");
      expect(dupAfterAck?.first_evidence_resolved_locator).toBeUndefined();

      // 作者隔离：文档归属 alice 后，bob 看不到首条证据行号投影（零泄露），freshness 不暴露异常
      await services.command.runExclusive(async () => {
        const current = services.store.getOntology();
        await services.command.persistOntologyUnlocked({
          ...current,
          member_source_dirs: [{ path_prefix: "arch.md", user_id: "alice" }],
        });
      });
      await services.command.updateSourceDocumentAuthor(doc.document.id, "alice");
      const asOwner = enrichConceptCardsFreshness(
        services.store,
        ListConceptsResponseSchema.parse(
          await (await app.request(`${API_PATHS.CONCEPTS}?status=certified`)).json(),
        ),
        { kind: "user", user_id: "owner", system_role: "owner" },
      );
      expect(asOwner.items.find((c) => c.id === dupId)?.freshness).toBe("source_changed");
      expect(asOwner.items.find((c) => c.id === dupId)?.first_evidence_locator).toBe("L4");
      // 故意用上一步（owner 视角）已投影出行号的卡片再过 bob 视角，确保旧字段被清掉而非漏出
      const asBob = enrichConceptCardsFreshness(services.store, asOwner, {
        kind: "user",
        user_id: "bob",
        system_role: "contributor",
      });
      const bobCard = asBob.items.find((c) => c.id === dupId);
      expect(bobCard?.first_evidence_locator).toBeUndefined();
      expect(bobCard?.first_evidence_resolved_locator).toBeUndefined();
      expect(bobCard?.freshness).toBe("fresh");
    } finally {
      (services.store as { close?: () => void }).close?.();
    }
  });
});
