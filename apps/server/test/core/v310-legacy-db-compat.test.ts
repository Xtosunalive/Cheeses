import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  API_PATHS,
  DEFAULT_DOMAIN_ID,
  LOCAL_OWNER_AUTH_CONTEXT,
  createDefaultLocalSecurityFile,
} from "@cheeses/shared";
import Database from "better-sqlite3";
import * as tar from "tar";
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

  it("boots cleanly on an authentic raw pre-W1 (v3.9.0) collab.sqlite and restores a real pre-W1 backup archive into a fresh vault", async () => {
    const now = "2026-10-01T00:00:00.000Z";
    const stageVault = createTempVault("cheeses-v390-raw-");
    const stageCheesesDir = path.join(stageVault.realDir, ".cheeses");
    const stageOntologyDir = path.join(stageVault.realDir, "ontology");
    const stageNotesDir = path.join(stageVault.realDir, "notes");
    fs.mkdirSync(stageCheesesDir, { recursive: true });
    fs.mkdirSync(stageOntologyDir, { recursive: true });
    fs.mkdirSync(stageNotesDir, { recursive: true });

    fs.writeFileSync(
      path.join(stageNotesDir, "legacy.md"),
      "# Legacy Note\n\nHistorical note for v3.9.0 compatibility.\n",
      "utf8",
    );

    const legacyOntologyYaml = [
      'spec_version: "1.0"',
      "ontology_version: 1",
      "domains:",
      `  - id: "${DEFAULT_DOMAIN_ID}"`,
      '    name: "默认知识域"',
      '    color: "sky"',
      "    match_tags: []",
      "    linked_doc_ids: []",
      "    linked_dir_prefixes: []",
      "rules: []",
      "tags: []",
      "source_roots: []",
      "ignore_paths: []",
      "relation_types:",
      '  - key: "BROADER"',
      '    display_name: "属于"',
      "    acyclic: true",
      "    ai_candidate: true",
      '  - key: "DEPENDS_ON"',
      '    display_name: "依赖"',
      "    acyclic: false",
      "    ai_candidate: true",
      '  - key: "PAIRS_WITH"',
      '    display_name: "配合使用"',
      "    acyclic: false",
      "    ai_candidate: true",
      '  - key: "CONTRASTS_WITH"',
      '    display_name: "对比"',
      "    acyclic: false",
      "    ai_candidate: true",
      '  - key: "RELATED_TO"',
      '    display_name: "一般相关"',
      "    acyclic: false",
      "    ai_candidate: true",
      "access_policy:",
      "  ai_processing:",
      "    allowed_dir_prefixes: []",
      "    allowed_doc_ids: []",
      "  mcp_exposure:",
      "    allowed_domain_ids: []",
      "",
    ].join("\n");
    fs.writeFileSync(path.join(stageOntologyDir, "ontology.yaml"), legacyOntologyYaml, "utf8");

    const baseSec = createDefaultLocalSecurityFile(
      "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    );
    const preW1Sec = {
      ...baseSec,
      evidence_auto_organize: { enabled: true, target: "local" },
      summary_auto_generate: { enabled: true, local_dir_prefixes: ["notes"] },
      ai_models: {
        default_model: {
          base_url: "http://127.0.0.1:11434/v1",
          model: "qwen2.5:7b",
          api_key: "",
        },
        overrides: {
          summary: {
            base_url: "https://summary.example.com/v1",
            model: "gpt-4o-mini",
            api_key: "sk-summary-v39",
          },
          discovery: {
            base_url: "https://discovery.example.com/v1",
            model: "qwen-plus",
            api_key: "sk-discovery-v39",
          },
        },
      },
    };
    fs.writeFileSync(
      path.join(stageCheesesDir, "local-security.json"),
      JSON.stringify(preW1Sec, null, 2),
      "utf8",
    );

    // Construct an authentic standalone pre-W1 (v3.9.0) collab.sqlite via raw better-sqlite3
    const rawCollabPath = path.join(stageCheesesDir, "collab.sqlite");
    const rawDb = new Database(rawCollabPath);
    try {
      rawDb.exec(`
        CREATE TABLE schema_meta (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        );
        INSERT INTO schema_meta (key, value) VALUES ('schema_version', '2.3.0');

        CREATE TABLE collab_schema_migrations (
          version TEXT PRIMARY KEY,
          applied_at TEXT NOT NULL
        );
        INSERT INTO collab_schema_migrations (version, applied_at) VALUES ('2.3.0', '${now}');

        CREATE TABLE org_departments (
          dept_id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          parent_dept_id TEXT,
          external_ref TEXT UNIQUE,
          synced_at TEXT NOT NULL
        );
        CREATE TABLE org_users (
          user_id TEXT PRIMARY KEY,
          external_ref TEXT UNIQUE,
          employee_code TEXT NOT NULL DEFAULT '',
          name TEXT NOT NULL,
          aliases_json TEXT NOT NULL DEFAULT '[]',
          department_id TEXT REFERENCES org_departments(dept_id),
          role_title TEXT NOT NULL DEFAULT '',
          email TEXT NOT NULL DEFAULT '',
          phone TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'active',
          source TEXT NOT NULL DEFAULT 'local',
          updated_at TEXT NOT NULL
        );
        CREATE TABLE accounts (
          account_id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL UNIQUE REFERENCES org_users(user_id),
          username TEXT NOT NULL UNIQUE,
          password_hash TEXT NOT NULL DEFAULT '',
          oidc_subject TEXT UNIQUE,
          system_role TEXT NOT NULL DEFAULT 'contributor',
          status TEXT NOT NULL DEFAULT 'active',
          created_at TEXT NOT NULL
        );
        CREATE TABLE auth_sessions (
          session_id TEXT PRIMARY KEY,
          account_id TEXT NOT NULL REFERENCES accounts(account_id),
          expires_at INTEGER NOT NULL,
          revoked_at INTEGER,
          created_at INTEGER NOT NULL
        );
        CREATE TABLE change_proposals (
          proposal_id TEXT PRIMARY KEY,
          target_kind TEXT NOT NULL,
          target_id TEXT NOT NULL,
          action_id TEXT NOT NULL,
          risk_tier TEXT NOT NULL,
          submitter_user_id TEXT NOT NULL,
          assignee_steward_ids_json TEXT NOT NULL DEFAULT '[]',
          base_file_sha256 TEXT NOT NULL DEFAULT '',
          base_snapshot_json TEXT NOT NULL DEFAULT '{}',
          patch_payload_json TEXT NOT NULL DEFAULT '{}',
          conflict_fields_json TEXT NOT NULL DEFAULT '[]',
          status TEXT NOT NULL DEFAULT 'pending',
          reviewer_user_id TEXT,
          review_comment TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL,
          resolved_at TEXT
        );
        CREATE TABLE activity_events (
          event_id TEXT PRIMARY KEY,
          target_kind TEXT NOT NULL,
          target_id TEXT NOT NULL,
          actor_user_id TEXT NOT NULL,
          event_type TEXT NOT NULL,
          summary TEXT NOT NULL,
          payload_json TEXT NOT NULL DEFAULT '{}',
          created_at TEXT NOT NULL
        );
        CREATE TABLE hash_audit_entries (
          seq INTEGER PRIMARY KEY AUTOINCREMENT,
          prev_hash TEXT NOT NULL,
          entry_hash TEXT NOT NULL,
          actor_user_id TEXT NOT NULL,
          actor_role TEXT NOT NULL,
          action_id TEXT NOT NULL,
          risk_tier TEXT NOT NULL,
          target_ref TEXT NOT NULL DEFAULT '',
          outcome TEXT NOT NULL,
          detail_summary TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL
        );
        CREATE TABLE mcp_tokens (
          token_id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          token_hash TEXT NOT NULL UNIQUE,
          token_prefix TEXT NOT NULL,
          scoped_domain_ids_json TEXT NOT NULL DEFAULT '[]',
          created_by_user_id TEXT NOT NULL,
          revoked_at TEXT,
          created_at TEXT NOT NULL,
          last_used_at TEXT,
          expires_at TEXT
        );
        CREATE TABLE system_change_cursors (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          family TEXT NOT NULL,
          entity_id TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE concept_revisions (
          rev_id INTEGER PRIMARY KEY AUTOINCREMENT,
          concept_id TEXT NOT NULL,
          file_sha256 TEXT NOT NULL,
          snapshot_json TEXT NOT NULL,
          created_at TEXT NOT NULL
        );

        CREATE TABLE source_versions (
          library_id TEXT NOT NULL,
          source_sequence INTEGER NOT NULL CHECK (source_sequence >= 1),
          document_id TEXT NOT NULL,
          relative_path TEXT NOT NULL,
          content_hash TEXT NOT NULL,
          batch_id TEXT NOT NULL,
          initial_batch INTEGER NOT NULL DEFAULT 0 CHECK (initial_batch IN (0, 1)),
          excerpt_count INTEGER NOT NULL DEFAULT 0 CHECK (excerpt_count >= 0),
          observed_at TEXT NOT NULL,
          PRIMARY KEY (library_id, source_sequence),
          UNIQUE (library_id, source_sequence, document_id, content_hash)
        );
        CREATE TABLE evidence_records (
          evidence_id TEXT PRIMARY KEY NOT NULL CHECK (evidence_id <> ''),
          library_id TEXT NOT NULL,
          document_id TEXT NOT NULL,
          source_sequence INTEGER NOT NULL CHECK (source_sequence >= 1),
          content_hash TEXT NOT NULL,
          start_line INTEGER NOT NULL CHECK (start_line >= 1),
          end_line INTEGER NOT NULL CHECK (end_line >= start_line),
          range_hash TEXT NOT NULL,
          excerpt TEXT NOT NULL DEFAULT '',
          excerpt_sha256 TEXT NOT NULL,
          captured_at TEXT NOT NULL,
          UNIQUE (library_id, document_id, source_sequence, start_line, end_line, range_hash),
          UNIQUE (evidence_id, library_id),
          UNIQUE (evidence_id, library_id, source_sequence),
          FOREIGN KEY (library_id, source_sequence, document_id, content_hash)
            REFERENCES source_versions(library_id, source_sequence, document_id, content_hash) ON DELETE CASCADE
        );
        CREATE TABLE evidence_groups (
          group_id TEXT NOT NULL,
          library_id TEXT NOT NULL,
          topic TEXT NOT NULL,
          target_ref TEXT NOT NULL,
          rationale TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL CHECK (status IN ('valid', 'needs_review', 'stale')),
          status_reason TEXT NOT NULL DEFAULT '',
          analysis_status TEXT NOT NULL CHECK (
            analysis_status IN ('pending', 'analyzed', 'invalid', 'unauthorized')
          ),
          analysis_reason TEXT NOT NULL DEFAULT '',
          model_id TEXT NOT NULL DEFAULT '',
          prompt_ver TEXT NOT NULL DEFAULT '',
          input_set_hash TEXT NOT NULL DEFAULT '',
          output_ver TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          PRIMARY KEY (group_id, library_id)
        );
        CREATE TABLE evidence_group_members (
          group_id TEXT NOT NULL,
          library_id TEXT NOT NULL,
          evidence_id TEXT NOT NULL,
          PRIMARY KEY (group_id, evidence_id),
          UNIQUE (evidence_id, library_id, group_id),
          FOREIGN KEY (group_id, library_id) REFERENCES evidence_groups(group_id, library_id) ON DELETE CASCADE,
          FOREIGN KEY (evidence_id, library_id) REFERENCES evidence_records(evidence_id, library_id) ON DELETE CASCADE
        );
        CREATE TABLE evidence_events (
          event_id TEXT PRIMARY KEY NOT NULL CHECK (event_id <> ''),
          library_id TEXT NOT NULL,
          group_id TEXT NOT NULL,
          event_type TEXT NOT NULL CHECK (
            event_type IN ('observed', 'supplemented', 'corrected', 'retested', 'conflicted')
          ),
          status TEXT NOT NULL CHECK (
            status IN ('proposed', 'structurally_valid', 'needs_review', 'rejected', 'stale')
          ),
          status_reason TEXT NOT NULL DEFAULT '',
          source_evidence_id TEXT NOT NULL,
          source_sequence INTEGER NOT NULL CHECK (source_sequence >= 1),
          target_evidence_id TEXT,
          target_sequence INTEGER CHECK (target_sequence IS NULL OR target_sequence >= 1),
          depends_on_event_id TEXT,
          rationale TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL,
          UNIQUE (event_id, library_id, group_id)
        );
        CREATE TABLE evidence_watermarks (
          library_id TEXT NOT NULL,
          input_set_hash TEXT NOT NULL,
          output_ver TEXT NOT NULL,
          completed_at TEXT NOT NULL,
          PRIMARY KEY (library_id, input_set_hash, output_ver)
        );
        CREATE TABLE source_sequence_counters (
          library_id TEXT PRIMARY KEY NOT NULL CHECK (library_id <> ''),
          next_sequence INTEGER NOT NULL CHECK (next_sequence >= 1)
        );
        CREATE TABLE evidence_history_starts (
          library_id TEXT PRIMARY KEY NOT NULL CHECK (library_id <> ''),
          started_at TEXT NOT NULL,
          reason TEXT NOT NULL DEFAULT ''
        );
      `);

      rawDb
        .prepare(
          `INSERT INTO source_versions (
            library_id, source_sequence, document_id, relative_path, content_hash,
            batch_id, initial_batch, excerpt_count, observed_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run("default", 1, "doc-v39-1", "notes/legacy.md", "hash-v39-1", "batch-v39", 1, 1, now);
      rawDb
        .prepare(
          `INSERT INTO evidence_records (
            evidence_id, library_id, document_id, source_sequence, content_hash,
            start_line, end_line, range_hash, excerpt, excerpt_sha256, captured_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          "ev-v39-1",
          "default",
          "doc-v39-1",
          1,
          "hash-v39-1",
          1,
          3,
          "rhash-v39-1",
          "Historical v3.9 excerpt",
          "sha-v39-1",
          now,
        );
      rawDb
        .prepare(
          `INSERT INTO evidence_groups (
            group_id, library_id, topic, target_ref, rationale, status, status_reason,
            analysis_status, analysis_reason, model_id, prompt_ver, input_set_hash,
            output_ver, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          "eg-v39-1",
          "default",
          "legacy-topic",
          "ev-v39-1",
          "",
          "valid",
          "",
          "analyzed",
          "",
          "qwen2.5:7b",
          "v1",
          "in-hash-v39",
          "out-v1",
          now,
          now,
        );
      rawDb
        .prepare(
          "INSERT INTO evidence_group_members (group_id, library_id, evidence_id) VALUES (?, ?, ?)",
        )
        .run("eg-v39-1", "default", "ev-v39-1");
      rawDb
        .prepare(
          `INSERT INTO evidence_events (
            event_id, library_id, group_id, event_type, status, status_reason,
            source_evidence_id, source_sequence, rationale, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          "evt-v39-1",
          "default",
          "eg-v39-1",
          "observed",
          "structurally_valid",
          "",
          "ev-v39-1",
          1,
          "initial observation",
          now,
        );
      rawDb
        .prepare(
          "INSERT INTO evidence_watermarks (library_id, input_set_hash, output_ver, completed_at) VALUES (?, ?, ?, ?)",
        )
        .run("default", "in-hash-v39", "out-v1", now);
      rawDb
        .prepare("INSERT INTO source_sequence_counters (library_id, next_sequence) VALUES (?, ?)")
        .run("default", 2);
      rawDb
        .prepare(
          "INSERT INTO evidence_history_starts (library_id, started_at, reason) VALUES (?, ?, ?)",
        )
        .run("default", now, "v3.9 baseline");
    } finally {
      rawDb.close();
    }

    // Build a genuine pre-W1 backup archive BEFORE booting createApp() on stageVault
    const archiveStageDir = fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-v390-archive-stage-"));
    const archivePath = path.join(os.tmpdir(), `cheeses-v390-backup-${crypto.randomUUID()}.tar.gz`);
    const archiveRelPaths = [
      ".cheeses/collab.sqlite",
      ".cheeses/local-security.json",
      "notes/legacy.md",
      "ontology/ontology.yaml",
    ];
    const manifestFiles = archiveRelPaths.sort().map((rel) => {
      const src = path.join(stageVault.realDir, rel);
      const dest = path.join(archiveStageDir, rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(src, dest);
      const buf = fs.readFileSync(dest);
      return {
        relative_path: rel,
        sha256: crypto.createHash("sha256").update(buf).digest("hex"),
        size: buf.byteLength,
      };
    });
    const manifest = {
      manifest_version: "2.0",
      created_at: now,
      cheeses_version: "3.9.0",
      collab_schema_version: "2.3.0",
      files: manifestFiles,
      empty_dirs: [],
    };
    fs.writeFileSync(
      path.join(archiveStageDir, "backup-manifest.json"),
      JSON.stringify(manifest, null, 2),
      "utf8",
    );
    await tar.create(
      {
        gzip: true,
        file: archivePath,
        cwd: archiveStageDir,
        portable: true,
      },
      fs.readdirSync(archiveStageDir),
    );
    const preW1ArchiveBytes = new Uint8Array(fs.readFileSync(archivePath));
    rmSyncWithRetry(archiveStageDir, { recursive: true, force: true });
    rmSyncWithRetry(archivePath, { force: true });

    // 1. Boot createApp() directly on the authentic raw pre-W1 vault
    const { app, services } = createApp({
      libraryRealDir: stageVault.realDir,
      watcherEnabled: false,
      authMode: "disabled_local_only",
    });
    cleanups.push({
      dir: stageVault.realDir,
      close: () => {
        services.embeddingQueue.dispose();
        if (services.store instanceof SqliteFtsReadModelStore) {
          services.store.close();
        }
        services.collab.close();
      },
    });
    await services.system.initializeOnBoot();

    const statusRes = await app.request(API_PATHS.SYSTEM_STATUS);
    expect(statusRes.status).toBe(200);
    const docsRes = await app.request(API_PATHS.DOCUMENTS_TREE);
    expect(docsRes.status).toBe(200);
    const docsJson = (await docsRes.json()) as { items: Array<{ relative_path: string }> };
    expect(docsJson.items.some((d) => d.relative_path === "notes/legacy.md")).toBe(true);
    const conceptsRes = await app.request(API_PATHS.CONCEPTS);
    expect(conceptsRes.status).toBe(200);

    // 2. Restore the pre-W1 backup archive into a fresh vault and boot cleanly
    const freshVault = createTempVault("cheeses-v390-restore-fresh-");
    const freshBoot = createApp({
      libraryRealDir: freshVault.realDir,
      watcherEnabled: false,
      authMode: "disabled_local_only",
    });
    cleanups.push({
      dir: freshVault.realDir,
      close: () => {
        freshBoot.services.embeddingQueue.dispose();
        if (freshBoot.services.store instanceof SqliteFtsReadModelStore) {
          freshBoot.services.store.close();
        }
        freshBoot.services.collab.close();
      },
    });
    await freshBoot.services.system.initializeOnBoot();

    const checkRes = await freshBoot.services.backup.checkRestore(
      preW1ArchiveBytes,
      LOCAL_OWNER_AUTH_CONTEXT,
    );
    expect(checkRes.manifest.cheeses_version).toBe("3.9.0");
    const runRes = await freshBoot.services.backup.runRestore(
      preW1ArchiveBytes,
      checkRes.archive_sha256,
      LOCAL_OWNER_AUTH_CONTEXT,
    );
    expect(runRes.restored).toBe(true);

    // 3. Re-boot a fresh app instance on the restored vault to verify clean startup & index
    freshBoot.services.embeddingQueue.dispose();
    if (freshBoot.services.store instanceof SqliteFtsReadModelStore) {
      freshBoot.services.store.close();
    }
    freshBoot.services.collab.close();

    const restartedBoot = createApp({
      libraryRealDir: freshVault.realDir,
      watcherEnabled: false,
      authMode: "disabled_local_only",
    });
    cleanups.push({
      dir: freshVault.realDir,
      close: () => {
        restartedBoot.services.embeddingQueue.dispose();
        if (restartedBoot.services.store instanceof SqliteFtsReadModelStore) {
          restartedBoot.services.store.close();
        }
        restartedBoot.services.collab.close();
      },
    });
    await restartedBoot.services.system.initializeOnBoot();

    // Verify restored vault health, documents, concepts, and preserved evidence rows
    const freshStatus = await restartedBoot.app.request(API_PATHS.SYSTEM_STATUS);
    expect(freshStatus.status).toBe(200);
    const freshDocs = await restartedBoot.app.request(API_PATHS.DOCUMENTS_TREE);
    expect(freshDocs.status).toBe(200);
    const freshDocsJson = (await freshDocs.json()) as {
      items: Array<{ relative_path: string }>;
    };
    expect(freshDocsJson.items.some((d) => d.relative_path === "notes/legacy.md")).toBe(true);
    const freshConcepts = await restartedBoot.app.request(API_PATHS.CONCEPTS);
    expect(freshConcepts.status).toBe(200);
    const restoredEvidenceCount = (
      restartedBoot.services.collab.db
        .prepare("SELECT COUNT(*) as c FROM evidence_records WHERE library_id = 'default'")
        .get() as { c: number }
    ).c;
    expect(restoredEvidenceCount).toBe(1);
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
