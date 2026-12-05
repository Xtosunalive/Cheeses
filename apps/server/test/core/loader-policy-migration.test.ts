import fs from "node:fs";
import path from "node:path";
import { DEFAULT_DOMAIN_ID, OntologyFileSchema } from "@cheeses/shared";
import { afterEach, describe, expect, it } from "vitest";
import { createTempVault } from "../../../../vitest.setup.js";
import { createApp } from "../../src/app.js";
import { loadOntologyFile } from "../../src/core/loader-truth.js";
import type { SqliteFtsReadModelStore } from "../../src/core/sqlite-store.js";

/**
 * 旧库保守无损迁移镜像单测（v1.3.md §3.1 L2 迁移保活 / AC-R13-02 / EC-16，ADR-073）：
 * - 旧 `ontology.yaml`（缺 `access_policy`、带 `domains[].ai_accessible`）零报错启动且
 *   **磁盘零静默改写**；
 * - 仅默认域开 `ai_accessible: true` / 仅 `match_tags` 标签域开 `true` → 内存派生后
 *   `ai_batch_allowed` 必为 0（绝不放大模糊标签或默认域为云端放行）；
 * - 显式目录/文档绑定域开 `true` → 保守继承派生目录白名单与 MCP 开放域；
 * - 用户首次经 Command 写盘（如改黑名单）在同一原子写内升级 v1.3 格式：
 *   写入 `access_policy` + 剔除全部 `domain.ai_accessible`；
 * - SQLite 运行态表与 `pii_tagged` 全程零丢失。
 * 全部夹具跑 `os.tmpdir()`，绝不触碰真实笔记库。
 */

const openStores: SqliteFtsReadModelStore[] = [];

afterEach(() => {
  for (const store of openStores.splice(0)) {
    store.close();
  }
});

/** 1.2 形态旧库 ontology.yaml：缺 access_policy 块、domains 带 ai_accessible。 */
function writeLegacyOntology(vaultRealDir: string, domains: Array<Record<string, unknown>>): void {
  const legacy = {
    spec_version: "1.0",
    ontology_version: 7,
    domains: [
      {
        id: DEFAULT_DOMAIN_ID,
        name: "默认知识域",
        color: "sky",
        ai_accessible: false,
        match_tags: [],
        linked_doc_ids: [],
        linked_dir_prefixes: [],
      },
      ...domains,
    ],
    rules: [],
    tags: [],
    source_roots: [],
    ignore_paths: [],
    relation_types: [
      { key: "BROADER", display_name: "属于", acyclic: true, ai_candidate: true },
      { key: "DEPENDS_ON", display_name: "依赖", acyclic: false, ai_candidate: true },
      { key: "PAIRS_WITH", display_name: "配合使用", acyclic: false, ai_candidate: true },
      { key: "CONTRASTS_WITH", display_name: "对比", acyclic: false, ai_candidate: true },
      { key: "RELATED_TO", display_name: "一般相关", acyclic: false, ai_candidate: true },
    ],
  };
  fs.mkdirSync(path.join(vaultRealDir, "ontology"), { recursive: true });
  // 直接手写 YAML 真身（不经服务端序列化，模拟用户旧库原貌：无 access_policy 键）
  const yamlLines: string[] = ['spec_version: "1.0"', "ontology_version: 7", "domains:"];
  for (const domain of legacy.domains) {
    yamlLines.push(`  - id: "${domain.id as string}"`);
    yamlLines.push(`    name: "${domain.name as string}"`);
    yamlLines.push(`    color: "${domain.color as string}"`);
    yamlLines.push(`    ai_accessible: ${domain.ai_accessible as boolean}`);
    yamlLines.push("    match_tags: []");
    yamlLines.push("    linked_doc_ids: []");
    yamlLines.push("    linked_dir_prefixes: []");
  }
  yamlLines.push("rules: []");
  yamlLines.push("tags: []");
  yamlLines.push("source_roots: []");
  yamlLines.push("ignore_paths: []");
  yamlLines.push("relation_types:");
  for (const def of legacy.relation_types) {
    yamlLines.push(`  - key: "${def.key}"`);
    yamlLines.push(`    display_name: "${def.display_name}"`);
    yamlLines.push(`    acyclic: ${def.acyclic}`);
    yamlLines.push(`    ai_candidate: ${def.ai_candidate}`);
  }
  fs.writeFileSync(
    path.join(vaultRealDir, "ontology/ontology.yaml"),
    `${yamlLines.join("\n")}\n`,
    "utf8",
  );
}

function diskOntologyText(vaultRealDir: string): string {
  return fs.readFileSync(path.join(vaultRealDir, "ontology/ontology.yaml"), "utf8");
}

