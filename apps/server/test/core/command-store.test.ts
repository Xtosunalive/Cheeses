import fs from "node:fs";
import path from "node:path";
import { CheesesError, DEFAULT_DOMAIN_ID, normalizeTerm } from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import { createTempVault } from "../../../../vitest.setup.js";
import { loadServerConfig } from "../../src/boot/config.js";
import { CommandService } from "../../src/core/command.js";
import { loadOntologyFile, loadRelationsFile, sha256Hex } from "../../src/core/loader-truth.js";
import { SqliteFtsReadModelStore } from "../../src/core/sqlite-store.js";

describe("core/command & sqlite-store & boot/config", () => {
  it("enforces fail-closed boot/config rules while allowing Welcome mode on loopback without explicit dir (AC-R15-05/AC-R7-12)", () => {
    const vault = createTempVault();
    const isolatedRegistry = path.join(vault.realDir, "nonexistent-libraries.json");

    // Loopback + no proxy + no explicit dir + empty registry -> Welcome mode (disabled_local_only)
    const welcomeCfg = loadServerConfig({ CHEESES_LIBRARY_REGISTRY_PATH: isolatedRegistry });
    expect(welcomeCfg.welcomeMode).toBe(true);
    expect(welcomeCfg.authMode).toBe("disabled_local_only");
    expect(welcomeCfg.libraryRealDir).toBe("");

    // Fail-closed when missing library dir under requireLibrary / required auth / non-loopback / trustProxy
    expect(() =>
      loadServerConfig(
        { CHEESES_LIBRARY_REGISTRY_PATH: isolatedRegistry },
        { requireLibrary: true },
      ),
    ).toThrowError(CheesesError);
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

    // Explicit invalid CHEESES_LIBRARY_DIR -> fail-closed
    expect(() =>
      loadServerConfig({
        CHEESES_LIBRARY_DIR: "   ",
        CHEESES_LIBRARY_REGISTRY_PATH: isolatedRegistry,
      }),
    ).toThrowError(CheesesError);
    expect(() =>
      loadServerConfig({
        CHEESES_LIBRARY_DIR: "/nonexistent/cheeses/vault/path/xyz",
        CHEESES_LIBRARY_REGISTRY_PATH: isolatedRegistry,
      }),
    ).toThrowError(CheesesError);

    const regularFile = path.join(vault.realDir, "not-a-dir.md");
    fs.writeFileSync(regularFile, "hello", "utf8");
    expect(() =>
      loadServerConfig({
        CHEESES_LIBRARY_DIR: regularFile,
        CHEESES_LIBRARY_REGISTRY_PATH: isolatedRegistry,
      }),
    ).toThrowError(CheesesError);

    // Valid dir on loopback defaults to disabled_local_only with welcomeMode=false
    const validCfg = loadServerConfig({
      CHEESES_LIBRARY_DIR: vault.realDir,
      CHEESES_LIBRARY_REGISTRY_PATH: isolatedRegistry,
    });
    expect(validCfg.welcomeMode).toBe(false);
    expect(validCfg.authMode).toBe("disabled_local_only");
    expect(validCfg.libraryRealDir).toBe(vault.realDir);
    expect(validCfg.host).toBe("127.0.0.1");
    expect(validCfg.port).toBe(3100);
  });

  it("blocks concurrent external edits with 409 CONFLICT_DISK_MODIFIED (with ours/theirs) and leaves disk untouched", async () => {
    const vault = createTempVault();
    const store = new SqliteFtsReadModelStore(vault.realDir);
    const command = new CommandService(vault.realDir, store);
    await command.rebuildIndex();

    const created = await command.createConcept({
      name: "Apache Kafka",
      aliases: ["Kafka"],
      summary: "高吞吐分布式消息系统",
      key_points: ["顺序写盘", "分区并发"],
      tags: ["消息队列"],
      properties: { 通信协议: "TCP" },
    });

    const absPath = path.join(vault.realDir, created.concept.note_path);
    const originalDisk = fs.readFileSync(absPath, "utf8");

    // Simulate user editing the concept page directly in Obsidian
    const obsidianEdited = `${originalDisk}\n用户在 Obsidian 新增的重要排查记录。\n`;
    fs.writeFileSync(absPath, obsidianEdited, "utf8");

    // Web attempts to save with stale expected_file_sha256 -> MUST return 409
    try {
      await command.updateConcept(created.concept.id, {
        name: "Apache Kafka",
        summary: "网页端修改后的简介",
        key_points: ["新要点"],
        expected_file_sha256: created.file_sha256,
      });
      expect.unreachable("Should throw 409 conflict");
    } catch (err) {
      expect(err).toBeInstanceOf(CheesesError);
      const ce = err as CheesesError;
      expect(ce.status).toBe(409);
      expect(ce.code).toBe("CONFLICT_DISK_MODIFIED");
      expect(ce.conflict?.latest_file_sha256).toBe(sha256Hex(obsidianEdited));
      expect(ce.conflict?.theirs).toBe(obsidianEdited);
      expect(ce.conflict?.ours).toContain("- 新要点");
      expect(ce.details?.[0]?.file).toContain("concepts/");
    }

    // Verify disk content was NEVER overwritten
    expect(fs.readFileSync(absPath, "utf8")).toBe(obsidianEdited);

    // Reloading latest sha256 allows saving while preserving Obsidian's free body byte-for-byte
    await command.rebuildIndex();
    const latest = store.getConceptById(created.concept.id)!;
    const saved = await command.updateConcept(created.concept.id, {
      name: "Apache Kafka",
      summary: "网页端重新加载后的新简介",
      key_points: ["重新加载后的要点"],
      expected_file_sha256: latest.file_sha256,
    });
    expect(saved.concept.key_points).toEqual(["重新加载后的要点"]);
    const diskAfterSave = fs.readFileSync(absPath, "utf8");
    expect(diskAfterSave).toContain("用户在 Obsidian 新增的重要排查记录。");
  });

  it("bumps ontology_version ONLY on the 4 official knowledge writes and NOT on source/decision operations", async () => {
    const vault = createTempVault();
    const store = new SqliteFtsReadModelStore(vault.realDir);
    const command = new CommandService(vault.realDir, store);
    await command.rebuildIndex();
    expect(store.getMeta().currentOntologyVersion).toBe(1);

    // Non-bumping op 1: register source document
    fs.mkdirSync(path.join(vault.realDir, "notes"), { recursive: true });
    const noteContent = "# Kafka 笔记\n使用 [[死信队列]] 与 [[噪音词]]。\n";
    fs.writeFileSync(path.join(vault.realDir, "notes/kafka.md"), noteContent, "utf8");
    const docHash = sha256Hex(noteContent);
    const now = new Date().toISOString();

    await command.upsertSourceDocument(
      {
        id: "doc-1",
        relative_path: "notes/kafka.md",
        title: "Kafka 笔记",
        acknowledged_hash: docHash,
        ingested_at: now,
        acknowledged_at: now,
      },
      { content_hash: docHash, status: "synced", content_markdown: noteContent },
    );
    expect(store.getMeta().currentOntologyVersion).toBe(1);

    // Non-bumping op 2: acknowledge baseline
    await command.acknowledgeSourceDocument("doc-1", docHash);
    expect(store.getMeta().currentOntologyVersion).toBe(1);

    // Non-bumping op 3: reject pending concept
    store.upsertPendingConcept({
      pending_key: normalizeTerm("噪音词"),
      name: "噪音词",
      certification: "pending",
      evidence: [
        {
          document_id: "doc-1",
          relative_path: "notes/kafka.md",
          content_hash: docHash,
          locator: "L2",
          excerpt: "[[噪音词]]",
        },
      ],
    });
    await command.rejectPendingConcept(normalizeTerm("噪音词"));
    expect(store.getMeta().currentOntologyVersion).toBe(1);

    // Bumping op 1: manual createConcept -> v2
    const cA = await command.createConcept({
      name: "Apache Kafka",
      summary: "分布式消息系统",
      key_points: ["高吞吐顺序写"],
      tags: ["消息"],
      properties: {},
      aliases: [],
    });
    expect(cA.ontology_version).toBe(2);

    // Bumping op 2: confirmConcept -> v3
    store.upsertPendingConcept({
      pending_key: normalizeTerm("死信队列"),
      name: "死信队列",
      certification: "pending",
      evidence: [
        {
          document_id: "doc-1",
          relative_path: "notes/kafka.md",
          content_hash: docHash,
          locator: "L2",
          excerpt: "使用 [[死信队列]]",
        },
      ],
    });
    const cB = await command.confirmConcept({
      pending_key: normalizeTerm("死信队列"),
      name: "死信队列",
      summary: "隔离消费失败消息的专用队列",
      key_points: ["防止毒丸消息阻塞主分区"],
      tags: ["消息"],
      properties: {},
      aliases: ["DLQ"],
    });
    expect(cB.ontology_version).toBe(3);

    // Bumping op 3: updateConcept -> v4
    const updatedA = await command.updateConcept(cA.concept.id, {
      name: "Apache Kafka",
      summary: "更新后的简介",
      key_points: ["高吞吐顺序写", "零拷贝"],
      expected_file_sha256: cA.file_sha256,
    });
    expect(updatedA.ontology_version).toBe(4);

    // Bumping op 4: createRelation -> v5, deleteRelation -> v6
    const rel = await command.createRelation({
      source_id: cA.concept.id,
      target_id: cB.concept.id,
      relation_type: "DEPENDS_ON",
      rationale: "消费失败消息转入死信队列",
      evidence: [],
    });
    expect(rel.ontology_version).toBe(5);

    const del = await command.deleteRelation(rel.relation.id);
    expect(del.ontology_version).toBe(6);

    // Non-bumping op 4: removeMissingSourceDocuments
    await command.removeMissingSourceDocuments(["doc-1"]);
    expect(store.getMeta().currentOntologyVersion).toBe(6);
    expect(loadOntologyFile(vault.realDir).file.ontology_version).toBe(6);
  });

  it("self-heals ontology_version via max(...) on rebuild when a concept file is ahead of ontology.yaml (crash simulation)", async () => {
    const vault = createTempVault();
    const store = new SqliteFtsReadModelStore(vault.realDir);
    const command = new CommandService(vault.realDir, store);
    await command.rebuildIndex();

    const created = await command.createConcept({
      name: "Crash Recovery",
      summary: "测试版本自愈",
      key_points: ["单文件原子写后自愈"],
      aliases: [],
      tags: [],
      properties: {},
    });
    expect(created.ontology_version).toBe(2);

    // Simulate crash where concept page already has ontology_version: 9, while ontology.yaml stayed at 2
    const absNote = path.join(vault.realDir, created.concept.note_path);
    const raw = fs
      .readFileSync(absNote, "utf8")
      .replace("ontology_version: 2", "ontology_version: 9");
    fs.writeFileSync(absNote, raw, "utf8");

    const rebuilt = await command.rebuildIndex();
    expect(rebuilt.ontology_version).toBe(9);
    expect(store.getMeta().currentOntologyVersion).toBe(9);
  });

  it("auto-cleans dangling relations atomically on rebuild when a concept page is deleted on disk, and enforces no-fake-edges in getGraph", async () => {
    const vault = createTempVault();
    const store = new SqliteFtsReadModelStore(vault.realDir);
    const command = new CommandService(vault.realDir, store);
    await command.rebuildIndex();

    const cA = await command.createConcept({
      name: "Concept A",
      summary: "概念 A",
      key_points: ["要点 A"],
      tags: ["共享标签"],
      aliases: [],
      properties: {},
    });
    const cB = await command.createConcept({
      name: "Concept B",
      summary: "概念 B",
      key_points: ["要点 B"],
      tags: ["共享标签"],
      aliases: [],
      properties: {},
    });
    const cC = await command.createConcept({
      name: "Concept C",
      summary: "概念 C（与 A 共享标签但无显式关系）",
      key_points: ["要点 C"],
      tags: ["共享标签"],
      aliases: [],
      properties: {},
    });

    await command.createRelation({
      source_id: cA.concept.id,
      target_id: cB.concept.id,
      relation_type: "DEPENDS_ON",
      rationale: "A 依赖 B",
      evidence: [],
    });

    // Graph 1-hop around A: ONLY A and B, NO fake edge to C despite shared tag!
    const graphA = store.getGraph({ center_id: cA.concept.id });
    expect(graphA.nodes.map((n) => n.id)).toEqual([cA.concept.id, cB.concept.id]);
    expect(graphA.edges).toHaveLength(1);
    expect(graphA.nodes.find((n) => n.id === cC.concept.id)).toBeUndefined();

    // Full graph has 3 nodes and strictly 1 explicit edge
    const fullGraph = store.getGraph();
    expect(fullGraph.nodes).toHaveLength(3);
    expect(fullGraph.edges).toHaveLength(1);

    // Delete Concept B page on disk (simulating Obsidian deletion)
    fs.rmSync(path.join(vault.realDir, cB.concept.note_path));

    // Rebuild index -> dangling relation A->B is automatically cascade-cleaned from relations.yaml
    const rebuilt = await command.rebuildIndex();
    expect(rebuilt.concepts_count).toBe(2);
    expect(rebuilt.relations_count).toBe(0);
    expect(rebuilt.auto_cleaned_relations).toHaveLength(1);
    expect(rebuilt.auto_cleaned_relations[0]?.target_id).toBe(cB.concept.id);

    // Confirm relations.yaml on disk is clean
    const onDiskRelations = loadRelationsFile(vault.realDir).file.relations;
    expect(onDiskRelations).toHaveLength(0);
  });

  it("records meta.loadError instead of faking an empty vault when ontology.yaml is corrupted", async () => {
    const vault = createTempVault();
    fs.mkdirSync(path.join(vault.realDir, "ontology"), { recursive: true });
    fs.writeFileSync(
      path.join(vault.realDir, "ontology/ontology.yaml"),
      `spec_version: "9.9"\nontology_version: 1\ndomains:\n  - id: "${DEFAULT_DOMAIN_ID}"\n    name: "x"\nrelation_types:\n  - key: "BROADER"\n    display_name: "属于"\n`,
      "utf8",
    );

    const store = new SqliteFtsReadModelStore(vault.realDir);
    const result = await store.rebuildFromDisk();
    expect(result.load_error).toBeTruthy();
    expect(store.getMeta().loadError).toContain("spec_version");
  });
});
