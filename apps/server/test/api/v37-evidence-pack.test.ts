import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { LOCAL_OWNER_AUTH_CONTEXT } from "@cheeses/shared";
import { afterEach, describe, expect, it } from "vitest";
import { closeSqliteHandlesInDir, createTempVault } from "../../../../vitest.setup.js";
import { createApp } from "../../src/app.js";
import { rmSyncWithRetry } from "../../src/core/fs-retry.js";

/**
 * v3.7 W5 知识包（knowledge.pack）集成回归（UI-R21-01/02/03、UI-R22-03/04、AC-R22-04）：
 * - 路由：未认证 401；按读者投影只读；零组返回空包（零条等同从无）；
 * - 投影：成员逐个实时回源核验（原文改写即剔除）、按读者可见性重算（受限读者整组隐藏、
 *   单成员可见只呈原段）、事件仅保留源/目标均可见者；
 * - 只读零副作用：原始 Markdown 与 collab.sqlite 证据行零改写。
 * 全部夹具跑 `os.tmpdir()`，模型用回环替身，绝不真实出网。
 */

const servers: http.Server[] = [];
const tmpDirs: string[] = [];
const closeClosures: Array<() => void> = [];

afterEach(() => {
  for (const server of servers.splice(0)) server.close();
  for (const close of closeClosures.splice(0)) {
    try {
      close();
    } catch {
      // 已关闭跳过
    }
  }
  for (const dir of tmpDirs.splice(0)) {
    closeSqliteHandlesInDir(dir);
    rmSyncWithRetry(dir, { recursive: true, force: true });
  }
});

/** 回环模拟模型：按 user 消息动态产出——证据组请求分组全部编号，发现请求返回空输出。 */
function startFakeModel(): Promise<{
  readonly port: number;
  readonly requests: string[];
  stop(): void;
}> {
  const requests: string[] = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk: Buffer) => {
      body += chunk;
    });
    req.on("end", () => {
      let userMessage = "";
      try {
        const parsed = JSON.parse(body) as { messages?: Array<{ role?: string; content: string }> };
        userMessage = parsed.messages?.find((m) => m.role === "user")?.content ?? "";
      } catch {
        userMessage = body;
      }
      requests.push(userMessage);
      const memberIds = [...userMessage.matchAll(/^E(\d+) /gm)].map((m) => `E${m[1]}`);
      let content = '{"concepts":[],"relations":[],"clusters":[]}';
      if (memberIds.length > 0) {
        content =
          memberIds.length >= 2
            ? JSON.stringify({
                groups: [
                  {
                    exclude: [],
                    members: memberIds,
                    topic: "同一实践过程的候选关联组",
                    event_type: "observed",
                    target_ref: memberIds[1],
                    rationale: "固定测试理由",
                  },
                ],
              })
            : '{"groups":[]}';
      }
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          choices: [{ message: { role: "assistant", content }, finish_reason: "stop" }],
        }),
      );
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      servers.push(server);
      resolve({ port, requests, stop: () => server.close() });
    });
  });
}

const BOOTSTRAP_TOKEN = "pack-bootstrap-token";

async function bootstrapApp(vaultRealDir: string) {
  const { app, services } = createApp({
    libraryRealDir: vaultRealDir,
    authMode: "required",
    bootstrapToken: BOOTSTRAP_TOKEN,
  });
  closeClosures.push(() => {
    (services.store as unknown as { close?: () => void }).close?.();
    services.collab.close();
  });
  await services.system.initializeOnBoot();
  const bootRes = await app.request("/api/auth/bootstrap-owner", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      bootstrap_token: BOOTSTRAP_TOKEN,
      username: "alice",
      password: "pack-owner-pass",
      name: "Alice",
    }),
  });
  expect(bootRes.status).toBe(200);
  const cookie = bootRes.headers.get("set-cookie")?.split(";")[0] ?? "";
  return { app, services, cookie };
}

async function configureLoopbackModel(
  app: ReturnType<typeof createApp>["app"],
  cookie: string,
  port: number,
) {
  const res = await app.request("/api/settings/ai-models", {
    method: "PATCH",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({
      default_model: { base_url: `http://127.0.0.1:${port}/v1`, model: "sim-m", api_key: "k" },
    }),
  });
  expect(res.status).toBe(200);
}

async function scan(app: ReturnType<typeof createApp>["app"], cookie: string) {
  const res = await app.request("/api/library/scan", {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: "{}",
  });
  expect(res.status).toBe(200);
}

async function enableConsent(
  app: ReturnType<typeof createApp>["app"],
  cookie: string,
  prefixes: readonly string[],
) {
  const res = await app.request("/api/settings/evidence-organize/enable", {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ destination: "local_loopback", local_dir_prefixes: prefixes }),
  });
  expect(res.status).toBe(200);
}

async function runOnce(
  app: ReturnType<typeof createApp>["app"],
  cookie: string,
  prefixes: readonly string[],
) {
  const res = await app.request("/api/settings/evidence-organize/run-once", {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ destination: "local_loopback", local_dir_prefixes: prefixes }),
  });
  expect(res.status).toBe(200);
}

async function until(condition: () => boolean, timeoutMs = 4000): Promise<void> {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeoutMs) throw new Error("until timeout");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function documentIdByPath(
  services: ReturnType<typeof createApp>["services"],
  relativePath: string,
): string {
  const doc = [...services.store.listDocuments()].find(
    (item) => item.document.relative_path === relativePath,
  );
  if (!doc) throw new Error(`文档未收录：${relativePath}`);
  return doc.document.id;
}

async function seedOrganizedVault(): Promise<{
  vaultRealDir: string;
  app: ReturnType<typeof createApp>["app"];
  services: ReturnType<typeof createApp>["services"];
  cookie: string;
}> {
  const vault = createTempVault("pack-vault-");
  tmpDirs.push(vault.dir);
  fs.mkdirSync(path.join(vault.realDir, "东馆"), { recursive: true });
  fs.writeFileSync(
    path.join(vault.realDir, "东馆", "巡检.md"),
    "---\nproject: 东馆\n---\n排练厅打印两张票，想再查关闭重发后的结果。\n",
  );
  fs.writeFileSync(
    path.join(vault.realDir, "东馆", "复验.md"),
    "---\nproject: 东馆\n---\n排练厅打印两张票的问题，关闭重发后试了十次，每次一张。\n",
  );
  const model = await startFakeModel();
  const { app, services, cookie } = await bootstrapApp(vault.realDir);
  await configureLoopbackModel(app, cookie, model.port);
  await scan(app, cookie);
  await enableConsent(app, cookie, ["东馆/"]);
  await runOnce(app, cookie, ["东馆/"]);
  await until(() => services.evidenceOrganizeRunner.pendingCount() === 0, 4000);
  await until(() => services.store.getLatestAiRun()?.status !== "running", 8000);
  return { vaultRealDir: vault.realDir, app, services, cookie };
}

