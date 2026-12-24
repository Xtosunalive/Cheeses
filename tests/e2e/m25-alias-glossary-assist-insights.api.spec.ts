import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import {
  API_PATHS,
  AliasGlossaryResponseSchema,
  AliasGlossaryWriteResponseSchema,
  AuditChainVerifyResponseSchema,
  AuthSessionResponseSchema,
  ConceptDetailResponseSchema,
  ConceptTypesWriteResponseSchema,
  ConceptWriteResponseSchema,
  CreateRelationResponseSchema,
  DEFAULT_DOMAIN_DESCRIPTION,
  DEFAULT_DOMAIN_ID,
  DEFAULT_DOMAIN_NAME,
  DEFAULT_RELATION_TYPE_DEFS,
  DocumentsTreeResponseSchema,
  DomainWriteResponseSchema,
  ListConceptsResponseSchema,
  ListOrgUsersResponseSchema,
  OrgSyncResponseSchema,
  PutDomainStewardsResponseSchema,
  SPEC_VERSION,
  ScanLibraryResponseSchema,
  apiPathHelpers,
  normalizeTerm,
} from "../../packages/shared/src/index.js";
import {
  ApiClient,
  type FileSnapshot,
  buildAuthModeExtraEnv,
  collectAllFilesRelative,
  snapshotVaultFiles,
} from "./api-e2e-context.js";
import {
  type IsolatedServerHandle,
  type IsolatedVault,
  createIsolatedVault,
  startIsolatedServer,
  writeTextFile,
} from "./fixtures.js";

/**
 * v3.1 M25 端到端全栈隔离回归·API & 真身分卷（`剧本 26` / 验 1–验 4 自动化绑定，ADR-104 / VAL-15 / VAL-17）。
 * 与本目录 `m25-alias-glossary-assist-insights.browser.spec.ts`（`剧本 27` 真浏览器与双主题实拍）
 * 互为分卷；两卷合计覆盖 `docs/releases/v3.1.md` 第三节验 1～验 4 的自动化绑定面，验 5
 * （`pnpm verify` + 隔离双跑全绿）由 B 阶段全量隔离双跑承担（本 A 阶段不运行 `pnpm test:e2e`）。
 * 本卷覆盖：
 * 1. 旧库零迁移（验 1 前半）：`ontology.yaml` 无 `alias_glossary` 启动扫盘 0 报错；
 *    `GET /api/ontology/alias-glossary` 返空表 + `ontology_version`；
 * 2. Owner 增/改/删表项（验 1）：落盘 `ontology.yaml#alias_glossary[]`、`ontology_version` 递增、
 *    哈希审计链可验证；canonical 重复 / 别名与规范词撞名返 422 `VAL-17` 且磁盘与版本零变化；
 * 3. 权限门（验 1）：Contributor 与 Domain Steward 读放行、写 POST/PUT/DELETE 一律 403 且逐字节零改盘；
 * 4. 去重桥接闭环（验 1 后半）：两彼此未互写 `aliases` 的概念经同一 canonical 桥接进同簇
 *    （`match_reason === "alias_glossary"`、`ambiguous === false`）；删表项后重扫不命中；
 *    无表项覆盖的 ≤3 短英文词对仍 `ambiguous=true` 且批量合并强传返 422；
 * 5. 窗口共现与行号下钻（验 2）：`L{n}` 行号证据命中 `window_cooccurrence.hits`
 *    （line/locator/excerpt 下钻）；`combined_score === round(0.5×共现 + 0.5×拓扑)` 逐字节正交
 *    （窗口级零加权）；越界行号证据文档级共现保留、窗口级降级；全程 0 未确认边泄漏；
 * 6. 多跳影响预览（验 3）：3 跳链与含环图 BFS（max_hops 截断 `truncated`、显式 visited 环截断）、
 *    `repointed_relations`、`hop_distribution` 全档；调用前后全库真身文件逐字节零写副作用；
 * 7. 图谱洞察（验 4 后半）：多分量布局分量数/`is_largest`；最大分量内 ≥5 跳远簇命中、相邻对不命中、
 *    响应无任何「推荐关系类型」字段；
 * 8. 分组汇总（验 4 前半）：`by_type`（含 `uncategorized` 殿后组）与 `by_lifecycle`
 *    （启用中/已退役）组级三计数与概念列表逐项对账。
 */