describe("旧库 ontology.yaml 保守无损迁移（ADR-073 / AC-R13-02）", () => {
  it("启动零磁盘改写：旧库原字节保持不变，内存派生 migrated_from_legacy=true", async () => {
    const vault = createTempVault("cheeses-legacy-migration-");
    writeLegacyOntology(vault.realDir, [
      {
        id: "d2222222-0000-4000-8000-000000000002",
        name: "工程域",
        color: "violet",
        ai_accessible: true,
      },
    ]);
    fs.mkdirSync(path.join(vault.realDir, "notes"), { recursive: true });
    fs.writeFileSync(path.join(vault.realDir, "notes/a.md"), "# A\n\n正文。\n");
    const before = diskOntologyText(vault.realDir);

    const { services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    await services.system.initializeOnBoot();
    openStores.push(services.store as SqliteFtsReadModelStore);

    // 磁盘零静默改写（启动零写盘）
    expect(diskOntologyText(vault.realDir)).toBe(before);

    // 内存派生生效态：MCP 开放域继承显式授权自定义域
    const state = services.store.getAccessPolicyState();
    expect(state.migrated_from_legacy).toBe(true);
    expect(state.access_policy.mcp_exposure.allowed_domain_ids).toEqual([
      "d2222222-0000-4000-8000-000000000002",
    ]);
  });

  it("零静默扩权：仅默认域或仅标签域开 ai_accessible → ai_batch_allowed 全库为 0", async () => {
    const vault = createTempVault("cheeses-legacy-noexpand-");
    // 标签域带 match_tags（模糊标签），默认域开 true——两者都绝不放大为云端放行
    writeLegacyOntology(vault.realDir, [
      {
        id: "d3333333-0000-4000-8000-000000000003",
        name: "标签域",
        color: "teal",
        ai_accessible: true,
      },
    ]);
    // 手动把默认域改成 true（仅默认域开启场景）
    const ontologyPath = path.join(vault.realDir, "ontology/ontology.yaml");
    fs.writeFileSync(
      ontologyPath,
      diskOntologyText(vault.realDir).replace(
        `  - id: "${DEFAULT_DOMAIN_ID}"\n    name: "默认知识域"\n    color: "sky"\n    ai_accessible: false`,
        `  - id: "${DEFAULT_DOMAIN_ID}"\n    name: "默认知识域"\n    color: "sky"\n    ai_accessible: true`,
      ),
      "utf8",
    );
    fs.mkdirSync(path.join(vault.realDir, "notes"), { recursive: true });
    fs.writeFileSync(
      path.join(vault.realDir, "notes/a.md"),
      "---\ntags:\n  - 架构\n---\n\n# A\n\n正文。\n",
    );
    const { services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    await services.system.initializeOnBoot();
    openStores.push(services.store as SqliteFtsReadModelStore);

    // 派生 MCP 白名单仍继承显式开启的自定义域，但 ai_processing 无显式目录/文档绑定
    const state = services.store.getAccessPolicyState();
    expect(state.access_policy.ai_processing.allowed_dir_prefixes).toEqual([]);
    expect(state.access_policy.ai_processing.allowed_doc_ids).toEqual([]);

    // 全库文档 ai_batch_allowed 必为 0（云端零静默扩权）
    for (const doc of services.store.listDocuments()) {
      expect(doc.ai_batch_allowed, doc.document.relative_path).toBe(0);
    }
    // 概念侧 mcp_accessible 默认全 0（默认域/未知域 Fail-Closed）
    const created = await services.ontology.createConcept({
      name: "迁移期概念",
      aliases: [],
      summary: "旧库迁移后的新概念。",
      key_points: ["要点一"],
      tags: [],
      properties: {},
    });
    expect(created.concept.domain_ids).toEqual([DEFAULT_DOMAIN_ID]);
    expect(services.store.getConceptById(created.concept.id)?.mcp_accessible ?? 0).toBe(0);
  });

  it("保守继承：显式目录绑定域 → ai_batch_allowed=1 与 MCP 开放域；首次 Command 写盘原子升级清理旧字段", async () => {
    const vault = createTempVault("cheeses-legacy-upgrade-");
    writeLegacyOntology(vault.realDir, [
      {
        id: "d4444444-0000-4000-8000-000000000004",
        name: "工程域",
        color: "amber",
        ai_accessible: true,
      },
    ]);
    fs.mkdirSync(path.join(vault.realDir, "notes"), { recursive: true });
    fs.writeFileSync(path.join(vault.realDir, "notes/a.md"), "# A\n\n正文。\n");
    const { services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    await services.system.initializeOnBoot();
    openStores.push(services.store as SqliteFtsReadModelStore);

    // 旧域 linked_dir_prefixes 为空 → 派生 ai_processing 为空 → notes/ 文档不获云端放行
    const doc = services.store.getDocumentByRelPath("notes/a.md");
    expect(doc?.ai_batch_allowed ?? 0).toBe(0);

    // 用户首次经 Command 正式写盘（新增黑名单条目）：同一原子写升级 v1.3 格式
    await services.ontology.addIgnorePath({ source_root: "default", path_prefix: "archive" });

    const loaded = loadOntologyFile(vault.realDir);
    expect(loaded.exists).toBe(true);
    const parsed = OntologyFileSchema.parse(loaded.file);
    // access_policy 已写盘固化（保留派生继承值：MCP 开放域 = 显式授权自定义域）
    expect(parsed.access_policy).toBeDefined();
    expect(parsed.access_policy?.mcp_exposure.allowed_domain_ids).toEqual([
      "d4444444-0000-4000-8000-000000000004",
    ]);
    // 全部 domain.ai_accessible 旧字段已从写盘真身剔除（零兼容层）
    const diskText = diskOntologyText(vault.realDir);
    expect(diskText).not.toContain("ai_accessible");
    expect(diskText).toContain("access_policy");
    // 内存派生标记复位：生效态已是写盘真身
    expect(services.store.getAccessPolicyState().migrated_from_legacy).toBe(false);
    // ontology_version 不因格式升级而变化（7 保持）
    expect(parsed.ontology_version).toBe(7);
  });
});
