import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { CheesesError, normalizeTerm } from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import { createTempVault } from "../../../../vitest.setup.js";
import { loadServerConfig } from "../../src/boot/config.js";
import { CommandService } from "../../src/core/command.js";
import { loadOntologyFile, loadRelationsFile, sha256Hex } from "../../src/core/loader-truth.js";
import { SqliteFtsReadModelStore } from "../../src/core/sqlite-store.js";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../../..");
const SERVER_ENTRY = path.resolve(REPO_ROOT, "apps/server/src/index.ts");
const TSX_LOADER_URL = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;

async function spawnServerExpectExit(
  envOverrides: Record<string, string | undefined>,
): Promise<{ exitCode: number | null; output: string }> {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const [key, value] of Object.entries(envOverrides)) {
    if (value === undefined) {
      delete env[key];
    } else {
      env[key] = value;
    }
  }

  return new Promise((resolve, reject) => {
    // --import tsx + --conditions=development：单进程加载 @cheeses/shared 源码，避免 Windows 下 tsx/cli 二次派生的 IPC 挂起
    const child = spawn(
      process.execPath,
      ["--import", TSX_LOADER_URL, "--conditions=development", SERVER_ENTRY],
      {
        cwd: REPO_ROOT,
        env,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => {
      output += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      output += chunk.toString("utf8");
    });
    const timer = setTimeout(() => {
      if (process.platform === "win32" && child.pid) {
        spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
      } else {
        child.kill("SIGKILL");
      }
      reject(new Error(`Server process did not exit within 15s. Output:\n${output}`));
    }, 15_000);
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      resolve({ exitCode: code, output });
    });
  });
}

