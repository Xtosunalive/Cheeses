import fs from "node:fs";
import path from "node:path";
import {
  API_PATHS,
  ListConceptsResponseSchema,
  ScanLibraryResponseSchema,
  type SourceDocumentEntry,
  type SyncLogTrigger,
  SystemStatusResponseSchema,
} from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import { createTempVault } from "../../../../vitest.setup.js";
import { createApp } from "../../src/app.js";
import { loadSourcesFile } from "../../src/core/loader-truth.js";
import { SqliteFtsReadModelStore } from "../../src/core/sqlite-store.js";

/**
 * 文档作者指派跨扫描保鲜回归：`sources.yaml#author_user_id` 是认领 / 指派写入的归属真身
 * （ADR-094、AC-R17-01：未归成员目录的文档保留指派或显式 `null` 供认领）。扫描只应刷新
 * 路径 / 标题 / 基线 / 时间戳；真身条目一旦被整条重建，`author_user_id` 缺失会让运行时
 * 回退首位主所有者——手动重扫 / 文件监听 / 启动同步共用同一内核，任一触发都会抹掉指派，
 * 由该文档派生的候选归属随之出错。全部跑在 `os.tmpdir()` 隔离 vault。
 */

const BOOTSTRAP_TOKEN = "author-scan-boot-token";
const PASSWORD = "Password123!";
/** 全部同步触发共用同一扫描内核（契约 06 §五.7）。 */
const SCAN_TRIGGERS: readonly SyncLogTrigger[] = [
  "manual_calibrate",
  "boot",
  "watcher",
  "blacklist_change",
];

type App = ReturnType<typeof createApp>["app"];
type Services = ReturnType<typeof createApp>["services"];

function extractCookie(res: Response): string {
  const raw = res.headers.get("set-cookie");
  if (!raw) throw new Error("Missing set-cookie header");
  return raw.split(";")[0]!;
}

async function login(app: App, username: string): Promise<string> {
  const res = await app.request(API_PATHS.AUTH_LOGIN, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username, password: PASSWORD }),
  });
  expect(res.status).toBe(200);
  return extractCookie(res);
}

/** 隔离库：引导首位主所有者 alice（未指派文档的缺省回退人）与成员 bob。 */
async function bootstrapVault(prefix: string) {
  const vault = createTempVault(prefix);
  const { app, services } = createApp({
    libraryRealDir: vault.realDir,
    authMode: "required",
    bootstrapToken: BOOTSTRAP_TOKEN,
  });
  await services.system.initializeOnBoot();

  const bootRes = await app.request(API_PATHS.AUTH_BOOTSTRAP_OWNER, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      bootstrap_token: BOOTSTRAP_TOKEN,
      username: "alice",
      password: PASSWORD,
      name: "Alice Owner",
    }),
  });
  expect(bootRes.status).toBe(200);
  const ownerCookie = extractCookie(bootRes);

  const syncRes = await app.request(API_PATHS.ORG_SYNC, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: ownerCookie },
    body: JSON.stringify({
      format: "json",
      payload: {
        users: [{ external_ref: "ext-bob", name: "Bob", department: "R&D", role_title: "Eng" }],
      },
    }),
  });
  expect(syncRes.status).toBe(200);
  const usersRes = await app.request(API_PATHS.ORG_USERS, { headers: { cookie: ownerCookie } });
  const { users } = (await usersRes.json()) as {
    users: Array<{ user_id: string; name: string }>;
  };
  const bobId = users.find((u) => u.name === "Bob")!.user_id;
  const accRes = await app.request(API_PATHS.ORG_ACCOUNTS, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: ownerCookie },
    body: JSON.stringify({
      user_id: bobId,
      username: "bob",
      password: PASSWORD,
      system_role: "contributor",
    }),
  });
  expect(accRes.status).toBe(200);

  const ownerId = services.collab.getPrimaryOwnerUserId();
  expect(ownerId).toBeTypeOf("string");
  return { vault, app, services, ownerCookie, ownerId: ownerId as string, bobId };
}

async function withVault(
  prefix: string,
  run: (ctx: Awaited<ReturnType<typeof bootstrapVault>>) => Promise<void>,
): Promise<void> {
  const ctx = await bootstrapVault(prefix);
  try {
    await run(ctx);
  } finally {
    if (ctx.services.store instanceof SqliteFtsReadModelStore) ctx.services.store.close();
    ctx.services.collab.close();
  }
}

function writeNote(vaultRealDir: string, rel: string, body: string): void {
  fs.mkdirSync(path.dirname(path.join(vaultRealDir, rel)), { recursive: true });
  fs.writeFileSync(path.join(vaultRealDir, rel), body, "utf8");
}

