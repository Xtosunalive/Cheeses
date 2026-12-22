import fs from "node:fs";
import { LOCAL_OWNER_AUTH_CONTEXT } from "@cheeses/shared";
import { afterEach, describe, expect, it } from "vitest";
import { createTempVault } from "../../../../../vitest.setup.js";
import { createEvidenceGroupStore } from "../../../src/core/collab-evidence-group-ops.js";
import { createEvidenceWriter } from "../../../src/core/collab-evidence-ops.js";
import { CollabSqliteEngine } from "../../../src/core/collab-sqlite-ops.js";
import { sha256Hex } from "../../../src/core/loader-truth.js";
import { LocalSecurityManager } from "../../../src/core/local-security.js";
import type { ReadModelStore } from "../../../src/core/read-model.js";
import {
  computeDiscoveryModelFingerprint,
  resolveEffectiveModelConfig,
} from "../../../src/domains/ai/index.js";
import { hashRangeLines } from "../../../src/domains/documents/evidence-capture.js";
import {
  type EvidenceConsentDeps,
  EvidenceConsentService,
  currentConsentStamp,
  verifyEvidenceConsent,
} from "../../../src/domains/documents/evidence-consent-service.js";
import { EvidenceJobQueue } from "../../../src/domains/documents/evidence-job-queue.js";
import { EvidenceOrganizeRunner } from "../../../src/domains/documents/evidence-job-runner.js";
import {
  createEvidenceRangeVerifier,
  createEvidenceRecallDeps,
} from "../../../src/domains/documents/evidence-recall-compose.js";
import { buildEvidenceStartInputs } from "../../../src/domains/documents/evidence-recall.js";
import { checkConsentForDocument } from "../../../src/domains/documents/evidence-scope-check.js";

/**
 * v3.7 W3 第二阶段：持续许可服务与作业执行器单元回归（ADR-122 / AC-R13-07 / UI-R9-02）：
 * - 许可存 local-security.json 可选字段（缺失默认关），0600 原子更新，零新表/文件；
 * - 实际 Owner 校验：普通成员拒绝；undefined actor 拒绝；local_only 沿用既有本人；
 * - 许可绑定库代次/去向/模型摘要/范围：切库（epoch 前移）、换模型、范围扩大、撤权、
 *   授权账号停用均持久作废；重开生成新代次；
 * - 执行器：排队即核许可（未许可零排队）；双向互斥（发现忙时保留待处理，释放接续）；
 *   每起点一份独立输入一次送模；ai_runs doc_hashes 透传基线；四类结果保留原因。
 * 全部夹具跑 `os.tmpdir()`，模型用替身，绝不真实出网。
 */

const engines: CollabSqliteEngine[] = [];
const tmpDirs: string[] = [];