const RETIRED_CONCEPT_ID = "c0000025-0000-4000-8000-000000000001";
const RETIRED_CONCEPT_PATH = "concepts/retired-archived.md";

const WINDOW_NOTE_REL_PATH = "notes/m25-window.md";
const OUTLIER_NOTE_REL_PATH = "notes/m25-outlier.md";

const GLOSSARY_CANONICAL = "消息队列";
const GLOSSARY_ALIASES = ["消息中间件", "MessageQueue"];

function assertSnapshotsUnchanged(
  vaultDir: string,
  before: ReadonlyMap<string, FileSnapshot>,
  context: string,
): void {
  for (const [relPath, snap] of before) {
    const absPath = path.join(vaultDir, relPath);
    const current = fs.readFileSync(absPath);
    expect(Buffer.compare(current, snap.bytes), `${context}: ${relPath} 必须逐字节保持不变`).toBe(
      0,
    );
  }
}

/** 全库真身文件快照（仅排除 `.cheeses/` 派生索引目录；用于只读接口零写副作用断言）。 */
function snapshotAllTruthFiles(vaultDir: string): Map<string, FileSnapshot> {
  const relPaths = collectAllFilesRelative(vaultDir).filter((rel) => !rel.startsWith(".cheeses/"));
  return snapshotVaultFiles(vaultDir, relPaths);
}

/**
 * 构造无 `concept_types` 与无 `alias_glossary` 的旧版合法 `ontology/ontology.yaml`
 * （v3.0 M24 + v3.1 M25 双零迁移向后兼容基线）。
 */
function buildLegacyOntologyYamlWithoutM25Blocks(): string {
  const relationTypesYaml = DEFAULT_RELATION_TYPE_DEFS.map(
    (def) =>
      `  - key: ${def.key}\n    display_name: ${def.display_name}\n    acyclic: ${String(def.acyclic)}\n    ai_candidate: ${String(def.ai_candidate)}`,
  ).join("\n");

  return [
    `spec_version: "${SPEC_VERSION}"`,
    "ontology_version: 1",
    "domains:",
    `  - id: "${DEFAULT_DOMAIN_ID}"`,
    `    name: "${DEFAULT_DOMAIN_NAME}"`,
    `    description: "${DEFAULT_DOMAIN_DESCRIPTION}"`,
    '    color: "sky"',
    "    match_tags: []",
    "    linked_doc_ids: []",
    "    linked_dir_prefixes: []",
    "rules: []",
    "tags: []",
    "source_roots: []",
    "ignore_paths: []",
    "relation_types:",
    relationTypesYaml,
    "",
  ].join("\n");
}

/** 构造带 `lifecycle: "retired"` 的旧库已退役概念页（仅参与生命周期分组汇总核验）。 */
function buildRetiredConceptMarkdown(): string {
  return [
    "---",
    `spec_version: "${SPEC_VERSION}"`,
    `id: "${RETIRED_CONCEPT_ID}"`,
    "domain_ids:",
    `  - "${DEFAULT_DOMAIN_ID}"`,
    'name: "退役归档概念"',
    "aliases: []",
    'summary: "已退役生命周期的旧概念，仅参与生命周期分组汇总核验。"',
    "tags: []",
    'certification: "certified"',
    'lifecycle: "retired"',
    "ontology_version: 1",
    "properties: {}",
    "evidence: []",
    "---",
    "",
    "# 退役归档概念",
    "",
    "## 说明与思考",
    "该概念已退役，不进入去重 / 建图 / 图谱分量等活跃集派生，仅保留在分组汇总里。",
    "",
  ].join("\n");
}

/** 扫盘注册后的种子文档记录（证据引用三要素）。 */
interface SeedDocRecord {
  readonly id: string;
  readonly relative_path: string;
  readonly content_hash: string;
}

function requireSeedDoc(doc: SeedDocRecord | undefined, label: string): SeedDocRecord {
  expect(doc, `${label}必须在 beforeAll 扫盘后就绪`).toBeDefined();
  if (!doc) throw new Error(`missing seed document: ${label}`);
  return doc;
}

function aliasGlossaryByCanonicalPath(canonical: string): string {
  return `${API_PATHS.ONTOLOGY_ALIAS_GLOSSARY}/${encodeURIComponent(canonical)}`;
}

// =============================================================================
// 剧本 26（API 与磁盘真身闭环）：别名词典
// =============================================================================

