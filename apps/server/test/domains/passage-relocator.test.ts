import fs from "node:fs";
import path from "node:path";
import type { AuthContext } from "@cheeses/shared";
import { afterEach, describe, expect, it } from "vitest";
import { createTempVault } from "../../../../vitest.setup.js";
import { createApp } from "../../src/app.js";

function ownerAuth(): AuthContext {
  return {
    kind: "user",
    account_id: "acc-owner",
    user_id: "u-owner",
    system_role: "owner",
    steward_domain_ids: [],
  };
}

describe("M36 anchor-relocator & issues-service", () => {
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
    const vault = createTempVault("cheeses-m36-relocator-");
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
    return { vault, services, app };
  }

  it("relocates >32 char Chinese passage on line insert and minor edit, and flags needs_review on delete or heavy rewrite", async () => {
    const longPara =
      "这是一段超过三十二个字的中文测试原段，用来验证在微调部分文字后依然可以通过头尾三十二字窗口与中间差异校验实现无报错重定位。";
    const { vault, services } = await setupApp({
      "notes/src.md": longPara,
      "notes/tgt.md": "目标端说明文档：使用随机过期时间避免缓存雪崩。",
      "notes/other.md": `他篇转述：${longPara}`,
    });

    const srcDoc = [...services.store.documentsById.values()].find(
      (d) => d.document.relative_path === "notes/src.md",
    )!;
    const tgtDoc = [...services.store.documentsById.values()].find(
      (d) => d.document.relative_path === "notes/tgt.md",
    )!;

    const link = await services.passageLinks.createLink(
      {
        relation_type: "corrects",
        source: {
          document_id: srcDoc.document.id,
          relative_path: srcDoc.document.relative_path,
          block_id: null,
          selector: { exact: longPara, prefix: "", suffix: "" },
          last_start_line: 1,
          last_end_line: 1,
        },
        target: {
          document_id: tgtDoc.document.id,
          relative_path: tgtDoc.document.relative_path,
          block_id: null,
          selector: {
            exact: "目标端说明文档：使用随机过期时间避免缓存雪崩。",
            prefix: "",
            suffix: "",
          },
          last_start_line: 1,
          last_end_line: 1,
        },
      },
      ownerAuth(),
    );

    // 1. 同路径插行 + 中间微调 2 个字：应自动重定位成功且行号更新
    const slightlyEdited =
      "这是一段超过三十二个字的中文测试原段，用来验证在微调局部文字后依然可以通过头尾三十二字窗口与中间差异校验实现无报错重定位。";
    fs.writeFileSync(
      path.join(vault.realDir, "notes/src.md"),
      `# 新增标题\n\n前置插行\n\n${slightlyEdited}`,
      "utf8",
    );
    await services.documents.runSyncedScan("manual_calibrate");

    const afterEdit = services.passageLinksStore.readAllLinks().find((l) => l.id === link.id)!;
    expect(afterEdit.status).toBe("active");
    expect(afterEdit.source.last_start_line).toBe(5);

    // 2. 删除原文文档（尽管 notes/other.md 存在他篇转述）：必须翻为 needs_review，严禁跨篇改绑
    fs.rmSync(path.join(vault.realDir, "notes/src.md"));
    await services.documents.runSyncedScan("manual_calibrate");

    const afterDelete = services.passageLinksStore.readAllLinks().find((l) => l.id === link.id)!;
    expect(afterDelete.status).toBe("needs_review");
    expect(afterDelete.source.document_id).toBe(srcDoc.document.id);

    // 问题文件聚合应包含 needs_review 的目标端文档；且因源端已删不可读，对端路径必须脱敏隐藏
    const problems = services.passageIssues.listProblemFiles(ownerAuth());
    const tgtProblem = problems.items.find((i) => i.document_id === tgtDoc.document.id);
    expect(tgtProblem?.issues).toContain("needs_review");
    expect(tgtProblem?.needs_review_links[0]?.link_id).toBe(link.id);
    expect(tgtProblem?.needs_review_links[0]?.peer_hidden).toBe(true);
    expect(tgtProblem?.needs_review_links[0]?.peer_document_id).toBeNull();
    expect(tgtProblem?.needs_review_links[0]?.peer_relative_path).toBeNull();
  });

  it("masks peer_document_id and peer_relative_path in problem files when peer belongs to another user", async () => {
    const { services } = await setupApp({
      "notes/alice.md": "Alice 的受影响原段。",
      "notes/bob-secret.md": "Bob 的私有原段。",
    });
    const aliceDoc = [...services.store.documentsById.values()].find(
      (d) => d.document.relative_path === "notes/alice.md",
    )!;
    const bobDoc = [...services.store.documentsById.values()].find(
      (d) => d.document.relative_path === "notes/bob-secret.md",
    )!;
    aliceDoc.document.author_user_id = "u-alice";
    bobDoc.document.author_user_id = "u-bob";

    await services.passageLinks.createLink(
      {
        relation_type: "followup",
        source: {
          document_id: aliceDoc.document.id,
          relative_path: aliceDoc.document.relative_path,
          block_id: null,
          selector: { exact: "Alice 的受影响原段。", prefix: "", suffix: "" },
          last_start_line: 1,
          last_end_line: 1,
        },
        target: {
          document_id: bobDoc.document.id,
          relative_path: bobDoc.document.relative_path,
          block_id: null,
          selector: { exact: "Bob 的私有原段。", prefix: "", suffix: "" },
          last_start_line: 1,
          last_end_line: 1,
        },
      },
      ownerAuth(),
    );

    // 模拟 Bob 文档被移入黑名单触发 needs_review
    bobDoc.document.excluded_by_blacklist = true;
    await services.passageAnchorRelocator.relocateAffectedLinks();

    const aliceProblems = services.passageIssues.listProblemFiles({
      kind: "user",
      account_id: "acc-alice",
      user_id: "u-alice",
      system_role: "contributor",
      steward_domain_ids: [],
    });
    const item = aliceProblems.items.find((i) => i.document_id === aliceDoc.document.id);
    expect(item?.needs_review_links).toHaveLength(1);
    expect(item?.needs_review_links[0]?.peer_hidden).toBe(true);
    expect(item?.needs_review_links[0]?.peer_document_id).toBeNull();
    expect(item?.needs_review_links[0]?.peer_relative_path).toBeNull();
  });

  it("marks link needs_review when fuzzy head/tail window matches >1 candidate in same document (#131)", async () => {
    const head = "头窗口三十二个以上字符用于测试同篇多候选唯一性校验避免模糊误绑前缀：";
    const tail = "：尾窗口三十二个以上字符用于确认同篇多候选必然进入待核验状态。";
    const originalPara = `${head}第一处原始中间内容${tail}`;
    const { services, vault } = await setupApp({
      "notes/multi.md": originalPara,
      "notes/target.md": "目标端说明。",
    });
    const srcDoc = [...services.store.documentsById.values()].find(
      (d) => d.document.relative_path === "notes/multi.md",
    )!;
    const tgtDoc = [...services.store.documentsById.values()].find(
      (d) => d.document.relative_path === "notes/target.md",
    )!;

    const link = await services.passageLinks.createLink(
      {
        relation_type: "corrects",
        source: {
          document_id: srcDoc.document.id,
          relative_path: srcDoc.document.relative_path,
          block_id: null,
          selector: { exact: originalPara, prefix: "", suffix: "" },
          last_start_line: 1,
          last_end_line: 1,
        },
        target: {
          document_id: tgtDoc.document.id,
          relative_path: tgtDoc.document.relative_path,
          block_id: null,
          selector: { exact: "目标端说明。", prefix: "", suffix: "" },
          last_start_line: 1,
          last_end_line: 1,
        },
      },
      ownerAuth(),
    );

    // 改写原文并在同篇出现两处相同头尾窗口（>1 次命中），按 VAL-19 必须进 needs_review
    fs.writeFileSync(
      path.join(vault.realDir, "notes/multi.md"),
      `${head}改写后的第一段${tail}\n\n${head}改写后的第二段${tail}`,
      "utf8",
    );
    await services.documents.runSyncedScan("manual_calibrate");

    const after = services.passageLinksStore.readAllLinks().find((l) => l.id === link.id)!;
    expect(after.status).toBe("needs_review");
  });

  it("encodes registry active_library_id instead of local directory path in retrieval cursor (#130)", async () => {
    const { app, vault } = await setupApp({
      "notes/a.md": "检索关键字 alpha 第一段。",
      "notes/b.md": "检索关键字 alpha 第二段。",
    });
    const res = await app.request("/api/passages/search?q=alpha&limit=1");
    expect(res.status).toBe(200);
    const activeLibraryId = res.headers.get("x-cheeses-active-library-id");
    expect(activeLibraryId).toBeTruthy();

    const body = (await res.json()) as { next_cursor: string | null };
    expect(body.next_cursor).toBeTruthy();
    const decoded = JSON.parse(Buffer.from(body.next_cursor!, "base64url").toString("utf8")) as {
      library_id: string;
    };
    expect(decoded.library_id).toBe(activeLibraryId);
    expect(decoded.library_id).not.toContain(vault.realDir);
  });
});