function truthEntry(vaultRealDir: string, docId: string): SourceDocumentEntry | undefined {
  return loadSourcesFile(vaultRealDir).file.documents.find((entry) => entry.id === docId);
}

function patchAuthor(
  app: App,
  ownerCookie: string,
  docId: string,
  authorUserId: string | null,
): ReturnType<App["request"]> {
  return app.request(API_PATHS.DOCUMENT_AUTHOR.replace(":id", encodeURIComponent(docId)), {
    method: "PATCH",
    headers: { "content-type": "application/json", cookie: ownerCookie },
    body: JSON.stringify({ author_user_id: authorUserId }),
  });
}

async function scanAndAssignToBob(
  vaultRealDir: string,
  app: App,
  services: Services,
  ownerCookie: string,
  rel: string,
  bobId: string,
): Promise<string> {
  await services.documents.runSyncedScan("manual_calibrate");
  const docId = services.store.getDocumentByRelPath(rel)!.document.id;
  const patch = await patchAuthor(app, ownerCookie, docId, bobId);
  expect(patch.status).toBe(200);
  return docId;
}

it("keeps private YAML titles out of another reader's pending counts and sync summaries", async () => {
  await withVault("cheeses-title-reader-", async ({ vault, app, services, ownerCookie, bobId }) => {
    const headers = { "content-type": "application/json", cookie: ownerCookie };
    const domain = await app.request(API_PATHS.DOMAINS, {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "文档组" }),
    });
    expect(domain.status).toBe(200);
    const {
      domain: { id },
    } = (await domain.json()) as { domain: { id: string } };
    const assignment = await app.request(`/api/domains/${id}/stewards`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ steward_user_ids: [bobId] }),
    });
    expect(assignment.status).toBe(200);
    const bobCookie = await login(app, "bob");
    writeNote(vault.realDir, "notes/source.md", "# 周报\n\n[[灰度发布手册]]");
    await scanAndAssignToBob(vault.realDir, app, services, ownerCookie, "notes/source.md", bobId);
    for (const title of ["另一本手册", "灰度发布手册"]) {
      writeNote(vault.realDir, "private/guide.md", `---\ntitle: ${title}\n---\n# 参考资料`);
      const scan = await app.request(API_PATHS.LIBRARY_SCAN, {
        method: "POST",
        headers: { cookie: bobCookie },
      });
      expect(scan.status).toBe(200);
      expect(ScanLibraryResponseSchema.parse(await scan.json()).pending_count).toBe(1);
      for (const cookie of [bobCookie, ownerCookie]) {
        const expected = cookie === bobCookie || title !== "灰度发布手册" ? 1 : 0;
        const status = await app.request(API_PATHS.SYSTEM_STATUS, { headers: { cookie } });
        const summary = SystemStatusResponseSchema.parse(await status.json());
        expect(summary.counts.pending_concepts).toBe(expected);
        expect(summary.recent_sync_events.some((event) => event.summary.includes("待确认"))).toBe(
          false,
        );
        const list = await app.request(`${API_PATHS.CONCEPTS}?status=pending`, {
          headers: { cookie },
        });
        expect(ListConceptsResponseSchema.parse(await list.json()).items).toHaveLength(expected);
      }
    }
  });
});