describe("v3.7 W5 知识包（knowledge.pack）", () => {
  it("未认证请求 401；无任何组时返回空包（零条等同从无）", async () => {
    const vault = createTempVault("pack-empty-");
    tmpDirs.push(vault.dir);
    fs.writeFileSync(path.join(vault.realDir, "早班.md"), "排练厅打印两张票，早班怀疑卡纸。\n");
    const { app, services, cookie } = await bootstrapApp(vault.realDir);
    await scan(app, cookie);
    const docId = documentIdByPath(services, "早班.md");

    const unauth = await app.request(`/api/documents/${docId}/evidence-pack`);
    expect(unauth.status).toBe(401);

    const res = await app.request(`/api/documents/${docId}/evidence-pack`, {
      headers: { cookie },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      pack: { groups: unknown[]; events: unknown[]; history_started_at: string | null };
    };
    expect(body.pack.groups).toEqual([]);
    expect(body.pack.events).toEqual([]);
    expect(body.pack.history_started_at).toBeNull();
  });

  it("按读者投影：本人可见全组与脱敏原句；原段范围过滤只列含本段的组", async () => {
    const { app, services, cookie } = await seedOrganizedVault();
    const inspectionId = documentIdByPath(services, "东馆/巡检.md");
    const retestId = documentIdByPath(services, "东馆/复验.md");

    const res = await app.request(`/api/documents/${retestId}/evidence-pack`, {
      headers: { cookie },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      pack: {
        groups: Array<{
          group_id: string;
          members: Array<{
            document_id: string;
            start_line: number;
            end_line: number;
            excerpt: string;
          }>;
        }>;
        events: unknown[];
      };
    };
    expect(body.pack.groups.length).toBeGreaterThanOrEqual(1);
    // 组成员来自两篇文档，摘录为实时回读的脱敏原句。
    const memberDocs = new Set(
      body.pack.groups.flatMap((group) => group.members.map((member) => member.document_id)),
    );
    expect(memberDocs.has(inspectionId)).toBe(true);
    expect(memberDocs.has(retestId)).toBe(true);
    const retestMember = body.pack.groups
      .flatMap((group) => group.members)
      .find((member) => member.document_id === retestId);
    expect(retestMember?.excerpt).toContain("关闭重发后试了十次");

    // 原段范围查询（搜索右栏）：只列含《复验》该原段的组；全部组均含它，数量不变。
    const docPack = services.evidencePack.getPack(LOCAL_OWNER_AUTH_CONTEXT, retestId);
    const targetMember = docPack.groups[0]?.members.find((m) => m.document_id === retestId);
    expect(targetMember).toBeDefined();
    const ranged = services.evidencePack.getPack(LOCAL_OWNER_AUTH_CONTEXT, retestId, {
      startLine: targetMember?.start_line,
      endLine: targetMember?.end_line,
    });
    expect(ranged.groups.length).toBe(docPack.groups.length);
    // 不在同一范围的其他原段：零组（只列含本段的组）。
    const otherRange = services.evidencePack.getPack(LOCAL_OWNER_AUTH_CONTEXT, retestId, {
      startLine: 1,
      endLine: 1,
    });
    expect(otherRange.groups.length).toBe(0);
  });

  it("受限读者按可见性重算：只能读其一则只呈单段；不可读文档直访 404", async () => {
    const { app, services, cookie } = await seedOrganizedVault();
    const inspectionId = documentIdByPath(services, "东馆/巡检.md");
    const retestId = documentIdByPath(services, "东馆/复验.md");
    // 建成员 bob 并把《复验》归属 bob：bob 只能读《复验》（其余文档作者归属为空）。
    const syncRes = await app.request("/api/org/sync", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({
        format: "json",
        payload: {
          users: [
            { external_ref: "u-bob", name: "读者乙", department: "综合部", role_title: "成员" },
          ],
        },
      }),
    });
    expect(syncRes.status).toBe(200);
    const usersJson = (await (
      await app.request("/api/org/users", { headers: { cookie } })
    ).json()) as { users: Array<{ user_id: string; name: string }> };
    const bobUserId = usersJson.users.find((user) => user.name === "读者乙")!.user_id;
    const createRes = await app.request("/api/org/accounts", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({
        user_id: bobUserId,
        username: "bob",
        password: "pack-bob-pass",
        system_role: "contributor",
      }),
    });
    expect(createRes.status).toBe(200);
    const patch = await app.request(`/api/documents/${retestId}/author`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ author_user_id: bobUserId }),
    });
    expect(patch.status).toBe(200);
    const loginRes = await app.request("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "bob", password: "pack-bob-pass" }),
    });
    expect(loginRes.status).toBe(200);
    const bobCookie = loginRes.headers.get("set-cookie")?.split(";")[0] ?? "";

    // bob 打开《复验》知识包：组内只剩自己可读的《复验》成员（一条只呈单段，AC-R22-04）。
    const bobPack = services.evidencePack.getPack(
      {
        kind: "user",
        account_id: "bob",
        user_id: bobUserId,
        system_role: "contributor",
        steward_domain_ids: [],
      },
      retestId,
    );
    expect(bobPack.groups.length).toBeGreaterThanOrEqual(1);
    for (const group of bobPack.groups) {
      for (const member of group.members) {
        expect(member.document_id).not.toBe(inspectionId);
      }
    }
    // bob 直访不可读的《巡检》知识包 → 与不存在同样 404（UI-R22-03）。
    const forbidden = await app.request(`/api/documents/${inspectionId}/evidence-pack`, {
      headers: { cookie: bobCookie },
    });
    expect(forbidden.status).toBe(404);
    // 本人（owner）仍读全组。
    const ownerPack = services.evidencePack.getPack(LOCAL_OWNER_AUTH_CONTEXT, retestId);
    expect(ownerPack.groups.length).toBeGreaterThanOrEqual(1);
  });

  it("实时回源核验：原文改写后成员立即剔除，组内仅剩可见成员（一条只呈原段）", async () => {
    const { vaultRealDir, services } = await seedOrganizedVault();
    const retestId = documentIdByPath(services, "东馆/复验.md");
    // 直接改写文件（不重扫）：服务端实时回读哈希失配 → 该成员剔除。
    fs.writeFileSync(
      path.join(vaultRealDir, "东馆", "复验.md"),
      "---\nproject: 东馆\n---\n排练厅打印两张票的问题，改写后的内容不同。\n",
    );
    const pack = services.evidencePack.getPack(LOCAL_OWNER_AUTH_CONTEXT, retestId);
    for (const group of pack.groups) {
      for (const member of group.members) {
        expect(member.document_id).not.toBe(retestId);
      }
    }
  });

  it("投影一致性：同集合重复组只投影一次、单段组与包含组并存、被拒绝与跨项目事件不外泄", async () => {
    const { vaultRealDir, app, services, cookie } = await seedOrganizedVault();
    const retestId = documentIdByPath(services, "东馆/复验.md");
    const inspectionId = documentIdByPath(services, "东馆/巡检.md");
    const pack0 = services.evidencePack.getPack(LOCAL_OWNER_AUTH_CONTEXT, retestId);
    const baselineGroup = pack0.groups[0]!;
    expect(baselineGroup.members.length).toBeGreaterThanOrEqual(2);
    // 跨显式项目成员：另建西馆文档并实扫登记其片段记录（投影只读层不造数据）。
    fs.writeFileSync(
      path.join(vaultRealDir, "西馆.md"),
      "---\nproject: 西馆\n---\n西馆打印两张票的问题，关闭重发后试了五次，每次两张。\n",
    );
    await scan(app, cookie);
    const westId = documentIdByPath(services, "西馆.md");
    const westRecord = services.collab.db
      .prepare("SELECT evidence_id, source_sequence FROM evidence_records WHERE document_id = ?")
      .get(westId) as { evidence_id: string; source_sequence: number };
    expect(westRecord).toBeDefined();
    const libraryId = (
      services.collab.db.prepare("SELECT library_id AS id FROM source_versions LIMIT 1").get() as {
        id: string;
      }
    ).id;
    const retestMember = baselineGroup.members.find((member) => member.document_id === retestId)!;
    const now = new Date().toISOString();
    const insertGroup = (groupId: string, targetRef: string, memberIds: readonly string[]) => {
      services.collab.db
        .prepare(
          `INSERT INTO evidence_groups (group_id, library_id, topic, target_ref, rationale, status,
             status_reason, analysis_status, analysis_reason, model_id, prompt_ver,
             input_set_hash, output_ver, created_at, updated_at)
           VALUES (?, ?, '同一实践过程的候选关联组', ?, '固定理由', 'needs_review', '', 'pending', '',
             '', '', '', '', ?, ?)`,
        )
        .run(groupId, libraryId, targetRef, now, now);
      for (const memberId of memberIds) {
        services.collab.db
          .prepare(
            "INSERT INTO evidence_group_members (group_id, library_id, evidence_id) VALUES (?, ?, ?)",
          )
          .run(groupId, libraryId, memberId);
      }
    };
    const memberIds = baselineGroup.members.map((member) => member.evidence_id);
    // ① 可见成员集合完全相同的重复组：只投影一次（基线组保持，重复组不再出现）。
    insertGroup("eg_dup_projection_test", retestMember.evidence_id, memberIds);
    // ② 单段组（只含《复验》段）与包含该段的非单段组：成员集合不同，各自照常投影。
    insertGroup("eg_single_member_test", retestMember.evidence_id, [retestMember.evidence_id]);
    // ③ 跨显式项目组：东馆段 + 西馆段，事件引用西馆成员（对东馆锚定的包不外发）。
    insertGroup("eg_cross_project_test", retestMember.evidence_id, [
      retestMember.evidence_id,
      westRecord.evidence_id,
    ]);
    const seqOf = (memberId: string) =>
      (
        services.collab.db
          .prepare("SELECT source_sequence AS seq FROM evidence_records WHERE evidence_id = ?")
          .get(memberId) as { seq: number }
      ).seq;
    services.collab.db
      .prepare(
        `INSERT INTO evidence_events (event_id, library_id, group_id, event_type, status,
           status_reason, source_evidence_id, source_sequence, target_evidence_id,
           target_sequence, depends_on_event_id, rationale, created_at)
         VALUES ('ee_rejected_test', ?, ?, 'supplemented', 'rejected', 'EVIDENCE_EVENT_SELF_FORBIDDEN',
           ?, ?, ?, ?, NULL, '', ?)`,
      )
      .run(
        libraryId,
        baselineGroup.group_id,
        memberIds[0],
        seqOf(memberIds[0]!),
        memberIds[1],
        seqOf(memberIds[1]!),
        now,
      );
    services.collab.db
      .prepare(
        `INSERT INTO evidence_events (event_id, library_id, group_id, event_type, status,
           status_reason, source_evidence_id, source_sequence, target_evidence_id,
           target_sequence, depends_on_event_id, rationale, created_at)
         VALUES ('ee_cross_project_test', ?, 'eg_cross_project_test', 'supplemented',
           'structurally_valid', 'EVIDENCE_EVENT_BASELINE_SUPPLEMENTED', ?, ?, ?, ?, NULL, '', ?)`,
      )
      .run(
        libraryId,
        westRecord.evidence_id,
        Number(westRecord.source_sequence),
        retestMember.evidence_id,
        seqOf(retestMember.evidence_id),
        now,
      );
    const pack = services.evidencePack.getPack(LOCAL_OWNER_AUTH_CONTEXT, retestId);
    const groupIds = new Set(pack.groups.map((group) => group.group_id));
    // 同集合重复组被吸收；单段组与跨项目组各自出现。
    expect(groupIds.has("eg_dup_projection_test")).toBe(false);
    expect(groupIds.has("eg_single_member_test")).toBe(true);
    expect(groupIds.has("eg_cross_project_test")).toBe(true);
    // 基线组照常在（未被重复组顶掉）。
    expect(groupIds.has(baselineGroup.group_id)).toBe(true);
    const eventIds = new Set(pack.events.map((event) => event.event_id));
    expect(eventIds.has("ee_rejected_test")).toBe(false);
    expect(eventIds.has("ee_cross_project_test")).toBe(false);
    // 单段组成员只有《复验》段。
    const singleGroup = pack.groups.find((group) => group.group_id === "eg_single_member_test")!;
    expect(singleGroup.members.map((member) => member.document_id)).toEqual([retestId]);
    // 锚定西馆时角色互换：引用东馆成员的同一事件同样不外发；直访他人项目仍 404 由读者门负责。
    const westPack = services.evidencePack.getPack(LOCAL_OWNER_AUTH_CONTEXT, westId);
    const westGroup = westPack.groups.find((group) => group.group_id === "eg_cross_project_test");
    expect(westGroup).toBeDefined();
    expect(
      westPack.events.some(
        (event) =>
          event.group_id === "eg_cross_project_test" && event.event_id === "ee_cross_project_test",
      ),
    ).toBe(false);
    // 跨项目组的成员投影按读者可见性：东馆与西馆段都在（事件门只过滤事件，不删成员）。
    const crossGroup = pack.groups.find((group) => group.group_id === "eg_cross_project_test")!;
    expect(crossGroup.members.map((member) => member.document_id)).toEqual([retestId, westId]);
  });

  it("隐藏成员零残留：受限读者包中不可见文档 ID 剥离、目标置空、旧指向事件不外泄", async () => {
    const { app, services, cookie } = await seedOrganizedVault();
    const inspectionId = documentIdByPath(services, "东馆/巡检.md");
    const retestId = documentIdByPath(services, "东馆/复验.md");
    await app.request("/api/org/sync", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({
        format: "json",
        payload: {
          users: [
            { external_ref: "u-h", name: "读者丙", department: "综合部", role_title: "成员" },
          ],
        },
      }),
    });
    const users2 = (await (
      await app.request("/api/org/users", { headers: { cookie } })
    ).json()) as { users: Array<{ user_id: string; name: string }> };
    const carolId = users2.users.find((user) => user.name === "读者丙")!.user_id;
    const carolAccount = await app.request("/api/org/accounts", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({
        user_id: carolId,
        username: "carol",
        password: "pack-carol-pass",
        system_role: "contributor",
      }),
    });
    expect(carolAccount.status).toBe(200);
    // 认领《复验》（读者丙可打开自己的文档）；认领并撤权《巡检》：引用《巡检》记录的
    // 事件与组即时 stale（原因含《巡检》文档 ID），《巡检》对读者丙不可见。
    const claimAuthor = (documentId: string, authorUserId: string | null) =>
      app.request(`/api/documents/${documentId}/author`, {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({ author_user_id: authorUserId }),
      });
    expect((await claimAuthor(retestId, carolId)).status).toBe(200);
    expect((await claimAuthor(inspectionId, carolId)).status).toBe(200);
    expect((await claimAuthor(inspectionId, null)).status).toBe(200);
    const carolPack = services.evidencePack.getPack(
      {
        kind: "user",
        account_id: "carol",
        user_id: carolId,
        system_role: "contributor",
        steward_domain_ids: [],
      },
      retestId,
    );
    const visibleIds = new Set(
      carolPack.groups.flatMap((group) => group.members.map((member) => member.evidence_id)),
    );
    for (const group of carolPack.groups) {
      // 成员只呈本人可读者；状态原因不残留不可见文档 ID；目标编号只可能为可见成员。
      for (const member of group.members) {
        expect(member.document_id).not.toBe(inspectionId);
      }
      expect(group.status_reason).not.toContain(inspectionId);
      if (group.target_ref !== "") {
        expect(visibleIds.has(group.target_ref)).toBe(true);
      }
    }
    for (const event of carolPack.events) {
      // 事件源/目标必须仍指向包内可见成员（旧 stale 指向不可见成员一律剔除）。
      expect(visibleIds.has(event.source_evidence_id)).toBe(true);
      if (event.target_evidence_id != null) {
        expect(visibleIds.has(event.target_evidence_id)).toBe(true);
      }
    }
  });

  it("服务层身份门：AI 身份与匿名一律 403，零历史读取外泄", async () => {
    const { services } = await seedOrganizedVault();
    const retestId = documentIdByPath(services, "东馆/复验.md");
    expect(() =>
      services.evidencePack.getPack(
        { kind: "ai_consumer", token_id: "t", scoped_domain_ids: [] },
        retestId,
      ),
    ).toThrow();
    expect(() => services.evidencePack.getPack({ kind: "anonymous" }, retestId)).toThrow();
  });

  it("无关文档零外泄：未参与任何组的文档返回空包（返修第 7 项）", async () => {
    const { vaultRealDir, app, services, cookie } = await seedOrganizedVault();
    fs.writeFileSync(
      path.join(vaultRealDir, "东馆", "古城风景绘画.md"),
      "古城的风景绘画技法与取材笔记。\n",
    );
    await scan(app, cookie);
    const paintingId = documentIdByPath(services, "东馆/古城风景绘画.md");
    const res = await app.request(`/api/documents/${paintingId}/evidence-pack`, {
      headers: { cookie },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { pack: { groups: unknown[]; events: unknown[] } };
    expect(body.pack.groups).toEqual([]);
    expect(body.pack.events).toEqual([]);
  });

  it("当前材料已改写未扫描：查询文档自身定位失效，绝不带出别组（返修第 7 项）", async () => {
    const { vaultRealDir, app, services, cookie } = await seedOrganizedVault();
    const inspectionId = documentIdByPath(services, "东馆/巡检.md");
    fs.writeFileSync(
      path.join(vaultRealDir, "东馆", "巡检.md"),
      "---\nproject: 东馆\n---\n排练厅打印两张票，任务文本已改写未重扫。\n",
    );
    const res = await app.request(`/api/documents/${inspectionId}/evidence-pack`, {
      headers: { cookie },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { pack: { groups: unknown[]; events: unknown[] } };
    expect(body.pack.groups).toEqual([]);
    expect(body.pack.events).toEqual([]);
  });

  it("隐藏成员残留吸收：只改 H 组数与状态不迁移；过滤组按可见内容重算（返修第 4 项）", async () => {
    const { vaultRealDir, app, services, cookie } = await seedOrganizedVault();
    const retestId = documentIdByPath(services, "东馆/复验.md");
    const inspectionId = documentIdByPath(services, "东馆/巡检.md");
    // 受限读者 bob 拥有 A（《复验》）+B（《巡检》）；无权 H 为根目录未归属文档。
    await app.request("/api/org/sync", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({
        format: "json",
        payload: {
          users: [
            { external_ref: "u-bob", name: "读者乙", department: "综合部", role_title: "成员" },
          ],
        },
      }),
    });
    const usersJson = (await (
      await app.request("/api/org/users", { headers: { cookie } })
    ).json()) as { users: Array<{ user_id: string; name: string }> };
    const bobUserId = usersJson.users.find((user) => user.name === "读者乙")!.user_id;
    expect(
      (
        await app.request("/api/org/accounts", {
          method: "POST",
          headers: { "content-type": "application/json", cookie },
          body: JSON.stringify({
            user_id: bobUserId,
            username: "bob",
            password: "pack-bob-pass",
            system_role: "contributor",
          }),
        })
      ).status,
    ).toBe(200);
    for (const docId of [retestId, inspectionId]) {
      expect(
        (
          await app.request(`/api/documents/${docId}/author`, {
            method: "PATCH",
            headers: { "content-type": "application/json", cookie },
            body: JSON.stringify({ author_user_id: bobUserId }),
          })
        ).status,
      ).toBe(200);
    }
    // 可见 D 与无权 H（根目录、未归属 → bob 不可见；均在自动整理范围外，不触发整理）。
    fs.writeFileSync(
      path.join(vaultRealDir, "再查D.md"),
      "---\nproject: 东馆\n---\n排练厅打印两张票，再查确认早班卡纸。\n",
    );
    fs.writeFileSync(
      path.join(vaultRealDir, "隐藏H.md"),
      "---\nproject: 东馆\n---\n排练厅打印两张票，隐藏H专属材料描述。\n",
    );
    await scan(app, cookie);
    const dId = documentIdByPath(services, "再查D.md");
    const hId = documentIdByPath(services, "隐藏H.md");
    expect(
      (
        await app.request(`/api/documents/${dId}/author`, {
          method: "PATCH",
          headers: { "content-type": "application/json", cookie },
          body: JSON.stringify({ author_user_id: bobUserId }),
        })
      ).status,
    ).toBe(200);
    const evidenceIdOf = (documentId: string) =>
      (
        services.collab.db
          .prepare(
            "SELECT evidence_id AS id FROM evidence_records WHERE document_id = ? ORDER BY source_sequence DESC LIMIT 1",
          )
          .get(documentId) as { id: string }
      ).id;
    const retestEv = evidenceIdOf(retestId);
    const dEv = evidenceIdOf(dId);
    const hEv = evidenceIdOf(hId);
    const libraryId = (
      services.collab.db.prepare("SELECT library_id AS id FROM source_versions LIMIT 1").get() as {
        id: string;
      }
    ).id;
    const now = new Date().toISOString();
    const insertGroup = (
      groupId: string,
      topic: string,
      rationale: string,
      status: string,
      statusReason: string,
      targetRef: string,
      memberIds: readonly string[],
    ) => {
      services.collab.db
        .prepare(
          `INSERT INTO evidence_groups (group_id, library_id, topic, target_ref, rationale, status,
             status_reason, analysis_status, analysis_reason, model_id, prompt_ver,
             input_set_hash, output_ver, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', '', '', '', '', '', ?, ?)`,
        )
        .run(groupId, libraryId, topic, targetRef, rationale, status, statusReason, now, now);
      for (const memberId of memberIds) {
        services.collab.db
          .prepare(
            "INSERT INTO evidence_group_members (group_id, library_id, evidence_id) VALUES (?, ?, ?)",
          )
          .run(groupId, libraryId, memberId);
      }
    };
    const seqOf = (memberId: string) =>
      (
        services.collab.db
          .prepare("SELECT source_sequence AS seq FROM evidence_records WHERE evidence_id = ?")
          .get(memberId) as { seq: number }
      ).seq;
    const insertEvent = (
      eventId: string,
      groupId: string,
      type: string,
      status: string,
      reason: string,
      sourceId: string,
      targetId: string | null,
      rationale: string,
    ) => {
      services.collab.db
        .prepare(
          `INSERT INTO evidence_events (event_id, library_id, group_id, event_type, status,
             status_reason, source_evidence_id, source_sequence, target_evidence_id,
             target_sequence, depends_on_event_id, rationale, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
        )
        .run(
          eventId,
          libraryId,
          groupId,
          type,
          status,
          reason,
          sourceId,
          seqOf(sourceId),
          targetId,
          targetId ? seqOf(targetId) : null,
          rationale,
          now,
        );
    };
    // ① H+A 组：目标为可见成员（旧实现回真编号泄露角色）；② A+B+H 组：存量自由文本
    // topic/rationale 含隐藏材料衍生描述，存储状态 stale 由 H 引起。
    insertGroup(
      "eg_ha_residue_test",
      "隐藏H材料的衍生主题",
      "含隐藏H材料的衍生理由",
      "needs_review",
      "",
      retestEv,
      [retestEv, hEv],
    );
    insertGroup(
      "eg_abh_recompute_test",
      "隐藏H专属推断文本主题",
      "含隐藏H的衍生理由",
      "needs_review",
      `EVIDENCE_GROUP_SOURCE_CHANGED:hash:${hId}`,
      hEv,
      [dEv, retestEv, hEv],
    );
    insertEvent(
      "ee_h_stale_test",
      "eg_abh_recompute_test",
      "supplemented",
      "stale",
      `EVIDENCE_EVENT_SOURCE_CHANGED:hash:${hId}`,
      hEv,
      retestEv,
      "H 事件衍生理由文本",
    );
    insertEvent(
      "ee_d_review_test",
      "eg_abh_recompute_test",
      "supplemented",
      "needs_review",
      "EVIDENCE_EVENT_ORDER_MISSING",
      dEv,
      retestEv,
      "",
    );
    const bobAuth = {
      kind: "user",
      account_id: "bob",
      user_id: bobUserId,
      system_role: "contributor",
      steward_domain_ids: [],
    } as const;
    const bobPack1 = services.evidencePack.getPack(bobAuth, retestId);
    const bobJson1 = JSON.stringify(bobPack1);
    const bobGroupIds = bobPack1.groups.map((group) => group.group_id);
    // 残留吸收：H+A 已过滤组（锚位已被基线组带出）不投影——组数不变、无重复「所选原段」行。
    expect(bobGroupIds).not.toContain("eg_ha_residue_test");
    expect(bobGroupIds).toContain("eg_abh_recompute_test");
    // 正控保留：A+B+H 过滤后 A+D 可读者照常投影（不抹掉全部合格材料）。
    const recomputeGroup = bobPack1.groups.find(
      (group) => group.group_id === "eg_abh_recompute_test",
    )!;
    expect(recomputeGroup.members.map((member) => member.document_id).sort()).toEqual(
      [dId, retestId].sort(),
    );
    // 重算：主题来自可见成员共同短语，隐藏衍生描述、理由、状态原因与目标角色零外泄。
    expect(recomputeGroup.topic).toBe("排练厅打印两张票");
    expect(recomputeGroup.rationale).toBe("");
    expect(recomputeGroup.status).toBe("needs_review");
    expect(recomputeGroup.status_reason).toBe("");
    expect(recomputeGroup.target_ref).toBe("");
    const bobEventIds = bobPack1.events.map((event) => event.event_id);
    expect(bobEventIds).toContain("ee_d_review_test");
    expect(bobEventIds).not.toContain("ee_h_stale_test");
    expect(bobPack1.events.find((event) => event.event_id === "ee_d_review_test")!.rationale).toBe(
      "",
    );
    // 全响应零隐藏残留：无 H 文档 ID、路径片段与衍生描述。
    expect(bobJson1).not.toContain(hId);
    expect(bobJson1).not.toContain("隐藏H");
    expect(bobJson1).not.toContain("隐藏H专属推断文本主题");
    expect(bobJson1).not.toContain("含隐藏H的衍生理由");
    expect(bobJson1).not.toContain(hEv);
    expect(bobJson1).not.toContain("H 事件衍生理由文本");
    // 只改 H（额外组 needs_review→stale）：bob 包逐字段不变（generated_at 除外）。
    services.collab.db
      .prepare(
        "UPDATE evidence_groups SET status = 'stale', status_reason = ? WHERE group_id IN ('eg_ha_residue_test','eg_abh_recompute_test')",
      )
      .run(`EVIDENCE_GROUP_SOURCE_CHANGED:hash:${hId}`);
    const bobPack2 = services.evidencePack.getPack(bobAuth, retestId);
    const strip = (pack: unknown) =>
      JSON.parse(JSON.stringify(pack), (key, value) =>
        key === "generated_at" ? undefined : value,
      );
    expect(strip(bobPack2)).toEqual(strip(bobPack1));
    // 正控（本人）：全可见时组照常投影真实目标编号、存储主题理由与含 H 事件（H 的
    // stale 事件保留），过滤绝不抹掉合格材料。
    const ownerPack = services.evidencePack.getPack(LOCAL_OWNER_AUTH_CONTEXT, retestId);
    const ownerResidue = ownerPack.groups.find((group) => group.group_id === "eg_ha_residue_test")!;
    expect(ownerResidue.target_ref).toBe(retestEv);
    expect(ownerResidue.topic).toBe("隐藏H材料的衍生主题");
    const ownerRecompute = ownerPack.groups.find(
      (group) => group.group_id === "eg_abh_recompute_test",
    )!;
    expect(ownerRecompute.topic).toBe("隐藏H专属推断文本主题");
    // 复核回归：同可见成员 {dEv, retestEv} 既有先插入的降级组 eg_abh_recompute_test，又有后插入的
    // 全可见组 eg_ab_full_test；对 bob 必须保留非降级全可见组的真实主题与目标编号（零遍历序侧信号）。
    insertGroup("eg_ab_full_test", "全可见真实主题", "全可见真实理由", "valid", "", retestEv, [
      dEv,
      retestEv,
    ]);
    const bobPack3 = services.evidencePack.getPack(bobAuth, retestId);
    const abGroup = bobPack3.groups.find((group) => group.group_id === "eg_ab_full_test");
    expect(abGroup).toBeDefined();
    expect(abGroup?.topic).toBe("全可见真实主题");
    expect(abGroup?.target_ref).toBe(retestEv);
    expect(bobPack3.groups.some((group) => group.group_id === "eg_abh_recompute_test")).toBe(false);
    expect(ownerRecompute.status).toBe("stale");
    expect(ownerPack.events.map((event) => event.event_id)).toContain("ee_h_stale_test");
  });

  it("依赖待核不反推隐藏成员：TARGET_UNBINDABLE 仅固定令牌，零隐藏组引用（返修第 4 项）", async () => {
    const { services } = await seedOrganizedVault();
    const retestId = documentIdByPath(services, "东馆/复验.md");
    const inspectionId = documentIdByPath(services, "东馆/巡检.md");
    const libraryId = (
      services.collab.db.prepare("SELECT library_id AS id FROM source_versions LIMIT 1").get() as {
        id: string;
      }
    ).id;
    const evidenceIdOf = (documentId: string) =>
      (
        services.collab.db
          .prepare(
            "SELECT evidence_id AS id FROM evidence_records WHERE document_id = ? ORDER BY source_sequence DESC LIMIT 1",
          )
          .get(documentId) as { id: string }
      ).id;
    const seqOf = (memberId: string) =>
      (
        services.collab.db
          .prepare("SELECT source_sequence AS seq FROM evidence_records WHERE evidence_id = ?")
          .get(memberId) as { seq: number }
      ).seq;
    const baselineGroupId = (
      services.collab.db
        .prepare("SELECT group_id AS id FROM evidence_groups WHERE library_id = ? LIMIT 1")
        .get(libraryId) as { id: string }
    ).id;
    // 依赖未定保守待核（fix3b B）：跨组唯一前序不可绑定——固定机器令牌，无任何编号后缀；
    // depends_on 保持空，绝不借待核状态外泄不可见成员或隐藏组引用。
    services.collab.db
      .prepare(
        `INSERT INTO evidence_events (event_id, library_id, group_id, event_type, status,
           status_reason, source_evidence_id, source_sequence, target_evidence_id,
           target_sequence, depends_on_event_id, rationale, created_at)
         VALUES ('ee_unbindable_test', ?, ?, 'supplemented', 'needs_review',
           'EVIDENCE_EVENT_TARGET_UNBINDABLE', ?, ?, ?, ?, NULL, '', ?)`,
      )
      .run(
        libraryId,
        baselineGroupId,
        evidenceIdOf(retestId),
        seqOf(evidenceIdOf(retestId)),
        evidenceIdOf(inspectionId),
        seqOf(evidenceIdOf(inspectionId)),
        new Date().toISOString(),
      );
    const pack = services.evidencePack.getPack(LOCAL_OWNER_AUTH_CONTEXT, retestId);
    const event = pack.events.find((item) => item.event_id === "ee_unbindable_test")!;
    expect(event.status).toBe("needs_review");
    expect(event.status_reason).toBe("EVIDENCE_EVENT_TARGET_UNBINDABLE");
    expect(event.depends_on_event_id).toBeNull();
    // 待核事件只归属包内可见组，源/目标均为可见成员，零隐藏组引用。
    expect(pack.groups.some((group) => group.group_id === event.group_id)).toBe(true);
    expect(JSON.stringify(pack)).not.toContain("eg_hidden");
  });

  it("作者归属变更（AC-R24-05）：认领与同值重试零误伤；撤权即失效且重授权不复活", async () => {
    const { app, services, cookie } = await seedOrganizedVault();
    await app.request("/api/org/sync", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({
        format: "json",
        payload: {
          users: [
            { external_ref: "u-b", name: "读者乙", department: "综合部", role_title: "成员" },
          ],
        },
      }),
    });
    const usersJson = (await (
      await app.request("/api/org/users", { headers: { cookie } })
    ).json()) as { users: Array<{ user_id: string; name: string }> };
    const bobUserId = usersJson.users.find((user) => user.name === "读者乙")!.user_id;
    // 取事件真实引用的文档（整理轮以变更起点作事件源，顺序不预设），对其作者作生命周期操作。
    const referencedDocId = (
      services.collab.db
        .prepare(
          `SELECT r.document_id AS document_id FROM evidence_events e
           JOIN evidence_records r ON r.library_id = e.library_id AND r.evidence_id = e.source_evidence_id
           WHERE e.status NOT IN ('stale', 'rejected') LIMIT 1`,
        )
        .get() as { document_id: string } | undefined
    )?.document_id;
    expect(referencedDocId).toBeDefined();
    const eventBefore = services.collab.db
      .prepare(
        "SELECT event_id, status FROM evidence_events WHERE status NOT IN ('stale','rejected')",
      )
      .get() as { event_id: string; status: string };
    expect(eventBefore.status).not.toBe("stale");
    const patchAuthor = (authorUserId: string | null) =>
      app.request(`/api/documents/${referencedDocId}/author`, {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({ author_user_id: authorUserId }),
      });
    // 认领（无主改有主，原可见读者无丢失）：结构有效事件不得误伤。
    expect((await patchAuthor(bobUserId)).status).toBe(200);
    expect(
      (
        services.collab.db
          .prepare("SELECT status FROM evidence_events WHERE event_id = ?")
          .get(eventBefore.event_id) as { status: string }
      ).status,
    ).not.toBe("stale");
    // 同值重试：保存同作者零副作用。
    expect((await patchAuthor(bobUserId)).status).toBe(200);
    expect(
      (
        services.collab.db
          .prepare("SELECT status FROM evidence_events WHERE event_id = ?")
          .get(eventBefore.event_id) as { status: string }
      ).status,
    ).not.toBe("stale");
    // 撤权（原归属读者失去可读性）：引用该文档的事件即时 stale 并留机器原因。
    expect((await patchAuthor(null)).status).toBe(200);
    const revoked = services.collab.db
      .prepare("SELECT status, status_reason FROM evidence_events WHERE event_id = ?")
      .get(eventBefore.event_id) as { status: string; status_reason: string };
    expect(revoked.status).toBe("stale");
    expect(revoked.status_reason).toContain("visibility_revoked");
    // 重新授权绝不复活旧判断；Owner 的包中该事件保持终态。
    expect((await patchAuthor(bobUserId)).status).toBe(200);
    const after = services.collab.db
      .prepare("SELECT status FROM evidence_events WHERE event_id = ?")
      .get(eventBefore.event_id) as { status: string };
    expect(after.status).toBe("stale");
    const anchoredDocId = [...services.store.listDocuments()].find(
      (item) => item.document.relative_path === "东馆/复验.md",
    )!.document.id;
    const pack = services.evidencePack.getPack(LOCAL_OWNER_AUTH_CONTEXT, anchoredDocId);
    expect(
      pack.events.every((event) => event.status === "stale" || event.status === "rejected"),
    ).toBe(true);
  });

  it("零组整理失败标记（UI-R9-01）：本人最近一次自动整理失败返 true，后续成功回 false，非本人恒 false", async () => {
    const { app, services, cookie } = await seedOrganizedVault();
    const docId = documentIdByPath(services, "东馆/复验.md");
    const fetchPack = async (headers?: Record<string, string>) => {
      const res = await app.request(`/api/documents/${docId}/evidence-pack`, { headers });
      expect(res.status).toBe(200);
      return (await res.json()) as { pack: unknown; organize_failed: boolean };
    };
    // 初始无失败运行记录 → false。
    expect((await fetchPack({ cookie })).organize_failed).toBe(false);
    // 使用相对当前时间往后偏移的时间戳，确保必晚于 seedOrganizedVault 的真实运行记录（防跨时区/跨日时钟漂移）。
    const baseMs = Date.now();
    // 记录一次覆盖当前文档的自动整理失败运行 → 本人返 true，非本人恒 false。
    services.store.insertAiRun({
      run_id: "run-organize-fail-1",
      idempotency_key: "evidence-organize-job-fail-1",
      task_type: "discovery",
      status: "failed",
      scope_doc_ids: [docId],
      doc_hashes: {},
      pii_redacted_count: 0,
      pii_skipped_count: 0,
      filtered_hallucination_count: 0,
      error_message: "1 份输入整理失败：整理作业执行异常",
      job_id: "job-fail-1",
      started_at: new Date(baseMs + 60_000).toISOString(),
      finished_at: new Date(baseMs + 61_000).toISOString(),
    });
    expect((await fetchPack({ cookie })).organize_failed).toBe(true);
    const contribAuth = {
      kind: "user" as const,
      account_id: "contrib-1",
      user_id: "contrib-1",
      system_role: "contributor" as const,
      steward_domain_ids: [],
    };
    expect(services.evidencePack.isOrganizeFailed(contribAuth, docId)).toBe(false);
    // 后续一次覆盖当前文档的自动整理成功 → 恢复 false。
    services.store.insertAiRun({
      run_id: "run-organize-ok-2",
      idempotency_key: "evidence-organize-job-ok-2",
      task_type: "discovery",
      status: "completed",
      scope_doc_ids: [docId],
      doc_hashes: {},
      pii_redacted_count: 0,
      pii_skipped_count: 0,
      filtered_hallucination_count: 0,
      error_message: null,
      job_id: "job-ok-2",
      started_at: new Date(baseMs + 120_000).toISOString(),
      finished_at: new Date(baseMs + 121_000).toISOString(),
    });
    expect((await fetchPack({ cookie })).organize_failed).toBe(false);
  });

  it("走查硬伤回归（UI-R24-03/04）：完整可见基线组返 valid；改写后不足两条撤组、存活≥2条返 stale", async () => {
    const { vaultRealDir, app, services, cookie } = await seedOrganizedVault();
    const inspectionId = documentIdByPath(services, "东馆/巡检.md");
    const retestId = documentIdByPath(services, "东馆/复验.md");
    // ① 真实管线成组（事件为 observed / structurally_valid）：读侧投影状态须为 valid（「可查看原句」）。
    const initialPack = services.evidencePack.getPack(LOCAL_OWNER_AUTH_CONTEXT, inspectionId);
    expect(initialPack.groups.length).toBeGreaterThan(0);
    expect(initialPack.groups[0]?.status).toBe("valid");

    // 补充第三篇同项目文档，构造 3 成员组验证「改写 1 篇后存活 ≥ 2 条 → stale」。
    fs.writeFileSync(
      path.join(vaultRealDir, "东馆", "补记.md"),
      "---\nproject: 东馆\n---\n排练厅打印两张票，补记确认已稳定。\n",
    );
    await scan(app, cookie);
    const noteId = documentIdByPath(services, "东馆/补记.md");
    const evOf = (docId: string) =>
      services.collab.db
        .prepare(
          "SELECT evidence_id, source_sequence FROM evidence_records WHERE document_id = ? LIMIT 1",
        )
        .get(docId) as { evidence_id: string; source_sequence: number };
    const ev1 = evOf(inspectionId);
    const ev2 = evOf(retestId);
    const ev3 = evOf(noteId);
    const now = new Date().toISOString();
    // 清理原 2 成员基线组，单独构造 3 成员组验证「改写 1 篇后存活 ≥ 2 条 → stale」（避免与原 2 成员全可见组同集合去重）。
    services.collab.db.prepare("DELETE FROM evidence_events").run();
    services.collab.db.prepare("DELETE FROM evidence_group_members").run();
    services.collab.db.prepare("DELETE FROM evidence_groups").run();
    services.collab.db
      .prepare(
        "INSERT INTO evidence_groups (group_id, library_id, topic, target_ref, rationale, status, status_reason, analysis_status, analysis_reason, model_id, prompt_ver, input_set_hash, output_ver, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        "eg_three_member_stale",
        initialPack.library_id,
        "排练厅打印两张票",
        ev2.evidence_id,
        "三篇同题",
        "needs_review",
        "",
        "analyzed",
        "",
        "m",
        "p",
        "h3",
        "v1",
        now,
        now,
      );
    for (const ev of [ev1, ev2, ev3]) {
      services.collab.db
        .prepare(
          "INSERT INTO evidence_group_members (group_id, library_id, evidence_id) VALUES (?, ?, ?)",
        )
        .run("eg_three_member_stale", initialPack.library_id, ev.evidence_id);
    }
    // 改写《补记》并扫盘：3 成员组剩余 2 条可见有效成员 → 必须保留组且状态为 stale（「原文已变化」）。
    fs.writeFileSync(
      path.join(vaultRealDir, "东馆", "补记.md"),
      "---\nproject: 东馆\n---\n补记已改写为其他内容。\n",
    );
    await scan(app, cookie);
    const afterThirdChanged = services.evidencePack.getPack(LOCAL_OWNER_AUTH_CONTEXT, inspectionId);
    const threeGroup = afterThirdChanged.groups.find((g) => g.group_id === "eg_three_member_stale");
    expect(threeGroup).toBeDefined();
    expect(threeGroup?.members.length).toBe(2);
    expect(threeGroup?.status).toBe("stale");

    // ② 再改写《复验》并扫盘：所有组剩余有效成员均不足 2 条 → 按 UI-R24-04 撤组，绝不把单段当对照。
    fs.writeFileSync(
      path.join(vaultRealDir, "东馆", "复验.md"),
      "---\nproject: 东馆\n---\n复验已改写为完全不同的段落。\n",
    );
    await scan(app, cookie);
    const afterSecondChanged = services.evidencePack.getPack(
      LOCAL_OWNER_AUTH_CONTEXT,
      inspectionId,
    );
    expect(afterSecondChanged.groups).toEqual([]);
  });

  it("E3/E4 删除场景回归（UI-R24-03/04）：删除成员文档后 3 成员组返 stale、2 成员组撤组不剩单段", async () => {
    const { vaultRealDir, app, services, cookie } = await seedOrganizedVault();
    const inspectionId = documentIdByPath(services, "东馆/巡检.md");
    const retestId = documentIdByPath(services, "东馆/复验.md");
    const notePath = path.join(vaultRealDir, "东馆", "待删补记.md");
    fs.writeFileSync(notePath, "---\nproject: 东馆\n---\n排练厅打印两张票，待删补记。\n");
    await scan(app, cookie);
    const noteId = documentIdByPath(services, "东馆/待删补记.md");
    const evOf = (docId: string) =>
      services.collab.db
        .prepare("SELECT evidence_id FROM evidence_records WHERE document_id = ? LIMIT 1")
        .get(docId) as { evidence_id: string };
    const ev1 = evOf(inspectionId);
    const ev2 = evOf(retestId);
    const ev3 = evOf(noteId);
    const libId = services.evidencePack.getPack(LOCAL_OWNER_AUTH_CONTEXT, inspectionId).library_id;
    const now = new Date().toISOString();
    services.collab.db.prepare("DELETE FROM evidence_events").run();
    services.collab.db.prepare("DELETE FROM evidence_group_members").run();
    services.collab.db.prepare("DELETE FROM evidence_groups").run();
    services.collab.db
      .prepare(
        "INSERT INTO evidence_groups (group_id, library_id, topic, target_ref, rationale, status, status_reason, analysis_status, analysis_reason, model_id, prompt_ver, input_set_hash, output_ver, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        "eg_three_member_delete",
        libId,
        "排练厅打印两张票",
        ev2.evidence_id,
        "三篇同题",
        "needs_review",
        "",
        "analyzed",
        "",
        "m",
        "p",
        "hd3",
        "v1",
        now,
        now,
      );
    for (const ev of [ev1, ev2, ev3]) {
      services.collab.db
        .prepare(
          "INSERT INTO evidence_group_members (group_id, library_id, evidence_id) VALUES (?, ?, ?)",
        )
        .run("eg_three_member_delete", libId, ev.evidence_id);
    }
    // 删除《待删补记》并扫盘：3 成员组剩余 2 条有效成员 → 必须保留组且状态为 stale（「原文已变化」）。
    fs.rmSync(notePath, { force: true });
    await scan(app, cookie);
    const afterFirstDelete = services.evidencePack.getPack(LOCAL_OWNER_AUTH_CONTEXT, inspectionId);
    const groupAfterDelete = afterFirstDelete.groups.find(
      (g) => g.group_id === "eg_three_member_delete",
    );
    expect(groupAfterDelete).toBeDefined();
    expect(groupAfterDelete?.members.length).toBe(2);
    expect(groupAfterDelete?.status).toBe("stale");

    // 再删除《复验》并扫盘：剩余有效成员不足 2 条 → 撤组空包，绝不剩当前段指向自己的一行。
    fs.rmSync(path.join(vaultRealDir, "东馆", "复验.md"), { force: true });
    await scan(app, cookie);
    const afterSecondDelete = services.evidencePack.getPack(LOCAL_OWNER_AUTH_CONTEXT, inspectionId);
    expect(afterSecondDelete.groups).toEqual([]);
  });
});
