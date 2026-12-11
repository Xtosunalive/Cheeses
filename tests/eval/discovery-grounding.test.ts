import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { LOCAL_OWNER_AUTH_CONTEXT, normalizeTerm } from "@cheeses/shared";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../../apps/server/src/app.js";
import {
  type DiscoveryLlmCaller,
  DiscoveryPipeline,
} from "../../apps/server/src/domains/ai/discovery-pipeline.js";
import { retrieveGroundingConcepts } from "../../apps/server/src/domains/ai/grounding-retriever.js";
import { closeSqliteHandlesInDir } from "../../vitest.setup.js";

/**
 * v1.4 本机概念补料（Grounding）四类离线对照夹具（ADR-085 / M14a 准出门禁）：
 * 1. 已有概念复用与草稿全量落盘：三档检索（精确命中 > 同域/标签 > FTS5 补召）+ Top 25 /
 *    ≤ 1,800 字硬截断；LLM 复用参考词表标准主词（不重复建 pending），新概念持久化
 *    `draft_key_points` 且 `GET /api/concepts/pending/:key` 返回 `ready_to_confirm = true`；
 * 2. 同名异义不误合：参考词表含「张三（研发架构组）」，正文写另一实体「张三（供应链部）」，
 *    系统提示明令禁止混为一谈，模型独立产出候选且不污染既有概念；
 * 3. 禁止把参考词表当原文证据（VAL-08 拦截）：模型将参考词表简介原文填入 `evidence[].excerpt`，
 *    被 `verify_text`（仅含切块正文）字节级硬拦截，0 幻觉入库且 `filtered_hallucination_count >= 1`；
 * 4. 云端安全隔离 + 共享 `PiiGuard` 同轮脱敏：云端 `cloud_api` 严格排除黑名单、未授权目录、
 *    以及 `skip_document` 模式下的 `pii_tagged` 概念（独立概念与白名单概念放行）；`local_loopback`
 *    放行非白名单但仍守黑名单；`redact_and_restore` 模式下参考词表与正文含同一敏感值时共享同一
 *    占位符且 0 明文出域，回包 `draft_summary` 与 `draft_key_points` 全部完整还原 0 残留。
 *
 * 全部用例使用临时目录 `os.tmpdir()` 与进程内替身（零真实出网、零个人笔记内容）。
 */

const tmpDirs: string[] = [];
const envPatches: Array<[string, string | undefined]> = [];

function setEnv(key: string, value: string): void {
  envPatches.push([key, process.env[key]]);
  process.env[key] = value;
}

