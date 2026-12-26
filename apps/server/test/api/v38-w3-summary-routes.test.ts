import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { API_PATHS, ContextLayerSummarySchema, apiPathHelpers } from "@cheeses/shared";
import { afterEach, describe, expect, it } from "vitest";
import { closeSqliteHandlesInDir, createTempVault } from "../../../../vitest.setup.js";
import { createApp } from "../../src/app.js";
import { rmSyncWithRetry } from "../../src/core/fs-retry.js";
import { VectorsSummaryOps } from "../../src/core/vectors-summary-ops.js";

const BOOTSTRAP_TOKEN = "v38-w3-summary-bootstrap";
const cleanups: Array<{ dir: string; close: () => void }> = [];

afterEach(() => {
  for (const item of cleanups.splice(0)) {
    try {
      item.close();
    } catch {
      // ignore
    }
    closeSqliteHandlesInDir(item.dir);
    rmSyncWithRetry(item.dir, { recursive: true, force: true });
  }
});

async function setupRequiredApp() {
  const vault = createTempVault("cheeses-w3-routes-");
  const notePath = path.join(vault.realDir, "notes/sample.md");

  const { app, services } = createApp({
    libraryRealDir: vault.realDir,
    authMode: "required",
    bootstrapToken: BOOTSTRAP_TOKEN,
    watcherEnabled: false,
  });
  cleanups.push({
    dir: vault.realDir,
    close: () => {
      services.embeddingQueue.dispose();
      (services.store as unknown as { close?: () => void }).close?.();
      services.collab.close();
    },
  });
  await services.system.initializeOnBoot();

  const bootRes = await app.request(API_PATHS.AUTH_BOOTSTRAP_OWNER, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      bootstrap_token: BOOTSTRAP_TOKEN,
      username: "owner1",
      password: "owner-pass-123",
      name: "Owner",
    }),
  });
  expect(bootRes.status).toBe(200);
  const ownerCookie = bootRes.headers.get("set-cookie")?.split(";")[0] ?? "";

  const syncRes = await app.request(API_PATHS.ORG_SYNC, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: ownerCookie },
    body: JSON.stringify({
      format: "json",
      payload: [{ name: "Member One", employee_code: "E002" }],
    }),
  });
  expect(syncRes.status).toBe(200);

  const usersRes = await app.request(API_PATHS.ORG_USERS, {
    headers: { cookie: ownerCookie },
  });
  expect(usersRes.status).toBe(200);
  const usersJson = (await usersRes.json()) as {
    users: Array<{ user_id: string; name: string }>;
  };
  const memberUserId = usersJson.users.find((u) => u.name === "Member One")!.user_id;

  const createMemberRes = await app.request(API_PATHS.ORG_ACCOUNTS, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: ownerCookie },
    body: JSON.stringify({
      user_id: memberUserId,
      username: "member1",
      password: "member-pass-123",
      system_role: "contributor",
    }),
  });
  expect(createMemberRes.status).toBe(200);

  const memberLoginRes = await app.request(API_PATHS.AUTH_LOGIN, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "member1", password: "member-pass-123" }),
  });
  expect(memberLoginRes.status).toBe(200);
  const memberCookie = memberLoginRes.headers.get("set-cookie")?.split(";")[0] ?? "";

  fs.mkdirSync(path.dirname(notePath), { recursive: true });
  fs.writeFileSync(
    notePath,
    `---\nauthor: ${memberUserId}\n---\n\n# sample\n\nfirst passage line.\n`,
    "utf8",
  );

  await app.request(API_PATHS.LIBRARY_SCAN, {
    method: "POST",
    headers: { cookie: ownerCookie },
  });

  const passages = [...(services.store.passages?.iterateAll() ?? [])];
  expect(passages.length).toBeGreaterThan(0);
  const passage = passages[0]!;

  const assignRes = await app.request(
    API_PATHS.DOCUMENT_AUTHOR.replace(":id", encodeURIComponent(passage.document_id)),
    {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({ author_user_id: memberUserId }),
    },
  );
  expect(assignRes.status).toBe(200);

  return {
    app,
    services,
    ownerCookie,
    memberCookie,
    passageId: passage.passage_id,
    documentId: passage.document_id,
  };
}

function startMockChatServer() {
  let hits = 0;
  const server = http.createServer((_req, res) => {
    hits += 1;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        model: "mock-chat",
        choices: [
          {
            message: {
              content: JSON.stringify({
                l0: `按需摘要第 ${hits} 次生成`,
                l1_facts: ["路由实测事实"],
              }),
            },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 12, completion_tokens: 8 },
      }),
    );
  });
  return {
    getHits: () => hits,
    listen: () =>
      new Promise<number>((resolve) => {
        server.listen(0, "127.0.0.1", () => {
          const addr = server.address();
          resolve(typeof addr === "object" && addr ? addr.port : 0);
        });
      }),
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}

