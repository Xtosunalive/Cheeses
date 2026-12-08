import fs from "node:fs";
import path from "node:path";
import {
  API_PATHS,
  DEFAULT_DOMAIN_ID,
  type ListConceptsResponse,
  apiPathHelpers,
} from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import { createTempVault } from "../../../../vitest.setup.js";
import { createApp } from "../../src/app.js";

/**
 * v2.0 M17 增补（ADR-095 / AC-R17-03）：候选建议知识域读取时推导、候选分组与确认带入知识域。
 * 全程运行在 `os.tmpdir()` 隔离库 + 零端口 `app.request`，绝不触碰真实笔记库。
 * - 建议域 = 可见来源文档 `resolved_domain_ids` 去默认域、按知识域注册序（不落库、不经模型）；
 * - 知识域视角候选落「建议归入：<域名>」/「未归域」组（沉底、不产 `jump`），目录视角不变；
 * - 批量确认与候选关系联动确认逐条采用首个建议域，显式 `domain_ids` 仍然优先；
 * - 作者可见性（ADR-094）读侧与写侧同口径；知识域规则变更 / 删除后建议自动跟随。
 */

const PASSWORD = "Password123!";

function extractSessionCookie(res: Response): string {
  const setCookie = res.headers.get("set-cookie");
  if (!setCookie) {
    throw new Error("Missing set-cookie header");
  }
  return setCookie.split(";")[0]!;
}

async function json<T>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

async function loginAs(
  app: ReturnType<typeof createApp>["app"],
  username: string,
): Promise<string> {
  const res = await app.request(API_PATHS.AUTH_LOGIN, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username, password: PASSWORD }),
  });
  expect(res.status).toBe(200);
  return extractSessionCookie(res);
}

/** 列表按名称 `localeCompare` 升序，期望值用同一比较器排序以免把排序规则写死。 */
function sorted(names: string[]): string[] {
  return [...names].sort((a, b) => a.localeCompare(b));
}

