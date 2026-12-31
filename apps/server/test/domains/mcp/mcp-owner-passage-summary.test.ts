import fs from "node:fs";
import path from "node:path";
import {
  API_PATHS,
  MCP_TOOL_NOT_FOUND_MESSAGE,
  McpPassageContextOutputSchema,
  McpSearchPassagesOutputSchema,
  McpToolNotFoundSchema,
} from "@cheeses/shared";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { closeSqliteHandlesInDir, createTempVault } from "../../../../../vitest.setup.js";
import { createApp } from "../../../src/app.js";
import { rmSyncWithRetry } from "../../../src/core/fs-retry.js";
import { SqliteFtsReadModelStore } from "../../../src/core/sqlite-store.js";
import { VectorsSummaryOps } from "../../../src/core/vectors-summary-ops.js";
import { summaryPolicyHash } from "../../../src/domains/summary/summary-ondemand-pure.js";
import { SUMMARY_PROMPT_VERSION } from "../../../src/domains/summary/summary-pure.js";

const cleanups: Array<{ dir: string; close: () => Promise<void> | void }> = [];

afterEach(async () => {
  for (const item of cleanups.splice(0).reverse()) {
    await item.close();
    closeSqliteHandlesInDir(item.dir);
    rmSyncWithRetry(item.dir, { recursive: true, force: true });
  }
});

async function setupOwnerVault() {
  const vault = createTempVault("cheeses-owner-passage-summary-");
  fs.mkdirSync(path.join(vault.realDir, "open"), { recursive: true });
  fs.writeFileSync(
    path.join(vault.realDir, "open/guide.md"),
    [
      "# Open Guide",
      "",
      "owner summary needle has a ready L0 projection.",
      "",
      "The second paragraph stays isolated in the same document.",
      "",
    ].join("\n"),
    "utf8",
  );

  const { app, services } = createApp({
    libraryRealDir: vault.realDir,
    watcherEnabled: false,
    authMode: "required",
    bootstrapToken: "owner-summary-bootstrap-token",
  });
  await services.system.initializeOnBoot();
  const bootstrap = await app.request(API_PATHS.AUTH_BOOTSTRAP_OWNER, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      bootstrap_token: "owner-summary-bootstrap-token",
      username: "owner-summary",
      password: "OwnerPassword123!",
      name: "Owner Summary",
    }),
  });
  expect(bootstrap.status).toBe(200);
  const ownerCookie = bootstrap.headers.get("set-cookie")?.split(";")[0] ?? "";

  const scan = await app.request(API_PATHS.LIBRARY_SCAN, {
    method: "POST",
    headers: { cookie: ownerCookie },
  });
  expect(scan.status).toBe(200);
  const policy = await app.request(API_PATHS.SETTINGS_ACCESS_POLICY, {
    method: "PATCH",
    headers: { "content-type": "application/json", cookie: ownerCookie },
    body: JSON.stringify({
      passage_exposure: { enabled: true, allowed_dir_prefixes: ["open"] },
    }),
  });
  expect(policy.status).toBe(200);

  const server = services.mcp.buildToolServer("mcp_stdio");
  const client = new Client({ name: "owner-summary-test", version: "0.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  const mcp = {
    call: async (name: string, args: Record<string, unknown>) => {
      const result = (await client.callTool({ name, arguments: args })) as {
        structuredContent?: unknown;
      };
      return result.structuredContent;
    },
    close: () => client.close().then(() => server.close()),
  };
  cleanups.push({ dir: vault.realDir, close: mcp.close });
  cleanups.push({
    dir: vault.realDir,
    close: () => {
      services.embeddingQueue.dispose();
      if (services.store instanceof SqliteFtsReadModelStore) services.store.close();
      services.collab.close();
    },
  });

  services.ai.updateAiModels({
    overrides: {
      chat: { base_url: "http://127.0.0.1:11434/v1", model: "qwen2.5:7b", api_key: "" },
    },
  });
  const ownerId = services.collab.getPrimaryOwnerUserId();
  const document = services.store.getDocumentByRelPath("open/guide.md")!;
  const passage = services.store.passages?.listByDocumentRange(document.document.id, 3, 3)[0];
  expect(ownerId).toBeTypeOf("string");
  expect(document.document.author_user_id).toBe(ownerId);
  expect(document.document.author_locked).toBe(false);
  expect(passage).toBeDefined();
  new VectorsSummaryOps(services.vectors).upsertSummary({
    passageId: passage!.passage_id,
    documentId: document.document.id,
    contentHash: document.document.content_hash,
    passageHash: passage!.passage_hash,
    startLine: passage!.start_line,
    endLine: passage!.end_line,
    modelId: "qwen2.5:7b",
    promptVer: SUMMARY_PROMPT_VERSION,
    piiPolicyHash: summaryPolicyHash(
      services.localSecurity.getPiiConfig(),
      "http://127.0.0.1:11434/v1",
    ),
    l0Text: "授权 Owner 普通文档 L0 摘要",
    l1Facts: ["MCP 摘要投影与目录门共享授权判定"],
    status: "ready",
  });

  return {
    app,
    services,
    ownerId: ownerId!,
    documentId: document.document.id,
    passageId: passage!.passage_id,
    call: mcp.call,
  };
}

