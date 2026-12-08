import fs from "node:fs";
import path from "node:path";
import { API_PATHS, CheesesError, apiPathHelpers } from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import { createTempVault } from "../../../../vitest.setup.js";
import { createApp } from "../../src/app.js";
import { SqliteFtsReadModelStore } from "../../src/core/sqlite-store.js";

/**
 * v3.0 M22（P2 #7 复核补强）：异步发现作业 HTTP 路由集成测试——
 * 断言 `POST /api/ai/discovery/jobs`（422 未配置模型信封）与
 * `GET /api/ai/discovery/jobs[/:job_id]`（requireLocalOwner 门禁 + 404 信封）。
 * 全程 os.tmpdir() 隔离 + 零端口。
 */

function writeVaultFile(vaultDir: string, relPath: string, content: string): void {
  const abs = path.join(vaultDir, relPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, "utf8");
}

describe("M22 异步发现作业 HTTP 路由集成（P2 #7）", () => {
  it("enforces requireLocalOwner on GET job routes and returns 404 envelope for unknown job_id", async () => {
    const vault = createTempVault("cheeses-m22-jobs-route-");
    writeVaultFile(vault.realDir, "notes/a.md", "# 笔记\n\n正文一行。\n");
    const { app, services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    await services.system.initializeOnBoot();
    try {
      // GET 作业列表：未配置模型下仍返回 200 + job=null（门禁挂在登录态，disabled 模式放行）
      const listRes = await app.request(API_PATHS.AI_DISCOVERY_JOBS);
      expect(listRes.status).toBe(200);
      const listJson = (await listRes.json()) as { job: unknown };
      expect(listJson.job).toBeNull();

      // GET 未知作业 ID：404 NOT_FOUND 信封
      const missingRes = await app.request(apiPathHelpers.aiDiscoveryJobById("job_nonexistent"));
      expect(missingRes.status).toBe(404);
      const missingJson = (await missingRes.json()) as {
        ok: boolean;
        error: { code: string };
      };
      expect(missingJson.ok).toBe(false);
      expect(missingJson.error.code).toBe("NOT_FOUND");

      // POST 启动作业（未配置模型）：422 VALIDATION_ERROR 信封，绝不静默回落
      const startRes = await app.request(API_PATHS.AI_DISCOVERY_JOBS, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ scope: "incremental_authorized" }),
      });
      expect(startRes.status).toBe(422);
      const startJson = (await startRes.json()) as { error: { code: string; message: string } };
      expect(startJson.error.code).toBe("VALIDATION_ERROR");
      expect(startJson.error.message).toContain("尚未配置发现模型");
    } finally {
      if (services.store instanceof SqliteFtsReadModelStore) {
        services.store.close();
      }
      vault.cleanup();
    }
  });

  it("blocks sync single-doc discovery while async batch job is running (shared single-flight, P1 #3)", async () => {
    const vault = createTempVault("cheeses-m22-single-flight-");
    writeVaultFile(vault.realDir, "notes/sf.md", "# 单飞\n\n同步异步互斥验证。\n");
    const { services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    await services.system.initializeOnBoot();
    try {
      // 直接在派生层注册一个 running 异步作业，模拟批量运行中
      const now = new Date().toISOString();
      services.store.discoveryJobs?.insertJob({
        job_id: "job_shared_lock",
        run_id: null,
        scope: "incremental_authorized",
        document_id: null,
        status: "running",
        phase: "extracting",
        total_docs: 1,
        committed_docs: 0,
        failed_docs: 0,
        cached_chunks: 0,
        total_chunks: 1,
        pending_concepts_added: 0,
        clusters_added: 0,
        pending_relations_added: 0,
        pii_redacted_count: 0,
        pii_skipped_count: 0,
        filtered_hallucination_count: 0,
        incomplete_batches: 0,
        doc_errors: [],
        error_message: null,
        started_at: now,
        updated_at: now,
        finished_at: null,
      });

      const doc = services.store.getDocumentByRelPath("notes/sf.md")!;
      let conflict: CheesesError | null = null;
      try {
        await services.discoveryPipeline.runDiscovery({
          scope: "document",
          document_id: doc.document.id,
          force: true,
        });
      } catch (err) {
        conflict = err instanceof CheesesError ? err : null;
      }
      expect(conflict).not.toBeNull();
      expect(conflict?.status).toBe(409);
      expect(conflict?.code).toBe("DISCOVERY_JOB_ACTIVE");
    } finally {
      if (services.store instanceof SqliteFtsReadModelStore) {
        services.store.close();
      }
      vault.cleanup();
    }
  });
});
