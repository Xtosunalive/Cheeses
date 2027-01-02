import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  API_PATHS,
  type ConceptDetailResponse,
  type ListConceptsResponse,
  MAX_SUMMARY_LENGTH,
  type PendingConceptDetailResponse,
  SearchHomeHintsResponseSchema,
  apiPathHelpers,
  extractFirstSentenceFallback,
} from "@cheeses/shared";
import { afterEach, describe, expect, it } from "vitest";
import { closeSqliteHandlesInDir } from "../../../../vitest.setup.js";
import { createApp } from "../../src/app.js";

/**
 * v3.16 W2 ATDD 实例化验收测试（覆盖 S2 / S3 / S4 / S6）：
 * 在 Stage 1 契约锁定后、业务代码施工前落盘，先验证红灯，再作为并行编码子代理的硬交付红线。
 */

const tmpDirs: string[] = [];

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) {
    closeSqliteHandlesInDir(dir);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeVault(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-v316-w2-atdd-"));
  tmpDirs.push(dir);
  return fs.realpathSync(dir);
}

function sha256File(absPath: string): string {
  return crypto.createHash("sha256").update(fs.readFileSync(absPath)).digest("hex");
}

function closeIfPossible(store: unknown): void {
  if (
    store &&
    typeof store === "object" &&
    "close" in store &&
    typeof (store as { close?: unknown }).close === "function"
  ) {
    (store as { close: () => void }).close();
  }
}

describe("v3.16 W2 ATDD: extractFirstSentenceFallback 共享纯函数", () => {
  it("提取首句、剥离 Markdown 语法、保留版本号/小数点并按 MAX_SUMMARY_LENGTH 安全截断", () => {
    expect(extractFirstSentenceFallback("")).toBe("");
    expect(extractFirstSentenceFallback("   \n\t  ")).toBe("");
    expect(
      extractFirstSentenceFallback(
        "- **热点缓存**同时过期导致查询放大 8 倍。第二句不应当被拼进来。",
      ),
    ).toBe("热点缓存同时过期导致查询放大 8 倍。");
    expect(
      extractFirstSentenceFallback("Upgrade to v3.16 in 1.5 minutes. Second sentence here."),
    ).toBe("Upgrade to v3.16 in 1.5 minutes.");
    expect(extractFirstSentenceFallback("参见 [[Redis缓存|缓存雪崩]] 处理手册。后续省略。")).toBe(
      "参见 缓存雪崩 处理手册。",
    );
    const longSentence = "测试".repeat(100);
    const truncated = extractFirstSentenceFallback(longSentence);
    expect(Array.from(truncated).length).toBeLessThanOrEqual(MAX_SUMMARY_LENGTH);
    expect(truncated.length).toBeGreaterThan(0);
  });
});

describe("v3.16 W2 ATDD S2: GET /api/search/home-hints 示例词与排除/权限隔离", () => {
  it("返回 2-3 个可检索示例词，并严格过滤黑名单排除目录（零泄露）", async () => {
    const dir = makeVault();
    fs.mkdirSync(path.join(dir, "工程复盘"), { recursive: true });
    fs.mkdirSync(path.join(dir, "运维手册"), { recursive: true });
    fs.mkdirSync(path.join(dir, "secret"), { recursive: true });

    fs.writeFileSync(
      path.join(dir, "工程复盘/redis-avalanche.md"),
      "# Redis 缓存雪崩复盘\n\n热点缓存集中过期导致数据库查询放大八倍，需要为同类缓存添加随机过期时间。\n",
      "utf8",
    );
    fs.writeFileSync(
      path.join(dir, "运维手册/rollback-checklist.md"),
      "# 发版回滚检查清单\n\n发版异常时优先切回上一稳定镜像并核验数据库连接池状态。\n",
      "utf8",
    );
    fs.writeFileSync(
      path.join(dir, "工程复盘/gateway-p18.md"),
      "# P18 网关超时根因记录\n\n连接池耗尽后健康检查仍返回 200 导致异常节点继续承接流量。\n",
      "utf8",
    );
    fs.writeFileSync(
      path.join(dir, "secret/top-secret-payroll.md"),
      "# 机密薪酬方案XYZ999\n\n绝密薪酬明细绝不可出现在示例搜索词中。\n",
      "utf8",
    );

    const { app, services } = createApp({ libraryRealDir: dir, watcherEnabled: false });
    try {
      await services.documents.scanLibrary();
      // 拉黑 secret 目录
      const ignoreRes = await app.request(API_PATHS.SETTINGS_IGNORE_PATHS, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ source_root: "default", path_prefix: "secret" }),
      });
      expect(ignoreRes.status).toBe(200);

      const res = await app.request(API_PATHS.SEARCH_HOME_HINTS);
      expect(res.status).toBe(200);
      const parsed = SearchHomeHintsResponseSchema.parse(await res.json());
      expect(parsed.sample_terms.length).toBeGreaterThanOrEqual(2);
      expect(parsed.sample_terms.length).toBeLessThanOrEqual(3);

      // 绝不泄露被排除的 secret 目录内容
      for (const item of parsed.sample_terms) {
        expect(item.query).not.toContain("机密");
        expect(item.query).not.toContain("XYZ999");
        expect(item.dir_label).not.toContain("secret");
        // 每个示例词都能在真实搜索中命中结果
        const searchRes = await app.request(
          `${API_PATHS.PASSAGES_SEARCH}?q=${encodeURIComponent(item.query)}`,
        );
        expect(searchRes.status).toBe(200);
        const searchBody = (await searchRes.json()) as { items: unknown[] };
        expect(searchBody.items.length).toBeGreaterThan(0);
      }
    } finally {
      closeIfPossible(services.store);
    }
  });
});

