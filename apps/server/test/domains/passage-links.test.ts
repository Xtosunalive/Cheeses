import fs from "node:fs";
import path from "node:path";
import { API_PATHS, type AuthContext, CHEESES_LIBRARY_ID_HEADER } from "@cheeses/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTempVault } from "../../../../vitest.setup.js";
import { createApp } from "../../src/app.js";
import { AuditChainManager } from "../../src/core/audit-chain.js";
import { PASSAGE_LINKS_BACKUP_REL } from "../../src/core/backup-restore-fs.js";

function ownerAuth(userId = "u-owner"): AuthContext {
  return {
    kind: "user",
    account_id: `acc-${userId}`,
    user_id: userId,
    system_role: "owner",
    steward_domain_ids: [],
  };
}

function memberAuth(userId = "u-alice"): AuthContext {
  return {
    kind: "user",
    account_id: `acc-${userId}`,
    user_id: userId,
    system_role: "contributor",
    steward_domain_ids: [],
  };
}

describe("M36 passage-links store, dual-end visibility, X-Cheeses-Library-Id & backup", () => {
  const tmpDirs: string[] = [];
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    for (const fn of cleanups) {
      try {
        fn();
      } catch {
        // ignore cleanup error
      }
    }
    cleanups.length = 0;
    for (const dir of tmpDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    tmpDirs.length = 0;
  });

  async function setupApp(files: Record<string, string>) {
    const vault = createTempVault("cheeses-m36-links-");
    tmpDirs.push(vault.realDir);
    for (const [rel, content] of Object.entries(files)) {
      const full = path.join(vault.realDir, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, content, "utf8");
    }
    const { app, services } = createApp({
      libraryRealDir: vault.realDir,
      authMode: "disabled_local_only",
      watcherEnabled: false,
    });
    cleanups.push(() => {
      services.passageLinksStore.dispose();
      services.collab.close();
      if ("close" in services.store && typeof services.store.close === "function") {
        services.store.close();
      }
    });
    await services.system.initializeOnBoot();
    return { vault, app, services };
  }

  it("deduplicates by normalized anchor, persists L1 audit, rolls back on audit failure, and enforces dual-end visibility", async () => {
    const { vault, services } = await setupApp({
      "notes/a.md": "---\nauthor_user_id: u-alice\n---\n第一段原段记录缓存雪崩方案。",
      "notes/b.md": "---\nauthor_user_id: u-alice\n---\n后续更正：改用随机抖动过期时间。",
      "notes/private-bob.md": "---\nauthor_user_id: u-bob\n---\nBob 私有笔记中的对端段落。",
    });

    const docA = [...services.store.documentsById.values()].find(
      (d) => d.document.relative_path === "notes/a.md",
    )!;
    const docB = [...services.store.documentsById.values()].find(
      (d) => d.document.relative_path === "notes/b.md",
    )!;
    const docBob = [...services.store.documentsById.values()].find(
      (d) => d.document.relative_path === "notes/private-bob.md",
    )!;

    // 手动赋作者以模拟多用户私有可见性
    docA.document.author_user_id = "u-alice";
    docB.document.author_user_id = "u-alice";
    docBob.document.author_user_id = "u-bob";

    const alice = memberAuth("u-alice");
    const created = await services.passageLinks.createLink(
      {
        relation_type: "corrects",
        source: {
          document_id: docA.document.id,
          relative_path: docA.document.relative_path,
          block_id: null,
          selector: { exact: "第一段原段记录缓存雪崩方案。", prefix: "", suffix: "" },
          last_start_line: 4,
          last_end_line: 4,
        },
        target: {
          document_id: docB.document.id,
          relative_path: docB.document.relative_path,
          block_id: null,
          selector: { exact: "后续更正：改用随机抖动过期时间。", prefix: "", suffix: "" },
          last_start_line: 4,
          last_end_line: 4,
        },
      },
      alice,
    );
    expect(created.origin).toBe("manual");

    // 规范化锚点坐标去重（全角/大小写归一化一致即报 409）
    await expect(
      services.passageLinks.createLink(
        {
          relation_type: "corrects",
          source: {
            document_id: docA.document.id,
            relative_path: docA.document.relative_path,
            block_id: null,
            selector: { exact: "第一段原段记录缓存雪崩方案。", prefix: "", suffix: "" },
            last_start_line: 4,
            last_end_line: 4,
          },
          target: {
            document_id: docB.document.id,
            relative_path: docB.document.relative_path,
            block_id: null,
            selector: { exact: "后续更正：改用随机抖动过期时间。", prefix: "", suffix: "" },
            last_start_line: 4,
            last_end_line: 4,
          },
        },
        alice,
      ),
    ).rejects.toMatchObject({ status: 409 });

    // Owner 建一条指向 Bob 私有笔记的关联，验证 Alice 检索 A 时不挂载不漏摘录
    await services.passageLinks.createLink(
      {
        relation_type: "followup",
        source: {
          document_id: docA.document.id,
          relative_path: docA.document.relative_path,
          block_id: null,
          selector: { exact: "第一段原段记录缓存雪崩方案。", prefix: "", suffix: "" },
          last_start_line: 4,
          last_end_line: 4,
        },
        target: {
          document_id: docBob.document.id,
          relative_path: docBob.document.relative_path,
          block_id: null,
          selector: { exact: "Bob 私有笔记中的对端段落。", prefix: "", suffix: "" },
          last_start_line: 4,
          last_end_line: 4,
        },
      },
      ownerAuth(),
    );

    const searchRes = await services.passageRetrieval.search(
      { q: "缓存雪崩", limit: 20, tutorial_mode: false },
      alice,
    );
    const attached = services.passageLinks.attachLinksToPassages(searchRes.items, alice);
    expect(attached[0]?.links?.length).toBe(1);
    expect(attached[0]?.links?.[0]?.peer_relative_path).toBe("notes/b.md");
    expect(attached[0]?.hidden_link_count).toBe(1);

    // 模拟写审计失败，验证 JSON 与投影完整回滚
    const spy = vi
      .spyOn(AuditChainManager.prototype, "appendAndFlush")
      .mockImplementationOnce(() => {
        throw new Error("simulated audit failure");
      });
    const beforeCount = services.passageLinksStore.readAllLinks().length;
    await expect(services.passageLinks.deleteLink(created.id, alice)).rejects.toThrow(
      "simulated audit failure",
    );
    spy.mockRestore();
    expect(services.passageLinksStore.readAllLinks().length).toBe(beforeCount);
    expect(fs.existsSync(path.join(vault.realDir, PASSAGE_LINKS_BACKUP_REL))).toBe(true);

    // 非创建者/Owner 无权撤销
    await expect(
      services.passageLinks.deleteLink(created.id, memberAuth("u-other")),
    ).rejects.toMatchObject({
      status: 403,
    });

    // 正常撤销并确认 L1 审计落库
    await services.passageLinks.deleteLink(created.id, alice);
    expect(services.passageLinksStore.readAllLinks().some((l) => l.id === created.id)).toBe(false);
    expect(services.auditChain.verifyChain().valid).toBe(true);
  });

  it("rejects mismatched X-Cheeses-Library-Id with 409 and preserves links on old manifest 2.0 restore", async () => {
    const { vault, app, services } = await setupApp({
      "notes/a.md": "第一段测试内容。",
      "notes/b.md": "第二段测试内容。",
    });

    const res409 = await app.request(API_PATHS.PASSAGE_LINKS, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        [CHEESES_LIBRARY_ID_HEADER]: "wrong-library-id",
      },
      body: JSON.stringify({}),
    });
    expect(res409.status).toBe(409);

    const owner = ownerAuth();
    // 1. 先导出不含 passage-links.json 的旧 2.0 备份
    const oldBackup = await services.backup.exportBackup(owner);

    // 2. 在当前库新增一条关联
    const docA = [...services.store.documentsById.values()].find(
      (d) => d.document.relative_path === "notes/a.md",
    )!;
    const docB = [...services.store.documentsById.values()].find(
      (d) => d.document.relative_path === "notes/b.md",
    )!;
    const created = await services.passageLinks.createLink(
      {
        relation_type: "same_event",
        source: {
          document_id: docA.document.id,
          relative_path: docA.document.relative_path,
          block_id: null,
          selector: { exact: "第一段测试内容。", prefix: "", suffix: "" },
          last_start_line: 1,
          last_end_line: 1,
        },
        target: {
          document_id: docB.document.id,
          relative_path: docB.document.relative_path,
          block_id: null,
          selector: { exact: "第二段测试内容。", prefix: "", suffix: "" },
          last_start_line: 1,
          last_end_line: 1,
        },
      },
      owner,
    );

    // 3. 恢复旧 2.0 备份：目标库现有关联保留不动且投影同步
    await services.backup.runRestore(
      oldBackup.archiveBuffer,
      oldBackup.response.archive_sha256,
      owner,
    );
    expect(services.passageLinksStore.readAllLinks().map((l) => l.id)).toEqual([created.id]);

    // 4. 导出含 passage-links.json 的新备份，删掉关联后恢复，应整体替换还原
    const newBackup = await services.backup.exportBackup(owner);
    await services.passageLinks.deleteLink(created.id, owner);
    expect(services.passageLinksStore.readAllLinks()).toHaveLength(0);

    await services.backup.runRestore(
      newBackup.archiveBuffer,
      newBackup.response.archive_sha256,
      owner,
    );
    expect(services.passageLinksStore.readAllLinks().map((l) => l.id)).toEqual([created.id]);
    expect(fs.existsSync(path.join(vault.realDir, PASSAGE_LINKS_BACKUP_REL))).toBe(true);
  });
});
