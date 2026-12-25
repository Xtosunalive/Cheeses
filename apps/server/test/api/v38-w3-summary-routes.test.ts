import fs from "node:fs";
import path from "node:path";
import {
  API_PATHS,
  ContextLayerSummarySchema,
  SummaryConsentViewSchema,
  SummaryQueueStatusSchema,
  TriggerSummaryQueueResponseSchema,
} from "@cheeses/shared";
import { afterEach, describe, expect, it } from "vitest";
import { closeSqliteHandlesInDir, createTempVault } from "../../../../vitest.setup.js";
import { createApp } from "../../src/app.js";
import { rmSyncWithRetry } from "../../src/core/fs-retry.js";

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
      services.summaryQueue.dispose();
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

  return { app, services, ownerCookie, memberCookie, passageId: passage.passage_id };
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
    expect(parsed.status).toBe("unauthorized");
    expect(parsed.l2_excerpt).toContain("first passage line.");
  });

  it("enforces Rule 9 owner-only on consent and queue routes and accepts empty optional JSON bodies", async () => {
    const { app, ownerCookie, memberCookie } = await setupRequiredApp();

    const ownerOnlyEndpoints: Array<{ method: "GET" | "POST"; path: string }> = [
      { method: "GET", path: API_PATHS.SETTINGS_SUMMARY_CONSENT },
      { method: "POST", path: API_PATHS.SETTINGS_SUMMARY_CONSENT_ENABLE },
      { method: "POST", path: API_PATHS.SETTINGS_SUMMARY_CONSENT_DISABLE },
      { method: "GET", path: API_PATHS.SUMMARY_QUEUE_STATUS },
      { method: "POST", path: API_PATHS.SUMMARY_QUEUE_RUN },
      { method: "POST", path: API_PATHS.SUMMARY_QUEUE_RETRY },
      { method: "POST", path: API_PATHS.SUMMARY_QUEUE_PAUSE },
    ];

    for (const ep of ownerOnlyEndpoints) {
      const unauth = await app.request(ep.path, { method: ep.method });
      expect(unauth.status).toBe(401);

      const memberRes = await app.request(ep.path, {
        method: ep.method,
        headers: { cookie: memberCookie },
      });
      expect(memberRes.status).toBe(403);
    }

    const consentRes = await app.request(API_PATHS.SETTINGS_SUMMARY_CONSENT, {
      headers: { cookie: ownerCookie },
    });
    expect(consentRes.status).toBe(200);
    expect(SummaryConsentViewSchema.parse(await consentRes.json()).enabled).toBe(false);

    const statusRes = await app.request(API_PATHS.SUMMARY_QUEUE_STATUS, {
      headers: { cookie: ownerCookie },
    });
    expect(statusRes.status).toBe(200);
    expect(SummaryQueueStatusSchema.parse(await statusRes.json()).state).toBe("idle");

    const runRes = await app.request(API_PATHS.SUMMARY_QUEUE_RUN, {
      method: "POST",
      headers: { cookie: ownerCookie },
    });
    expect(runRes.status).toBe(200);
    expect(TriggerSummaryQueueResponseSchema.parse(await runRes.json()).accepted).toBe(false);

    const retryRes = await app.request(API_PATHS.SUMMARY_QUEUE_RETRY, {
      method: "POST",
      headers: { cookie: ownerCookie },
    });
    expect(retryRes.status).toBe(200);
    expect(TriggerSummaryQueueResponseSchema.parse(await retryRes.json()).accepted).toBe(false);

    const pauseRes = await app.request(API_PATHS.SUMMARY_QUEUE_PAUSE, {
      method: "POST",
      headers: { cookie: ownerCookie },
    });
    expect(pauseRes.status).toBe(200);
    const pauseJson = TriggerSummaryQueueResponseSchema.parse(await pauseRes.json());
    expect(pauseJson.accepted).toBe(false);
    expect(pauseJson.reason).toBe("not_running");

    const disableRes = await app.request(API_PATHS.SETTINGS_SUMMARY_CONSENT_DISABLE, {
      method: "POST",
      headers: { cookie: ownerCookie },
    });
    expect(disableRes.status).toBe(200);
    expect(SummaryConsentViewSchema.parse(await disableRes.json()).enabled).toBe(false);
  });
});
