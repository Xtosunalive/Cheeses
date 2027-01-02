import fs from "node:fs";
import path from "node:path";
import {
  API_PATHS,
  ContextLayerSummarySchema,
  LOCAL_OWNER_AUTH_CONTEXT,
  PendingConceptDetailResponseSchema,
  apiPathHelpers,
} from "@cheeses/shared";
import { afterEach, describe, expect, it } from "vitest";
import { closeSqliteHandlesInDir, createTempVault } from "../../../../../vitest.setup.js";
import { createApp } from "../../../src/app.js";
import { rmSyncWithRetry } from "../../../src/core/fs-retry.js";
import { VectorsSummaryOps } from "../../../src/core/vectors-summary-ops.js";
import { summaryPolicyHash } from "../../../src/domains/summary/summary-ondemand-pure.js";
import { SUMMARY_PROMPT_VERSION } from "../../../src/domains/summary/summary-pure.js";

const BOOTSTRAP_TOKEN = "v39-w3-summary-at-line-bootstrap";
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

async function setupRequiredSummaryApp() {
  const vault = createTempVault("cheeses-v39-w3-");
  const publicPath = path.join(vault.realDir, "open/guide.md");
  const privatePath = path.join(vault.realDir, "private/secret.md");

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

  await app.request(API_PATHS.ORG_SYNC, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: ownerCookie },
    body: JSON.stringify({
      format: "json",
      payload: [{ name: "Member One", employee_code: "E002" }],
    }),
  });
  const usersRes = await app.request(API_PATHS.ORG_USERS, {
    headers: { cookie: ownerCookie },
  });
  const usersJson = (await usersRes.json()) as {
    users: Array<{ user_id: string; name: string }>;
  };
  const ownerUserId = usersJson.users.find((u) => u.name === "Owner")!.user_id;
  const memberUserId = usersJson.users.find((u) => u.name === "Member One")!.user_id;

  await app.request(API_PATHS.ORG_ACCOUNTS, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: ownerCookie },
    body: JSON.stringify({
      user_id: memberUserId,
      username: "member1",
      password: "member-pass-123",
      system_role: "contributor",
    }),
  });
  const memberLoginRes = await app.request(API_PATHS.AUTH_LOGIN, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "member1", password: "member-pass-123" }),
  });
  const memberCookie = memberLoginRes.headers.get("set-cookie")?.split(";")[0] ?? "";

  fs.mkdirSync(path.dirname(publicPath), { recursive: true });
  fs.mkdirSync(path.dirname(privatePath), { recursive: true });
  fs.writeFileSync(
    publicPath,
    `---\nauthor: ${memberUserId}\n---\n\n# 公共指南\n\n第一段核心说明：这里记录了系统边界与关键流程。\n\n第二段未生成摘要。\n`,
    "utf8",
  );
  fs.writeFileSync(
    privatePath,
    `---\nauthor: ${ownerUserId}\n---\n\n# 私有文档\n\n私有正文内容，仅 Owner 可见。\n`,
    "utf8",
  );

  await app.request(API_PATHS.LIBRARY_SCAN, {
    method: "POST",
    headers: { cookie: ownerCookie },
  });

  const publicDocInitial = [...services.store.documentsById.values()].find(
    (d) => d.document.relative_path === "open/guide.md",
  )!;
  await app.request(
    API_PATHS.DOCUMENT_AUTHOR.replace(":id", encodeURIComponent(publicDocInitial.document.id)),
    {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({ author_user_id: memberUserId }),
    },
  );

  services.ai.updateAiModels({
    overrides: {
      chat: { base_url: "http://127.0.0.1:11434/v1", model: "qwen2.5:7b", api_key: "" },
    },
  });

  const publicDoc = [...services.store.documentsById.values()].find(
    (d) => d.document.relative_path === "open/guide.md",
  )!;
  const privateDoc = [...services.store.documentsById.values()].find(
    (d) => d.document.relative_path === "private/secret.md",
  )!;
  const passages = [...(services.store.passages?.iterateAll() ?? [])];
  const publicFirstPassage = passages.find(
    (p) => p.document_id === publicDoc.document.id && p.start_line <= 7 && p.end_line >= 7,
  )!;
  const privatePassage = passages.find(
    (p) => p.document_id === privateDoc.document.id && p.start_line <= 7 && p.end_line >= 7,
  )!;

  const summaryOps = new VectorsSummaryOps(services.vectors);
  const piiPolicyHash = summaryPolicyHash(
    services.localSecurity.getPiiConfig(),
    "http://127.0.0.1:11434/v1",
  );
  summaryOps.upsertSummary({
    passageId: publicFirstPassage.passage_id,
    documentId: publicDoc.document.id,
    contentHash: publicDoc.document.content_hash,
    passageHash: publicFirstPassage.passage_hash,
    startLine: publicFirstPassage.start_line,
    endLine: publicFirstPassage.end_line,
    modelId: "qwen2.5:7b",
    promptVer: SUMMARY_PROMPT_VERSION,
    piiPolicyHash,
    l0Text: "公共指南 L0 摘要：系统边界与关键流程",
    l1Facts: ["事实 1"],
    status: "ready",
  });
  summaryOps.upsertSummary({
    passageId: privatePassage.passage_id,
    documentId: privateDoc.document.id,
    contentHash: privateDoc.document.content_hash,
    passageHash: privatePassage.passage_hash,
    startLine: privatePassage.start_line,
    endLine: privatePassage.end_line,
    modelId: "qwen2.5:7b",
    promptVer: SUMMARY_PROMPT_VERSION,
    piiPolicyHash,
    l0Text: "私有文档 L0 摘要：不应泄露给非作者",
    l1Facts: ["私有事实"],
    status: "ready",
  });

  return {
    app,
    services,
    vault,
    ownerCookie,
    memberCookie,
    publicDocId: publicDoc.document.id,
    publicFirstPassage,
    summaryOps,
    publicRelPath: publicDoc.document.relative_path,
    publicContentHash: publicDoc.document.content_hash,
    privateDocId: privateDoc.document.id,
    privateRelPath: privateDoc.document.relative_path,
    privateContentHash: privateDoc.document.content_hash,
    publicPath,
  };
}

