import fs from "node:fs";
import path from "node:path";
import { API_PATHS, PendingConceptSchema, apiPathHelpers } from "@cheeses/shared";
import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { createTempVault } from "../../../../vitest.setup.js";
import { createApp } from "../../src/app.js";
import { SqliteFtsReadModelStore } from "../../src/core/sqlite-store.js";

/**
 * 证据路径随源文档移动保鲜回归（#76）：证据以 `document_id` 为身份，`relative_path` 是写入
 * 当时的路径快照。同哈希移动保 UUID 后：① 检测到移动的那轮扫描即回写候选 / 候选关系证据
 * 路径（仅路径变，`content_hash` / `locator` / `excerpt` / `discovered_at` 不动，零变化零写）；
 * ② 回写前的窗口期卡片显示与确认落盘同样按活文档现路径；③ 文档移出后旧目录再被排除，
 * 不再因过期快照误隔离。全部跑在 `os.tmpdir()` 隔离 vault。
 */

const OLD_REL = "旧目录/interview.md";
const NEW_REL = "新目录/interview.md";
const EXCERPT = "产品化自我介绍框架要点。";

function openIndexDb(vaultRealDir: string): Database.Database {
  return new Database(path.join(vaultRealDir, ".cheeses", "index.sqlite"), { readonly: true });
}

function seedPending(
  store: ReturnType<typeof createApp>["services"]["store"],
  pendingKey: string,
  evidence: { document_id: string; relative_path: string; content_hash: string },
): void {
  store.upsertPendingConcept(
    PendingConceptSchema.parse({
      pending_key: pendingKey,
      name: pendingKey,
      certification: "pending",
      origin: "llm_discovery",
      draft_summary: `${pendingKey}的草稿简介。`,
      evidence: [{ ...evidence, locator: "L3", excerpt: EXCERPT }],
    }),
  );
}