describe("v3.16 W2 ATDD S3 & S4: 搜索原段「存为概念」权威 content_hash、零改动原文与排除目录拦截", () => {
  it("POST /api/concepts 按 document_id 权威写入当前 content_hash，详情来源鲜度不误亮变更灯，且原 .md 字节零改动", async () => {
    const dir = makeVault();
    fs.mkdirSync(path.join(dir, "notes"), { recursive: true });
    const noteAbs = path.join(dir, "notes/cache-strategy.md");
    fs.writeFileSync(
      noteAbs,
      "# 缓存随机过期\n\n热点缓存同时过期导致查询量激增，应为同类缓存增加随机过期时间。\n",
      "utf8",
    );
    const hashBefore = sha256File(noteAbs);

    const { app, services } = createApp({ libraryRealDir: dir, watcherEnabled: false });
    try {
      await services.documents.scanLibrary();
      const doc = services.store.listDocuments()[0]!;

      // 模拟前端搜索原段「存为概念」：不传 content_hash（或传空/旧占位哈希）
      const createRes = await app.request(API_PATHS.CONCEPTS, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: "缓存随机过期策略",
          summary: "热点缓存同时过期导致查询量激增，应为同类缓存增加随机过期时间。",
          key_points: [],
          evidence: [
            {
              document_id: doc.document.id,
              relative_path: doc.document.relative_path,
              locator: "L3",
              excerpt: "热点缓存同时过期导致查询量激增，应为同类缓存增加随机过期时间。",
            },
          ],
        }),
      });
      expect(createRes.status).toBe(200);
      const created = (await createRes.json()) as {
        concept: { id: string; evidence: Array<{ content_hash: string }> };
      };
      expect(created.concept.evidence[0]?.content_hash).toBe(doc.document.content_hash);

      // 打开概念详情：来源鲜度应为 fresh，不误亮变更灯
      const detailRes = await app.request(apiPathHelpers.conceptById(created.concept.id));
      expect(detailRes.status).toBe(200);
      const detail = (await detailRes.json()) as ConceptDetailResponse;
      expect(detail.freshness).toBe("fresh");
      expect(detail.evidence[0]?.freshness).toBe("fresh");

      // 原始 .md 字节零改动
      expect(sha256File(noteAbs)).toBe(hashBefore);
    } finally {
      closeIfPossible(services.store);
    }
  });

  it("引用黑名单排除目录文档提交 POST /api/concepts 被严格拦截 403", async () => {
    const dir = makeVault();
    fs.mkdirSync(path.join(dir, "private"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "private/secret-note.md"),
      "# 私有笔记\n\n这段私密内容位于黑名单排除目录，不可引用为概念来源。\n",
      "utf8",
    );

    const { app, services } = createApp({ libraryRealDir: dir, watcherEnabled: false });
    try {
      await services.documents.scanLibrary();
      const secretDoc = services.store.listDocuments()[0]!;

      const ignoreRes = await app.request(API_PATHS.SETTINGS_IGNORE_PATHS, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ source_root: "default", path_prefix: "private" }),
      });
      expect(ignoreRes.status).toBe(200);

      const createRes = await app.request(API_PATHS.CONCEPTS, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: "试图引用黑名单概念",
          summary: "不应被允许保存。",
          key_points: [],
          evidence: [
            {
              document_id: secretDoc.document.id,
              relative_path: secretDoc.document.relative_path,
              content_hash: secretDoc.document.content_hash,
              locator: "L3",
              excerpt: "这段私密内容位于黑名单排除目录，不可引用为概念来源。",
            },
          ],
        }),
      });
      expect(createRes.status).toBe(403);
    } finally {
      closeIfPossible(services.store);
    }
  });
});