describe("v3.9 W3 summary-at-line & pending draft_summary L0 prefill", () => {
  it("handles GET /api/documents/:id/summary-at-line across ready, not_generated, no_match, drift, excluded, unauthorized, and 422", async () => {
    const { app, services, ownerCookie, memberCookie, publicDocId, privateDocId, publicPath } =
      await setupRequiredSummaryApp();

    // 1. Ready L0 at line 7 (zero LLM calls)
    const readyRes = await app.request(
      `${apiPathHelpers.documentSummaryAtLine(publicDocId)}?line=7`,
      { headers: { cookie: memberCookie } },
    );
    expect(readyRes.status).toBe(200);
    const readyPayload = ContextLayerSummarySchema.parse(await readyRes.json());
    expect(readyPayload.status).toBe("ready");
    expect(readyPayload.l0).toBe("公共指南 L0 摘要：系统边界与关键流程");
    expect(readyPayload.l1_facts).toEqual([]);

    // 2. Passage exists without summary -> not_generated (or no_match if single passage; check line 9)
    const ungeneratedRes = await app.request(
      `${apiPathHelpers.documentSummaryAtLine(publicDocId)}?line=9`,
      { headers: { cookie: memberCookie } },
    );
    expect(ungeneratedRes.status).toBe(200);
    const ungeneratedPayload = ContextLayerSummarySchema.parse(await ungeneratedRes.json());
    expect(["not_generated", "no_match"]).toContain(ungeneratedPayload.status);
    expect(ungeneratedPayload.l0).toBeNull();

    // 3. Invalid line query -> 422
    const badLineZero = await app.request(
      `${apiPathHelpers.documentSummaryAtLine(publicDocId)}?line=0`,
      { headers: { cookie: memberCookie } },
    );
    expect(badLineZero.status).toBe(422);
    const badLineNaN = await app.request(
      `${apiPathHelpers.documentSummaryAtLine(publicDocId)}?line=abc`,
      { headers: { cookie: memberCookie } },
    );
    expect(badLineNaN.status).toBe(422);

    // Baseline: non-existent document -> empty no_match with empty passage_id
    const missingDocRes = await app.request(
      `${apiPathHelpers.documentSummaryAtLine("00000000-0000-4000-8000-000000000000")}?line=7`,
      { headers: { cookie: memberCookie } },
    );
    expect(missingDocRes.status).toBe(200);
    const missingDocPayload = ContextLayerSummarySchema.parse(await missingDocRes.json());
    expect(missingDocPayload.status).toBe("no_match");
    expect(missingDocPayload.passage_id).toBe("");

    // 4. Unauthorized member accessing owner's private doc -> field-for-field identical to non-existent doc (no passage_id leak)
    const unauthPrivateRes = await app.request(
      `${apiPathHelpers.documentSummaryAtLine(privateDocId)}?line=7`,
      { headers: { cookie: memberCookie } },
    );
    expect(unauthPrivateRes.status).toBe(200);
    const unauthPrivatePayload = ContextLayerSummarySchema.parse(await unauthPrivateRes.json());
    expect(unauthPrivatePayload).toEqual(missingDocPayload);

    // Owner can read private doc L0
    const ownerPrivateRes = await app.request(
      `${apiPathHelpers.documentSummaryAtLine(privateDocId)}?line=7`,
      { headers: { cookie: ownerCookie } },
    );
    expect(ownerPrivateRes.status).toBe(200);
    expect(ContextLayerSummarySchema.parse(await ownerPrivateRes.json()).status).toBe("ready");

    // 5. Source file drift -> field-for-field identical to non-existent doc
    const originalContent = fs.readFileSync(publicPath, "utf8");
    fs.writeFileSync(publicPath, `${originalContent}\n额外漂移内容\n`, "utf8");
    const driftedRes = await app.request(
      `${apiPathHelpers.documentSummaryAtLine(publicDocId)}?line=7`,
      { headers: { cookie: ownerCookie } },
    );
    expect(driftedRes.status).toBe(200);
    expect(ContextLayerSummarySchema.parse(await driftedRes.json())).toEqual(missingDocPayload);

    // 6. Excluded directory -> field-for-field identical to non-existent doc (no passage_id leak)
    await services.ontology.addIgnorePath({ source_root: "default", path_prefix: "private" });
    const excludedRes = await app.request(
      `${apiPathHelpers.documentSummaryAtLine(privateDocId)}?line=7`,
      { headers: { cookie: ownerCookie } },
    );
    expect(excludedRes.status).toBe(200);
    expect(ContextLayerSummarySchema.parse(await excludedRes.json())).toEqual(missingDocPayload);
  });

  it("prefills pending concept draft_summary & ready_to_confirm from ready L0 without persisting to pending_concepts, and supports list + batch-confirm", async () => {
    const {
      app,
      services,
      ownerCookie,
      memberCookie,
      publicDocId,
      publicRelPath,
      publicContentHash,
      privateDocId,
      privateRelPath,
      privateContentHash,
      publicPath,
    } = await setupRequiredSummaryApp();

    // Create pending concept without draft_summary on public doc line 7
    const stashRes = await app.request(API_PATHS.CONCEPTS_PENDING, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({
        name: "边界流程候选",
        evidence: {
          document_id: publicDocId,
          relative_path: publicRelPath,
          content_hash: publicContentHash,
          locator: "L7",
          excerpt: "第一段核心说明：这里记录了系统边界与关键流程。",
        },
      }),
    });
    expect(stashRes.status).toBe(200);
    const { pending } = (await stashRes.json()) as { pending: { pending_key: string } };

    // 1. GET pending detail -> draft_summary prefilled, ready_to_confirm is true, not persisted
    const detailRes = await app.request(
      API_PATHS.CONCEPT_PENDING_BY_KEY.replace(
        ":pending_key",
        encodeURIComponent(pending.pending_key),
      ),
      { headers: { cookie: ownerCookie } },
    );
    expect(detailRes.status).toBe(200);
    const detail = PendingConceptDetailResponseSchema.parse(await detailRes.json());
    expect(detail.draft_summary).toBe("公共指南 L0 摘要：系统边界与关键流程");
    expect(detail.ready_to_confirm).toBe(true);
    expect(services.store.getPendingConcept(pending.pending_key)?.draft_summary ?? "").toBe("");

    // 2. GET /api/concepts?status=pending -> list card reflects ready_to_confirm: true
    const listRes = await app.request(`${API_PATHS.CONCEPTS}?status=pending`, {
      headers: { cookie: ownerCookie },
    });
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as {
      items: Array<{ pending_key?: string; ready_to_confirm?: boolean }>;
    };
    expect(
      listBody.items.find((item) => item.pending_key === pending.pending_key)?.ready_to_confirm,
    ).toBe(true);

    // 3. Stash a second pending concept on the same cached L0 line and batch-confirm it
    const stashBatchRes = await app.request(API_PATHS.CONCEPTS_PENDING, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({
        name: "批量确认L0候选",
        evidence: {
          document_id: publicDocId,
          relative_path: publicRelPath,
          content_hash: publicContentHash,
          locator: "L7",
          excerpt: "第一段核心说明：这里记录了系统边界与关键流程。",
        },
      }),
    });
    expect(stashBatchRes.status).toBe(200);
    const { pending: batchPending } = (await stashBatchRes.json()) as {
      pending: { pending_key: string };
    };
    const batchRes = await app.request(API_PATHS.CONCEPTS_BATCH_CONFIRM, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({ pending_keys: [batchPending.pending_key] }),
    });
    expect(batchRes.status).toBe(200);
    const batchBody = (await batchRes.json()) as {
      confirmed: Array<{ pending_key: string; concept_id: string }>;
      skipped: Array<{ pending_key: string; reason: string }>;
    };
    expect(batchBody.skipped).toEqual([]);
    expect(batchBody.confirmed).toHaveLength(1);
    const confirmedId = batchBody.confirmed[0]?.concept_id;
    expect(confirmedId).toBeTruthy();
    const confirmedConcept = confirmedId ? services.store.getConceptById(confirmedId) : undefined;
    expect(confirmedConcept?.concept.summary).toBe("公共指南 L0 摘要：系统边界与关键流程");

    // Existing draft_summary is never overwritten
    const stashWithDraftRes = await app.request(API_PATHS.CONCEPTS_PENDING, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({
        name: "已有草稿候选",
        evidence: {
          document_id: publicDocId,
          relative_path: publicRelPath,
          content_hash: publicContentHash,
          locator: "L7",
          excerpt: "第一段核心说明：这里记录了系统边界与关键流程。",
        },
      }),
    });
    expect(stashWithDraftRes.status).toBe(200);
    const { pending: pendingWithDraft } = (await stashWithDraftRes.json()) as {
      pending: { pending_key: string };
    };
    const storedWithDraft = services.store.getPendingConcept(pendingWithDraft.pending_key)!;
    services.store.upsertPendingConcept({
      ...storedWithDraft,
      draft_summary: "用户手写草稿",
    });
    const detailWithDraftRes = await app.request(
      API_PATHS.CONCEPT_PENDING_BY_KEY.replace(
        ":pending_key",
        encodeURIComponent(pendingWithDraft.pending_key),
      ),
      { headers: { cookie: ownerCookie } },
    );
    expect(detailWithDraftRes.status).toBe(200);
    const detailWithDraft = PendingConceptDetailResponseSchema.parse(
      await detailWithDraftRes.json(),
    );
    expect(detailWithDraft.draft_summary).toBe("用户手写草稿");

    // Private doc evidence is invisible to member -> no prefill for member
    const privateStashRes = await app.request(API_PATHS.CONCEPTS_PENDING, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({
        name: "私有候选",
        evidence: {
          document_id: privateDocId,
          relative_path: privateRelPath,
          content_hash: privateContentHash,
          locator: "L7",
          excerpt: "私有正文内容，仅 Owner 可见。",
        },
      }),
    });
    expect(privateStashRes.status).toBe(200);
    const { pending: privatePending } = (await privateStashRes.json()) as {
      pending: { pending_key: string };
    };
    const memberPrivateRes = await app.request(
      API_PATHS.CONCEPT_PENDING_BY_KEY.replace(
        ":pending_key",
        encodeURIComponent(privatePending.pending_key),
      ),
      { headers: { cookie: memberCookie } },
    );
    expect(memberPrivateRes.status).toBe(404);

    // Drifted source (L0 cache miss) -> falls back to excerpt first sentence without persisting to pending_concepts
    fs.appendFileSync(publicPath, "\n漂移\n", "utf8");
    const driftedDetailRes = await app.request(
      API_PATHS.CONCEPT_PENDING_BY_KEY.replace(
        ":pending_key",
        encodeURIComponent(pending.pending_key),
      ),
      { headers: { cookie: ownerCookie } },
    );
    expect(driftedDetailRes.status).toBe(200);
    const driftedDetail = PendingConceptDetailResponseSchema.parse(await driftedDetailRes.json());
    expect(driftedDetail.draft_summary).toBe("第一段核心说明：这里记录了系统边界与关键流程。");
    expect(driftedDetail.ready_to_confirm).toBe(true);
    expect(services.store.getPendingConcept(pending.pending_key)?.draft_summary ?? "").toBe("");
  });
});