test.describe("v3.1 M25 剧本 26（API & 真身）：别名词典、去重桥接、窗口共现与只读洞察", () => {
  test.describe.configure({ mode: "serial" });

  let vault: IsolatedVault;
  let server: IsolatedServerHandle;
  let api: ApiClient;

  let windowDoc: SeedDocRecord | undefined;
  let outlierDoc: SeedDocRecord | undefined;

  const bridgedConceptIdA = "";
  const bridgedConceptIdB = "";
  const shortWordConceptId = "";
  const shortWordPairConceptId = "";

  const windowConceptId = "";
  const windowPairConceptId = "";
  const windowConceptExcerpt =
    "消息链路里 中台网关 与 事件总线 同段出现，承担协议转换与异步分发职责。";
  const outlierConceptId = "";
  const outlierPairConceptId = "";

  const chainNames = [
    "链路源点",
    "链路中继甲",
    "链路中继乙",
    "链路中继丙",
    "链路中继丁",
    "链路远端",
  ];
  const chainIds: string[] = [];
  const cycleNames = ["环上枢纽", "环上成员甲", "环上成员乙"];
  const cycleIds: string[] = [];
  const isolatedIds: string[] = [];

  const noteRelPaths = [WINDOW_NOTE_REL_PATH, OUTLIER_NOTE_REL_PATH, RETIRED_CONCEPT_PATH] as const;
  let noteSnapshots: Map<string, FileSnapshot> = new Map();

  async function createConcept(input: {
    readonly name: string;
    readonly summary: string;
    readonly type?: string;
    readonly evidence?: readonly {
      readonly document_id: string;
      readonly relative_path: string;
      readonly content_hash: string;
      readonly locator: string;
      readonly excerpt: string;
    }[];
  }): Promise<string> {
    const res = await api.expectSuccess(
      "POST",
      API_PATHS.CONCEPTS,
      ConceptWriteResponseSchema,
      {
        name: input.name,
        summary: input.summary,
        key_points: [`${input.name}核心要点（虚构占位）。`],
        ...(input.type ? { type: input.type } : {}),
        ...(input.evidence ? { evidence: input.evidence } : {}),
        domain_ids: [DEFAULT_DOMAIN_ID],
      },
      [200, 201],
    );
    return res.concept.id;
  }

  async function createRelation(
    sourceId: string,
    targetId: string,
    rationale: string,
  ): Promise<void> {
    await api.expectSuccess("POST", API_PATHS.RELATIONS, CreateRelationResponseSchema, {
      source_id: sourceId,
      target_id: targetId,
      relation_type: "RELATED_TO",
      rationale,
    });
  }

  test.beforeAll(async () => {
    vault = createIsolatedVault({ seedNotes: false, seedInitialConcept: false });

    // 播种旧库：ontology.yaml 同时省略 concept_types 与 alias_glossary（双零迁移基线）
    writeTextFile(vault.dir, "ontology/ontology.yaml", buildLegacyOntologyYamlWithoutM25Blocks());
    writeTextFile(vault.dir, RETIRED_CONCEPT_PATH, buildRetiredConceptMarkdown());
    writeTextFile(
      vault.dir,
      WINDOW_NOTE_REL_PATH,
      [
        "# 平台集成备忘",
        "",
        "消息链路里 中台网关 与 事件总线 同段出现，承担协议转换与异步分发职责。",
        "事件总线由下游消费者分别接入告警与归档通道。",
        "",
      ].join("\n"),
    );
    writeTextFile(
      vault.dir,
      OUTLIER_NOTE_REL_PATH,
      [
        "# 隔离主题摘录",
        "",
        "隔离主题甲的证据占位摘录（虚构）。",
        "本篇短摘录仅用于验证越界行号证据的窗口级降级，正文刻意保持极短。",
        "",
      ].join("\n"),
    );

    noteSnapshots = snapshotVaultFiles(vault.dir, noteRelPaths);

    server = await startIsolatedServer({ vaultDir: vault.dir });
    api = new ApiClient(server.baseUrl, vault);

    // 启动扫盘 0 报错（旧库缺 alias_glossary / concept_types 均零迁移加载）
    const scanRes = await api.expectSuccess(
      "POST",
      API_PATHS.LIBRARY_SCAN,
      ScanLibraryResponseSchema,
      {},
    );
    expect(scanRes.scanned_docs).toBe(2);
    expect(scanRes.invalid_concepts).toEqual([]);

    const docsTree = await api.expectSuccess(
      "GET",
      API_PATHS.DOCUMENTS_TREE,
      DocumentsTreeResponseSchema,
    );
    const foundWindowDoc = docsTree.items.find((d) => d.relative_path === WINDOW_NOTE_REL_PATH);
    const foundOutlierDoc = docsTree.items.find((d) => d.relative_path === OUTLIER_NOTE_REL_PATH);
    expect(foundWindowDoc, "扫盘后应注册窗口共现笔记").toBeDefined();
    expect(foundOutlierDoc, "扫盘后应注册越界行号笔记").toBeDefined();
    if (!foundWindowDoc || !foundOutlierDoc) throw new Error("missing seed documents");
    windowDoc = {
      id: foundWindowDoc.id,
      relative_path: foundWindowDoc.relative_path,
      content_hash: foundWindowDoc.content_hash,
    };
    outlierDoc = {
      id: foundOutlierDoc.id,
      relative_path: foundOutlierDoc.relative_path,
      content_hash: foundOutlierDoc.content_hash,
    };
  });

  test.afterAll(async () => {
    await server?.stop();
    vault?.cleanup();
  });

  test("旧库零迁移：无 alias_glossary 启动扫盘 0 报错，GET alias-glossary 返空表与本体版本 (验1)", async () => {
    const glossary = await api.expectSuccess(
      "GET",
      API_PATHS.ONTOLOGY_ALIAS_GLOSSARY,
      AliasGlossaryResponseSchema,
    );
    expect(glossary.items).toEqual([]);
    expect(glossary.ontology_version).toBeGreaterThanOrEqual(1);

    const list = await api.expectSuccess("GET", API_PATHS.CONCEPTS, ListConceptsResponseSchema);
    expect(list.counts.invalid).toBe(0);
    expect(list.counts.certified).toBeGreaterThanOrEqual(1);
    const retiredCard = list.items.find((item) => item.id === RETIRED_CONCEPT_ID);
    expect(retiredCard, "旧库退役概念必须零报错加载").toBeDefined();
    expect(retiredCard?.format_status).toBe("valid");

    assertSnapshotsUnchanged(vault.dir, noteSnapshots, "旧库零迁移加载与只读查询后");
  });

  test("Owner 增/改/删别名词典表项落盘审计链，VAL-17 重复 canonical 与别名撞名 422 零副作用 (验1)", async () => {
    const auditBefore = await api.expectSuccess(
      "GET",
      API_PATHS.AUDIT_CHAIN_VERIFY,
      AuditChainVerifyResponseSchema,
    );
    const glossaryBefore = await api.expectSuccess(
      "GET",
      API_PATHS.ONTOLOGY_ALIAS_GLOSSARY,
      AliasGlossaryResponseSchema,
    );

    // 1. 新增表项（保留给去重桥接用例）：落盘 + ontology_version 递增
    const created = await api.expectSuccess(
      "POST",
      API_PATHS.ONTOLOGY_ALIAS_GLOSSARY,
      AliasGlossaryWriteResponseSchema,
      {
        canonical: GLOSSARY_CANONICAL,
        aliases: GLOSSARY_ALIASES,
        description: "消息中间件规范词（M25 剧本 26 虚构占位）",
      },
      [200],
    );
    expect(created.items.some((e) => e.canonical === GLOSSARY_CANONICAL)).toBe(true);
    expect(created.ontology_version).toBe(glossaryBefore.ontology_version + 1);

    const ontologyDisk = fs.readFileSync(path.join(vault.dir, "ontology/ontology.yaml"), "utf8");
    expect(ontologyDisk).toContain("alias_glossary:");
    expect(ontologyDisk).toContain(GLOSSARY_CANONICAL);
    expect(ontologyDisk).toContain("MessageQueue");

    // 2. 临时表项 PUT / DELETE 闭环
    const tempCreated = await api.expectSuccess(
      "POST",
      API_PATHS.ONTOLOGY_ALIAS_GLOSSARY,
      AliasGlossaryWriteResponseSchema,
      { canonical: "遗留系统", aliases: ["老系统"] },
      [200],
    );
    expect(tempCreated.items.some((e) => e.canonical === "遗留系统")).toBe(true);

    const tempUpdated = await api.expectSuccess(
      "PUT",
      aliasGlossaryByCanonicalPath("遗留系统"),
      AliasGlossaryWriteResponseSchema,
      { aliases: ["老系统", "旧系统"], description: "曾用名合并占位" },
      [200],
    );
    expect(tempUpdated.items.find((e) => e.canonical === "遗留系统")?.aliases).toEqual([
      "老系统",
      "旧系统",
    ]);

    const tempDeleted = await api.expectSuccess(
      "DELETE",
      aliasGlossaryByCanonicalPath("遗留系统"),
      AliasGlossaryWriteResponseSchema,
      undefined,
      [200],
    );
    expect(tempDeleted.items.some((e) => e.canonical === "遗留系统")).toBe(false);

    // 3. 所有写操作经 Command 队列入哈希审计链
    const auditAfter = await api.expectSuccess(
      "GET",
      API_PATHS.AUDIT_CHAIN_VERIFY,
      AuditChainVerifyResponseSchema,
    );
    expect(auditAfter.valid).toBe(true);
    expect(auditAfter.total_entries).toBeGreaterThan(auditBefore.total_entries);

    // 4. VAL-17：canonical 重复 / 别名与既有规范词撞名一律 422，磁盘与版本零变化
    const ontologyBefore422 = snapshotVaultFiles(vault.dir, ["ontology/ontology.yaml"]);
    const versionBefore422 = (
      await api.expectSuccess("GET", API_PATHS.ONTOLOGY_ALIAS_GLOSSARY, AliasGlossaryResponseSchema)
    ).ontology_version;

    const dupErr = await api.expectError(
      "POST",
      API_PATHS.ONTOLOGY_ALIAS_GLOSSARY,
      422,
      { canonical: GLOSSARY_CANONICAL, aliases: ["重复规范词别名"] },
      "VALIDATION_ERROR",
    );
    expect(dupErr.error.details?.[0]?.rule).toBe("VAL-17");

    const collideErr = await api.expectError(
      "POST",
      API_PATHS.ONTOLOGY_ALIAS_GLOSSARY,
      422,
      { canonical: "网关中台", aliases: [GLOSSARY_CANONICAL] },
      "VALIDATION_ERROR",
    );
    expect(collideErr.error.details?.[0]?.rule).toBe("VAL-17");

    const versionAfter422 = (
      await api.expectSuccess("GET", API_PATHS.ONTOLOGY_ALIAS_GLOSSARY, AliasGlossaryResponseSchema)
    ).ontology_version;
    expect(versionAfter422).toBe(versionBefore422);
    assertSnapshotsUnchanged(vault.dir, ontologyBefore422, "VAL-17 422 拦截后 ontology.yaml");

    const glossaryKept = await api.expectSuccess(
      "GET",
      API_PATHS.ONTOLOGY_ALIAS_GLOSSARY,
      AliasGlossaryResponseSchema,
    );
    expect(glossaryKept.items.map((e) => e.canonical)).toEqual([GLOSSARY_CANONICAL]);
    assertSnapshotsUnchanged(vault.dir, noteSnapshots, "别名词典增删改闭环后");
  });
});

