import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  ConceptFrontmatterSchema,
  DEFAULT_DOMAIN_ID,
  LOCAL_OWNER_AUTH_CONTEXT,
} from "@cheeses/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { closeSqliteHandlesInDir } from "../../../../../vitest.setup.js";
import { createApp } from "../../../src/app.js";
import {
  extractKeyPointsAndFreeBody,
  splitMarkdownFrontmatter,
} from "../../../src/core/block-patcher.js";
import { sha256Hex } from "../../../src/core/loader-truth.js";
import { parseStrictYaml } from "../../../src/core/loader-yaml.js";
import { locateInOriginalText } from "../../../src/core/sqlite-fts.js";
import { WikiDrafter } from "../../../src/domains/ai/wiki-drafter.js";
import type { WikiLlmCaller } from "../../../src/domains/ai/wiki-drafter.js";

/**
 * LLM Wiki 综述起草与双指纹 CAS 落盘镜像单测（ADR-052 / AC-R9-05 / 剧本 12 / v1.3 ADR-073）：
 * ai.interactive 门禁（范围外 403 AI_CONSENT_REQUIRED + one_time_consent 单次确认 + 黑名单
 * 硬拦截）、fill/append 建议模式、CAS 409 并发拦截、`## 要点` 与 frontmatter 逐字节
 * 零破坏、fill 拒绝覆盖手写正文、落盘销毁草稿、放弃草稿幂等。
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

function createTempVault(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-m9-wiki-"));
  fs.mkdirSync(path.join(dir, "notes"), { recursive: true });
  tmpDirs.push(dir);
  return dir;
}

const DRAFT_BODY = "这是模型起草的综述正文。";

function makeFakeLlm(content: string): {
  caller: WikiLlmCaller;
  stats: { calls: number };
} {
  const stats = { calls: 0 };
  const caller: WikiLlmCaller = async () => {
    stats.calls += 1;
    return {
      content: JSON.stringify({ draft_markdown: content }),
      provider: "api.example.com",
      request_model: "mock-wiki",
      response_model: "mock-wiki",
      input_tokens: 5,
      output_tokens: 5,
      finish_reason: "stop",
      latency_ms: 1,
    };
  };
  return { caller, stats };
}

async function seedAuthorizedConcept() {
  const vaultDir = createTempVault();
  const { services } = createApp({ libraryRealDir: vaultDir, watcherEnabled: false });
  await services.documents.scanLibrary();
  const domain = await services.domains.createDomain(
    {
      name: "工程笔记",
      color: "sky",
      match_tags: [],
      linked_doc_ids: [],
      linked_dir_prefixes: [],
      linked_concept_ids: [],
    },
    LOCAL_OWNER_AUTH_CONTEXT,
  );
  // v1.3（ADR-073）：云端编译白名单与知识域正交——notes/ 目录加入允许范围
  await services.accessPolicy.updateAccessPolicy(
    { ai_processing: { allowed_dir_prefixes: ["notes"] } },
    LOCAL_OWNER_AUTH_CONTEXT,
  );
  const created = await services.ontology.createConcept({
    name: "JWT",
    aliases: [],
    summary: "JSON Web Token 的无状态令牌机制。",
    key_points: ["由三段组成", "依赖签名防篡改"],
    tags: [],
    properties: {},
    domain_ids: [domain.domain.id],
  });
  return {
    services,
    domainId: domain.domain.id,
    conceptId: created.concept.id,
    notePath: created.concept.note_path,
    vaultDir,
  };
}

function domainIdOf(services: ReturnType<typeof createApp>["services"]): string {
  const nonDefault = services.store
    .getOntology()
    .domains.find((domain) => domain.id !== DEFAULT_DOMAIN_ID);
  return nonDefault?.id ?? DEFAULT_DOMAIN_ID;
}

function buildDrafter(services: ReturnType<typeof createApp>["services"], caller: WikiLlmCaller) {
  return new WikiDrafter({
    store: services.store,
    piiGuard: services.ai.piiGuard,
    callLlm: caller,
  });
}

describe("WikiDrafter + applyWikiDraft（双指纹 CAS）", () => {
  it("已存的历史推荐截断摘录只在原版本且能重现时可应用", async () => {
    const { services, vaultDir, conceptId } = await seedAuthorizedConcept();
    const rel = "notes/long.md";
    const file = path.join(vaultDir, rel);
    const rawLine = `JWT ${"验证内容。".repeat(48)}`;
    fs.writeFileSync(file, rawLine);
    await services.documents.scanLibrary();
    const doc = services.store.getDocumentByRelPath(rel)!.document;
    const hit = services.store.wakeup(conceptId).suggestions[0]!;
    expect(hit.excerpt).toBe(rawLine);
    const legacyClippedExcerpt = locateInOriginalText(rawLine, "JWT", ["JWT"])!.snippet;
    expect(legacyClippedExcerpt.endsWith("…")).toBe(true);
    const current = services.store.getConceptById(conceptId)!;
    await services.command.updateConcept(conceptId, {
      name: current.concept.name,
      summary: current.concept.summary,
      key_points: current.concept.key_points,
      expected_file_sha256: current.file_sha256,
      append_evidence: {
        document_id: doc.id,
        relative_path: rel,
        content_hash: doc.content_hash,
        locator: hit.locator,
        excerpt: legacyClippedExcerpt,
      },
    });
    setEnv("CHEESES_AI_WIKI_BASE_URL", "https://cloud.example.com/v1");
    setEnv("CHEESES_AI_WIKI_MODEL", "mock-wiki");
    setEnv("CHEESES_AI_WIKI_API_KEY_VAR", "CHEESES_TEST_WIKI_KEY");
    setEnv("CHEESES_TEST_WIKI_KEY", "k");
    const draft = await buildDrafter(services, makeFakeLlm(DRAFT_BODY).caller).draftWiki({
      conceptId,
      oneTimeConsent: true,
    });
    const apply = () =>
      services.command.applyWikiDraft(conceptId, {
        draft_id: draft.draft_id,
        base_file_sha256: draft.base_file_sha256,
        draft_sha256: draft.draft_sha256,
        mode: "fill",
      });
    const original = fs.readFileSync(file);
    fs.appendFileSync(file, "改变截断部分。");
    await expect(apply()).rejects.toMatchObject({ status: 422 });
    fs.writeFileSync(file, original);
    await expect(apply()).resolves.toMatchObject({ concept: { id: conceptId } });
  });

  it("核对来源期间概念被外部改写，仍保护手写内容并保留草稿", async () => {
    const { services, vaultDir, conceptId, notePath } = await seedAuthorizedConcept();
    const rel = "notes/source.md";
    const source = path.join(vaultDir, rel);
    const note = path.join(vaultDir, notePath);
    const excerpt = "JWT 示例。";
    fs.writeFileSync(source, excerpt);
    await services.documents.scanLibrary();
    const doc = services.store.getDocumentByRelPath(rel)!.document;
    const current = services.store.getConceptById(conceptId)!;
    await services.command.updateConcept(conceptId, {
      name: current.concept.name,
      summary: current.concept.summary,
      key_points: current.concept.key_points,
      expected_file_sha256: current.file_sha256,
      append_evidence: {
        document_id: doc.id,
        relative_path: rel,
        content_hash: doc.content_hash,
        locator: "L1",
        excerpt,
      },
    });
    setEnv("CHEESES_AI_WIKI_BASE_URL", "https://cloud.example.com/v1");
    setEnv("CHEESES_AI_WIKI_MODEL", "mock-wiki");
    setEnv("CHEESES_AI_WIKI_API_KEY_VAR", "CHEESES_TEST_WIKI_KEY");
    setEnv("CHEESES_TEST_WIKI_KEY", "k");
    const draft = await buildDrafter(services, makeFakeLlm(DRAFT_BODY).caller).draftWiki({
      conceptId,
      oneTimeConsent: true,
    });
    const external = `${fs.readFileSync(note, "utf8")}\n外部手写内容。`;
    const read = fs.readFileSync;
    const resolved = fs.realpathSync(source);
    const spy = vi.spyOn(fs, "readFileSync").mockImplementation(((
      ...args: Parameters<typeof read>
    ) => {
      const result = read(...args);
      if (args[0] === resolved) fs.writeFileSync(note, external);
      return result;
    }) as typeof read);
    try {
      await expect(
        services.command.applyWikiDraft(conceptId, {
          draft_id: draft.draft_id,
          base_file_sha256: draft.base_file_sha256,
          draft_sha256: draft.draft_sha256,
          mode: "fill",
        }),
      ).rejects.toMatchObject({ status: 409 });
    } finally {
      spy.mockRestore();
    }
    expect(fs.readFileSync(note, "utf8")).toBe(external);
    expect(services.store.getWikiDraft(draft.draft_id)).toBeDefined();
  });

  it("ai.interactive 门禁：范围外 403 AI_CONSENT_REQUIRED；one_time_consent 单次放行 + 审计落账 + ontology.yaml 零改写；黑名单硬拦截；未配置槽位 422；空正文默认 fill", async () => {
    const { services, conceptId, notePath, vaultDir } = await seedAuthorizedConcept();
    const noteAbs = path.join(vaultDir, notePath);
    const ontologyAbs = path.join(vaultDir, "ontology/ontology.yaml");
    const { caller, stats } = makeFakeLlm(DRAFT_BODY);

    // 未配置槽位 → 422
    const drafter = buildDrafter(services, caller);
    await expect(drafter.draftWiki({ conceptId })).rejects.toMatchObject({ status: 422 });

    setEnv("CHEESES_AI_WIKI_BASE_URL", "https://cloud.example.com/v1");
    setEnv("CHEESES_AI_WIKI_MODEL", "mock-wiki");
    setEnv("CHEESES_AI_WIKI_API_KEY_VAR", "CHEESES_TEST_WIKI_KEY");
    setEnv("CHEESES_TEST_WIKI_KEY", "k");

    // 收窄允许范围：范围外概念未带确认 → 403 AI_CONSENT_REQUIRED（0 出网、0 落盘）
    await services.accessPolicy.updateAccessPolicy(
      { ai_processing: { allowed_dir_prefixes: ["面试"] } },
      LOCAL_OWNER_AUTH_CONTEXT,
    );
    await expect(drafter.draftWiki({ conceptId })).rejects.toMatchObject({
      status: 403,
      code: "AI_CONSENT_REQUIRED",
    });
    expect(stats.calls).toBe(0);

    // 黑名单（证据命中 ignore_paths）→ 硬拦截 403，且 one_time_consent 不可越过
    await services.ontology.addIgnorePath({ source_root: "default", path_prefix: "archive" });
    services.store.setRuntimeConcept({
      concept: {
        id: "concept-quarantined",
        domain_ids: [domainIdOf(services)],
        name: "隔离概念",
        aliases: [],
        summary: "证据在已排除目录的概念。",
        key_points: ["要点"],
        tags: [],
        properties: {},
        certification: "certified",
        format_status: "valid",
        note_path: "concepts/quarantined.md",
        lifecycle: "active",
        ontology_version: 1,
        evidence: [
          {
            document_id: "doc-archive",
            relative_path: "archive/secret.md",
            content_hash: "sha256:h-archive",
            locator: "L1",
            excerpt: "已排除目录摘录。",
          },
        ],
      },
      file_sha256: "sha256:h-quarantined",
      free_body_markdown: "",
      has_key_points_heading: true,
    });
    await expect(
      drafter.draftWiki({ conceptId: "concept-quarantined", oneTimeConsent: true }),
    ).rejects.toMatchObject({ status: 403, code: "AI_SCOPE_FORBIDDEN" });
    expect(stats.calls).toBe(0);

    // 范围外概念带 one_time_consent 单次放行：执行成功 + 审计落账 + 策略真身零改写
    const ontologyBefore = fs.readFileSync(ontologyAbs, "utf8");
    const draft = await drafter.draftWiki({ conceptId, oneTimeConsent: true });
    expect(draft.suggested_mode).toBe("fill");
    expect(draft.draft_sha256).toBe(sha256Hex(DRAFT_BODY));
    expect(stats.calls).toBe(1);
    // 单次确认审计摘要已落账（category llm_call / operation wiki / ref 指向概念）
    const consentAudit = services.store
      .listRecentAuditLogs(50)
      .find((log) => log.detail_summary.includes("单次确认") && log.operation === "wiki");
    expect(consentAudit?.ref_ids).toContain(conceptId);
    // 策略真身零改写：one_time_consent 绝不改 ontology.yaml#access_policy
    expect(fs.readFileSync(ontologyAbs, "utf8")).toBe(ontologyBefore);
    // 草稿态磁盘零改动
    expect(fs.readFileSync(noteAbs, "utf8")).not.toContain(DRAFT_BODY);

    // 概念详情携带 wiki_draft
    const detail = services.ontology.getConceptDetail(conceptId);
    expect(detail.wiki_draft?.draft_id).toBe(draft.draft_id);
    expect(detail.pending_relations).toBeUndefined();
  });

  it("apply fill：仅写 ## 说明与思考，frontmatter 与 ## 要点 逐字节零破坏；落盘销毁草稿；非空正文拒绝 fill", async () => {
    const { services, conceptId, notePath, vaultDir } = await seedAuthorizedConcept();
    setEnv("CHEESES_AI_WIKI_BASE_URL", "https://cloud.example.com/v1");
    setEnv("CHEESES_AI_WIKI_MODEL", "mock-wiki");
    setEnv("CHEESES_AI_WIKI_API_KEY_VAR", "CHEESES_TEST_WIKI_KEY");
    setEnv("CHEESES_TEST_WIKI_KEY", "k");
    const drafter = buildDrafter(services, makeFakeLlm(DRAFT_BODY).caller);
    const draft = await drafter.draftWiki({ conceptId, oneTimeConsent: true });
    const noteAbs = path.join(vaultDir, notePath);
    const before = fs.readFileSync(noteAbs, "utf8");

    const applied = await services.command.applyWikiDraft(conceptId, {
      draft_id: draft.draft_id,
      draft_sha256: draft.draft_sha256,
      base_file_sha256: draft.base_file_sha256,
      mode: "fill",
    });
    expect(applied.ontology_version).toBeGreaterThan(
      services.store.getConceptById(conceptId)!.concept.ontology_version - 1,
    );

    const after = fs.readFileSync(noteAbs, "utf8");
    // frontmatter：仅 ontology_version 递增，其余字段语义零变化；`## 要点` 逐条零变化
    const beforeSplit = splitMarkdownFrontmatter(before);
    const afterSplit = splitMarkdownFrontmatter(after);
    const beforeFm = parseStrictYaml(
      beforeSplit.frontmatterRaw,
      ConceptFrontmatterSchema,
      "before",
    );
    const afterFm = parseStrictYaml(afterSplit.frontmatterRaw, ConceptFrontmatterSchema, "after");
    expect(beforeFm.ok).toBe(true);
    expect(afterFm.ok).toBe(true);
    if (!beforeFm.ok || !afterFm.ok) {
      throw new Error("frontmatter 解析失败");
    }
    const { ontology_version: beforeVersion, ...beforeRest } = beforeFm.data;
    const { ontology_version: afterVersion, ...afterRest } = afterFm.data;
    expect(afterVersion).toBe(beforeVersion + 1);
    expect(afterRest).toEqual(beforeRest);
    const beforePoints = extractKeyPointsAndFreeBody(beforeSplit.bodyRaw).keyPoints;
    const afterPoints = extractKeyPointsAndFreeBody(afterSplit.bodyRaw).keyPoints;
    expect(afterPoints).toEqual(beforePoints);
    expect(after).toContain(DRAFT_BODY);
    // 草稿已销毁
    expect(services.store.getWikiDraftByConcept(conceptId)).toBeNull();
    expect(services.ontology.getConceptDetail(conceptId).wiki_draft).toBeUndefined();

    // 有手写正文后 fill 拒绝（绝不覆盖人工思考）
    const draft2 = await drafter.draftWiki({ conceptId, oneTimeConsent: true });
    expect(draft2.suggested_mode).toBe("append");
    await expect(
      services.command.applyWikiDraft(conceptId, {
        draft_id: draft2.draft_id,
        draft_sha256: draft2.draft_sha256,
        base_file_sha256: draft2.base_file_sha256,
        mode: "fill",
      }),
    ).rejects.toMatchObject({ status: 422 });
  });

  it("apply append：手写心得与综述完整共存；并发改动 CAS 409 硬拦截；放弃草稿幂等", async () => {
    const { services, conceptId, notePath, vaultDir } = await seedAuthorizedConcept();
    setEnv("CHEESES_AI_WIKI_BASE_URL", "https://cloud.example.com/v1");
    setEnv("CHEESES_AI_WIKI_MODEL", "mock-wiki");
    setEnv("CHEESES_AI_WIKI_API_KEY_VAR", "CHEESES_TEST_WIKI_KEY");
    setEnv("CHEESES_TEST_WIKI_KEY", "k");
    const drafter = buildDrafter(services, makeFakeLlm(DRAFT_BODY).caller);
    // 先填充一轮
    const draft1 = await drafter.draftWiki({ conceptId, oneTimeConsent: true });
    await services.command.applyWikiDraft(conceptId, {
      draft_id: draft1.draft_id,
      draft_sha256: draft1.draft_sha256,
      base_file_sha256: draft1.base_file_sha256,
      mode: "fill",
    });
    const noteAbs = path.join(vaultDir, notePath);

    // Obsidian 手写心得（磁盘直改 → 漂移）
    const handwritten = "\n我的一点手写心得，绝不许被覆盖。";
    fs.appendFileSync(noteAbs, handwritten, "utf8");
    await services.documents.scanLibrary();

    const draft2 = await drafter.draftWiki({ conceptId, oneTimeConsent: true });
    // 并发再改磁盘（草稿 base 指纹过期）
    fs.appendFileSync(noteAbs, "\n并发第二行改动。", "utf8");
    await expect(
      services.command.applyWikiDraft(conceptId, {
        draft_id: draft2.draft_id,
        draft_sha256: draft2.draft_sha256,
        base_file_sha256: draft2.base_file_sha256,
        mode: "append",
      }),
    ).rejects.toMatchObject({ status: 409 });

    // 重新扫描+重起草稿后 append：手写心得与新综述完整共存
    await services.documents.scanLibrary();
    const draft3 = await drafter.draftWiki({ conceptId, oneTimeConsent: true });
    await services.command.applyWikiDraft(conceptId, {
      draft_id: draft3.draft_id,
      draft_sha256: draft3.draft_sha256,
      base_file_sha256: draft3.base_file_sha256,
      mode: "append",
    });
    const after = fs.readFileSync(noteAbs, "utf8");
    expect(after).toContain("我的一点手写心得，绝不许被覆盖。");
    expect(after).toContain(DRAFT_BODY);
    expect(after).toContain("## 要点");
    expect(after.match(/## 要点/g)).toHaveLength(1);

    // 放弃草稿（幂等）
    const draft4 = await drafter.draftWiki({ conceptId, oneTimeConsent: true });
    expect(drafter.discardDraft(conceptId)).toEqual({ discarded: true });
    expect(drafter.discardDraft(conceptId)).toEqual({ discarded: true });
    expect(services.store.getWikiDraft(draft4.draft_id)).toBeNull();
  });

  it("用户微调（edited_markdown）CAS 按微调后指纹校验；草稿指纹失配 409", async () => {
    const { services, conceptId } = await seedAuthorizedConcept();
    setEnv("CHEESES_AI_WIKI_BASE_URL", "https://cloud.example.com/v1");
    setEnv("CHEESES_AI_WIKI_MODEL", "mock-wiki");
    setEnv("CHEESES_AI_WIKI_API_KEY_VAR", "CHEESES_TEST_WIKI_KEY");
    setEnv("CHEESES_TEST_WIKI_KEY", "k");
    const drafter = buildDrafter(services, makeFakeLlm(DRAFT_BODY).caller);
    const draft = await drafter.draftWiki({ conceptId, oneTimeConsent: true });
    const edited = `${DRAFT_BODY}\n微调补一句。`;

    // draft_sha256 与提交内容不一致 → 409
    await expect(
      services.command.applyWikiDraft(conceptId, {
        draft_id: draft.draft_id,
        draft_sha256: draft.draft_sha256,
        base_file_sha256: draft.base_file_sha256,
        mode: "fill",
        edited_markdown: edited,
      }),
    ).rejects.toMatchObject({ status: 409 });

    // 以微调内容指纹提交 → 成功
    const applied = await services.command.applyWikiDraft(conceptId, {
      draft_id: draft.draft_id,
      draft_sha256: sha256Hex(edited),
      base_file_sha256: draft.base_file_sha256,
      mode: "fill",
      edited_markdown: edited,
    });
    expect(applied.concept.id).toBe(conceptId);
  });

  it("P0-2/P0-6：概念要点与多条出处统一 PII 脱敏不泄露不串值，且坏 JSON 回喂按 draft_markdown 重试恢复", async () => {
    const { services, domainId } = await seedAuthorizedConcept();
    setEnv("CHEESES_AI_WIKI_BASE_URL", "https://cloud.example.com/v1");
    setEnv("CHEESES_AI_WIKI_MODEL", "mock-wiki");
    setEnv("CHEESES_AI_WIKI_API_KEY_VAR", "CHEESES_TEST_WIKI_KEY");
    setEnv("CHEESES_TEST_WIKI_KEY", "k");

    const phone1 = "13800138001";
    const phone2 = "13900139002";
    const phoneSummary = "13700137003";
    const created = await services.ontology.createConcept({
      name: "隐私综述测试",
      aliases: [],
      tags: [],
      properties: {},
      domain_ids: [domainId],
      summary: `概念简介含敏感手机号 ${phoneSummary}。`,
      key_points: [`要点一含 ${phoneSummary}`],
      evidence: [
        {
          document_id: "doc-1",
          relative_path: "notes/a.md",
          content_hash: "h1",
          locator: "L1",
          excerpt: `第一出处联系电话 ${phone1}。`,
        },
        {
          document_id: "doc-2",
          relative_path: "notes/b.md",
          content_hash: "h2",
          locator: "L2",
          excerpt: `第二出处联系电话 ${phone2}。`,
        },
      ],
    });

    // 1. skip 模式：仅 summary/key_points/evidence 命中敏感词即整单跳过 0 出网
    services.security.updatePiiSettings({ mode: "skip_document" });
    let skipCalled = 0;
    const skipDrafter = buildDrafter(services, async () => {
      skipCalled += 1;
      throw new Error("should not call");
    });
    await expect(skipDrafter.draftWiki({ conceptId: created.concept.id })).rejects.toMatchObject({
      status: 422,
    });
    expect(skipCalled).toBe(0);

    // 2. redact 模式 + 首轮坏 JSON 回喂重试（必须要求 {"draft_markdown":"..."}）
    services.security.updatePiiSettings({ mode: "redact_and_restore" });
    const capturedMessages: Array<ReadonlyArray<{ role: string; content: string }>> = [];
    const drafter = buildDrafter(services, async (opts) => {
      capturedMessages.push(opts.messages);
      const serialized = JSON.stringify(opts.messages);
      // 0 明文出网：summary + 两条 evidence 手机号全部被替换且各自独立编号
      expect(serialized).not.toContain(phoneSummary);
      expect(serialized).not.toContain(phone1);
      expect(serialized).not.toContain(phone2);
      const tokens = serialized.match(/\[REDACTED_PHONE_\d+\]/g) ?? [];
      const uniqueTokens = [...new Set(tokens)];
      expect(uniqueTokens.length).toBeGreaterThanOrEqual(3);

      if (capturedMessages.length === 1) {
        return {
          content: "not-valid-json",
          provider: "cloud.example.com",
          request_model: "mock-wiki",
          response_model: "mock-wiki",
          input_tokens: 10,
          output_tokens: 5,
          finish_reason: "stop",
          latency_ms: 1,
        };
      }
      // 重试消息必须明确要求 {"draft_markdown":"..."} 而非发现 Schema
      const retryPrompt = opts.messages[opts.messages.length - 1]!.content;
      expect(retryPrompt).toContain('{"draft_markdown":"..."}');
      expect(retryPrompt).not.toContain('"concepts":[]');
      return {
        content: JSON.stringify({
          draft_markdown: `汇总：${uniqueTokens[0]} / ${uniqueTokens[1]} / ${uniqueTokens[2]}。`,
        }),
        provider: "cloud.example.com",
        request_model: "mock-wiki",
        response_model: "mock-wiki",
        input_tokens: 10,
        output_tokens: 10,
        finish_reason: "stop",
        latency_ms: 1,
      };
    });

    const draft = await drafter.draftWiki({ conceptId: created.concept.id, oneTimeConsent: true });
    expect(capturedMessages).toHaveLength(2);
    // 三个不同手机号精确还原，0 残留 0 串值
    expect(draft.draft_markdown).not.toContain("[REDACTED_PHONE");
    expect(draft.draft_markdown).toContain(phoneSummary);
    expect(draft.draft_markdown).toContain(phone1);
    expect(draft.draft_markdown).toContain(phone2);
  });

  it("v1.3 回归：根目录单篇白名单（allowed_doc_ids）对概念综述起草生效，免弹 AI_CONSENT_REQUIRED", async () => {
    const vaultDir = createTempVault();
    fs.writeFileSync(
      path.join(vaultDir, "root-note.md"),
      "# 根目录笔记\n\n单篇白名单正文。\n",
      "utf8",
    );
    const { services } = createApp({ libraryRealDir: vaultDir, watcherEnabled: false });
    await services.documents.scanLibrary();
    const rootDoc = services.store.getDocumentByRelPath("root-note.md")!;

    const created = await services.ontology.createConcept({
      name: "根目录概念",
      aliases: [],
      tags: [],
      properties: {},
      summary: "来自根目录单篇文档的概念。",
      key_points: ["核心要点一"],
      evidence: [
        {
          document_id: rootDoc.document.id,
          relative_path: rootDoc.document.relative_path,
          content_hash: rootDoc.document.content_hash,
          locator: "L3",
          excerpt: "单篇白名单正文。",
        },
      ],
    });

    setEnv("CHEESES_AI_WIKI_BASE_URL", "https://cloud.example.com/v1");
    setEnv("CHEESES_AI_WIKI_MODEL", "mock-wiki");
    setEnv("CHEESES_AI_WIKI_API_KEY_VAR", "CHEESES_TEST_WIKI_KEY");
    setEnv("CHEESES_TEST_WIKI_KEY", "k");

    const drafter = buildDrafter(services, async () => ({
      content: JSON.stringify({ draft_markdown: "已按根目录单篇白名单直通生成综述。" }),
      provider: "cloud.example.com",
      request_model: "mock-wiki",
      response_model: "mock-wiki",
      input_tokens: 10,
      output_tokens: 10,
      finish_reason: "stop",
      latency_ms: 1,
    }));

    // 未加白名单前：必须 403 AI_CONSENT_REQUIRED
    await expect(drafter.draftWiki({ conceptId: created.concept.id })).rejects.toMatchObject({
      status: 403,
      code: "AI_CONSENT_REQUIRED",
    });

    // 仅将根目录单篇加入 allowed_doc_ids（不加任何目录前缀）→ 概念综述无需 oneTimeConsent 直通
    await services.accessPolicy.updateAccessPolicy(
      { ai_processing: { allowed_doc_ids: [rootDoc.document.id] } },
      LOCAL_OWNER_AUTH_CONTEXT,
    );
    const draft = await drafter.draftWiki({ conceptId: created.concept.id });
    expect(draft.draft_markdown).toContain("单篇白名单直通");
  });

  it("M18 四分类：综述输出截断 → 502 AI_OUTPUT_TRUNCATED（不回喂残文，审计可见）；正常未闭合补齐后重过硬门", async () => {
    const { services, conceptId } = await seedAuthorizedConcept();
    setEnv("CHEESES_AI_WIKI_BASE_URL", "https://api.example.com/v1");
    setEnv("CHEESES_AI_WIKI_MODEL", "mock-wiki");
    setEnv("CHEESES_AI_WIKI_API_KEY_VAR", "CHEESES_TEST_FAKE_KEY");
    setEnv("CHEESES_TEST_FAKE_KEY", "k");

    // 截断：finish_reason=length → 整单作废，专属错误码 AI_OUTPUT_TRUNCATED
    const truncatedStats = { calls: 0 };
    const truncatedCaller: WikiLlmCaller = async () => {
      truncatedStats.calls += 1;
      return {
        content: '{"draft_markdown":"被截断的综述正文，没有闭合',
        provider: "api.example.com",
        request_model: "mock-wiki",
        response_model: "mock-wiki",
        input_tokens: 5,
        output_tokens: 5,
        finish_reason: "length",
        latency_ms: 1,
      };
    };
    const truncatedDrafter = buildDrafter(services, truncatedCaller);
    await expect(
      truncatedDrafter.draftWiki({ conceptId, oneTimeConsent: true }),
    ).rejects.toMatchObject({
      status: 502,
      code: "AI_OUTPUT_TRUNCATED",
    });
    expect(truncatedStats.calls).toBe(1); // 截断即终止：零回喂重试
    const truncatedAudit = JSON.stringify(services.store.listRecentAuditLogs(50));
    expect(truncatedAudit).toContain("截断");
    // 残文绝不入库成为草稿
    expect(services.store.getWikiDraftByConcept(conceptId)).toBeNull();

    // 正常未闭合（finish_reason=stop 但 JSON 缺收尾）→ 确定性补齐后重过全量硬门
    const unclosedStats = { calls: 0 };
    const unclosedCaller: WikiLlmCaller = async () => {
      unclosedStats.calls += 1;
      return {
        content: `${JSON.stringify({ draft_markdown: DRAFT_BODY }).slice(0, -1)}`,
        provider: "api.example.com",
        request_model: "mock-wiki",
        response_model: "mock-wiki",
        input_tokens: 5,
        output_tokens: 5,
        finish_reason: "stop",
        latency_ms: 1,
      };
    };
    const unclosedDrafter = buildDrafter(services, unclosedCaller);
    const draft = await unclosedDrafter.draftWiki({ conceptId, oneTimeConsent: true });
    expect(draft.draft_markdown).toBe(DRAFT_BODY);
    expect(unclosedStats.calls).toBe(1); // 补齐零额外出网
  });
});