describe("v3.16 W2 ATDD S6: 无模型待确认首句兜底、批量确认与排除隔离", () => {
  it("无 AI 模型且无 L0 时取首条可见非排除摘录首句解锁 ready_to_confirm 与批量确认，排除与空摘录严格拦截", async () => {
    const dir = makeVault();
    fs.mkdirSync(path.join(dir, "notes"), { recursive: true });
    fs.mkdirSync(path.join(dir, "blocked"), { recursive: true });

    const normalAbs = path.join(dir, "notes/normal.md");
    fs.writeFileSync(
      normalAbs,
      "# 正常笔记\n\n使用 [[并发回源合并]] 可防止缓存击穿。第二句用于校验只取首句。\n",
      "utf8",
    );
    fs.writeFileSync(
      path.join(dir, "blocked/hidden.md"),
      "# 排除笔记\n\n包含 [[排除候选词]] 的排除目录摘录。\n",
      "utf8",
    );
    const normalHashBefore = sha256File(normalAbs);

    const { app, services } = createApp({ libraryRealDir: dir, watcherEnabled: false });
    try {
      await services.documents.scanLibrary();
      const normalDoc = services.store
        .listDocuments()
        .find((d) => d.document.relative_path === "notes/normal.md")!;
      const blockedDoc = services.store
        .listDocuments()
        .find((d) => d.document.relative_path === "blocked/hidden.md")!;

      // 手动补充 3 类待确认候选：无简介空摘录、已有手写简介、以及排除目录候选
      services.store.upsertPendingConcept({
        pending_key: "无摘录候选",
        origin: "manual_selection",
        run_id: "",
        name: "无摘录候选",
        certification: "pending",
        draft_summary: "",
        draft_key_points: [],
        draft_properties: {},
        evidence: [
          {
            document_id: normalDoc.document.id,
            relative_path: normalDoc.document.relative_path,
            content_hash: normalDoc.document.content_hash,
            locator: "L3",
            excerpt: "   ",
          },
        ],
      });
      services.store.upsertPendingConcept({
        pending_key: "手写简介候选",
        origin: "llm_discovery",
        run_id: "run-w2-atdd",
        name: "手写简介候选",
        certification: "pending",
        draft_summary: "用户手写简介绝不可被首句覆盖。",
        draft_key_points: [],
        draft_properties: {},
        evidence: [
          {
            document_id: normalDoc.document.id,
            relative_path: normalDoc.document.relative_path,
            content_hash: normalDoc.document.content_hash,
            locator: "L3",
            excerpt: "使用 [[并发回源合并]] 可防止缓存击穿。第二句用于校验只取首句。",
          },
        ],
      });
      services.store.upsertPendingConcept({
        pending_key: "排除候选词",
        origin: "llm_discovery",
        run_id: "run-w2-atdd",
        name: "排除候选词",
        certification: "pending",
        draft_summary: "",
        draft_key_points: [],
        draft_properties: {},
        evidence: [
          {
            document_id: blockedDoc.document.id,
            relative_path: blockedDoc.document.relative_path,
            content_hash: blockedDoc.document.content_hash,
            locator: "L3",
            excerpt: "包含 [[排除候选词]] 的排除目录摘录。",
          },
        ],
      });

      // 拉黑 blocked/
      const ignoreRes = await app.request(API_PATHS.SETTINGS_IGNORE_PATHS, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ source_root: "default", path_prefix: "blocked" }),
      });
      expect(ignoreRes.status).toBe(200);

      // 1. 列表与详情校验
      const listRes = await app.request(`${API_PATHS.CONCEPTS}?status=pending`);
      expect(listRes.status).toBe(200);
      const listBody = (await listRes.json()) as ListConceptsResponse;
      expect(listBody.items.find((i) => i.name === "并发回源合并")?.ready_to_confirm).toBe(true);
      expect(listBody.items.find((i) => i.name === "手写简介候选")?.ready_to_confirm).toBe(true);
      expect(listBody.items.find((i) => i.name === "无摘录候选")?.ready_to_confirm).toBe(false);
      expect(listBody.items.find((i) => i.name === "排除候选词")).toBeUndefined();

      const fallbackDetailRes = await app.request(
        apiPathHelpers.conceptPendingByKey("并发回源合并"),
      );
      expect(fallbackDetailRes.status).toBe(200);
      const fallbackDetail = (await fallbackDetailRes.json()) as PendingConceptDetailResponse;
      expect(fallbackDetail.ready_to_confirm).toBe(true);
      expect(fallbackDetail.draft_summary).toBe("使用 并发回源合并 可防止缓存击穿。");

      const manualDetailRes = await app.request(apiPathHelpers.conceptPendingByKey("手写简介候选"));
      expect(manualDetailRes.status).toBe(200);
      const manualDetail = (await manualDetailRes.json()) as PendingConceptDetailResponse;
      expect(manualDetail.draft_summary).toBe("用户手写简介绝不可被首句覆盖。");

      // 2. 批量确认：正常首句兜底候选转正；排除目录候选与空摘录候选必须记入 skipped
      const batchRes = await app.request(API_PATHS.CONCEPTS_BATCH_CONFIRM, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          pending_keys: ["并发回源合并", "无摘录候选", "排除候选词"],
        }),
      });
      expect(batchRes.status).toBe(200);
      const batchBody = (await batchRes.json()) as {
        confirmed: Array<{ name: string }>;
        skipped: Array<{ pending_key: string; reason: string }>;
      };
      expect(batchBody.confirmed.map((c) => c.name)).toEqual(["并发回源合并"]);
      expect(batchBody.skipped.map((s) => s.pending_key).sort()).toEqual(
        ["无摘录候选", "排除候选词"].sort(),
      );

      // 原始 .md 字节零改动
      expect(sha256File(normalAbs)).toBe(normalHashBefore);
    } finally {
      closeIfPossible(services.store);
    }
  });
});