describe("document author attribution survives scans (ADR-094 / AC-R17-01)", () => {
  it("keeps an Owner-assigned author in the truth entry and runtime through every scan trigger, while scan-owned fields still refresh", async () => {
    await withVault(
      "cheeses-author-scan-assign-",
      async ({ vault, app, services, ownerCookie, ownerId, bobId }) => {
        const rel = "notes/handover.md";
        writeNote(vault.realDir, rel, "# 交接说明\n\n交接材料正文。\n");
        await services.documents.runSyncedScan("manual_calibrate");
        const docId = services.store.getDocumentByRelPath(rel)!.document.id;
        // 指派前：未归成员目录的文档缺省归首位主所有者
        expect(services.store.getDocumentById(docId)?.document.author_user_id).toBe(ownerId);

        const patch = await patchAuthor(app, ownerCookie, docId, bobId);
        expect(patch.status).toBe(200);
        const patched = (await patch.json()) as { document: { author_user_id: string | null } };
        expect(patched.document.author_user_id).toBe(bobId);

        for (const trigger of SCAN_TRIGGERS) {
          await services.documents.runSyncedScan(trigger);
          expect(services.store.getDocumentById(docId)?.document.author_user_id).toBe(bobId);
          expect(truthEntry(vault.realDir, docId)?.author_user_id).toBe(bobId);
        }

        // 成员侧：归属未丢，bob 仍能打开本人文档（回退主所有者时此处为 404）
        const bobCookie = await login(app, "bob");
        const detail = await app.request(
          API_PATHS.DOCUMENT_BY_ID.replace(":id", encodeURIComponent(docId)),
          { headers: { cookie: bobCookie } },
        );
        expect(detail.status).toBe(200);

        // 扫描自有字段照常刷新：改标题后重扫，标题与同步态更新、指派不动
        writeNote(vault.realDir, rel, "# 交接说明（修订）\n\n交接材料正文。\n");
        await services.documents.runSyncedScan("manual_calibrate");
        const after = services.store.getDocumentById(docId)!.document;
        expect(after.title).toBe("交接说明（修订）");
        expect(after.status).toBe("drifted");
        expect(after.author_user_id).toBe(bobId);
        expect(truthEntry(vault.realDir, docId)).toMatchObject({
          title: "交接说明（修订）",
          author_user_id: bobId,
        });
      },
    );
  });

  it("keeps an explicitly cleared author ownerless instead of silently re-attributing the document to the primary owner", async () => {
    await withVault(
      "cheeses-author-scan-clear-",
      async ({ vault, app, services, ownerCookie, ownerId, bobId }) => {
        const rel = "notes/orphan.md";
        writeNote(vault.realDir, rel, "# 无主材料\n\n待认领的材料正文。\n");
        const docId = await scanAndAssignToBob(
          vault.realDir,
          app,
          services,
          ownerCookie,
          rel,
          bobId,
        );
        const clear = await patchAuthor(app, ownerCookie, docId, null);
        expect(clear.status).toBe(200);
        expect(services.store.getDocumentById(docId)?.document.author_user_id).toBeNull();

        await services.documents.runSyncedScan("manual_calibrate");
        // 显式 null 仍留在真身里（区别于「从未指派」的键缺失），运行时保持无主而非回退主所有者
        expect(truthEntry(vault.realDir, docId)?.author_user_id).toBeNull();
        const after = services.store.getDocumentById(docId)!.document;
        expect(after.author_user_id).toBeNull();
        expect(after.author_user_id).not.toBe(ownerId);
      },
    );
  });

  it("carries the assigned author and source_root over when a same-hash move rewrites the entry", async () => {
    await withVault(
      "cheeses-author-scan-move-",
      async ({ vault, app, services, ownerCookie, bobId }) => {
        const from = "旧目录/interview.md";
        const to = "新目录/interview.md";
        writeNote(vault.realDir, from, "# 面试漫谈\n\n面试复盘材料。\n");
        const docId = await scanAndAssignToBob(
          vault.realDir,
          app,
          services,
          ownerCookie,
          from,
          bobId,
        );
        // `source_root` 同属扫描不维护的真身字段（ADR-039 可选逻辑文档源），一并带上
        const before = services.store.getDocumentById(docId)!.document;
        await services.command.upsertSourceDocument(
          { ...truthEntry(vault.realDir, docId)!, source_root: "team-mount" },
          { content_hash: before.content_hash, status: before.status },
        );

        fs.mkdirSync(path.join(vault.realDir, "新目录"), { recursive: true });
        fs.renameSync(path.join(vault.realDir, from), path.join(vault.realDir, to));
        const scan = await services.documents.runSyncedScan("manual_calibrate");
        expect(scan.auto_moved_docs).toEqual([{ from_path: from, to_path: to }]);

        const moved = services.store.getDocumentByRelPath(to)!.document;
        expect(moved.id).toBe(docId);
        expect(moved.author_user_id).toBe(bobId);
        expect(truthEntry(vault.realDir, docId)).toMatchObject({
          relative_path: to,
          author_user_id: bobId,
          source_root: "team-mount",
        });
      },
    );
  });

  it("lets candidates re-discovered by a rescan follow the assigned author instead of the primary owner", async () => {
    await withVault(
      "cheeses-author-scan-candidate-",
      async ({ vault, app, services, ownerCookie, ownerId, bobId }) => {
        const rel = "notes/handover.md";
        writeNote(vault.realDir, rel, "# 交接说明\n\n交接材料见 [[交接清单]]。\n");
        const candidate = () =>
          services.store.listPendingConcepts().find((pending) => pending.name === "交接清单");
        const docId = await scanAndAssignToBob(
          vault.realDir,
          app,
          services,
          ownerCookie,
          rel,
          bobId,
        );
        // 指派前落库的候选：归属按当时的文档作者（缺省主所有者）派生
        expect(candidate()?.owner_user_id).toBe(ownerId);

        await services.documents.runSyncedScan("manual_calibrate");
        expect(services.store.getDocumentById(docId)?.document.author_user_id).toBe(bobId);
        expect(candidate()?.owner_user_id).toBe(bobId);
      },
    );
  });
});