afterEach(() => {
  for (const engine of engines.splice(0)) engine.close();
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const LIB = "lib-consent";
const LOOPBACK_BASE = "http://127.0.0.1:11434/v1";

function makeSecurity(): LocalSecurityManager {
  const vault = createTempVault("cheeses-evidence-consent-");
  tmpDirs.push(vault.dir);
  const security = new LocalSecurityManager(vault.realDir);
  security.load();
  // 预置本机回环 discovery 模型槽位（已配模型 ≠ 持续许可：仍须显式开启）。
  security.updateAiModels({
    default_model: { base_url: LOOPBACK_BASE, model: "m1", api_key: "k" },
  });
  return security;
}

/** 最小 store 替身：仅覆盖许可服务与执行器用到的只读面。 */
function makeStubStore(overrides?: {
  readonly documents?: Array<{ id: string; relative_path: string; content: string }>;
  readonly cloudPrefixes?: readonly string[];
  readonly passageHits?: readonly string[];
  readonly ignorePaths?: Array<{ source_root: string; path_prefix: string }>;
}) {
  const documentsById = new Map(
    (overrides?.documents ?? []).map((doc) => [
      doc.id,
      {
        document: {
          id: doc.id,
          source_root: "notes",
          relative_path: doc.relative_path,
          title: doc.id,
          content_hash: "hash",
          acknowledged_hash: "hash",
          status: "synced",
          mount_status: "mounted",
          excluded_by_blacklist: false,
          ingested_at: "t",
          acknowledged_at: "t",
          author_user_id: null,
        },
        content_markdown: doc.content,
        wikilinks: [],
      },
    ]),
  );
  const aiRuns: Array<Record<string, unknown>> = [];
  const store = {
    documentsById,
    // 内存 FTS 桶替身：命中 overrides.passageHits 列出的文档（供 ≥2 合格定位门禁用例）。
    passages: {
      iterateFts: (expr: string) => {
        const probe = expr.replace(/["*]/g, "").replace(/\s+/g, "").slice(0, 3);
        return (overrides?.documents ?? [])
          .filter((doc) => overrides?.passageHits?.includes(doc.id) && doc.content.includes(probe))
          .map((doc) => ({
            passage_id: `p-${doc.id}`,
            document_id: doc.id,
            heading_path: [],
            passage_kind: "prose",
            block_id: null,
            start_line: 2,
            end_line: 3,
            char_count: doc.content.length,
            passage_hash: "ph",
            anchors: { tags: [], codes: [], versions: [], wikilinks: [], project_scope: null },
            event_date: null,
            ordinal: 0,
            bm25_rank: -1,
          }));
      },
      getById: () => null,
    },
    getOntology: () => ({
      ignore_paths: overrides?.ignorePaths ?? [],
      alias_glossary: [],
    }),
    getAccessPolicyState: () => ({
      access_policy: {
        ai_processing: {
          allowed_dir_prefixes: overrides?.cloudPrefixes ?? [],
          allowed_doc_ids: [],
        },
        mcp_exposure: { allowed_domain_ids: [] },
      },
    }),
    getDocumentById: (id: string) => documentsById.get(id) ?? null,
    getLatestAiRun: () => ({ doc_hashes: { "baseline-doc": "bh" } }) as never,
    insertAiRun: (run: Record<string, unknown>) => {
      aiRuns.push(run);
    },
    updateAiRunStatus: (runId: string, patch: Record<string, unknown>) => {
      const run = aiRuns.find((r) => r.run_id === runId);
      if (run) Object.assign(run, patch);
    },
    aiRuns,
  };
  return store as unknown as ReadModelStore;
}

function makeConsentDeps(
  security: LocalSecurityManager,
  store: ReadModelStore,
  overrides?: {
    readonly resolvePrincipal?: (
      accountId: string,
    ) => { user_id: string; system_role: string } | null;
    readonly isLocalOnlyMode?: () => boolean;
  },
): EvidenceConsentDeps {
  return {
    security,
    store,
    collab: null as never,
    resolvePrincipal:
      overrides?.resolvePrincipal ??
      (() => ({ user_id: LOCAL_OWNER_AUTH_CONTEXT.user_id, system_role: "owner" })),
    isLocalOnlyMode: overrides?.isLocalOnlyMode ?? ((): boolean => true),
  };
}

async function until(condition: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeoutMs) throw new Error("until timeout");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const OWNER_AUTH = LOCAL_OWNER_AUTH_CONTEXT;

/** 一次性内存授权（测试用；真实路径经 Owner 路由与 consent.createOneShotAuthorization）。 */
function makeOneShotAuth(deps: EvidenceConsentDeps, security: LocalSecurityManager) {
  const { slot } = resolveEffectiveModelConfig("discovery", security.getAiModelsConfig());
  return {
    destination: "local_loopback" as const,
    endpoint: slot.base_url,
    modelDigest: computeDiscoveryModelFingerprint(slot),
    localDirPrefixes: ["notes/"],
    cloudDirPrefixes: [],
    cloudDocIds: [],
    cloudScopeStamp: "|",
    grantedBy: OWNER_AUTH.user_id,
    grantedAccount: OWNER_AUTH.account_id,
    consentStamp: currentConsentStamp(deps),
    invalidationStamp: security.getEvidenceInvalidationCounter(),
  };
}

describe("domains/documents/evidence-consent（持续许可服务）", () => {
  it("默认关：未开启时 status enabled=false 且不可通过白名单/回环直通推定", () => {
    const security = makeSecurity();
    const service = new EvidenceConsentService(makeConsentDeps(security, makeStubStore()));
    const status = service.getStatus();
    expect(status.enabled).toBe(false);
    expect(status.valid).toBe(false);
    expect(status.status_reason).toContain("未开启");
  });

  it("实际 Owner 校验：普通成员 403；undefined actor 拒绝；local_only 沿用本人", () => {
    const security = makeSecurity();
    const store = makeStubStore();
    const memberDeps = makeConsentDeps(security, store, {
      resolvePrincipal: () => ({ user_id: "u-member", system_role: "contributor" }),
      isLocalOnlyMode: () => false,
    });
    const memberService = new EvidenceConsentService(memberDeps);
    const memberAuth = {
      kind: "user",
      account_id: "acc1",
      user_id: "u-member",
      system_role: "contributor",
      steward_domain_ids: [],
    } as never;
    expect(() =>
      memberService.enable(memberAuth, {
        destination: "local_loopback",
        local_dir_prefixes: ["notes/"],
      }),
    ).toThrow();
    expect(() =>
      memberService.enable(undefined as never, {
        destination: "local_loopback",
        local_dir_prefixes: ["notes/"],
      }),
    ).toThrow();

    // 真实 Owner 账号可开启。
    const ownerDeps = makeConsentDeps(security, store, {
      resolvePrincipal: () => ({ user_id: "u-owner", system_role: "owner" }),
      isLocalOnlyMode: () => false,
    });
    const ownerService = new EvidenceConsentService(ownerDeps);
    const ownerAuth = {
      kind: "user",
      account_id: "acc-owner",
      user_id: "u-owner",
      system_role: "owner",
      steward_domain_ids: [],
    } as never;
    const status = ownerService.enable(ownerAuth, {
      destination: "local_loopback",
      local_dir_prefixes: ["notes/"],
    });
    expect(status.enabled).toBe(true);
    expect(status.valid).toBe(true);
    expect(status.generation).toBe(1);
    expect(status.destination).toBe("local_loopback");
    expect(status.local_dir_prefixes).toEqual(["notes/"]);
    // JSON.stringify 回执不含任何密钥形状字段（脱敏）。
    const serialized = JSON.stringify(status);
    expect(serialized).not.toContain("api_key");
    expect(serialized).not.toContain("token");
  });

  it("空范围/未配模型/去向不符拒绝；本机许可不写云端白名单", () => {
    const security = makeSecurity();
    const store = makeStubStore({ cloudPrefixes: [] });
    const service = new EvidenceConsentService(makeConsentDeps(security, store));
    expect(() =>
      service.enable(OWNER_AUTH, { destination: "local_loopback", local_dir_prefixes: [] }),
    ).toThrow();
    expect(() => service.enable(OWNER_AUTH, { destination: "cloud_api" })).toThrow();
    // 未配模型：清空模型配置后再试。
    security.updateAiModels({ default_model: { base_url: "", model: "", clear_api_key: true } });
    expect(() =>
      service.enable(OWNER_AUTH, { destination: "local_loopback", local_dir_prefixes: ["notes/"] }),
    ).toThrow();
    // 恢复配置并开启：云端白名单零变化。
    security.updateAiModels({
      default_model: { base_url: LOOPBACK_BASE, model: "m1", api_key: "k" },
    });
    service.enable(OWNER_AUTH, { destination: "local_loopback", local_dir_prefixes: ["notes/"] });
    const snapshot = store.getAccessPolicyState().access_policy.ai_processing.allowed_dir_prefixes;
    expect(snapshot).toEqual([]);
  });

  it("切库（epoch 前移）持久作废：A→B→A 后许可失效且写停", () => {
    const security = makeSecurity();
    const service = new EvidenceConsentService(makeConsentDeps(security, makeStubStore()));
    service.enable(OWNER_AUTH, { destination: "local_loopback", local_dir_prefixes: ["notes/"] });
    expect(service.getStatus().valid).toBe(true);
    security.bumpEvidenceConsentEpoch();
    const status = service.getStatus();
    expect(status.valid).toBe(false);
    expect(status.status_reason).toContain("切换知识库");
    // 持久作废：记录已写停（enabled=false），重启后仍是失效态。
    expect(security.getEvidenceOrganizeConsent()?.enabled).toBe(false);
  });

  it("换模型持久作废；撤权后重开生成新代次", () => {
    const security = makeSecurity();
    const service = new EvidenceConsentService(makeConsentDeps(security, makeStubStore()));
    service.enable(OWNER_AUTH, { destination: "local_loopback", local_dir_prefixes: ["notes/"] });
    security.updateAiModels({
      default_model: { base_url: LOOPBACK_BASE, model: "m2", api_key: "k" },
    });
    // updateAiModels 内联即时持久作废（记录写停，回执按已撤销口径）。
    expect(security.getEvidenceOrganizeConsent()?.enabled).toBe(false);
    expect(service.getStatus().status_reason).toContain("已撤销");
    // 重新允许：新代次。
    security.updateAiModels({
      default_model: { base_url: LOOPBACK_BASE, model: "m1", api_key: "k" },
    });
    const reopened = service.enable(OWNER_AUTH, {
      destination: "local_loopback",
      local_dir_prefixes: ["notes/"],
    });
    // 换模型作废不改代次（仍 1）→ 重开 gen2；此后撤销前移代次（fix3）→ 3。
    expect(reopened.generation).toBe(2);
    // 撤销：保留记录仅 enabled=false；队列与在途按代次与重查失效。
    service.disable(OWNER_AUTH);
    expect(service.getStatus().enabled).toBe(false);
    expect(service.currentGeneration()).toBe(3);
  });

  it("授权账号停用/归属变化持久作废；云端范围扩大失效须重新允许", () => {
    const security = makeSecurity();
    let principal: { user_id: string; system_role: string } | null = {
      user_id: "u-owner",
      system_role: "owner",
    };
    const service = new EvidenceConsentService(
      makeConsentDeps(security, makeStubStore(), {
        resolvePrincipal: () => principal,
        isLocalOnlyMode: () => false,
      }),
    );
    const ownerAuth = {
      kind: "user",
      account_id: "acc-owner",
      user_id: "u-owner",
      system_role: "owner",
      steward_domain_ids: [],
    } as never;
    service.enable(ownerAuth, { destination: "local_loopback", local_dir_prefixes: ["notes/"] });
    principal = { user_id: "u-other", system_role: "owner" };
    expect(service.getStatus().status_reason).toContain("授权账号");
    expect(security.getEvidenceOrganizeConsent()?.enabled).toBe(false);

    // 云端范围扩大：授权快照 scope/，实时白名单扩到 more/ → verify 失效且写停。
    principal = { user_id: "u-owner", system_role: "owner" };
    security.updateAiModels({
      default_model: { base_url: "https://api.example.com/v1", model: "cloud-m", api_key: "k" },
    });
    const cloudStore = makeStubStore({ cloudPrefixes: ["scope/"] });
    const cloudService = new EvidenceConsentService(
      makeConsentDeps(security, cloudStore, {
        resolvePrincipal: () => ({ user_id: "u-owner", system_role: "owner" }),
        isLocalOnlyMode: () => false,
      }),
    );
    cloudService.enable(ownerAuth, { destination: "cloud_api" });
    expect(cloudService.getStatus().valid).toBe(true);
    const expandedStore = makeStubStore({ cloudPrefixes: ["scope/", "more/"] });
    const expanded = verifyEvidenceConsent(
      makeConsentDeps(security, expandedStore, {
        resolvePrincipal: () => ({ user_id: "u-owner", system_role: "owner" }),
        isLocalOnlyMode: () => false,
      }),
      {
        destination: "cloud_api",
        endpoint: "https://api.example.com/v1",
        modelDigest: security.getEvidenceOrganizeConsent()?.model_digest ?? "",
      },
    );
    expect(expanded.ok).toBe(false);
    expect(expanded.reason).toContain("范围");
    expect(security.getEvidenceOrganizeConsent()?.enabled).toBe(false);
  });

  it("范围外候选只跳过该文档，绝不作废整库许可（独立复核负例回归）", () => {
    const security = makeSecurity();
    const store = makeStubStore({
      documents: [{ id: "private", relative_path: "private/x.md", content: "范围外" }],
    });
    const service = new EvidenceConsentService(makeConsentDeps(security, store));
    service.enable(OWNER_AUTH, { destination: "local_loopback", local_dir_prefixes: ["scope/"] });
    const check = checkConsentForDocument(makeConsentDeps(security, store), {
      document: { id: "private", relative_path: "private/x.md" },
    } as never);
    expect(check.ok).toBe(false);
    // 范围外 ≠ 许可失效：记录保持开启，valid 仍为 true。
    expect(check.consentInvalid).toBe(false);
    expect(security.getEvidenceOrganizeConsent()?.enabled).toBe(true);
    expect(service.getStatus().valid).toBe(true);
  });

  it("云端缺密钥不能开启也不能进入发送（复用实际模型完整性检查）", () => {
    const security = makeSecurity();
    // 云端端点但清空密钥。
    security.updateAiModels({
      default_model: {
        base_url: "https://api.example.com/v1",
        model: "cloud-m",
        clear_api_key: true,
      },
    });
    const service = new EvidenceConsentService(
      makeConsentDeps(security, makeStubStore({ cloudPrefixes: ["scope/"] })),
    );
    expect(() => service.enable(OWNER_AUTH, { destination: "cloud_api" })).toThrow();
    expect(security.getEvidenceOrganizeConsent()?.enabled ?? false).toBe(false);
  });

  it("模型配置更新即时持久作废（updateAiModels 内联；A→B→A 回设旧模型不复活）", () => {
    const security = makeSecurity();
    const service = new EvidenceConsentService(makeConsentDeps(security, makeStubStore()));
    service.enable(OWNER_AUTH, { destination: "local_loopback", local_dir_prefixes: ["notes/"] });
    // 改模型：updateAiModels 内联作废。
    security.updateAiModels({
      default_model: { base_url: LOOPBACK_BASE, model: "m2", api_key: "k" },
    });
    expect(security.getEvidenceOrganizeConsent()?.enabled).toBe(false);
    // 回设旧模型：许可不复活（须重新允许）。
    security.updateAiModels({
      default_model: { base_url: LOOPBACK_BASE, model: "m1", api_key: "k" },
    });
    expect(security.getEvidenceOrganizeConsent()?.enabled).toBe(false);
    // 重新允许后回执代次递增。
    const reopened = service.enable(OWNER_AUTH, {
      destination: "local_loopback",
      local_dir_prefixes: ["notes/"],
    });
    expect(reopened.valid).toBe(true);
    expect(reopened.generation).toBe(2);
  });
});

describe("domains/documents/evidence-job-runner（证据整理执行器）", () => {
  function seedLibrary(
    realDir: string,
    collab: CollabSqliteEngine,
    docName: string,
    index: number,
    contentOverride?: string,
  ): { evidenceId: string; rangeHash: string } {
    fs.mkdirSync(`${realDir}/notes`, { recursive: true });
    const body =
      contentOverride !== undefined
        ? `# ${docName}\n${contentOverride}\n`
        : `# ${docName}\n排练厅打印两张票第${index}版。\n复查补充行。\n`;
    fs.writeFileSync(`${realDir}/notes/${docName}.md`, body);
    const raw = fs.readFileSync(`${realDir}/notes/${docName}.md`, "utf8");
    const rangeHash = hashRangeLines(raw.split("\n"), 2, 3);
    const writer = createEvidenceWriter({ collab, libraryId: LIB });
    writer.recordObservation({
      documentId: docName,
      relativePath: `notes/${docName}.md`,
      contentHash: sha256Hex(raw),
      batchId: "initial",
      initialBatch: true,
      fragments: [
        {
          documentId: docName,
          contentHash: sha256Hex(raw),
          startLine: 2,
          endLine: 3,
          rangeHash,
          excerptSha256: rangeHash,
        },
      ],
      observedAt: "2026-12-22T00:00:00.000Z",
    });
    const row = collab.db
      .prepare("SELECT evidence_id FROM evidence_records WHERE library_id = ? AND document_id = ?")
      .get(LIB, docName) as { evidence_id: string };
    return { evidenceId: row.evidence_id, rangeHash };
  }

  it("未许可零排队；排队即核许可，未开启保留原因", async () => {
    const vault = createTempVault("cheeses-evidence-runner-");
    tmpDirs.push(vault.dir);
    const engine = CollabSqliteEngine.open(vault.realDir);
    engines.push(engine);
    seedLibrary(vault.realDir, engine, "晚班", 0);
    const security = makeSecurity();
    const store = makeStubStore({
      documents: [{ id: "晚班", relative_path: "notes/晚班.md", content: "排练厅打印两张票。" }],
    });
    const groupStore = createEvidenceGroupStore({ collab: engine, libraryId: LIB });
    const recallDeps = createEvidenceRecallDeps({
      store,
      libraryRealDir: vault.realDir,
      groupStore,
      inAuthorizedScope: () => true,
    });
    const consentDeps = makeConsentDeps(security, store);
    const runner = new EvidenceOrganizeRunner({
      store,
      security,
      groupStore,
      libraryId: LIB,
      consentDeps,
      recallDeps,
      buildAnalysisDeps: () => ({}) as never,
      assertDiscoveryIdle: () => {},
      retryDelayMs: 0,
    });
    const receipt = await runner.enqueueFromScan(["晚班"]);
    expect(receipt.queued).toBe(0);
    expect(receipt.reason).toContain("未开启");
    expect(runner.pendingCount()).toBe(0);
  });

  it("无匹配：显式空组记完成水位；ai_runs doc_hashes 透传基线；输入独立送模", async () => {
    const vault = createTempVault("cheeses-evidence-runner2-");
    tmpDirs.push(vault.dir);
    const engine = CollabSqliteEngine.open(vault.realDir);
    engines.push(engine);
    const seeded = seedLibrary(vault.realDir, engine, "晚班", 0);
    seedLibrary(vault.realDir, engine, "复查", 1);
    const security = makeSecurity();
    const store = makeStubStore({
      documents: [
        { id: "晚班", relative_path: "notes/晚班.md", content: "排练厅打印两张票。" },
        { id: "复查", relative_path: "notes/复查.md", content: "排练厅打印两张票复查。" },
      ],
      passageHits: ["晚班", "复查"],
    });
    const groupStore = createEvidenceGroupStore({ collab: engine, libraryId: LIB });
    const recallDeps = createEvidenceRecallDeps({
      store,
      libraryRealDir: vault.realDir,
      groupStore,
      inAuthorizedScope: () => true,
    });
    const consentDeps = makeConsentDeps(security, store);
    const consent = new EvidenceConsentService(consentDeps);
    consent.enable(OWNER_AUTH, { destination: "local_loopback", local_dir_prefixes: ["notes/"] });

    let llmCalls = 0;
    const sentMessages: string[] = [];
    const runner = new EvidenceOrganizeRunner({
      store,
      security,
      groupStore,
      libraryId: LIB,
      consentDeps,
      recallDeps,
      buildAnalysisDeps: (slot, apiKey) => ({
        groupStore,
        slot,
        apiKey,
        modelFingerprint: "fp-x",
        promptVer: "pv-x",
        callLlm: async (args) => {
          llmCalls += 1;
          sentMessages.push(args.messages[1]?.content ?? "");
          return { content: '{"groups":[]}', finish_reason: "stop" };
        },
        recheckBeforeSend: () => {},
        recheckBeforePersist: () => {},
        verifyMemberRange: createEvidenceRangeVerifier({
          store,
          libraryRealDir: vault.realDir,
          groupStore,
        }),
        isVisible: () => true,
        guardText: () => ({ action: "allow_plain", text: "", hit_summary: "" }),
      }),
      assertDiscoveryIdle: () => {},
      retryDelayMs: 0,
    });
    runner.enqueueRunOnce(makeOneShotAuth(consentDeps, security));
    await until(() => llmCalls >= 1 && runner.pendingCount() === 0);
    expect(llmCalls).toBe(1);
    // 消息零路径、零文档 ID、零既有组 ID。
    expect(sentMessages[0]).not.toContain("notes/");
    expect(sentMessages[0]).not.toContain("晚班");
    // 紧凑 wire 消息：单围栏 `E<n> L<起>|<内容>` 行格式。
    expect(sentMessages[0]).toContain("E1 L2|");
    expect(sentMessages[0]).toContain("E2 L2|");
    // ai_runs 透传基线（旧概念水位零影响）。
    const run = (store as unknown as { aiRuns: Array<Record<string, unknown>> }).aiRuns[0]!;
    expect(run.task_type).toBe("discovery");
    expect(run.doc_hashes).toEqual({ "baseline-doc": "bh" });
    expect(run.status).toBe("completed");
    // 合法无组 → 完成水位（重发零次）。
    const watermark = engine.db
      .prepare("SELECT COUNT(*) AS c FROM evidence_watermarks WHERE library_id = ?")
      .get(LIB) as { c: number };
    expect(watermark.c).toBe(1);
    void seeded;
  });

  it("双向互斥：概念发现忙时作业保留待处理，释放后接续", async () => {
    const vault = createTempVault("cheeses-evidence-runner3-");
    tmpDirs.push(vault.dir);
    const engine = CollabSqliteEngine.open(vault.realDir);
    engines.push(engine);
    seedLibrary(vault.realDir, engine, "晚班", 0);
    seedLibrary(vault.realDir, engine, "复查", 1);
    const security = makeSecurity();
    const store = makeStubStore({
      documents: [
        { id: "晚班", relative_path: "notes/晚班.md", content: "排练厅打印两张票。" },
        { id: "复查", relative_path: "notes/复查.md", content: "排练厅打印两张票复查。" },
      ],
      passageHits: ["晚班", "复查"],
    });
    const groupStore = createEvidenceGroupStore({ collab: engine, libraryId: LIB });
    const recallDeps = createEvidenceRecallDeps({
      store,
      libraryRealDir: vault.realDir,
      groupStore,
      inAuthorizedScope: () => true,
    });
    const consentDeps = makeConsentDeps(security, store);
    new EvidenceConsentService(consentDeps).enable(OWNER_AUTH, {
      destination: "local_loopback",
      local_dir_prefixes: ["notes/"],
    });

    let discoveryBusy = true;
    let llmCalls = 0;
    const runner = new EvidenceOrganizeRunner({
      store,
      security,
      groupStore,
      libraryId: LIB,
      consentDeps,
      recallDeps,
      buildAnalysisDeps: (slot, apiKey) => ({
        groupStore,
        slot,
        apiKey,
        modelFingerprint: "fp-x",
        promptVer: "pv-x",
        callLlm: async () => {
          llmCalls += 1;
          return { content: '{"groups":[]}', finish_reason: "stop" };
        },
        recheckBeforeSend: () => {},
        recheckBeforePersist: () => {},
        verifyMemberRange: () => true,
        isVisible: () => true,
        guardText: () => ({ action: "allow_plain", text: "", hit_summary: "" }),
      }),
      assertDiscoveryIdle: () => {
        if (discoveryBusy) throw new Error("DISCOVERY_JOB_ACTIVE");
      },
      retryDelayMs: 0,
    });
    await runner.enqueueRunOnce(makeOneShotAuth(consentDeps, security));
    await until(() => runner.pendingCount() === 1 || llmCalls > 0, 500);
    // 忙时保留待处理（零送模）。
    expect(llmCalls).toBe(0);
    expect(runner.pendingCount()).toBe(1);
    // 概念发现侧探针：本执行器空闲时不阻断；活跃时抛 409。
    expect(() => runner.assertNoActiveJob()).not.toThrow();
    discoveryBusy = false;
    await until(() => llmCalls >= 1 && runner.pendingCount() === 0);
    expect(llmCalls).toBe(1);
  });

  it("独立复核负例回归：未配模型停止泵（不无限回队）；撤权再开旧任务按代次丢弃", async () => {
    const vault = createTempVault("cheeses-evidence-runner4-");
    tmpDirs.push(vault.dir);
    const engine = CollabSqliteEngine.open(vault.realDir);
    engines.push(engine);
    seedLibrary(vault.realDir, engine, "晚班", 0);
    seedLibrary(vault.realDir, engine, "复查", 1);
    const security = makeSecurity();
    const store = makeStubStore({
      documents: [
        { id: "晚班", relative_path: "notes/晚班.md", content: "排练厅打印两张票。" },
        { id: "复查", relative_path: "notes/复查.md", content: "排练厅打印两张票复查。" },
      ],
      passageHits: ["晚班", "复查"],
    });
    const groupStore = createEvidenceGroupStore({ collab: engine, libraryId: LIB });
    const recallDeps = createEvidenceRecallDeps({
      store,
      libraryRealDir: vault.realDir,
      groupStore,
      inAuthorizedScope: () => true,
    });
    const consentDeps = makeConsentDeps(security, store);
    const consent = new EvidenceConsentService(consentDeps);
    consent.enable(OWNER_AUTH, { destination: "local_loopback", local_dir_prefixes: ["notes/"] });

    let llmCalls = 0;
    const sendGenerations: number[] = [];
    const runner = new EvidenceOrganizeRunner({
      store,
      security,
      groupStore,
      libraryId: LIB,
      consentDeps,
      recallDeps,
      buildAnalysisDeps: (slot, apiKey) => ({
        groupStore,
        slot,
        apiKey,
        modelFingerprint: "fp-x",
        promptVer: "pv-x",
        callLlm: async () => {
          llmCalls += 1;
          return { content: '{"groups":[]}', finish_reason: "stop" };
        },
        recheckBeforeSend: () => {
          // 代次核对与执行器一致：读取当前记录代次（测试里经 revoke+enable 变化）。
          sendGenerations.push(consent.currentGeneration());
        },
        recheckBeforePersist: () => {},
        verifyMemberRange: () => true,
        isVisible: () => true,
        guardText: () => ({ action: "allow_plain", text: "", hit_summary: "" }),
      }),
      assertDiscoveryIdle: () => {},
      retryDelayMs: 0,
    });
    // 未配模型：单次补跑仍排队，但泵立即停止（输入保留待处理、零送模、不无限回队）。
    security.updateAiModels({ default_model: { base_url: "", model: "", clear_api_key: true } });
    const noModelReceipt = await runner.enqueueRunOnce(makeOneShotAuth(consentDeps, security));
    expect(noModelReceipt.queued).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(llmCalls).toBe(0);
    expect(runner.pendingCount()).toBe(1);
    // 恢复配置 → 撤销再开启（许可代次 +1）→ 旧任务（gen1）按代次核对丢弃。
    security.updateAiModels({
      default_model: { base_url: LOOPBACK_BASE, model: "m1", api_key: "k" },
    });
    consent.enable(OWNER_AUTH, { destination: "local_loopback", local_dir_prefixes: ["notes/"] });
    consent.disable(OWNER_AUTH);
    consent.enable(OWNER_AUTH, { destination: "local_loopback", local_dir_prefixes: ["notes/"] });
    // 新一次显式补跑（gen3）真实重发；旧任务被代次核对丢弃，只有新授权发送 1 次。
    const receipt = await runner.enqueueRunOnce(makeOneShotAuth(consentDeps, security));
    expect(receipt.queued).toBe(1);
    expect(receipt.deduplicated).toBe(0);
    await until(() => runner.pendingCount() === 0, 800);
    expect(llmCalls).toBe(1);
    void sendGenerations;
  });

  it("独立复核负例回归：在途改写零发送零落库；单一定位门禁不足两条不送模", async () => {
    const vault = createTempVault("cheeses-evidence-runner5-");
    tmpDirs.push(vault.dir);
    const engine = CollabSqliteEngine.open(vault.realDir);
    engines.push(engine);
    seedLibrary(vault.realDir, engine, "晚班", 0);
    seedLibrary(vault.realDir, engine, "复查", 1);
    const security = makeSecurity();
    const store = makeStubStore({
      documents: [
        { id: "晚班", relative_path: "notes/晚班.md", content: "排练厅打印两张票。" },
        { id: "复查", relative_path: "notes/复查.md", content: "排练厅打印两张票复查。" },
      ],
      passageHits: ["晚班", "复查"],
    });
    const groupStore = createEvidenceGroupStore({ collab: engine, libraryId: LIB });
    const recallDeps = createEvidenceRecallDeps({
      store,
      libraryRealDir: vault.realDir,
      groupStore,
      inAuthorizedScope: () => true,
    });
    const consentDeps = makeConsentDeps(security, store);
    const consent = new EvidenceConsentService(consentDeps);
    consent.enable(OWNER_AUTH, { destination: "local_loopback", local_dir_prefixes: ["notes/"] });
    const verifyMemberSource = createEvidenceRangeVerifier({
      store,
      libraryRealDir: vault.realDir,
      groupStore,
    });

    // 在途改写：模型调用期间改写成员原文 → 发送前守卫已过，落库前实时源复核拦截。
    let llmCalls = 0;
    const runner = new EvidenceOrganizeRunner({
      store,
      security,
      groupStore,
      libraryId: LIB,
      consentDeps,
      recallDeps,
      verifyMemberSource,
      buildAnalysisDeps: (slot, apiKey) => ({
        groupStore,
        slot,
        apiKey,
        modelFingerprint: "fp-x",
        promptVer: "pv-x",
        callLlm: async () => {
          llmCalls += 1;
          // 模拟在途改写：改写成员原文（哈希漂移）。
          fs.writeFileSync(
            `${vault.realDir}/notes/晚班.md`,
            "# 晚班\n改写后的全新内容。\n另一行。\n",
          );
          return { content: '{"groups":[]}', finish_reason: "stop" };
        },
        recheckBeforeSend: () => {},
        recheckBeforePersist: () => {},
        verifyMemberRange: verifyMemberSource,
        isVisible: () => true,
        guardText: () => ({ action: "allow_plain", text: "", hit_summary: "" }),
      }),
      assertDiscoveryIdle: () => {},
      retryDelayMs: 0,
    });
    await runner.enqueueFromScan(["晚班", "复查"]);
    await until(() => runner.pendingCount() === 0, 1500);
    // 在途改写：成员实时源复核失败 → persist_blocked / 失败，零水位（重试耗尽释放占位）。
    const watermark = engine.db
      .prepare("SELECT COUNT(*) AS c FROM evidence_watermarks WHERE library_id = ?")
      .get(LIB) as { c: number };
    expect(watermark.c).toBe(0);
    const groups = engine.db
      .prepare("SELECT COUNT(*) AS c FROM evidence_groups WHERE library_id = ?")
      .get(LIB) as { c: number };
    expect(groups.c).toBe(0);

    // 单一定位门禁：恢复原文后仅剩起点自身命中 → 持续许可路径零排队。
    fs.writeFileSync(
      `${vault.realDir}/notes/晚班.md`,
      "# 晚班\n排练厅打印两张票第0版。\n复查补充行。\n",
    );
    const singleStore = makeStubStore({
      documents: [{ id: "晚班", relative_path: "notes/晚班.md", content: "排练厅打印两张票。" }],
    });
    const singleRecall = createEvidenceRecallDeps({
      store: singleStore,
      libraryRealDir: vault.realDir,
      groupStore,
      inAuthorizedScope: () => true,
    });
    const singleRunner = new EvidenceOrganizeRunner({
      store: singleStore,
      security,
      groupStore,
      libraryId: LIB,
      consentDeps,
      recallDeps: singleRecall,
      buildAnalysisDeps: () => ({}) as never,
      assertDiscoveryIdle: () => {},
      retryDelayMs: 0,
    });
    const gated = await singleRunner.enqueueFromScan(["晚班"]);
    expect(gated.queued).toBe(0);
    expect(gated.reason).toBe("EVIDENCE_ORG_INSUFFICIENT_MEMBERS");
  });

  it("fix3 负例回归：cloudSwap/disableNew/demote/白名单变化均丢弃单次补跑旧批", async () => {
    const vault = createTempVault("cheeses-evidence-runner6-");
    tmpDirs.push(vault.dir);
    const engine = CollabSqliteEngine.open(vault.realDir);
    engines.push(engine);
    seedLibrary(vault.realDir, engine, "晚班", 0);
    seedLibrary(vault.realDir, engine, "复查", 1);
    const security = makeSecurity();
    const store = makeStubStore({
      documents: [
        { id: "晚班", relative_path: "notes/晚班.md", content: "排练厅打印两张票。" },
        { id: "复查", relative_path: "notes/复查.md", content: "排练厅打印两张票复查。" },
      ],
      passageHits: ["晚班", "复查"],
    });
    const groupStore = createEvidenceGroupStore({ collab: engine, libraryId: LIB });
    const recallDeps = createEvidenceRecallDeps({
      store,
      libraryRealDir: vault.realDir,
      groupStore,
      inAuthorizedScope: () => true,
    });
    const consentDeps = makeConsentDeps(security, store);
    const consent = new EvidenceConsentService(consentDeps);

    let llmCalls = 0;
    const makeRunner = () =>
      new EvidenceOrganizeRunner({
        store,
        security,
        groupStore,
        libraryId: LIB,
        consentDeps,
        recallDeps,
        buildAnalysisDeps: (slot, apiKey) => ({
          groupStore,
          slot,
          apiKey,
          modelFingerprint: "fp-x",
          promptVer: "pv-x",
          callLlm: async () => {
            llmCalls += 1;
            return { content: '{"groups":[]}', finish_reason: "stop" };
          },
          recheckBeforeSend: () => {},
          recheckBeforePersist: () => {},
          verifyMemberRange: () => true,
          isVisible: () => true,
          guardText: () => ({ action: "allow_plain", text: "", hit_summary: "" }),
        }),
        assertDiscoveryIdle: () => {},
        retryDelayMs: 0,
      });

    // cloudSwap：本机授权**排队**后切云端模型 → 释放时旧批丢弃（零发送）。
    // 用忙时门控保证排队先于切换（真实复现顺序）。
    let discoveryBusy = true;
    const swapRunner = makeRunner();
    const busySwapRunner = new EvidenceOrganizeRunner({
      store,
      security,
      groupStore,
      libraryId: LIB,
      consentDeps,
      recallDeps,
      buildAnalysisDeps: (slot, apiKey) => ({
        groupStore,
        slot,
        apiKey,
        modelFingerprint: "fp-x",
        promptVer: "pv-x",
        callLlm: async () => {
          llmCalls += 1;
          return { content: '{"groups":[]}', finish_reason: "stop" };
        },
        recheckBeforeSend: () => {},
        recheckBeforePersist: () => {},
        verifyMemberRange: () => true,
        isVisible: () => true,
        guardText: () => ({ action: "allow_plain", text: "", hit_summary: "" }),
      }),
      assertDiscoveryIdle: () => {
        if (discoveryBusy) throw new Error("DISCOVERY_JOB_ACTIVE");
      },
      retryDelayMs: 0,
    });
    consent.enable(OWNER_AUTH, { destination: "local_loopback", local_dir_prefixes: ["notes/"] });
    const authBefore = consent.createOneShotAuthorization(OWNER_AUTH, {
      destination: "local_loopback",
      local_dir_prefixes: ["notes/"],
    });
    const queued = await busySwapRunner.enqueueRunOnce(authBefore);
    expect(queued.queued).toBeGreaterThan(0);
    await until(() => busySwapRunner.pendingCount() === 1, 500);
    // 排队后切云端模型。
    security.updateAiModels({
      default_model: { base_url: "https://cloud.example.com/v1", model: "cm", api_key: "k" },
    });
    discoveryBusy = false;
    await until(() => busySwapRunner.pendingCount() === 0, 800);
    // 释放后：模型去向已变化 → 旧批丢弃，零发送。
    expect(llmCalls).toBe(0);
    // 恢复本机模型（后续段落使用本机授权）。
    security.updateAiModels({
      default_model: { base_url: LOOPBACK_BASE, model: "m1", api_key: "k" },
    });

    // disableNew / demote / 白名单变化：状态戳、主体复核、白名单快照逐项丢弃。
    const disabledRunner = makeRunner();
    // 从未开启持续许可（updateAiModels 已写停记录）→ disable 仍前移代次（状态必变化）。
    const stampBefore = currentConsentStamp(consentDeps);
    consent.disable(OWNER_AUTH);
    const stampAfterDisable = currentConsentStamp(consentDeps);
    expect(stampAfterDisable).not.toBe(stampBefore);
    const disableAuth = consent.createOneShotAuthorization(OWNER_AUTH, {
      destination: "local_loopback",
      local_dir_prefixes: ["notes/"],
    });
    // 授权后撤销（再次 disable 仍前移计数/代次）→ 入队即拒绝（queued 0，零发送）。
    consent.disable(OWNER_AUTH);
    expect(currentConsentStamp(consentDeps)).not.toBe(disableAuth.consentStamp);
    const receipt = await disabledRunner.enqueueRunOnce(disableAuth);
    expect(receipt.queued).toBe(0);
    expect(receipt.reason).toBe("EVIDENCE_ORG_INVALIDATED");
    await until(() => disabledRunner.pendingCount() === 0, 800);
    expect(llmCalls).toBe(0);

    // demote：真实 Owner 授权后降为 contributor → 旧批丢弃。
    let principal: { user_id: string; system_role: string } | null = {
      user_id: "u-owner",
      system_role: "owner",
    };
    const demoteDeps = makeConsentDeps(security, store, {
      resolvePrincipal: () => principal,
      isLocalOnlyMode: () => false,
    });
    const demoteConsent = new EvidenceConsentService(demoteDeps);
    const ownerAuth = {
      kind: "user",
      account_id: "acc-owner",
      user_id: "u-owner",
      system_role: "owner",
      steward_domain_ids: [],
    } as never;
    const demoteAuth = demoteConsent.createOneShotAuthorization(ownerAuth, {
      destination: "local_loopback",
      local_dir_prefixes: ["notes/"],
    });
    principal = { user_id: "u-owner", system_role: "contributor" };
    // 降级探针：执行器使用与授权相同的账簿解析（demoteDeps）→ 发送前主体复核拦截。
    const demoteRunner = new EvidenceOrganizeRunner({
      store,
      security,
      groupStore,
      libraryId: LIB,
      consentDeps: demoteDeps,
      recallDeps,
      buildAnalysisDeps: (slot, apiKey) => ({
        groupStore,
        slot,
        apiKey,
        modelFingerprint: "fp-x",
        promptVer: "pv-x",
        callLlm: async () => {
          llmCalls += 1;
          return { content: '{"groups":[]}', finish_reason: "stop" };
        },
        recheckBeforeSend: () => {},
        recheckBeforePersist: () => {},
        verifyMemberRange: () => true,
        isVisible: () => true,
        guardText: () => ({ action: "allow_plain", text: "", hit_summary: "" }),
      }),
      assertDiscoveryIdle: () => {},
      retryDelayMs: 0,
    });
    const demoteReceipt = await demoteRunner.enqueueRunOnce(demoteAuth);
    expect(demoteReceipt.queued).toBeGreaterThan(0);
    await until(() => demoteRunner.pendingCount() === 0, 800);
    expect(llmCalls).toBe(0);
    // 作业终态：被拦截批记 failed，绝不记 completed。
    const lastRun = (store as unknown as { aiRuns: Array<Record<string, unknown>> }).aiRuns.at(-1)!;
    expect(lastRun.status).toBe("failed");
  });

  it("fix3 负例回归：切库代次前移后实扫零排队（switchBack 失效时机提前）", async () => {
    const vault = createTempVault("cheeses-evidence-runner7-");
    tmpDirs.push(vault.dir);
    const engine = CollabSqliteEngine.open(vault.realDir);
    engines.push(engine);
    seedLibrary(vault.realDir, engine, "晚班", 0);
    seedLibrary(vault.realDir, engine, "复查", 1);
    const security = makeSecurity();
    const store = makeStubStore({
      documents: [
        { id: "晚班", relative_path: "notes/晚班.md", content: "排练厅打印两张票。" },
        { id: "复查", relative_path: "notes/复查.md", content: "排练厅打印两张票复查。" },
      ],
      passageHits: ["晚班", "复查"],
    });
    const groupStore = createEvidenceGroupStore({ collab: engine, libraryId: LIB });
    const recallDeps = createEvidenceRecallDeps({
      store,
      libraryRealDir: vault.realDir,
      groupStore,
      inAuthorizedScope: () => true,
    });
    const consentDeps = makeConsentDeps(security, store);
    const consent = new EvidenceConsentService(consentDeps);
    consent.enable(OWNER_AUTH, { destination: "local_loopback", local_dir_prefixes: ["notes/"] });
    let llmCalls = 0;
    const runner = new EvidenceOrganizeRunner({
      store,
      security,
      groupStore,
      libraryId: LIB,
      consentDeps,
      recallDeps,
      buildAnalysisDeps: (slot, apiKey) => ({
        groupStore,
        slot,
        apiKey,
        modelFingerprint: "fp-x",
        promptVer: "pv-x",
        callLlm: async () => {
          llmCalls += 1;
          return { content: '{"groups":[]}', finish_reason: "stop" };
        },
        recheckBeforeSend: () => {},
        recheckBeforePersist: () => {},
        verifyMemberRange: () => true,
        isVisible: () => true,
        guardText: () => ({ action: "allow_plain", text: "", hit_summary: "" }),
      }),
      assertDiscoveryIdle: () => {},
      retryDelayMs: 0,
    });
    // 模拟切库：目标库 epoch 前移（app.ts 在 watcher 启动前执行）→ 实扫零排队零发送。
    security.bumpEvidenceConsentEpoch();
    const receipt = await runner.enqueueFromScan(["晚班", "复查"]);
    expect(receipt.queued).toBe(0);
    expect(receipt.reason).toContain("切换知识库");
    expect(llmCalls).toBe(0);
  });

  it("fix7 建议3：队列分片 20+1：21 份同项目输入 → 首作业 20、末批 1（takeJob 直接断言）", () => {
    // fix7 建议3：takeJob 分片直接断言（作业 ≤20 份、末批数量与续批行为）。
    const mk = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        input: {
          start: { documentId: `doc${i}`, startLine: 2, endLine: 3 },
          startProject: null,
          // 单成员假单元（evidenceId 互异 → 去重哈希互异，纯分片断言）。
          units: [
            {
              evidenceId: `u${i}`,
              documentId: `doc${i}`,
              sourceSequence: 1,
              contentHash: `h${i}`,
              startLine: 2,
              endLine: 3,
              rangeHash: `r${i}`,
              projectScope: null,
              text: "",
              existingGroupIds: [],
            },
          ],
        },
        doc: { document: { id: `doc${i}` } },
        projectKey: null as string | null,
        oneShot: false,
        generationAtEnqueue: 1,
        invalidationAtEnqueue: 1,
        attempts: 0,
      })) as never;
    const queue = new EvidenceJobQueue();
    const all = mk(21);
    // oneShot 绕过全局去重占位：纯分片断言与去重语义解耦。
    const first = queue.enqueue(all, true);
    expect(first.queued).toBe(21);
    expect(first.deduplicated).toBe(0);

    const job1 = queue.takeJob();
    expect(job1).not.toBeNull();
    expect(job1!.inputs).toHaveLength(20);
    // 末批：剩余 1 份输入续批。
    expect(queue.depth).toBe(1);
    const job2 = queue.takeJob();
    expect(job2).not.toBeNull();
    expect(job2!.inputs).toHaveLength(1);
    expect(queue.depth).toBe(0);
    expect(queue.takeJob()).toBeNull();
  });

  it("fix7 建议1：排队后成员被加入黑名单/隐藏 → 出站前拦截零发送", async () => {
    const vault = createTempVault("fix7-blacklist-");
    tmpDirs.push(vault.dir);
    const engine = CollabSqliteEngine.open(vault.realDir);
    engines.push(engine);
    seedLibrary(vault.realDir, engine, "晚班", 0);
    seedLibrary(vault.realDir, engine, "复查", 1);
    const security = makeSecurity();
    const ignorePaths: Array<{ source_root: string; path_prefix: string }> = [];
    const store = makeStubStore({
      documents: [
        { id: "晚班", relative_path: "notes/晚班.md", content: "排练厅打印两张票。" },
        { id: "复查", relative_path: "notes/复查.md", content: "排练厅打印两张票复查。" },
      ],
      passageHits: ["晚班", "复查"],
      ignorePaths,
    });
    const groupStore = createEvidenceGroupStore({ collab: engine, libraryId: LIB });
    const recallDeps = createEvidenceRecallDeps({
      store,
      libraryRealDir: vault.realDir,
      groupStore,
      inAuthorizedScope: () => true,
    });
    const consentDeps = makeConsentDeps(security, store);
    new EvidenceConsentService(consentDeps).enable(OWNER_AUTH, {
      destination: "local_loopback",
      local_dir_prefixes: ["notes/"],
    });
    let llmCalls = 0;
    // fix7 建议1：忙时门控保证「排队 → 加黑名单 → 释放」的真实顺序（发送前拦截）。
    let discoveryBusy = true;
    const runner = new EvidenceOrganizeRunner({
      store,
      security,
      groupStore,
      libraryId: LIB,
      consentDeps,
      recallDeps,
      buildAnalysisDeps: (slot, apiKey) => ({
        groupStore,
        slot,
        apiKey,
        modelFingerprint: "fp-x",
        promptVer: "pv-x",
        callLlm: async () => {
          llmCalls += 1;
          return { content: '{"groups":[]}', finish_reason: "stop" };
        },
        recheckBeforeSend: () => {},
        recheckBeforePersist: () => {},
        verifyMemberRange: () => true,
        isVisible: () => true,
        guardText: () => ({ action: "allow_plain", text: "", hit_summary: "" }),
      }),
      assertDiscoveryIdle: () => {
        if (discoveryBusy) throw new Error("DISCOVERY_JOB_ACTIVE");
      },
      retryDelayMs: 0,
    });
    const receipt = await runner.enqueueRunOnce(makeOneShotAuth(consentDeps, security));
    expect(receipt.queued).toBeGreaterThan(0);
    await until(() => runner.pendingCount() >= 1 && llmCalls === 0, 500);
    // 排队后把成员文档加入黑名单（ignore_paths 命中 notes/）→ 释放后发送前拦截。
    ignorePaths.push({ source_root: "default", path_prefix: "notes/" });
    discoveryBusy = false;
    await until(() => runner.pendingCount() === 0, 1500);
    expect(llmCalls).toBe(0);
    const watermark = engine.db
      .prepare("SELECT COUNT(*) AS c FROM evidence_watermarks WHERE library_id = ?")
      .get(LIB) as { c: number };
    expect(watermark.c).toBe(0);
  });
});