describe("v2.0 M17 增补: 候选建议知识域推导、候选分组与确认带入知识域（ADR-095）", () => {
  it("derives suggested domains at read time, groups candidates, and confirms them into the suggested domain", async () => {
    const vault = createTempVault("cheeses-m17b-suggested-domain-");
    const { app, services } = createApp({
      libraryRealDir: vault.realDir,
      authMode: "required",
      bootstrapToken: "m17b-bootstrap-token",
    });
    await services.system.initializeOnBoot();

    try {
      // 1. Bootstrap Owner (alice) + contributor (bob) + contributor (carol，仅提供私有文档)
      const bootRes = await app.request(API_PATHS.AUTH_BOOTSTRAP_OWNER, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          bootstrap_token: "m17b-bootstrap-token",
          username: "alice",
          password: PASSWORD,
          name: "Alice Owner",
        }),
      });
      expect(bootRes.status).toBe(200);
      const ownerCookie = extractSessionCookie(bootRes);

      const syncOrgRes = await app.request(API_PATHS.ORG_SYNC, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: ownerCookie },
        body: JSON.stringify({
          format: "json",
          payload: {
            users: [
              {
                external_ref: "ext-bob",
                name: "Bob Contributor",
                department: "Engineering",
                role_title: "Engineer",
                email: "bob@example.com",
              },
              {
                external_ref: "ext-carol",
                name: "Carol Contributor",
                department: "Engineering",
                role_title: "Engineer",
                email: "carol@example.com",
              },
            ],
          },
        }),
      });
      expect(syncOrgRes.status).toBe(200);
      const orgUsers = await json<{ users: Array<{ user_id: string; name: string }> }>(
        await app.request(API_PATHS.ORG_USERS, { headers: { cookie: ownerCookie } }),
      );
      const bobUserId = orgUsers.users.find((u) => u.name === "Bob Contributor")!.user_id;
      const carolUserId = orgUsers.users.find((u) => u.name === "Carol Contributor")!.user_id;
      const createBobRes = await app.request(API_PATHS.ORG_ACCOUNTS, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: ownerCookie },
        body: JSON.stringify({
          user_id: bobUserId,
          username: "bob",
          password: PASSWORD,
          system_role: "contributor",
        }),
      });
      expect(createBobRes.status).toBe(200);
      const bobCookie = await loginAs(app, "bob");

      // 2. 两个具名知识域（注册序：默认知识域 → 工程笔记 → 面试）+ 成员私有目录
      const createDomain = async (name: string, matchTags: string[]) => {
        const res = await app.request(API_PATHS.DOMAINS, {
          method: "POST",
          headers: { "content-type": "application/json", cookie: ownerCookie },
          body: JSON.stringify({ name, match_tags: matchTags }),
        });
        expect(res.status).toBe(200);
        return (await json<{ domain: { id: string } }>(res)).domain.id;
      };
      const engDomainId = await createDomain("工程笔记", ["架构"]);
      const interviewDomainId = await createDomain("面试", ["面试题"]);

      await services.command.runExclusive(async () => {
        const current = services.store.getOntology();
        await services.command.persistOntologyUnlocked({
          ...current,
          member_source_dirs: [
            { path_prefix: "bob-notes/", user_id: bobUserId },
            { path_prefix: "carol-notes/", user_id: carolUserId },
          ],
        });
      });

      // 3. 来源文档：命中工程笔记 / 零命中 / 双域命中 / 成员私有文档
      const writeDoc = (relPath: string, frontmatterTags: string[], body: string) => {
        const abs = path.join(vault.realDir, relPath);
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(
          abs,
          `---\ntitle: ${relPath}\ntags: [${frontmatterTags.join(", ")}]\n---\n\n${body}\n`,
          "utf8",
        );
      };
      writeDoc("notes/arch.md", ["架构"], "这里记录架构相关内容。");
      writeDoc("notes/none.md", [], "这里没有任何知识域标签。");
      writeDoc("notes/multi.md", ["面试题", "架构"], "同时命中两个知识域的内容。");
      writeDoc("bob-notes/bob-arch.md", ["架构"], "Bob 的私有架构笔记。");
      writeDoc("carol-notes/carol-interview.md", ["面试题"], "Carol 的私下面试笔记。");
      await services.documents.runSyncedScan("manual_calibrate");

      const evidenceOf = (relPath: string) => {
        const doc = services.store.getDocumentByRelPath(relPath)!.document;
        return {
          document_id: doc.id,
          relative_path: doc.relative_path,
          content_hash: doc.content_hash,
          locator: "L6",
          excerpt: `${relPath} 的来源摘录。`,
        };
      };
      const seedPending = (input: {
        key: string;
        summary: string;
        evidence: ReturnType<typeof evidenceOf>[];
        ownerUserId?: string;
      }) =>
        services.store.upsertPendingConcept({
          pending_key: input.key,
          origin: "llm_discovery",
          run_id: "run-m17b",
          name: input.key,
          certification: "pending",
          draft_summary: input.summary,
          draft_key_points: [`${input.key} 的核心要点`],
          draft_properties: {},
          // 未显式指定归属时沿用读侧派生：归属 = 首条出处文档作者
          ...(input.ownerUserId ? { owner_user_id: input.ownerUserId } : {}),
          evidence: input.evidence,
        });

      seedPending({
        key: "布隆过滤器",
        summary: "低内存拦截不存在键的概率型数据结构。",
        evidence: [evidenceOf("notes/arch.md")],
      });
      seedPending({
        key: "滑动窗口",
        summary: "按细粒度时间片统计并发请求率的限流算法。",
        evidence: [evidenceOf("notes/none.md")],
      });
      seedPending({
        key: "零拷贝",
        summary: "减少内核态到用户态内存拷贝的高吞吐机制。",
        evidence: [evidenceOf("notes/multi.md")],
      });
      // Bob 归属的候选：证据分别落在 Bob 私有文档、无域文档 + Carol 私有文档上
      seedPending({
        key: "BobTerm",
        summary: "Bob 私有笔记里的术语。",
        evidence: [evidenceOf("bob-notes/bob-arch.md")],
        ownerUserId: bobUserId,
      });
      const crossAuthorEvidence = [
        evidenceOf("notes/none.md"),
        evidenceOf("carol-notes/carol-interview.md"),
      ];
      seedPending({
        key: "MixedTerm",
        summary: "跨作者证据的候选（Bob 视角验证）。",
        evidence: crossAuthorEvidence,
        ownerUserId: bobUserId,
      });
      seedPending({
        key: "MixedTerm2",
        summary: "跨作者证据的候选（Owner 视角验证）。",
        evidence: crossAuthorEvidence,
        ownerUserId: bobUserId,
      });
      seedPending({
        key: "关系甲",
        summary: "候选关系源端术语。",
        evidence: [evidenceOf("notes/arch.md")],
      });
      seedPending({
        key: "关系乙",
        summary: "候选关系目标端术语。",
        evidence: [evidenceOf("notes/none.md")],
      });
      services.store.insertPendingRelation({
        pending_rel_id: "pr-m17b",
        run_id: "run-m17b",
        source_ref_kind: "pending",
        source_ref: "关系甲",
        source_name: "关系甲",
        target_ref_kind: "pending",
        target_ref: "关系乙",
        target_name: "关系乙",
        relation_type: "RELATED_TO",
        rationale: "同段提及。",
        evidence: [evidenceOf("notes/arch.md")],
        created_at: new Date().toISOString(),
      });

      const listConcepts = async (cookie: string, query: string) =>
        json<ListConceptsResponse>(
          await app.request(`${API_PATHS.CONCEPTS}?${query}`, { headers: { cookie } }),
        );
      const namesOf = (res: ListConceptsResponse, label: string) =>
        res.groups.find((g) => g.label === label)?.items.map((i) => i.name);
      const cardOf = (res: ListConceptsResponse, name: string) =>
        res.items.find((i) => i.name === name)!;
      const domainIdsOfConcept = (conceptId: string) =>
        services.store.getConceptById(conceptId)!.concept.domain_ids;

      // 4. Owner 视角：候选按「建议归入：<域名>」/「未归域」分组（沉底、不产 jump）
      const ownerView = await listConcepts(ownerCookie, "status=pending&group_by=domain");
      expect(ownerView.groups.map((g) => g.label)).toEqual([
        "建议归入：工程笔记",
        "建议归入：面试",
        "未归域",
      ]);
      expect(namesOf(ownerView, "建议归入：工程笔记")).toEqual(
        sorted(["布隆过滤器", "零拷贝", "BobTerm", "关系甲"]),
      );
      expect(ownerView.groups[0]).toMatchObject({
        count: 4,
        suggested_domain_id: engDomainId,
      });
      expect(ownerView.groups[0]!.jump).toBeUndefined();
      expect(namesOf(ownerView, "建议归入：面试")).toEqual(["MixedTerm", "MixedTerm2"]);
      expect(ownerView.groups[1]).toMatchObject({ suggested_domain_id: interviewDomainId });
      expect(namesOf(ownerView, "未归域")).toEqual(sorted(["滑动窗口", "关系乙"]));
      expect(ownerView.groups[2]).not.toHaveProperty("suggested_domain_id");
      expect(ownerView.groups[2]!.jump).toBeUndefined();
      // 卡片读侧字段：多文档 / 多域命中取并集并按注册序；零命中为空数组
      expect(cardOf(ownerView, "零拷贝").suggested_domain_ids).toEqual([
        engDomainId,
        interviewDomainId,
      ]);
      expect(cardOf(ownerView, "滑动窗口").suggested_domain_ids).toEqual([]);

      // 5. 不带状态页签：候选组排在已确认组之后（先建一个默认域的已确认概念）
      const certifiedRes = await app.request(API_PATHS.CONCEPTS, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: ownerCookie },
        body: JSON.stringify({
          name: "手建术语",
          summary: "没有来源文档的手建概念。",
          key_points: ["独立存在"],
        }),
      });
      expect(certifiedRes.status).toBe(200);
      const ownerAll = await listConcepts(ownerCookie, "group_by=domain");
      expect(ownerAll.groups.map((g) => g.label)).toEqual([
        "默认知识域",
        "建议归入：工程笔记",
        "建议归入：面试",
        "未归域",
      ]);
      expect(ownerAll.groups[0]!.jump).toEqual({ kind: "domain", domain_id: DEFAULT_DOMAIN_ID });

      // 6. domain_id 筛选口径不变：候选仍只计入默认域筛选
      const byDefault = await listConcepts(
        ownerCookie,
        `status=pending&group_by=domain&domain_id=${DEFAULT_DOMAIN_ID}`,
      );
      expect(byDefault.items).toHaveLength(8);
      const byEng = await listConcepts(
        ownerCookie,
        `status=pending&group_by=domain&domain_id=${engDomainId}`,
      );
      expect(byEng.items).toHaveLength(0);

      // 7. 目录视角不变：候选仍按来源路径归堆，不产「建议归入」组
      const dirView = await listConcepts(ownerCookie, "status=pending&group_by=dir");
      expect(dirView.groups.map((g) => g.label)).toEqual(["bob-notes/", "carol-notes/", "notes/"]);
      expect(
        dirView.groups.flatMap((g) => g.items).filter((i) => i.name === "零拷贝"),
      ).toHaveLength(1);

      // 8. 作者可见性（ADR-094）：Bob 看不到 Carol 的私有文档，MixedTerm 对 Bob 即「未归域」
      const bobView = await listConcepts(bobCookie, "status=pending&group_by=domain");
      expect(bobView.items.map((i) => i.name)).toEqual(["BobTerm", "MixedTerm", "MixedTerm2"]);
      expect(bobView.groups.map((g) => g.label)).toEqual(["建议归入：工程笔记", "未归域"]);
      expect(namesOf(bobView, "建议归入：工程笔记")).toEqual(["BobTerm"]);
      expect(namesOf(bobView, "未归域")).toEqual(["MixedTerm", "MixedTerm2"]);
      expect(cardOf(bobView, "MixedTerm").suggested_domain_ids).toEqual([]);

      // 9. 候选详情带出建议域（确认表单预填的数据源）
      const ownerDetail = await json<{ suggested_domain_ids?: string[] }>(
        await app.request(apiPathHelpers.conceptPendingByKey("零拷贝"), {
          headers: { cookie: ownerCookie },
        }),
      );
      expect(ownerDetail.suggested_domain_ids).toEqual([engDomainId, interviewDomainId]);
      const bobDetail = await json<{ suggested_domain_ids?: string[] }>(
        await app.request(apiPathHelpers.conceptPendingByKey("MixedTerm"), {
          headers: { cookie: bobCookie },
        }),
      );
      expect(bobDetail.suggested_domain_ids).toEqual([]);

      // 10. 批量确认（Owner）：逐条采用各自首个建议域，无建议落默认域；请求体不变
      const batchRes = await app.request(API_PATHS.CONCEPTS_BATCH_CONFIRM, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: ownerCookie },
        body: JSON.stringify({
          pending_keys: ["布隆过滤器", "滑动窗口", "零拷贝", "MixedTerm2"],
        }),
      });
      expect(batchRes.status).toBe(200);
      const batchBody = await json<{
        confirmed: Array<{ pending_key: string; concept_id: string }>;
        skipped: unknown[];
      }>(batchRes);
      expect(batchBody.confirmed.map((c) => c.pending_key)).toEqual([
        "布隆过滤器",
        "滑动窗口",
        "零拷贝",
        "MixedTerm2",
      ]);
      expect(batchBody.skipped).toEqual([]);
      const confirmedId = (key: string) =>
        batchBody.confirmed.find((c) => c.pending_key === key)!.concept_id;
      expect(domainIdsOfConcept(confirmedId("布隆过滤器"))).toEqual([engDomainId]);
      expect(domainIdsOfConcept(confirmedId("滑动窗口"))).toEqual([DEFAULT_DOMAIN_ID]);
      // 双域命中：取知识域注册序靠前者
      expect(domainIdsOfConcept(confirmedId("零拷贝"))).toEqual([engDomainId]);
      expect(domainIdsOfConcept(confirmedId("MixedTerm2"))).toEqual([interviewDomainId]);
      // 落盘后候选退出待确认，概念出现在对应知识域（待确认候选不再计入未归域）
      const afterBatch = await listConcepts(ownerCookie, "status=pending&group_by=domain");
      expect(afterBatch.items.map((i) => i.name)).toEqual(
        sorted(["BobTerm", "MixedTerm", "关系甲", "关系乙"]),
      );
      const engScoped = await listConcepts(ownerCookie, `group_by=domain&domain_id=${engDomainId}`);
      expect(engScoped.items.map((i) => i.name)).toEqual(sorted(["布隆过滤器", "零拷贝"]));

      // 11. 批量确认（Bob）：与读侧同口径——Bob 视角无建议，落默认域
      const bobBatchRes = await app.request(API_PATHS.CONCEPTS_BATCH_CONFIRM, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: bobCookie },
        body: JSON.stringify({ pending_keys: ["MixedTerm"] }),
      });
      expect(bobBatchRes.status).toBe(200);
      const bobBatch = await json<{ confirmed: Array<{ concept_id: string }> }>(bobBatchRes);
      expect(domainIdsOfConcept(bobBatch.confirmed[0]!.concept_id)).toEqual([DEFAULT_DOMAIN_ID]);

      // 12. 单条确认显式指定 domain_ids 时仍然优先于建议域
      const explicitRes = await app.request(API_PATHS.CONCEPTS_CONFIRM, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: bobCookie },
        body: JSON.stringify({
          pending_key: "BobTerm",
          name: "BobTerm",
          summary: "Bob 私有笔记里的术语。",
          key_points: ["BobTerm 的核心要点"],
          domain_ids: [interviewDomainId],
        }),
      });
      expect(explicitRes.status).toBe(200);
      expect(
        domainIdsOfConcept((await json<{ concept: { id: string } }>(explicitRes)).concept.id),
      ).toEqual([interviewDomainId]);

      // 13. 候选关系联动确认：缺失端点同样采用各自建议域
      const cascadeRes = await app.request(apiPathHelpers.relationPendingConfirm("pr-m17b"), {
        method: "POST",
        headers: { "content-type": "application/json", cookie: ownerCookie },
        body: JSON.stringify({ cascade_confirm_endpoints: true }),
      });
      expect(cascadeRes.status).toBe(200);
      const cascade = await json<{
        confirmed_concepts: Array<{ name: string; domain_ids: string[] }>;
      }>(cascadeRes);
      expect(cascade.confirmed_concepts).toEqual([
        expect.objectContaining({ name: "关系甲", domain_ids: [engDomainId] }),
        // #55 投影保鲜后：MixedTerm2（面试域）确认即时把 none.md 的 concept_ref 通道
        // 更新为 [面试]，同文档的关系乙建议域随之如实推导为面试域——与重扫后口径
        // 一致，不再滞留默认域兜底（滞留正是「域关联资产为空」同族缺陷）。
        expect.objectContaining({ name: "关系乙", domain_ids: [interviewDomainId] }),
      ]);
      expect(services.store.listPendingRelations()).toHaveLength(0);

      // 14. 建议跟随知识域规则（零重建索引）：新文档只带「面经」标签，初始无域命中
      writeDoc("carol-notes/carol-follow.md", ["面经"], "只带面经标签的新文档。");
      await services.documents.runSyncedScan("manual_calibrate");
      seedPending({
        key: "跟随词",
        summary: "用于验证建议随知识域规则变化的候选。",
        evidence: [evidenceOf("carol-notes/carol-follow.md")],
      });
      seedPending({
        key: "面试词",
        summary: "用于验证知识域规则变更后建议保持的候选。",
        evidence: [evidenceOf("carol-notes/carol-interview.md")],
      });
      const beforeRuleChange = await listConcepts(ownerCookie, "status=pending&group_by=domain");
      expect(cardOf(beforeRuleChange, "面试词").suggested_domain_ids).toEqual([interviewDomainId]);
      expect(cardOf(beforeRuleChange, "跟随词").suggested_domain_ids).toEqual([]);
      expect(namesOf(beforeRuleChange, "未归域")).toEqual(["跟随词"]);
      // 规则开始命中 → 候选即刻转入「建议归入：面试」
      const patchOnRes = await app.request(apiPathHelpers.domainById(interviewDomainId), {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie: ownerCookie },
        body: JSON.stringify({ match_tags: ["面试题", "面经"] }),
      });
      expect(patchOnRes.status).toBe(200);
      const ruleHit = await listConcepts(ownerCookie, "status=pending&group_by=domain");
      expect(cardOf(ruleHit, "跟随词").suggested_domain_ids).toEqual([interviewDomainId]);
      expect(namesOf(ruleHit, "建议归入：面试")).toEqual(sorted(["面试词", "跟随词"]));
      expect(namesOf(ruleHit, "未归域")).toBeUndefined();
      // 规则停止命中 → 候选即刻回落「未归域」，仍命中的候选不受影响
      const patchOffRes = await app.request(apiPathHelpers.domainById(interviewDomainId), {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie: ownerCookie },
        body: JSON.stringify({ match_tags: ["面试题"] }),
      });
      expect(patchOffRes.status).toBe(200);
      const afterRuleChange = await listConcepts(ownerCookie, "status=pending&group_by=domain");
      expect(cardOf(afterRuleChange, "跟随词").suggested_domain_ids).toEqual([]);
      expect(cardOf(afterRuleChange, "面试词").suggested_domain_ids).toEqual([interviewDomainId]);
      expect(namesOf(afterRuleChange, "未归域")).toEqual(["跟随词"]);

      // 15. 知识域删除后不再建议（原命中候选回落「未归域」，零残留无效域 ID）
      const deleteRes = await app.request(apiPathHelpers.domainById(interviewDomainId), {
        method: "DELETE",
        headers: { cookie: ownerCookie },
      });
      expect(deleteRes.status).toBe(200);
      const ownerAfterDelete = await listConcepts(ownerCookie, "status=pending&group_by=domain");
      expect(ownerAfterDelete.groups.map((g) => g.label)).toEqual(["未归域"]);
      expect(ownerAfterDelete.items.map((i) => i.name)).toEqual(sorted(["跟随词", "面试词"]));
      expect(ownerAfterDelete.items.map((i) => i.suggested_domain_ids)).toEqual([[], []]);

      // 16. 零落库：候选行不携带建议域字段（读取时推导，不写回派生层）
      const followPending = services.store.getPendingConcept("跟随词")!;
      expect(followPending).not.toHaveProperty("suggested_domain_id");
      expect(followPending).not.toHaveProperty("suggested_domain_ids");
    } finally {
      services.collab.close();
      vault.cleanup();
    }
  });
});