function extractCookie(res: Response): string {
  const raw = res.headers.get("set-cookie");
  if (!raw) throw new Error("Missing set-cookie header");
  return raw.split(";")[0]!;
}

async function loginAs(
  app: ReturnType<typeof createApp>["app"],
  username: string,
  password: string,
): Promise<string> {
  const res = await app.request(API_PATHS.AUTH_LOGIN, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  expect(res.status).toBe(200);
  return extractCookie(res);
}

describe("v3.16 W2 回归: 1.1 Steward 审批 Contributor 私有目录证据与 1.4 dir_label 脱敏", () => {
  it("required 模式下非 Owner Domain Steward 可审批通过 Contributor 私有目录证据提案，且拉黑后仍严格拦截 403", async () => {
    const dir = makeVault();
    const { app, services } = createApp({
      libraryRealDir: dir,
      authMode: "required",
      bootstrapToken: "w2-reg-boot-token",
      watcherEnabled: false,
    });
    await services.system.initializeOnBoot();

    try {
      const bootRes = await app.request(API_PATHS.AUTH_BOOTSTRAP_OWNER, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          bootstrap_token: "w2-reg-boot-token",
          username: "alice",
          password: "Password123!",
          name: "Alice",
        }),
      });
      expect(bootRes.status).toBe(200);
      const aliceCookie = extractCookie(bootRes);

      await app.request(API_PATHS.ORG_SYNC, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: aliceCookie },
        body: JSON.stringify({
          format: "json",
          payload: {
            users: [
              { external_ref: "bob-ref", name: "Bob", department: "Eng" },
              { external_ref: "carol-ref", name: "Carol", department: "Eng" },
            ],
          },
        }),
      });
      const orgUsers = (await (
        await app.request(API_PATHS.ORG_USERS, { headers: { cookie: aliceCookie } })
      ).json()) as { users: Array<{ user_id: string; name: string }> };
      const bobId = orgUsers.users.find((u) => u.name === "Bob")!.user_id;
      const carolId = orgUsers.users.find((u) => u.name === "Carol")!.user_id;

      await app.request(API_PATHS.ORG_ACCOUNTS, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: aliceCookie },
        body: JSON.stringify({
          username: "bob",
          password: "Password123!",
          user_id: bobId,
          system_role: "contributor",
        }),
      });
      await app.request(API_PATHS.ORG_ACCOUNTS, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: aliceCookie },
        body: JSON.stringify({
          username: "carol",
          password: "Password123!",
          user_id: carolId,
          system_role: "contributor",
        }),
      });
      const bobCookie = await loginAs(app, "bob", "Password123!");
      const carolCookie = await loginAs(app, "carol", "Password123!");

      const domRes = await app.request(API_PATHS.DOMAINS, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: aliceCookie },
        body: JSON.stringify({ name: "DomainStewardTest", description: "Test", color: "sky" }),
      });
      expect(domRes.status).toBe(200);
      const domainId = ((await domRes.json()) as { domain: { id: string } }).domain.id;

      await app.request(API_PATHS.DOMAIN_STEWARDS.replace(":id", domainId), {
        method: "PUT",
        headers: { "content-type": "application/json", cookie: aliceCookie },
        body: JSON.stringify({ steward_user_ids: [carolId] }),
      });

      await services.command.runExclusive(async () => {
        const current = services.store.getOntology();
        await services.command.persistOntologyUnlocked({
          ...current,
          member_source_dirs: [{ path_prefix: "bob-notes/", user_id: bobId }],
        });
      });

      fs.mkdirSync(path.join(dir, "bob-notes"), { recursive: true });
      fs.writeFileSync(
        path.join(dir, "bob-notes/private-cache.md"),
        "# 私有缓存笔记\n\n使用分片锁降低热点键争用。\n",
        "utf8",
      );
      await services.documents.runSyncedScan("manual_calibrate");
      const bobDoc = services.store.getDocumentByRelPath("bob-notes/private-cache.md")!.document;
      expect(bobDoc.author_user_id).toBe(bobId);

      // 1. Contributor 提交含本人私有目录证据的 concept.create（不传 content_hash）-> 202 排队
      const submitRes = await app.request(API_PATHS.CONCEPTS, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: bobCookie },
        body: JSON.stringify({
          name: "分片锁降争用",
          summary: "使用分片锁降低热点键争用。",
          key_points: [],
          domain_ids: [domainId],
          evidence: [
            {
              document_id: bobDoc.id,
              relative_path: bobDoc.relative_path,
              locator: "L3",
              excerpt: "使用分片锁降低热点键争用。",
            },
          ],
        }),
      });
      expect(submitRes.status).toBe(202);
      const prop1 = ((await submitRes.json()) as { proposal: { proposal_id: string } }).proposal
        .proposal_id;

      // 2. 非 Owner Domain Steward 审批 -> 200，权威 content_hash 写入且 freshness === "fresh"
      const approveRes = await app.request(
        API_PATHS.GOVERNANCE_PROPOSAL_APPROVE.replace(":id", prop1),
        {
          method: "POST",
          headers: { "content-type": "application/json", cookie: carolCookie },
          body: JSON.stringify({ comment: "approved by steward" }),
        },
      );
      expect(approveRes.status).toBe(200);

      const conceptsListRes = await app.request(`${API_PATHS.CONCEPTS}?status=certified`, {
        headers: { cookie: bobCookie },
      });
      expect(conceptsListRes.status).toBe(200);
      const conceptsList = (await conceptsListRes.json()) as {
        items: Array<{ id: string; name: string }>;
      };
      const createdConceptId = conceptsList.items.find((c) => c.name === "分片锁降争用")?.id;
      expect(createdConceptId).toBeTruthy();

      const detailRes = await app.request(apiPathHelpers.conceptById(createdConceptId!), {
        headers: { cookie: bobCookie },
      });
      expect(detailRes.status).toBe(200);
      const detail = (await detailRes.json()) as ConceptDetailResponse;
      expect(detail.freshness).toBe("fresh");
      expect(detail.evidence[0]?.content_hash).toBe(bobDoc.content_hash);

      // 3. Contributor 再提一单后，Owner 将该目录加入 ignore_paths，Steward 审批必须拦截 403
      const submitRes2 = await app.request(API_PATHS.CONCEPTS, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: bobCookie },
        body: JSON.stringify({
          name: "分片锁降争用二",
          summary: "使用分片锁降低热点键争用。",
          key_points: [],
          domain_ids: [domainId],
          evidence: [
            {
              document_id: bobDoc.id,
              relative_path: bobDoc.relative_path,
              locator: "L3",
              excerpt: "使用分片锁降低热点键争用。",
            },
          ],
        }),
      });
      expect(submitRes2.status).toBe(202);
      const prop2 = ((await submitRes2.json()) as { proposal: { proposal_id: string } }).proposal
        .proposal_id;

      const ignoreRes = await app.request(API_PATHS.SETTINGS_IGNORE_PATHS, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: aliceCookie },
        body: JSON.stringify({ source_root: "default", path_prefix: "bob-notes" }),
      });
      expect(ignoreRes.status).toBe(200);

      const approveRes2 = await app.request(
        API_PATHS.GOVERNANCE_PROPOSAL_APPROVE.replace(":id", prop2),
        {
          method: "POST",
          headers: { "content-type": "application/json", cookie: carolCookie },
          body: JSON.stringify({ comment: "should be blocked" }),
        },
      );
      expect(approveRes2.status).toBe(403);
    } finally {
      closeIfPossible(services.store);
    }
  });

  it("GET /api/search/home-hints 对包含手机号/邮箱的 dir_label 执行脱敏", async () => {
    const dir = makeVault();
    fs.mkdirSync(path.join(dir, "项目联系人-13800138000"), { recursive: true });
    fs.mkdirSync(path.join(dir, "客户反馈-alice@example.com"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "项目联系人-13800138000/cache-plan.md"),
      "# 缓存预热机制\n\n服务启动后优先加载高频热点数据。\n",
      "utf8",
    );
    fs.writeFileSync(
      path.join(dir, "客户反馈-alice@example.com/rate-limit.md"),
      "# 令牌桶限流策略\n\n按租户维度隔离突发流量请求。\n",
      "utf8",
    );

    const { app, services } = createApp({ libraryRealDir: dir, watcherEnabled: false });
    try {
      await services.documents.scanLibrary();
      const res = await app.request(API_PATHS.SEARCH_HOME_HINTS);
      expect(res.status).toBe(200);
      const parsed = SearchHomeHintsResponseSchema.parse(await res.json());
      expect(parsed.sample_terms.length).toBeGreaterThanOrEqual(2);
      for (const item of parsed.sample_terms) {
        expect(item.dir_label).not.toContain("13800138000");
        expect(item.dir_label).not.toContain("alice@example.com");
      }
    } finally {
      closeIfPossible(services.store);
    }
  });
});