describe("v3.8 W3 summary routes & Rule 9 auth", () => {
  it("allows reader auth on GET /api/passages/:id/summary and rejects unauthenticated", async () => {
    const { app, memberCookie, passageId } = await setupRequiredApp();

    const unauth = await app.request(
      API_PATHS.PASSAGE_SUMMARY.replace(":id", encodeURIComponent(passageId)),
    );
    expect(unauth.status).toBe(401);

    const readerRes = await app.request(
      `${API_PATHS.PASSAGE_SUMMARY.replace(":id", encodeURIComponent(passageId))}?detail_level=l2`,
      { headers: { cookie: memberCookie } },
    );
    expect(readerRes.status).toBe(200);
    const parsed = ContextLayerSummarySchema.parse(await readerRes.json());
    expect(parsed.passage_id).toBe(passageId);
    expect(parsed.status).toBe("not_generated");
    expect(parsed.l2_excerpt).toContain("first passage line.");
  });

  it("supports POST generate endpoints with auth, empty-body default, hash cache, force, and zero collab writes", async () => {
    const { app, services, ownerCookie, memberCookie, passageId, documentId } =
      await setupRequiredApp();
    const mockServer = startMockChatServer();
    const port = await mockServer.listen();
    cleanups.push({
      dir: path.join(services.config.libraryRealDir, ".nonexistent-noop"),
      close: () => {
        void mockServer.close();
      },
    });

    const generateUrl = API_PATHS.PASSAGE_SUMMARY_GENERATE.replace(
      ":id",
      encodeURIComponent(passageId),
    );
    const atLineGenerateUrl = apiPathHelpers.documentSummaryAtLineGenerate(documentId);

    const auditEntriesBefore = services.auditChain.verifyChain().total_entries;

    // 1. Unauthenticated -> 401
    expect((await app.request(generateUrl, { method: "POST" })).status).toBe(401);
    expect(
      (
        await app.request(atLineGenerateUrl, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ line: 7 }),
        })
      ).status,
    ).toBe(401);

    // 2. Chat unconfigured -> status: unauthorized (zero outbound)
    const unconfiguredRes = await app.request(generateUrl, {
      method: "POST",
      headers: { cookie: memberCookie },
    });
    expect(unconfiguredRes.status).toBe(200);
    expect(ContextLayerSummarySchema.parse(await unconfiguredRes.json()).status).toBe(
      "unauthorized",
    );
    expect(mockServer.getHits()).toBe(0);

    // 3. Configure local mock chat server -> empty body generates & caches
    services.ai.updateAiModels({
      overrides: {
        chat: { base_url: `http://127.0.0.1:${port}/v1`, model: "mock-chat", api_key: "" },
      },
    });
    const firstGen = await app.request(generateUrl, {
      method: "POST",
      headers: { cookie: memberCookie },
    });
    expect(firstGen.status).toBe(200);
    const firstPayload = ContextLayerSummarySchema.parse(await firstGen.json());
    expect(firstPayload.status).toBe("ready");
    expect(firstPayload.l0).toBe("按需摘要第 1 次生成");
    expect(mockServer.getHits()).toBe(1);

    // 4. Document summary-at-line/generate hits hash cache (0 new LLM calls)
    const atLineHit = await app.request(atLineGenerateUrl, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({ line: 7 }),
    });
    expect(atLineHit.status).toBe(200);
    const atLinePayload = ContextLayerSummarySchema.parse(await atLineHit.json());
    expect(atLinePayload.status).toBe("ready");
    expect(atLinePayload.l0).toBe("按需摘要第 1 次生成");
    expect(mockServer.getHits()).toBe(1);

    // 5. Force recompute -> triggers LLM call #2
    const forced = await app.request(atLineGenerateUrl, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({ line: 7, force: true }),
    });
    expect(forced.status).toBe(200);
    expect(ContextLayerSummarySchema.parse(await forced.json()).l0).toBe("按需摘要第 2 次生成");
    expect(mockServer.getHits()).toBe(2);

    // 6. Invalid payload -> 422
    const invalidRes = await app.request(atLineGenerateUrl, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({ line: 0 }),
    });
    expect(invalidRes.status).toBe(422);

    // 7. Excluded path -> no_match and cleans cache
    await services.ontology.addIgnorePath({ source_root: "default", path_prefix: "notes" });
    const excludedRes = await app.request(generateUrl, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({}),
    });
    expect(excludedRes.status).toBe(200);
    expect(ContextLayerSummarySchema.parse(await excludedRes.json()).status).toBe("no_match");
    const summaryOps = new VectorsSummaryOps(services.vectors);
    expect(summaryOps.getLatestSummaryForPassage(passageId)).toBeNull();

    // 8. Zero writes to hash_audit_entries from summary generation endpoints
    expect(services.auditChain.verifyChain().total_entries).toBe(auditEntriesBefore);
    await mockServer.close();
  });
});