it("reports stale document summaries from the real passage cache", async () => {
  const { app, services, ownerCookie, publicFirstPassage, summaryOps } =
    await setupRequiredSummaryApp();
  const piiPolicyHash = summaryPolicyHash(
    services.localSecurity.getPiiConfig(),
    "http://127.0.0.1:11434/v1",
  );
  const activePassages = new Map(
    Array.from(services.store.passages?.iterateAll() ?? [], (passage) => [
      passage.passage_id,
      {
        contentHash:
          services.store.getDocumentById(passage.document_id)?.document.content_hash ?? "",
        passageHash: passage.passage_hash,
      },
    ]),
  );

  expect(
    summaryOps.countStaleDocumentSummaries(
      "qwen2.5:7b",
      SUMMARY_PROMPT_VERSION,
      piiPolicyHash,
      activePassages,
    ),
  ).toBe(0);

  services.vectors.db
    .prepare("UPDATE passage_summaries SET content_hash = ?, passage_hash = ? WHERE passage_id = ?")
    .run("old-content-hash", "old-passage-hash", publicFirstPassage.passage_id);

  const status: { stale_summary_docs_count?: number } = services.ai.getStatus();
  const res = await app.request(API_PATHS.AI_STATUS, { headers: { cookie: ownerCookie } });
  expect(res.status).toBe(200);
  expect(status.stale_summary_docs_count).toBe(1);
  expect(
    summaryOps.countStaleDocumentSummaries(
      "qwen2.5:7b",
      SUMMARY_PROMPT_VERSION,
      piiPolicyHash,
      activePassages,
    ),
  ).toBe(1);
});