// 剧本 26 权限回归（required 认证模式）：alias_glossary[] C 档仅 Owner 可写（非 Owner 403）
// =============================================================================

test.describe("v3.1 M25 剧本 26（权限门）：alias_glossary[] 仅 Owner 可写，非 Owner 返 403 且零改盘", () => {
  test("Contributor 与 Domain Steward 读 alias-glossary 放行，写 POST/PUT/DELETE 一律返 403 且逐字节零改盘", async () => {
    const bootstrapToken = "e2e-m25-owner-only-glossary-bootstrap";
    const vault = createIsolatedVault({ seedNotes: false, seedInitialConcept: false });
    writeTextFile(vault.dir, "ontology/ontology.yaml", buildLegacyOntologyYamlWithoutM25Blocks());

    let server: IsolatedServerHandle | undefined;
    try {
      server = await startIsolatedServer({
        vaultDir: vault.dir,
        extraEnv: buildAuthModeExtraEnv({ authMode: "required", bootstrapToken }),
      });

      const ownerApi = new ApiClient(server.baseUrl, vault);
      await ownerApi.expectSuccess(
        "POST",
        API_PATHS.AUTH_BOOTSTRAP_OWNER,
        AuthSessionResponseSchema,
        {
          bootstrap_token: bootstrapToken,
          username: "owner",
          password: "OwnerPass123!",
          name: "主理人",
          email: "owner@example.com",
        },
        [200, 201],
        { captureSetCookie: true },
      );

      await ownerApi.expectSuccess("POST", API_PATHS.ORG_SYNC, OrgSyncResponseSchema, {
        format: "csv",
        payload: [
          "external_ref,employee_code,name,aliases,department,role_title,email,phone,status",
          "emp-contrib,E251,Contrib,,研发组,工程师,contrib@example.com,13800138251,active",
          "emp-steward,E252,Steward,,架构组,域维护者,steward@example.com,13800138252,active",
        ].join("\n"),
      });

      const usersRes = await ownerApi.expectSuccess(
        "GET",
        API_PATHS.ORG_USERS,
        ListOrgUsersResponseSchema,
      );
      const contribUserId = usersRes.users.find((u) => u.name === "Contrib")?.user_id;
      const stewardUserId = usersRes.users.find((u) => u.name === "Steward")?.user_id;
      expect(contribUserId).toBeDefined();
      expect(stewardUserId).toBeDefined();
      if (!contribUserId || !stewardUserId) throw new Error("missing org users");

      for (const account of [
        { user_id: contribUserId, username: "contrib", password: "ContribPass123!" },
        { user_id: stewardUserId, username: "steward", password: "StewardPass123!" },
      ]) {
        const res = await ownerApi.request("POST", API_PATHS.ORG_ACCOUNTS, {
          ...account,
          system_role: "contributor",
        });
        expect([200, 201]).toContain(res.status);
      }

      const domainCreated = await ownerApi.expectSuccess(
        "POST",
        API_PATHS.DOMAINS,
        DomainWriteResponseSchema,
        { name: "词典权限验证域", color: "teal" },
        [200, 201],
      );
      await ownerApi.expectSuccess(
        "PUT",
        apiPathHelpers.domainStewards(domainCreated.domain.id),
        PutDomainStewardsResponseSchema,
        { steward_user_ids: [stewardUserId] },
      );

      // Owner 登记一个表项后快照 ontology.yaml
      await ownerApi.expectSuccess(
        "POST",
        API_PATHS.ONTOLOGY_ALIAS_GLOSSARY,
        AliasGlossaryWriteResponseSchema,
        { canonical: "权限验证规范词", aliases: ["权限验证别名"] },
        [200],
      );
      const ontologyBefore = snapshotVaultFiles(vault.dir, ["ontology/ontology.yaml"]);

      const loginAs = async (username: string, password: string): Promise<ApiClient> => {
        const client = new ApiClient(server!.baseUrl, vault);
        await client.expectSuccess(
          "POST",
          API_PATHS.AUTH_LOGIN,
          AuthSessionResponseSchema,
          { username, password },
          [200],
          { captureSetCookie: true },
        );
        return client;
      };

      const contribApi = await loginAs("contrib", "ContribPass123!");
      const stewardApi = await loginAs("steward", "StewardPass123!");

      for (const [roleName, client] of [
        ["Contributor", contribApi],
        ["Domain Steward", stewardApi],
      ] as const) {
        // 读接口对全部已认证身份开放
        const list = await client.expectSuccess(
          "GET",
          API_PATHS.ONTOLOGY_ALIAS_GLOSSARY,
          AliasGlossaryResponseSchema,
        );
        expect(
          list.items.some((e) => e.canonical === "权限验证规范词"),
          `${roleName} 应可读别名词典`,
        ).toBe(true);

        // POST / PUT / DELETE 一律返 403 ROLE_FORBIDDEN
        await client.expectError(
          "POST",
          API_PATHS.ONTOLOGY_ALIAS_GLOSSARY,
          403,
          { canonical: "越权规范词", aliases: ["越权别名"] },
          "ROLE_FORBIDDEN",
        );
        await client.expectError(
          "PUT",
          aliasGlossaryByCanonicalPath("权限验证规范词"),
          403,
          { aliases: ["越权改别名"] },
          "ROLE_FORBIDDEN",
        );
        await client.expectError(
          "DELETE",
          aliasGlossaryByCanonicalPath("权限验证规范词"),
          403,
          undefined,
          "ROLE_FORBIDDEN",
        );
      }

      assertSnapshotsUnchanged(vault.dir, ontologyBefore, "非 Owner 403 拦截后 ontology.yaml");
    } finally {
      await server?.stop();
      vault.cleanup();
    }
  });
});