describe("SPEC version-boot.test.ts (ontology_version rules, power-loss max self-healing, fail-closed boot)", () => {
  it("increments ontology_version ONLY on the 4 knowledge mutations and NOT on register/acknowledge/reject/removeMissing/rebuild", async () => {
    const vault = createTempVault();
    const store = new SqliteFtsReadModelStore(vault.realDir);
    const command = new CommandService(vault.realDir, store);
    await command.rebuildIndex();
    expect(store.getMeta().currentOntologyVersion).toBe(1);

    // Non-incrementing operations: register, acknowledge, reject, rebuild
    fs.mkdirSync(path.join(vault.realDir, "notes"), { recursive: true });
    const noteBody = "# 版本测试\n提及 [[候选概念]] 与 [[噪音词]]。\n";
    fs.writeFileSync(path.join(vault.realDir, "notes/ver.md"), noteBody, "utf8");
    const hash = sha256Hex(noteBody);
    const now = new Date().toISOString();

    await command.upsertSourceDocument(
      {
        id: "doc-ver-1",
        relative_path: "notes/ver.md",
        title: "版本测试",
        acknowledged_hash: hash,
        ingested_at: now,
        acknowledged_at: now,
      },
      { content_hash: hash, status: "synced", content_markdown: noteBody },
    );
    expect(store.getMeta().currentOntologyVersion).toBe(1);

    await command.acknowledgeSourceDocument("doc-ver-1", hash);
    expect(store.getMeta().currentOntologyVersion).toBe(1);

    store.upsertPendingConcept({
      pending_key: normalizeTerm("噪音词"),
      name: "噪音词",
      certification: "pending",
      evidence: [
        {
          document_id: "doc-ver-1",
          relative_path: "notes/ver.md",
          content_hash: hash,
          locator: "L2",
          excerpt: "[[噪音词]]",
        },
      ],
    });
    await command.rejectPendingConcept(normalizeTerm("噪音词"));
    expect(store.getMeta().currentOntologyVersion).toBe(1);

    await command.rebuildIndex();
    expect(store.getMeta().currentOntologyVersion).toBe(1);

    // 1) Manual createConcept -> v2
    const c1 = await command.createConcept({
      name: "概念一",
      summary: "概念一简介",
      key_points: ["要点一"],
      aliases: [],
      tags: [],
      properties: {},
    });
    expect(c1.ontology_version).toBe(2);

    // 2) confirmConcept -> v3
    store.upsertPendingConcept({
      pending_key: normalizeTerm("候选概念"),
      name: "候选概念",
      certification: "pending",
      evidence: [
        {
          document_id: "doc-ver-1",
          relative_path: "notes/ver.md",
          content_hash: hash,
          locator: "L2",
          excerpt: "[[候选概念]]",
        },
      ],
    });
    const c2 = await command.confirmConcept({
      pending_key: normalizeTerm("候选概念"),
      name: "候选概念",
      summary: "候选概念简介",
      key_points: ["要点二"],
      aliases: [],
      tags: [],
      properties: {},
    });
    expect(c2.ontology_version).toBe(3);

    // 3) updateConcept -> v4
    const c1Updated = await command.updateConcept(c1.concept.id, {
      name: "概念一",
      summary: "更新后的简介",
      key_points: ["要点一", "要点一补充"],
      expected_file_sha256: c1.file_sha256,
    });
    expect(c1Updated.ontology_version).toBe(4);

    // 4a) createRelation -> v5
    const rel = await command.createRelation({
      source_id: c1.concept.id,
      target_id: c2.concept.id,
      relation_type: "DEPENDS_ON",
      rationale: "概念一依赖候选概念",
      evidence: [],
    });
    expect(rel.ontology_version).toBe(5);

    // 4b) deleteRelation -> v6
    const delRel = await command.deleteRelation(rel.relation.id);
    expect(delRel.ontology_version).toBe(6);

    // Non-incrementing: removeMissingSourceDocuments stays at v6
    await command.removeMissingSourceDocuments(["doc-ver-1"]);
    expect(store.getMeta().currentOntologyVersion).toBe(6);
    expect(loadOntologyFile(vault.realDir).file.ontology_version).toBe(6);
  });

  it("self-heals ontology_version to max(ontology.yaml, relations.yaml, concepts/*.md) after simulated power loss", async () => {
    const vault = createTempVault();
    const store = new SqliteFtsReadModelStore(vault.realDir);
    const command = new CommandService(vault.realDir, store);
    await command.rebuildIndex();

    const c1 = await command.createConcept({
      name: "断电恢复概念",
      summary: "验证断电版本号自愈",
      key_points: ["概念页版本领先于 ontology.yaml"],
      aliases: [],
      tags: [],
      properties: {},
    });
    expect(c1.ontology_version).toBe(2);

    // Case A: concept page wrote version 11, then power failed before ontology.yaml updated
    const conceptAbs = path.join(vault.realDir, c1.concept.note_path);
    const boostedConcept = fs
      .readFileSync(conceptAbs, "utf8")
      .replace("ontology_version: 2", "ontology_version: 11");
    fs.writeFileSync(conceptAbs, boostedConcept, "utf8");

    const rebuiltA = await command.rebuildIndex();
    expect(rebuiltA.ontology_version).toBe(11);
    expect(store.getMeta().currentOntologyVersion).toBe(11);

    // Case B: relations.yaml wrote version 17 ahead of both ontology.yaml (2) and concept page (11)
    const relationsPath = path.join(vault.realDir, "ontology/relations.yaml");
    fs.writeFileSync(
      relationsPath,
      'spec_version: "1.0"\nontology_version: 17\nrelations: []\n',
      "utf8",
    );
    expect(loadRelationsFile(vault.realDir).file.ontology_version).toBe(17);

    const rebuiltB = await command.rebuildIndex();
    expect(rebuiltB.ontology_version).toBe(17);
    expect(store.getMeta().currentOntologyVersion).toBe(17);
  });

  it("fails closed both in loadServerConfig and in real server process for invalid dir or required/proxy/non-loopback/requireLibrary without dir (AC-R15-05/AC-R7-12)", async () => {
    const vault = createTempVault();
    const isolatedRegistry = path.join(vault.realDir, "nonexistent-libraries.json");
    const regularFile = path.join(vault.realDir, "not-a-dir.md");
    fs.writeFileSync(regularFile, "hello", "utf8");
    const nonexistentDir = path.join(os.tmpdir(), `cheeses-nonexistent-${Date.now()}`);

    // Direct unit checks: explicit invalid CHEESES_LIBRARY_DIR -> CheesesError
    expect(() =>
      loadServerConfig({
        CHEESES_LIBRARY_DIR: "   ",
        CHEESES_LIBRARY_REGISTRY_PATH: isolatedRegistry,
      }),
    ).toThrowError(CheesesError);
    expect(() =>
      loadServerConfig({
        CHEESES_LIBRARY_DIR: nonexistentDir,
        CHEESES_LIBRARY_REGISTRY_PATH: isolatedRegistry,
      }),
    ).toThrowError(CheesesError);
    expect(() =>
      loadServerConfig({
        CHEESES_LIBRARY_DIR: regularFile,
        CHEESES_LIBRARY_REGISTRY_PATH: isolatedRegistry,
      }),
    ).toThrowError(CheesesError);

    // Direct unit checks: missing CHEESES_LIBRARY_DIR with required / non-loopback / trustProxy / requireLibrary
    expect(() =>
      loadServerConfig({
        CHEESES_LIBRARY_REGISTRY_PATH: isolatedRegistry,
        CHEESES_AUTH_MODE: "required",
      }),
    ).toThrowError(CheesesError);
    expect(() =>
      loadServerConfig({
        CHEESES_LIBRARY_REGISTRY_PATH: isolatedRegistry,
        HOST: "0.0.0.0",
      }),
    ).toThrowError(CheesesError);
    expect(() =>
      loadServerConfig({
        CHEESES_LIBRARY_REGISTRY_PATH: isolatedRegistry,
        CHEESES_TRUST_PROXY: "true",
      }),
    ).toThrowError(CheesesError);
    expect(() =>
      loadServerConfig(
        { CHEESES_LIBRARY_REGISTRY_PATH: isolatedRegistry },
        { requireLibrary: true },
      ),
    ).toThrowError(CheesesError);

    // Real process boot fail-closed checks (parallelized with isolated registries under os.tmpdir())
    const [
      whitespaceExit,
      nonexistentExit,
      regularFileExit,
      requiredMissingExit,
      lanMissingExit,
      proxyMissingExit,
    ] = await Promise.all([
      spawnServerExpectExit({
        CHEESES_LIBRARY_DIR: "   ",
        CHEESES_LIBRARY_REGISTRY_PATH: path.join(vault.realDir, "reg-ws.json"),
      }),
      spawnServerExpectExit({
        CHEESES_LIBRARY_DIR: nonexistentDir,
        CHEESES_LIBRARY_REGISTRY_PATH: path.join(vault.realDir, "reg-ne.json"),
      }),
      spawnServerExpectExit({
        CHEESES_LIBRARY_DIR: regularFile,
        CHEESES_LIBRARY_REGISTRY_PATH: path.join(vault.realDir, "reg-file.json"),
      }),
      spawnServerExpectExit({
        CHEESES_LIBRARY_DIR: undefined,
        CHEESES_AUTH_MODE: "required",
        CHEESES_LIBRARY_REGISTRY_PATH: path.join(vault.realDir, "reg-req.json"),
      }),
      spawnServerExpectExit({
        CHEESES_LIBRARY_DIR: undefined,
        HOST: "0.0.0.0",
        CHEESES_LIBRARY_REGISTRY_PATH: path.join(vault.realDir, "reg-lan.json"),
      }),
      spawnServerExpectExit({
        CHEESES_LIBRARY_DIR: undefined,
        CHEESES_TRUST_PROXY: "true",
        CHEESES_LIBRARY_REGISTRY_PATH: path.join(vault.realDir, "reg-proxy.json"),
      }),
    ]);

    for (const res of [
      whitespaceExit,
      nonexistentExit,
      regularFileExit,
      requiredMissingExit,
      lanMissingExit,
      proxyMissingExit,
    ]) {
      expect(res.exitCode).not.toBe(0);
    }
    expect(requiredMissingExit.output).toContain("CHEESES_LIBRARY_DIR");
    expect(lanMissingExit.output).toContain("CHEESES_LIBRARY_DIR");
    expect(proxyMissingExit.output).toContain("CHEESES_LIBRARY_DIR");
  }, 60_000);

  it("enforces loopback-only HOST & no-proxy in disabled_local_only and derives default authMode by HOST/trustProxy", () => {
    const vault = createTempVault();
    const isolatedRegistry = path.join(vault.realDir, "nonexistent-libraries.json");

    // Loopback default without CHEESES_AUTH_MODE -> disabled_local_only
    for (const loopbackHost of [undefined, "127.0.0.1", "localhost", "::1"]) {
      const cfg = loadServerConfig({
        CHEESES_LIBRARY_DIR: vault.realDir,
        CHEESES_LIBRARY_REGISTRY_PATH: isolatedRegistry,
        ...(loopbackHost ? { HOST: loopbackHost } : {}),
      });
      expect(cfg.authMode).toBe("disabled_local_only");
      expect(cfg.host).toBe(loopbackHost ?? "127.0.0.1");
    }

    // Allowed loopback hosts in explicit disabled_local_only
    for (const allowed of [undefined, "127.0.0.1", "localhost", "::1"]) {
      const cfg = loadServerConfig({
        CHEESES_LIBRARY_DIR: vault.realDir,
        CHEESES_LIBRARY_REGISTRY_PATH: isolatedRegistry,
        CHEESES_AUTH_MODE: "disabled_local_only",
        ...(allowed ? { HOST: allowed } : {}),
      });
      expect(cfg.host).toBe(allowed ?? "127.0.0.1");
    }

    // Forbidden non-loopback hosts when auth disabled -> fail-closed CheesesError
    for (const forbidden of ["0.0.0.0", "192.168.1.10", "::", "example.com"]) {
      expect(() =>
        loadServerConfig({
          CHEESES_LIBRARY_DIR: vault.realDir,
          CHEESES_LIBRARY_REGISTRY_PATH: isolatedRegistry,
          CHEESES_AUTH_MODE: "disabled_local_only",
          HOST: forbidden,
        }),
      ).toThrowError(CheesesError);
    }

    // CHEESES_TRUST_PROXY=true combined with disabled_local_only -> fail-closed CheesesError
    expect(() =>
      loadServerConfig({
        CHEESES_LIBRARY_DIR: vault.realDir,
        CHEESES_LIBRARY_REGISTRY_PATH: isolatedRegistry,
        CHEESES_TRUST_PROXY: "true",
        CHEESES_AUTH_MODE: "disabled_local_only",
      }),
    ).toThrowError(CheesesError);

    // Non-loopback HOST without CHEESES_AUTH_MODE -> required
    const lanCfg = loadServerConfig({
      CHEESES_LIBRARY_DIR: vault.realDir,
      CHEESES_LIBRARY_REGISTRY_PATH: isolatedRegistry,
      HOST: "0.0.0.0",
    });
    expect(lanCfg.authMode).toBe("required");
    expect(lanCfg.host).toBe("0.0.0.0");

    // CHEESES_TRUST_PROXY=true without CHEESES_AUTH_MODE -> required
    const proxyCfg = loadServerConfig({
      CHEESES_LIBRARY_DIR: vault.realDir,
      CHEESES_LIBRARY_REGISTRY_PATH: isolatedRegistry,
      CHEESES_TRUST_PROXY: "true",
    });
    expect(proxyCfg.authMode).toBe("required");
    expect(proxyCfg.trustProxy).toBe(true);
  });
});
