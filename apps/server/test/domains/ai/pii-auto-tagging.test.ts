import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { closeSqliteHandlesInDir } from "../../../../../vitest.setup.js";
import { createApp } from "../../../src/app.js";

function createTempVault(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-pii-tag-"));
  fs.mkdirSync(path.join(dir, "notes"), { recursive: true });
  return dir;
}

describe("ADR-056 auto-ontology 对齐：隐私保护自动附加只读 PII 标记、关闭保留、概念传播与搜索遮蔽", () => {
  const tmpDirs: string[] = [];

  afterEach(() => {
    for (const dir of tmpDirs.splice(0)) {
      closeSqliteHandlesInDir(dir);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("开启时自动标记含敏感信息文档，传播至引用概念并在 ⌘K 搜索片段遮蔽明文；关闭后跳过新文档检测且跨扫描/重启保留已有 PII 标记", async () => {
    const vaultDir = createTempVault();
    tmpDirs.push(vaultDir);

    const syntheticPhone = "13800138000";
    const syntheticEmail = "alice-private@corp.example";
    fs.writeFileSync(
      path.join(vaultDir, "notes/sensitive.md"),
      `# 客户沟通\n\n联系人 [[张三档案]] 电话 ${syntheticPhone} 邮箱 ${syntheticEmail}。\n`,
      "utf8",
    );
    fs.writeFileSync(
      path.join(vaultDir, "notes/clean.md"),
      "# 架构设计\n\n本文仅讨论 [[领域模型]]，不包含敏感信息。\n",
      "utf8",
    );

    const first = createApp({ libraryRealDir: vaultDir, watcherEnabled: false });
    try {
      await first.services.documents.scanLibrary();

      // 1) 默认开启隐私保护：sensitive.md 自动带只读 PII 标记，clean.md 无标记
      const tree1 = first.services.documents.documentsTree();
      const sensitiveItem = tree1.items.find((d) => d.relative_path === "notes/sensitive.md");
      const cleanItem = tree1.items.find((d) => d.relative_path === "notes/clean.md");
      expect(sensitiveItem?.pii_tagged).toBe(true);
      expect(sensitiveItem?.pii_hit_summary).toContain("cn_phone");
      expect(cleanItem?.pii_tagged).toBeUndefined();

      // 文档详情同步返回 pii_tagged
      const detail = first.services.documents.getDocumentDetail(sensitiveItem!.id);
      expect(detail.pii_tagged).toBe(true);
      expect(detail.pii_hit_summary).toContain("email");

      // 2) 引用该文档的待确认与已确认概念均继承只读 pii_tagged
      const listBeforeConfirm = first.services.ontology.listConcepts({
        status: "all",
        group_by: "domain",
      });
      const pendingCard = listBeforeConfirm.items.find((c) => c.name === "张三档案");
      expect(pendingCard?.pii_tagged).toBe(true);
      const cleanPending = listBeforeConfirm.items.find((c) => c.name === "领域模型");
      expect(cleanPending?.pii_tagged).toBeUndefined();

      const confirmed = await first.services.ontology.confirmConcept({
        pending_key: pendingCard!.pending_key!,
        name: "张三档案",
        summary: "客户档案概念",
        key_points: ["源于客户沟通笔记"],
        aliases: [],
        tags: [],
        properties: {},
      });
      const certifiedDetail = first.services.ontology.getConceptDetail(confirmed.concept.id);
      expect(certifiedDetail.pii_tagged).toBe(true);

      // 3) ⌘K 搜索命中 PII 标记文档时，片段遮蔽明文敏感值
      const searchRes = first.services.search.search({ q: "客户沟通", limit: 10 });
      const hitDoc = searchRes.documents.find((d) => d.relative_path === "notes/sensitive.md");
      expect(hitDoc).toBeTruthy();
      expect(hitDoc!.snippet).not.toContain(syntheticPhone);
      expect(hitDoc!.snippet).not.toContain(syntheticEmail);

      // 4) 关闭总开关：已有 PII 标记原样保留，新加入的敏感文档跳过检测不被标记
      first.services.security.updatePiiSettings({ enabled_for_cloud: false });
      fs.writeFileSync(
        path.join(vaultDir, "notes/new-while-off.md"),
        "# 停用后新增\n\n临时联系 13900139000。\n",
        "utf8",
      );
      await first.services.documents.scanLibrary();

      const treeAfterOff = first.services.documents.documentsTree();
      expect(
        treeAfterOff.items.find((d) => d.relative_path === "notes/sensitive.md")?.pii_tagged,
      ).toBe(true);
      expect(
        treeAfterOff.items.find((d) => d.relative_path === "notes/new-while-off.md")?.pii_tagged,
      ).toBeUndefined();
    } finally {
      first.services.watcher.close();
      if ("close" in first.services.store && typeof first.services.store.close === "function") {
        first.services.store.close();
      }
    }

    // 5) 冷重启（模拟应用重启，关闭态下 rebuildFromDisk 从 SQLite 读取并保留已有 PII 标记）
    const second = createApp({ libraryRealDir: vaultDir, watcherEnabled: false });
    try {
      await second.services.documents.scanLibrary();
      const treeAfterRestart = second.services.documents.documentsTree();
      expect(
        treeAfterRestart.items.find((d) => d.relative_path === "notes/sensitive.md")?.pii_tagged,
      ).toBe(true);
      expect(
        treeAfterRestart.items.find((d) => d.relative_path === "notes/new-while-off.md")
          ?.pii_tagged,
      ).toBeUndefined();

      // 6) 重新开启总开关：即时重扫使新文档获得 PII 标记；加入例外放行白名单后即时解除
      second.services.security.updatePiiSettings({ enabled_for_cloud: true });
      expect(
        second.services.documents
          .documentsTree()
          .items.find((d) => d.relative_path === "notes/new-while-off.md")?.pii_tagged,
      ).toBe(true);

      second.services.security.updatePiiSettings({ allowlist_add: ["13900139000"] });
      expect(
        second.services.documents
          .documentsTree()
          .items.find((d) => d.relative_path === "notes/new-while-off.md")?.pii_tagged,
      ).toBeUndefined();
    } finally {
      second.services.watcher.close();
      if ("close" in second.services.store && typeof second.services.store.close === "function") {
        second.services.store.close();
      }
    }
  });
});
