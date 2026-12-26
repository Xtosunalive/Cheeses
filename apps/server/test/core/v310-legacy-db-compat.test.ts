import fs from "node:fs";
import path from "node:path";
import {
  API_PATHS,
  LOCAL_OWNER_AUTH_CONTEXT,
  createDefaultLocalSecurityFile,
} from "@cheeses/shared";
import { afterEach, describe, expect, it } from "vitest";
import { closeSqliteHandlesInDir, createTempVault } from "../../../../vitest.setup.js";
import { createApp } from "../../src/app.js";
import { CollabSqliteEngine } from "../../src/core/collab-sqlite-ops.js";
import { rmSyncWithRetry } from "../../src/core/fs-retry.js";
import { SqliteFtsReadModelStore } from "../../src/core/sqlite-store.js";

const cleanups: Array<{ dir: string; close: () => void }> = [];

afterEach(() => {
  for (const item of cleanups.splice(0)) {
    try {
      item.close();
    } catch {
      // ignore
    }
    closeSqliteHandlesInDir(item.dir);
    rmSyncWithRetry(item.dir, { recursive: true, force: true });
  }
});

describe("v3.10 W1 legacy v3.7 DB & local-security.json compatibility", () => {
  it("boots cleanly with legacy v3.7 evidence rows & retired local-security keys, passes health checks, and succeeds in backup export + restore", async () => {
    const vault = createTempVault("cheeses-v310-compat-");
    fs.writeFileSync(
      path.join(vault.realDir, "note.md"),
      "# Note\n\nLegacy compatibility check.\n",
    );

    const cheesesDir = path.join(vault.realDir, ".cheeses");
    fs.mkdirSync(cheesesDir, { recursive: true });
    const baseSec = createDefaultLocalSecurityFile(
      "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    );
    const legacySec = {
      ...baseSec,
      audit_retention_days: 90,
      evidence_auto_organize: { enabled: true, target: "local" },
      evidence_consent_epoch: 3,
      summary_auto_generate: { enabled: true, local_dir_prefixes: ["notes"] },
      summary_consent_epoch: 2,
      ai_models: {
        default_model: { base_url: "http://127.0.0.1:11434/v1", model: "qwen2.5:7b", api_key: "" },
        overrides: {
          embedding: { base_url: "http://127.0.0.1:11434/v1", model: "nomic-embed", api_key: "" },
          clustering: { base_url: "http://127.0.0.1:11434/v1", model: "qwen", api_key: "" },
        },
      },
    };
    fs.writeFileSync(
      path.join(cheesesDir, "local-security.json"),
      JSON.stringify(legacySec, null, 2),
      "utf8",
    );

    const seedCollab = CollabSqliteEngine.open(vault.realDir);
    const now = new Date().toISOString();
    seedCollab.db
      .prepare(
        `INSERT INTO source_versions (
          library_id, source_sequence, document_id, relative_path, content_hash,
          batch_id, initial_batch, excerpt_count, observed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run("default", 1, "doc-1", "note.md", "hash-1", "batch-1", 1, 1, now);
    seedCollab.db
      .prepare(
        `INSERT INTO evidence_records (
          evidence_id, library_id, document_id, source_sequence, content_hash,
          start_line, end_line, range_hash, excerpt, excerpt_sha256, captured_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run("ev-1", "default", "doc-1", 1, "hash-1", 1, 3, "rhash-1", "", "sha-1", now);
    seedCollab.db
      .prepare(
        `INSERT INTO evidence_groups (
          group_id, library_id, topic, target_ref, rationale, status, status_reason,
          analysis_status, analysis_reason, model_id, prompt_ver, input_set_hash,
          output_ver, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        "eg-1",
        "default",
        "topic",
        "ev-1",
        "",
        "valid",
        "",
        "analyzed",
        "",
        "m",
        "p",
        "h",
        "v",
        now,
        now,
      );
    seedCollab.db
      .prepare(
        "INSERT INTO evidence_group_members (group_id, library_id, evidence_id) VALUES (?, ?, ?)",
      )
      .run("eg-1", "default", "ev-1");
    seedCollab.close();

    const { app, services } = createApp({
      libraryRealDir: vault.realDir,
      watcherEnabled: false,
      authMode: "disabled_local_only",
    });
    cleanups.push({
      dir: vault.realDir,
      close: () => {
        services.embeddingQueue.dispose();
        if (services.store instanceof SqliteFtsReadModelStore) {
          services.store.close();
        }
        services.collab.close();
      },
    });

    await services.system.initializeOnBoot();

    const loadedSec = services.localSecurity.load();
    expect(loadedSec.mcp_bearer_token).toBe(
      "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    );
    expect(loadedSec.audit_retention_days).toBe(90);
    expect(loadedSec.ai_models?.default_model?.model).toBe("qwen2.5:7b");
    expect(loadedSec.ai_models?.overrides?.embedding?.model).toBe("nomic-embed");

    const statusRes = await app.request(API_PATHS.SYSTEM_STATUS);
    expect(statusRes.status).toBe(200);

    const exportRes = await app.request(API_PATHS.BACKUP_EXPORT, { method: "POST" });
    expect(exportRes.status).toBe(200);
    const archiveBytes = new Uint8Array(await exportRes.arrayBuffer());
    expect(archiveBytes.byteLength).toBeGreaterThan(0);

    const checkRes = await services.backup.checkRestore(archiveBytes, LOCAL_OWNER_AUTH_CONTEXT);
    expect(checkRes.archive_sha256).toMatch(/^[a-f0-9]{64}$/);

    const runRes = await services.backup.runRestore(
      archiveBytes,
      checkRes.archive_sha256,
      LOCAL_OWNER_AUTH_CONTEXT,
    );
    expect(runRes.restored).toBe(true);

    const rowCount = (
      services.collab.db
        .prepare("SELECT COUNT(*) as c FROM evidence_records WHERE library_id = 'default'")
        .get() as { c: number }
    ).c;
    expect(rowCount).toBe(1);
  });
});

describe("v3.10 W1 整链退役回归", () => {
  it("returns 404 for retired evidence and summary consent/queue routes", async () => {
    const vault = createTempVault("cheeses-v310-retired-");
    const { app, services } = createApp({
      libraryRealDir: vault.realDir,
      watcherEnabled: false,
      authMode: "disabled_local_only",
    });
    cleanups.push({
      dir: vault.realDir,
      close: () => {
        services.embeddingQueue.dispose();
        if (services.store instanceof SqliteFtsReadModelStore) {
          services.store.close();
        }
        services.collab.close();
      },
    });
    await services.system.initializeOnBoot();

    for (const url of [
      "/api/documents/doc-1/evidence-pack",
      "/api/settings/evidence-organize",
      "/api/settings/summary-consent",
      "/api/summary/queue/status",
    ]) {
      const res = await app.request(url);
      expect(res.status, url).toBe(404);
    }
    const queueRunRes = await app.request("/api/summary/queue/run", { method: "POST" });
    expect(queueRunRes.status).toBe(404);
  });

  it("preserves legacy overrides.summary into default_model when default_model is missing and strips retired keys", async () => {
    const vault = createTempVault("cheeses-v310-w2-sec-compat-");
    const cheesesDir = path.join(vault.realDir, ".cheeses");
    fs.mkdirSync(cheesesDir, { recursive: true });
    const baseSec = createDefaultLocalSecurityFile(
      "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    );
    const legacySec = {
      ...baseSec,
      embedding_index_enabled: true,
      ai_models: {
        overrides: {
          summary: {
            base_url: "https://summary.example.com/v1",
            model: "gpt-4o-mini",
            api_key: "sk-summary-legacy",
          },
          discovery: {
            base_url: "https://discovery.example.com/v1",
            model: "qwen-plus",
            api_key: "sk-discovery-legacy",
          },
          embedding: {
            base_url: "https://embed.example.com/v1",
            model: "text-embedding-3-small",
            api_key: "sk-embed",
          },
        },
      },
    };
    fs.writeFileSync(
      path.join(cheesesDir, "local-security.json"),
      JSON.stringify(legacySec, null, 2),
      "utf8",
    );

    const { services } = createApp({
      libraryRealDir: vault.realDir,
      watcherEnabled: false,
      authMode: "disabled_local_only",
    });
    cleanups.push({
      dir: vault.realDir,
      close: () => {
        services.embeddingQueue.dispose();
        if (services.store instanceof SqliteFtsReadModelStore) {
          services.store.close();
        }
        services.collab.close();
      },
    });
    await services.system.initializeOnBoot();

    const loaded = services.localSecurity.load();
    expect(loaded.ai_models?.default_model).toEqual({
      base_url: "https://summary.example.com/v1",
      model: "gpt-4o-mini",
      api_key: "sk-summary-legacy",
    });
    expect(loaded.ai_models?.overrides?.embedding?.model).toBe("text-embedding-3-small");
    expect("summary" in (loaded.ai_models?.overrides ?? {})).toBe(false);
    expect("discovery" in (loaded.ai_models?.overrides ?? {})).toBe(false);
    expect("embedding_index_enabled" in loaded).toBe(false);
  });
});