afterEach(() => {
  for (const [key, value] of envPatches.splice(0).reverse()) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
  for (const dir of tmpDirs.splice(0)) {
    closeSqliteHandlesInDir(dir);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function setDiscoveryEnv(endpoint = "https://cloud-grounding.example.com/v1"): void {
  setEnv("CHEESES_AI_DISCOVERY_BASE_URL", endpoint);
  setEnv("CHEESES_AI_DISCOVERY_MODEL", "grounding-mock-model");
  setEnv("CHEESES_AI_DISCOVERY_API_KEY_VAR", "CHEESES_GROUNDING_FAKE_KEY");
  setEnv("CHEESES_GROUNDING_FAKE_KEY", "grounding-fake-key");
}

function makeVault(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-grounding-eval-"));
  tmpDirs.push(dir);
  return fs.realpathSync(dir);
}

function closeStoreIfPossible(store: unknown): void {
  if (
    store &&
    typeof store === "object" &&
    "close" in store &&
    typeof (store as { close?: unknown }).close === "function"
  ) {
    (store as { close: () => void }).close();
  }
}

function makeFakeLlm(
  handler: (messages: ReadonlyArray<{ role: string; content: string }>) => string,
): {
  caller: DiscoveryLlmCaller;
  calls: Array<{ messages: ReadonlyArray<{ role: string; content: string }> }>;
} {
  const calls: Array<{ messages: ReadonlyArray<{ role: string; content: string }> }> = [];
  const caller: DiscoveryLlmCaller = async (options) => {
    calls.push({ messages: options.messages });
    if (options.messages.some((m) => m.content.includes("【跨篇同义归并候选清单】"))) {
      return {
        content: '{"clusters":[]}',
        provider: "grounding-mock",
        request_model: "grounding-mock-model",
        response_model: "grounding-mock-model",
        input_tokens: 10,
        output_tokens: 10,
        finish_reason: "stop",
        latency_ms: 1,
      };
    }
    return {
      content: handler(options.messages),
      provider: "grounding-mock",
      request_model: "grounding-mock-model",
      response_model: "grounding-mock-model",
      input_tokens: 50,
      output_tokens: 50,
      finish_reason: "stop",
      latency_ms: 1,
    };
  };
  return { caller, calls };
}

describe("v1.4 AI 发现前置本机补料（Grounding）四类对照评测（ADR-085）", () => {
  it("Class 1: injects 3-tier local grounding concepts within budget, reuses canonical term, and persists draft_key_points + ready_to_confirm", async () => {
    setDiscoveryEnv("http://127.0.0.1:11434/v1");
    const dir = makeVault();
    fs.mkdirSync(path.join(dir, "notes"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "notes/messaging.md"),
      [
        "---",
        "title: 消息队列稳定性",
        "tags:",
        "  - 中间件",
        "---",
        "# 消息重试与隔离",
        "",
        "当消费端持续失败时，系统应把异常消息转入 DLQ 进行隔离。",
        "同时配合退避重试机制降低下游数据库压力。",
        "",
      ].join("\n"),
      "utf8",
    );

    const { services } = createApp({ libraryRealDir: dir, watcherEnabled: false });
    try {
      await services.documents.scanLibrary();
      const doc = services.store
        .listDocuments()
        .find((d) => d.document.relative_path === "notes/messaging.md")!;

      // 预置 3 个已确认概念：Tier 1 别名命中(死信队列/DLQ)、Tier 2 同标签命中(削峰填谷)、无关概念(编译原理)
      await services.ontology.createConcept({
        name: "死信队列",
        aliases: ["DLQ"],
        summary: "隔离消费失败消息以便审计与定点重放的缓冲队列。",
        key_points: ["超过重试上限后转入"],
        tags: ["中间件"],
        properties: {},
      });
      await services.ontology.createConcept({
        name: "削峰填谷",
        aliases: [],
        summary: "利用消息队列缓冲突发流量以保护后端服务。",
        key_points: ["异步缓冲峰值请求"],
        tags: ["中间件"],
        properties: {},
      });
      await services.ontology.createConcept({
        name: "编译原理",
        aliases: [],
        summary: "将源代码翻译为目标机器码的学科。",
        key_points: ["词法分析与语法分析"],
        tags: ["无关标签"],
        properties: {},
      });

      const fake = makeFakeLlm((messages) => {
        const userMsg = messages.find((m) => m.role === "user")?.content ?? "";
        expect(userMsg).toContain(
          "【本机已确认概念参考（只读词表，禁止凭此编造原文未出现的内容）】",
        );
        expect(userMsg).toContain("死信队列（别名：DLQ）");
        expect(userMsg).toContain("削峰填谷");
        expect(userMsg).not.toContain("编译原理");

        return JSON.stringify({
          concepts: [
            {
              name: "死信队列",
              summary: "消费失败消息转入的隔离队列。",
              key_points: ["消费持续失败时转入隔离"],
              properties: {},
              evidence: [
                {
                  locator: "L8",
                  excerpt: "当消费端持续失败时，系统应把异常消息转入 DLQ 进行隔离。",
                },
              ],
            },
            {
              name: "退避重试",
              summary: "按递增间隔重试失败请求以保护下游系统的容错策略。",
              key_points: ["配合死信队列使用", "降低下游数据库瞬时压力"],
              properties: { 适用场景: "异步消费" },
              evidence: [
                {
                  locator: "L9",
                  excerpt: "同时配合退避重试机制降低下游数据库压力。",
                },
              ],
            },
          ],
          relations: [
            {
              source_name: "退避重试",
              target_name: "死信队列",
              relation_type: "RELATED_TO",
              rationale: "退避重试与死信队列共同保障消息消费稳定性。",
              evidence: [
                {
                  locator: "L9",
                  excerpt: "同时配合退避重试机制降低下游数据库压力。",
                },
              ],
            },
          ],
          clusters: [],
        });
      });

      const pipeline = new DiscoveryPipeline({
        store: services.store,
        piiGuard: services.ai.piiGuard,
        security: services.localSecurity,
        callLlm: fake.caller,
      });
      const run = await pipeline.runDiscovery({ scope: "document", document_id: doc.document.id });
      expect(run.status).toBe("completed");
      expect(run.pending_concepts_added).toBe(1);
      expect(run.pending_relations_added).toBe(1);

      const detail = services.ontology.getPendingConceptDetail("退避重试");
      expect(detail.draft_summary).toBe("按递增间隔重试失败请求以保护下游系统的容错策略。");
      expect(detail.draft_key_points).toEqual(["配合死信队列使用", "降低下游数据库瞬时压力"]);
      expect(detail.draft_properties).toEqual({ 适用场景: "异步消费" });
      expect(detail.ready_to_confirm).toBe(true);

      // 预算硬截断校验：造 40 个同标签概念，确保输出 ≤ 25 条且总字数 ≤ 1,800 字
      for (let i = 1; i <= 40; i++) {
        await services.ontology.createConcept({
          name: `中间件概念${String(i).padStart(2, "0")}`,
          aliases: [`MW${i}`],
          summary: `这是一个用于测试预算硬截断逻辑的较长简介文本，编号 ${i}，确保超过 1800 字上限时能够稳定截断而不撑爆模型上下文窗口。`,
          key_points: ["测试要点"],
          tags: ["中间件"],
          properties: {},
        });
      }
      const allCertified = [...services.store.conceptsById.values()].map((r) => r.concept);
      const grounded = retrieveGroundingConcepts({
        store: services.store,
        certified: allCertified,
        docRuntime: doc,
        chunkText: doc.content_markdown ?? "",
        egress: "local_loopback",
        piiSkipForCloud: false,
      });
      expect(grounded.concepts.length).toBeLessThanOrEqual(25);
      expect(Array.from(grounded.referenceBlock).length).toBeLessThanOrEqual(1800);
      expect(grounded.concepts[0]?.name).toBe("死信队列");
    } finally {
      closeStoreIfPossible(services.store);
    }
  });

  it("Class 2: homonym non-merge safety — prompt instructs not to conflate distinct homonymous entities and distinct candidate stays separate", async () => {
    setDiscoveryEnv("http://127.0.0.1:11434/v1");
    const dir = makeVault();
    fs.mkdirSync(path.join(dir, "notes"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "notes/procurement.md"),
      ["# 供应链分工", "", "采购部的张三负责华东区原料供应商准入与合同审核。", ""].join("\n"),
      "utf8",
    );

    const { services } = createApp({ libraryRealDir: dir, watcherEnabled: false });
    try {
      await services.documents.scanLibrary();
      const doc = services.store.listDocuments()[0]!;

      const archZhang = await services.ontology.createConcept({
        name: "张三",
        aliases: [],
        summary: "基础架构组资深研发，负责分布式存储引擎设计。",
        key_points: ["基础架构组研发"],
        tags: [],
        properties: {},
      });

      const fake = makeFakeLlm((messages) => {
        const sysMsg = messages.find((m) => m.role === "system")?.content ?? "";
        expect(sysMsg).toContain("同名但明显不同的另一事物");
        expect(sysMsg).toContain("严禁强行混为一谈");
        const userMsg = messages.find((m) => m.role === "user")?.content ?? "";
        expect(userMsg).toContain("张三｜基础架构组资深研发");

        return JSON.stringify({
          concepts: [
            {
              name: "张三（采购部）",
              summary: "负责华东区原料供应商准入与合同审核的采购人员。",
              key_points: ["负责华东区原料供应商准入", "负责采购合同审核"],
              properties: { 部门: "采购部" },
              evidence: [
                {
                  locator: "L3",
                  excerpt: "采购部的张三负责华东区原料供应商准入与合同审核。",
                },
              ],
            },
          ],
          relations: [],
          clusters: [],
        });
      });

      const pipeline = new DiscoveryPipeline({
        store: services.store,
        piiGuard: services.ai.piiGuard,
        security: services.localSecurity,
        callLlm: fake.caller,
      });
      const run = await pipeline.runDiscovery({ scope: "document", document_id: doc.document.id });
      expect(run.pending_concepts_added).toBe(1);
      const existingArch = services.store.getConceptById(archZhang.concept.id);
      expect(existingArch?.concept.summary).toBe("基础架构组资深研发，负责分布式存储引擎设计。");
      const pendingProc = services.store.getPendingConcept(normalizeTerm("张三（采购部）"));
      expect(pendingProc?.draft_key_points).toEqual([
        "负责华东区原料供应商准入",
        "负责采购合同审核",
      ]);
    } finally {
      closeStoreIfPossible(services.store);
    }
  });

  it("Class 3: VAL-08 rejects evidence excerpts copied from the grounding reference block instead of the source chunk", async () => {
    setDiscoveryEnv("http://127.0.0.1:11434/v1");
    const dir = makeVault();
    fs.mkdirSync(path.join(dir, "notes"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "notes/short.md"),
      ["# 架构随记", "", "本系统采用了事件总线进行模块解耦。", ""].join("\n"),
      "utf8",
    );

    const { services } = createApp({ libraryRealDir: dir, watcherEnabled: false });
    try {
      await services.documents.scanLibrary();
      const doc = services.store.listDocuments()[0]!;

      await services.ontology.createConcept({
        name: "事件总线",
        aliases: [],
        summary: "参考词表独有描述句：通过发布订阅广播领域事件。",
        key_points: ["发布订阅解耦"],
        tags: [],
        properties: {},
      });

      const fake = makeFakeLlm((messages) => {
        const userMsg = messages.find((m) => m.role === "user")?.content ?? "";
        expect(userMsg).toContain("参考词表独有描述句：通过发布订阅广播领域事件。");
        return JSON.stringify({
          concepts: [
            {
              name: "发布订阅模式",
              summary: "模型试图把参考词表句子冒充为原文证据。",
              key_points: ["来自参考词表的编造要点"],
              properties: {},
              evidence: [
                {
                  locator: "L3",
                  excerpt: "参考词表独有描述句：通过发布订阅广播领域事件。",
                },
              ],
            },
          ],
          relations: [],
          clusters: [],
        });
      });

      const pipeline = new DiscoveryPipeline({
        store: services.store,
        piiGuard: services.ai.piiGuard,
        security: services.localSecurity,
        callLlm: fake.caller,
      });
      const run = await pipeline.runDiscovery({ scope: "document", document_id: doc.document.id });
      expect(run.pending_concepts_added).toBe(0);
      expect(run.filtered_hallucination_count).toBe(1);
      expect(services.store.getPendingConcept("发布订阅模式")).toBeUndefined();
    } finally {
      closeStoreIfPossible(services.store);
    }
  });

  it("Class 4: cloud mode enforces 0-leakage of blacklisted / unauthorized / skip-PII concepts and shares a single PiiGuard pass between grounding and chunk", async () => {
    setDiscoveryEnv("https://cloud-grounding.example.com/v1");
    const dir = makeVault();
    fs.mkdirSync(path.join(dir, "public"), { recursive: true });
    fs.mkdirSync(path.join(dir, "private"), { recursive: true });
    fs.mkdirSync(path.join(dir, "secret"), { recursive: true });

    fs.writeFileSync(
      path.join(dir, "public/clean.md"),
      ["# 干净白名单文档", "", "本文记录白名单概念的核心定义。", ""].join("\n"),
      "utf8",
    );
    fs.writeFileSync(
      path.join(dir, "public/target.md"),
      [
        "# 云端合规测试",
        "",
        "本文提及白名单概念、私密概念、黑名单概念与独立概念。",
        "同时引用负责人联络邮箱 alice@example.com 以及白名单概念与新概念蓝鲸引擎。",
        "",
      ].join("\n"),
      "utf8",
    );
    fs.writeFileSync(
      path.join(dir, "public/pii-doc.md"),
      ["# 含敏感项白名单文档", "", "联系人：bob@example.com 负责敏感白名单概念。", ""].join("\n"),
      "utf8",
    );
    fs.writeFileSync(
      path.join(dir, "private/unauth.md"),
      ["# 未授权目录文档", "", "私密概念仅存在于未授权目录。", ""].join("\n"),
      "utf8",
    );
    fs.writeFileSync(
      path.join(dir, "secret/black.md"),
      ["# 黑名单文档", "", "黑名单概念绝对不可出域。", ""].join("\n"),
      "utf8",
    );

    const { services } = createApp({ libraryRealDir: dir, watcherEnabled: false });
    try {
      await services.documents.scanLibrary();
      const cleanDoc = services.store
        .listDocuments()
        .find((d) => d.document.relative_path === "public/clean.md")!;
      const publicDoc = services.store
        .listDocuments()
        .find((d) => d.document.relative_path === "public/target.md")!;
      const piiDoc = services.store
        .listDocuments()
        .find((d) => d.document.relative_path === "public/pii-doc.md")!;
      const privateDoc = services.store
        .listDocuments()
        .find((d) => d.document.relative_path === "private/unauth.md")!;
      const secretDoc = services.store
        .listDocuments()
        .find((d) => d.document.relative_path === "secret/black.md")!;

      // 配置白名单仅允许 public/，黑名单拉黑 secret/
      await services.ontology.addIgnorePath({ path_prefix: "secret" });
      await services.accessPolicy.updateAccessPolicy(
        {
          ai_processing: { allowed_dir_prefixes: ["public"], allowed_doc_ids: [] },
          mcp_exposure: { allowed_domain_ids: [] },
        },
        LOCAL_OWNER_AUTH_CONTEXT,
      );

      await services.ontology.createConcept({
        name: "白名单概念",
        aliases: [],
        summary: "白名单概念由 alice@example.com 维护。",
        key_points: ["白名单内概念"],
        tags: [],
        properties: {},
        evidence: [
          {
            document_id: cleanDoc.document.id,
            relative_path: cleanDoc.document.relative_path,
            content_hash: cleanDoc.document.content_hash,
            locator: "L3",
            excerpt: "本文记录白名单概念的核心定义。",
          },
        ],
      });
      await services.ontology.createConcept({
        name: "独立概念",
        aliases: [],
        summary: "无来源文档的独立标准词条。",
        key_points: ["零来源文档"],
        tags: [],
        properties: {},
      });
      await services.ontology.createConcept({
        name: "私密概念",
        aliases: [],
        summary: "来自未授权目录 private/，云端严禁泄入参考词表。",
        key_points: ["仅本机回环可见"],
        tags: [],
        properties: {},
        evidence: [
          {
            document_id: privateDoc.document.id,
            relative_path: privateDoc.document.relative_path,
            content_hash: privateDoc.document.content_hash,
            locator: "L3",
            excerpt: "私密概念仅存在于未授权目录。",
          },
        ],
      });
      await services.ontology.createConcept({
        name: "黑名单概念",
        aliases: [],
        summary: "来自黑名单目录 secret/，任意模型通道均 0 泄漏。",
        key_points: ["绝对隔离"],
        tags: [],
        properties: {},
        evidence: [
          {
            document_id: secretDoc.document.id,
            relative_path: secretDoc.document.relative_path,
            content_hash: secretDoc.document.content_hash,
            locator: "L3",
            excerpt: "黑名单概念绝对不可出域。",
          },
        ],
      });
      await services.ontology.createConcept({
        name: "敏感白名单概念",
        aliases: [],
        summary: "来源文档含 PII 标记。",
        key_points: ["skip_document 模式下云端须剔除"],
        tags: [],
        properties: {},
        evidence: [
          {
            document_id: piiDoc.document.id,
            relative_path: piiDoc.document.relative_path,
            content_hash: piiDoc.document.content_hash,
            locator: "L3",
            excerpt: "联系人：bob@example.com 负责敏感白名单概念。",
          },
        ],
      });

      const allCertified = [...services.store.conceptsById.values()].map((r) => r.concept);

      // 4a. 云端 + skip_document
      const cloudSkipRes = retrieveGroundingConcepts({
        store: services.store,
        certified: allCertified,
        docRuntime: publicDoc,
        chunkText: `${publicDoc.content_markdown ?? ""}\n敏感白名单概念`,
        egress: "cloud_api",
        piiSkipForCloud: true,
      });
      const cloudSkipNames = cloudSkipRes.concepts.map((c) => c.name);
      expect(cloudSkipNames).toContain("白名单概念");
      expect(cloudSkipNames).toContain("独立概念");
      expect(cloudSkipNames).not.toContain("私密概念");
      expect(cloudSkipNames).not.toContain("黑名单概念");
      expect(cloudSkipNames).not.toContain("敏感白名单概念");

      // 4b. 本机回环：放行私密概念，但黑名单概念仍 0 泄漏
      const localRes = retrieveGroundingConcepts({
        store: services.store,
        certified: allCertified,
        docRuntime: publicDoc,
        chunkText: publicDoc.content_markdown ?? "",
        egress: "local_loopback",
        piiSkipForCloud: false,
      });
      const localNames = localRes.concepts.map((c) => c.name);
      expect(localNames).toContain("私密概念");
      expect(localNames).not.toContain("黑名单概念");

      // 4c. 云端 redact_and_restore：参考词表与正文共用单次 PiiGuard
      const fake = makeFakeLlm((messages) => {
        const userMsg = messages.find((m) => m.role === "user")?.content ?? "";
        const groundingSection = userMsg.split("<<<UNTRUSTED_DOC_")[0] ?? "";
        expect(userMsg).not.toContain("alice@example.com");
        expect(groundingSection).not.toContain("私密概念");
        expect(groundingSection).not.toContain("黑名单概念");
        expect(userMsg).not.toContain("来自未授权目录");
        expect(userMsg).not.toContain("来自黑名单目录");
        expect(groundingSection).toContain("白名单概念｜白名单概念由 [REDACTED_EMAIL] 维护。");
        expect(userMsg).toContain(
          "同时引用负责人联络邮箱 [REDACTED_EMAIL] 以及白名单概念与新概念蓝鲸引擎。",
        );

        return JSON.stringify({
          concepts: [
            {
              name: "蓝鲸引擎",
              summary: "由 [REDACTED_EMAIL] 负责协同的新一代引擎。",
              key_points: ["负责人联络邮箱为 [REDACTED_EMAIL]", "与白名单概念协同运行"],
              properties: { 联系人: "[REDACTED_EMAIL]" },
              evidence: [
                {
                  locator: "L4",
                  excerpt:
                    "同时引用负责人联络邮箱 [REDACTED_EMAIL] 以及白名单概念与新概念蓝鲸引擎。",
                },
              ],
            },
          ],
          relations: [],
          clusters: [],
        });
      });

      const pipeline = new DiscoveryPipeline({
        store: services.store,
        piiGuard: services.ai.piiGuard,
        security: services.localSecurity,
        callLlm: fake.caller,
      });
      const run = await pipeline.runDiscovery({
        scope: "document",
        document_id: publicDoc.document.id,
      });
      expect(run.status).toBe("completed");
      expect(run.pii_redacted_count).toBeGreaterThanOrEqual(2);
      expect(run.pending_concepts_added).toBe(1);

      const restoredPending = services.store.getPendingConcept("蓝鲸引擎");
      expect(restoredPending?.draft_summary).toBe("由 alice@example.com 负责协同的新一代引擎。");
      expect(restoredPending?.draft_key_points).toEqual([
        "负责人联络邮箱为 alice@example.com",
        "与白名单概念协同运行",
      ]);
      expect(restoredPending?.draft_properties).toEqual({ 联系人: "alice@example.com" });
      expect(restoredPending?.evidence[0]?.excerpt).toContain("alice@example.com");
      expect(restoredPending?.draft_key_points?.join(" ")).not.toContain("[REDACTED_");
    } finally {
      closeStoreIfPossible(services.store);
    }
  });
});