describe("pending evidence path stays aligned with the live source document (#76)", () => {
  it("rewrites stored candidate / relation evidence paths on the scan that detects a same-hash move, touching nothing else", async () => {
    const vault = createTempVault("cheeses-evidence-path-realign-");
    fs.mkdirSync(path.join(vault.realDir, "旧目录"), { recursive: true });
    fs.mkdirSync(path.join(vault.realDir, "新目录"), { recursive: true });
    fs.writeFileSync(path.join(vault.realDir, OLD_REL), `# 面试漫谈\n\n${EXCERPT}\n`, "utf8");

    const { app, services } = createApp({
      libraryRealDir: vault.realDir,
      authMode: "disabled_local_only",
    });
    try {
      await services.documents.scanLibrary();
      const doc = services.store.getDocumentByRelPath(OLD_REL)!;
      const snapshot = {
        document_id: doc.document.id,
        relative_path: OLD_REL,
        content_hash: doc.document.content_hash,
      };
      seedPending(services.store, "产品化自我介绍框架", snapshot);
      seedPending(services.store, "面试复盘方法", snapshot);
      services.store.insertPendingRelation({
        pending_rel_id: "pr-evidence-path",
        run_id: "run-evidence-path",
        source_ref_kind: "pending",
        source_ref: "产品化自我介绍框架",
        source_name: "产品化自我介绍框架",
        target_ref_kind: "pending",
        target_ref: "面试复盘方法",
        target_name: "面试复盘方法",
        relation_type: "RELATED_TO",
        rationale: "同篇材料的语义关联。",
        evidence: [{ ...snapshot, locator: "L3", excerpt: EXCERPT }],
        created_at: "2026-01-01T00:00:00.000Z",
      });

      // 移动前再扫一轮：无路径变化，不得产生任何回写（发现时间保持不变）
      await services.documents.scanLibrary();
      const db = openIndexDb(vault.realDir);
      const rowOf = (pendingKey: string) =>
        db
          .prepare(
            "SELECT discovered_at, evidence_json FROM pending_concepts WHERE pending_key = ?",
          )
          .get(pendingKey) as { discovered_at: string; evidence_json: string };
      const discoveredBefore = rowOf("产品化自我介绍框架").discovered_at;

      fs.renameSync(path.join(vault.realDir, OLD_REL), path.join(vault.realDir, NEW_REL));
      const scan = await services.documents.scanLibrary();
      expect(scan.auto_moved_docs).toEqual([{ from_path: OLD_REL, to_path: NEW_REL }]);

      // ① 存储：候选与候选关系证据路径回写为现路径，其余字段不动
      const row = rowOf("产品化自我介绍框架");
      expect(JSON.parse(row.evidence_json)).toEqual([
        {
          document_id: snapshot.document_id,
          relative_path: NEW_REL,
          content_hash: snapshot.content_hash,
          locator: "L3",
          excerpt: EXCERPT,
        },
      ]);
      expect(row.discovered_at).toBe(discoveredBefore);
      expect(
        db
          .prepare("SELECT evidence_json FROM pending_relations WHERE pending_rel_id = ?")
          .get("pr-evidence-path"),
      ).toMatchObject({ evidence_json: expect.stringContaining(NEW_REL) });

      // 内存镜像与派生读表同源
      expect(services.store.getPendingConcept("产品化自我介绍框架")?.evidence[0]).toMatchObject({
        relative_path: NEW_REL,
        content_hash: snapshot.content_hash,
        locator: "L3",
        excerpt: EXCERPT,
      });
      expect(services.store.getPendingRelation("pr-evidence-path")?.evidence[0]).toMatchObject({
        relative_path: NEW_REL,
      });

      // 幂等：再扫一轮不再改动发现时间
      await services.documents.scanLibrary();
      expect(rowOf("产品化自我介绍框架").discovered_at).toBe(discoveredBefore);

      // ② 卡片：摘录出处行显示现路径
      const list = await app.request(`${API_PATHS.CONCEPTS}?status=pending`);
      const body = (await list.json()) as {
        items: Array<{ pending_key?: string; first_evidence_path?: string }>;
      };
      expect(
        body.items.find((item) => item.pending_key === "产品化自我介绍框架")?.first_evidence_path,
      ).toBe(NEW_REL);
      db.close();
    } finally {
      if (services.store instanceof SqliteFtsReadModelStore) services.store.close();
      services.collab.close();
    }
  });

  it("shows the live path and writes it on confirm even before a scan has realigned a stale snapshot", async () => {
    const vault = createTempVault("cheeses-evidence-path-confirm-");
    fs.mkdirSync(path.join(vault.realDir, "新目录"), { recursive: true });
    fs.writeFileSync(path.join(vault.realDir, NEW_REL), `# 面试漫谈\n\n${EXCERPT}\n`, "utf8");
    const { app, services } = createApp({
      libraryRealDir: vault.realDir,
      authMode: "disabled_local_only",
    });
    try {
      await services.documents.scanLibrary();
      const doc = services.store.getDocumentByRelPath(NEW_REL)!;
      // 过期快照：文档现位置在新目录，证据里仍记着旧目录（尚未经过扫描对账）
      const stale = {
        document_id: doc.document.id,
        relative_path: OLD_REL,
        content_hash: doc.document.content_hash,
      };
      seedPending(services.store, "产品化自我介绍框架", stale);

      const list = await app.request(`${API_PATHS.CONCEPTS}?status=pending`);
      const body = (await list.json()) as {
        items: Array<{ first_evidence_path?: string; evidence_paths?: string[] }>;
      };
      expect(body.items[0]?.first_evidence_path).toBe(NEW_REL);
      expect(body.items[0]?.evidence_paths).toEqual([NEW_REL]);

      // 确认时勾选保留的证据仍带着过期路径：落盘必须按活文档现路径
      const confirm = await app.request(API_PATHS.CONCEPTS_CONFIRM, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          pending_key: "产品化自我介绍框架",
          name: "产品化自我介绍框架",
          summary: "产品化自我介绍框架的简介。",
          key_points: ["要点一"],
          tags: [],
          properties: {},
          aliases: [],
          evidence: [{ ...stale, locator: "L3", excerpt: EXCERPT }],
        }),
      });
      expect(confirm.status).toBe(200);
      const confirmed = (await confirm.json()) as { concept: { id: string } };
      expect(
        services.store.getConceptById(confirmed.concept.id)?.concept.evidence[0],
      ).toMatchObject({ document_id: doc.document.id, relative_path: NEW_REL });

      const conceptDir = path.join(vault.realDir, "concepts");
      const frontmatter = fs.readFileSync(
        path.join(conceptDir, fs.readdirSync(conceptDir)[0]!),
        "utf8",
      );
      expect(frontmatter).toContain(`relative_path: ${NEW_REL}`);
      expect(frontmatter).not.toContain("旧目录");
    } finally {
      if (services.store instanceof SqliteFtsReadModelStore) services.store.close();
      services.collab.close();
    }
  });

  it("keeps a moved-out candidate visible when its old directory is excluded afterwards", async () => {
    const vault = createTempVault("cheeses-evidence-path-quarantine-");
    fs.mkdirSync(path.join(vault.realDir, "旧目录"), { recursive: true });
    fs.mkdirSync(path.join(vault.realDir, "新目录"), { recursive: true });
    fs.writeFileSync(path.join(vault.realDir, OLD_REL), `# 面试漫谈\n\n${EXCERPT}\n`, "utf8");
    const { app, services } = createApp({
      libraryRealDir: vault.realDir,
      authMode: "disabled_local_only",
    });
    try {
      await services.documents.scanLibrary();
      const doc = services.store.getDocumentByRelPath(OLD_REL)!;
      seedPending(services.store, "产品化自我介绍框架", {
        document_id: doc.document.id,
        relative_path: OLD_REL,
        content_hash: doc.document.content_hash,
      });

      fs.renameSync(path.join(vault.realDir, OLD_REL), path.join(vault.realDir, NEW_REL));
      await services.documents.scanLibrary();
      await services.ontology.addIgnorePath({ source_root: "default", path_prefix: "旧目录" });

      const list = await app.request(`${API_PATHS.CONCEPTS}?status=pending`);
      const body = (await list.json()) as { items: Array<{ pending_key?: string }> };
      expect(body.items.some((item) => item.pending_key === "产品化自我介绍框架")).toBe(true);
      const detail = await app.request(apiPathHelpers.conceptPendingByKey("产品化自我介绍框架"));
      expect(detail.status).toBe(200);
    } finally {
      if (services.store instanceof SqliteFtsReadModelStore) services.store.close();
      services.collab.close();
    }
  });
});