async function setDocumentAuthor(
  setup: Awaited<ReturnType<typeof setupOwnerVault>>,
  authorUserId: string | null,
  authorLocked: boolean,
) {
  const runtimeDocument = setup.services.store.getDocumentById(setup.documentId)!;
  setup.services.store.setRuntimeDocument({
    ...runtimeDocument,
    document: {
      ...runtimeDocument.document,
      author_user_id: authorUserId,
      author_locked: authorLocked,
    },
  });
}

describe("MCP Owner 普通文档摘要投影与上下文边界", () => {
  it("search and context use the shared owner passage gate and ready summary", async () => {
    const setup = await setupOwnerVault();
    const search = McpSearchPassagesOutputSchema.parse(
      await setup.call("search_passages", { query: "owner summary needle", detail_level: "l0" }),
    );
    const item = search.items.find((entry) => entry.passage_id === setup.passageId);
    expect(item?.l0).toBe("授权 Owner 普通文档 L0 摘要");
    expect(item?.summary_status).toBe("ready");

    const context = McpPassageContextOutputSchema.parse(
      await setup.call("get_passage_context", {
        passage_id: setup.passageId,
        detail_level: "l0",
        before: 0,
        after: 0,
      }),
    );
    expect(context.status).toBe("FOUND");
    if (context.status === "FOUND") {
      expect(context.target.l0).toBe("授权 Owner 普通文档 L0 摘要");
    }
  });

  it("locked owner and explicitly assigned non-owner documents remain hidden", async () => {
    const setup = await setupOwnerVault();
    await setDocumentAuthor(setup, setup.ownerId, true);
    const lockedSearch = McpSearchPassagesOutputSchema.parse(
      await setup.call("search_passages", { query: "owner summary needle" }),
    );
    const lockedContext = McpPassageContextOutputSchema.parse(
      await setup.call("get_passage_context", { passage_id: setup.passageId }),
    );
    expect(lockedSearch.items).toEqual([]);
    expect(lockedSearch.total).toBe(0);
    expect(lockedContext.status).toBe("NOT_FOUND");
    if (lockedContext.status === "NOT_FOUND") {
      expect(lockedContext.message).toBe(MCP_TOOL_NOT_FOUND_MESSAGE);
    }

    await setDocumentAuthor(setup, "user-not-owner", false);
    const nonOwnerSearch = McpSearchPassagesOutputSchema.parse(
      await setup.call("search_passages", { query: "owner summary needle" }),
    );
    const nonOwnerContext = McpToolNotFoundSchema.parse(
      await setup.call("get_passage_context", { passage_id: setup.passageId }),
    );
    expect(nonOwnerSearch.items).toEqual([]);
    expect(nonOwnerContext.status).toBe("NOT_FOUND");
  });
});
