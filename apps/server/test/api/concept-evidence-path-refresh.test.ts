import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { API_PATHS, PendingConceptSchema } from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import { createTempVault } from "../../../../vitest.setup.js";
import { createApp } from "../../src/app.js";
import { parseConceptFile } from "../../src/core/loader-concepts.js";
import { SqliteFtsReadModelStore } from "../../src/core/sqlite-store.js";

/**
 * 概念页真身证据路径保鲜回归（#76）：证据以 `document_id` 为身份，`relative_path` 只是写入
 * 当时的路径快照。文档同哈希移动 / 改名后 UUID 不变而路径变更，此前没有任何入口回写概念页，
 * 真身里会一直留着已不存在的旧路径。两条纪律各有一组用例：
 * - 扫描对账：检测到移动 / 改名的那轮扫描即定点回写（只动路径行，不 bump 版本、不记修订
 *   快照，留一条审计），存量旧快照下一轮扫描治愈；无法逐行定位的写法保持原文件不动。
 * - 写入时对齐：采纳挂接、更新保存时，证据一律按活文档现路径落盘，覆盖「快照过期、尚未
 *   经过扫描对账」的窗口期。
 * 全部跑在 `os.tmpdir()` 隔离 vault。
 */

const OLD_REL = "旧目录/interview.md";
const NEW_REL = "新目录/interview.md";
const EXCERPT = "产品化自我介绍框架要点。";
const NAME = "产品化自我介绍框架";

type Services = ReturnType<typeof createApp>["services"];
type RuntimeDoc = ReturnType<Services["store"]["getDocumentByRelPath"]>;

function writeNote(vault: { realDir: string }, relPath: string): void {
  const abs = path.join(vault.realDir, relPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, `# 面试漫谈\n\n${EXCERPT}\n`, "utf8");
}

function readConceptFile(vault: { realDir: string }, notePath: string): string {
  return fs.readFileSync(path.join(vault.realDir, notePath), "utf8");
}

/** 同哈希移动笔记（目标目录不存在时先建好）。 */
function moveNote(vault: { realDir: string }, fromRel: string, toRel: string): void {
  const toAbs = path.join(vault.realDir, toRel);
  fs.mkdirSync(path.dirname(toAbs), { recursive: true });
  fs.renameSync(path.join(vault.realDir, fromRel), toAbs);
}

/** 与服务端 `sha256Hex` 同口径（带 `sha256:` 前缀），用作保存时的乐观锁期望值。 */
function sha256(text: string): string {
  return `sha256:${crypto.createHash("sha256").update(text).digest("hex")}`;
}

/** 去掉所有 `relative_path` 行后的文本：用于证明除路径行外逐字节未变。 */
function withoutPathLines(markdown: string): string {
  return markdown
    .split("\n")
    .filter((line) => !/^\s*relative_path\s*:/.test(line))
    .join("\n");
}

function auditRows(
  services: Services,
  actionId: string,
): Array<{
  actor_user_id: string;
  actor_role: string;
  target_ref: string;
  outcome: string;
  detail_summary: string;
}> {
  return services.collab.db
    .prepare(
      "SELECT actor_user_id, actor_role, target_ref, outcome, detail_summary FROM hash_audit_entries WHERE action_id = ? ORDER BY seq",
    )
    .all(actionId) as Array<{
    actor_user_id: string;
    actor_role: string;
    target_ref: string;
    outcome: string;
    detail_summary: string;
  }>;
}

function scalar(services: Services, sql: string, ...params: string[]): number {
  return (services.collab.db.prepare(sql).get(...params) as { n: number }).n;
}

function revisionCount(services: Services, conceptId: string): number {
  return scalar(
    services,
    "SELECT COUNT(*) AS n FROM concept_revisions WHERE concept_id = ?",
    conceptId,
  );
}

function scanSyncCursorCount(services: Services): number {
  return scalar(
    services,
    "SELECT COUNT(*) AS n FROM system_change_cursors WHERE family = 'concept' AND entity_id = 'scan_sync'",
  );
}

function createConceptWithEvidence(
  services: Services,
  doc: NonNullable<RuntimeDoc>,
  relativePath = doc.document.relative_path,
): ReturnType<Services["command"]["createConcept"]> {
  return services.command.createConcept({
    name: NAME,
    summary: `${NAME}的简介。`,
    key_points: ["要点一"],
    aliases: [],
    tags: [],
    properties: {},
    allow_duplicate_name: true,
    evidence: [
      {
        document_id: doc.document.id,
        relative_path: relativePath,
        content_hash: doc.document.content_hash,
        locator: "L3",
        excerpt: EXCERPT,
      },
    ],
  });
}

/** 把一份带旧路径快照的概念页直接落到磁盘并让内存记录与之同源（模拟存量旧快照）。 */
function injectStaleConceptPage(
  vault: { realDir: string },
  services: Services,
  notePath: string,
): string {
  const staleRaw = readConceptFile(vault, notePath).replace(
    `relative_path: ${NEW_REL}`,
    `relative_path: ${OLD_REL}`,
  );
  fs.writeFileSync(path.join(vault.realDir, notePath), staleRaw, "utf8");
  services.store.setRuntimeConcept(parseConceptFile(staleRaw, notePath));
  return staleRaw;
}

function closeApp(services: Services, vault: ReturnType<typeof createTempVault>): void {
  if (services.store instanceof SqliteFtsReadModelStore) services.store.close();
  services.collab.close();
  vault.cleanup();
}

describe("concept page evidence path stays aligned with the live source document (#76)", () => {
  it("rewrites only the path line on the scan that detects a same-hash move, bumps nothing, leaves one audit entry, and is idempotent", async () => {
    const vault = createTempVault("cheeses-concept-evidence-realign-");
    writeNote(vault, OLD_REL);
    const { services } = createApp({
      libraryRealDir: vault.realDir,
      authMode: "disabled_local_only",
      watcherEnabled: false,
    });
    try {
      await services.documents.scanLibrary();
      const doc = services.store.getDocumentByRelPath(OLD_REL)!;
      const { concept } = await createConceptWithEvidence(services, doc);
      const before = readConceptFile(vault, concept.note_path);
      expect(before).toContain(`relative_path: ${OLD_REL}`);
      const versionBefore = services.store.getMeta().currentOntologyVersion;
      const revisionsBefore = revisionCount(services, concept.id);
      const cursorBefore = scanSyncCursorCount(services);

      // 移动前再扫一轮：无路径变化，概念页零写、零审计
      await services.documents.scanLibrary();
      expect(readConceptFile(vault, concept.note_path)).toBe(before);
      expect(auditRows(services, "concept.evidence_path_sync")).toHaveLength(0);

      moveNote(vault, OLD_REL, NEW_REL);
      const scan = await services.documents.scanLibrary();
      expect(scan.auto_moved_docs).toEqual([{ from_path: OLD_REL, to_path: NEW_REL }]);

      // 真身：只有路径行变化，正文与其余 frontmatter 逐字节不变
      const after = readConceptFile(vault, concept.note_path);
      expect(after).toContain(`relative_path: ${NEW_REL}`);
      expect(after).not.toContain(OLD_REL);
      expect(withoutPathLines(after)).toBe(withoutPathLines(before));
      // 不 bump 本体版本、不记修订快照（否则概念「更新时间」会被刷成扫描时刻）
      expect(services.store.getMeta().currentOntologyVersion).toBe(versionBefore);
      expect(revisionCount(services, concept.id)).toBe(revisionsBefore);
      // 内存记录与磁盘同源，其余证据字段不动
      const runtime = services.store.getConceptById(concept.id)!;
      expect(runtime.file_sha256).toBe(sha256(after));
      expect(runtime.concept.evidence[0]).toMatchObject({
        document_id: doc.document.id,
        relative_path: NEW_REL,
        content_hash: doc.document.content_hash,
        locator: "L3",
        excerpt: EXCERPT,
      });
      // 系统写动了真身：留一条审计并推进系统变更游标，审计链仍连续
      expect(auditRows(services, "concept.evidence_path_sync")).toEqual([
        {
          actor_user_id: "local-owner",
          actor_role: "owner",
          target_ref: "concepts/",
          outcome: "ok",
          detail_summary: "扫描同步 1 个概念页的证据路径",
        },
      ]);
      expect(scanSyncCursorCount(services)).toBe(cursorBefore + 1);
      expect(services.auditChain.verifyChain().valid).toBe(true);

      // 幂等：再扫一轮不重写、不重复记审计
      const fileAbs = path.join(vault.realDir, concept.note_path);
      const mtime = fs.statSync(fileAbs).mtimeMs;
      await services.documents.scanLibrary();
      expect(readConceptFile(vault, concept.note_path)).toBe(after);
      expect(fs.statSync(fileAbs).mtimeMs).toBe(mtime);
      expect(auditRows(services, "concept.evidence_path_sync")).toHaveLength(1);
    } finally {
      closeApp(services, vault);
    }
  });

  it("heals a legacy stale snapshot on the next scan even when the move happened earlier", async () => {
    const vault = createTempVault("cheeses-concept-evidence-legacy-");
    writeNote(vault, NEW_REL);
    const { services } = createApp({
      libraryRealDir: vault.realDir,
      authMode: "disabled_local_only",
      watcherEnabled: false,
    });
    try {
      await services.documents.scanLibrary();
      const doc = services.store.getDocumentByRelPath(NEW_REL)!;
      const { concept } = await createConceptWithEvidence(services, doc);
      const staleRaw = injectStaleConceptPage(vault, services, concept.note_path);
      expect(staleRaw).toContain(`relative_path: ${OLD_REL}`);

      // 这一轮扫描没有检测到任何文档移动，仍会把存量旧快照治愈
      const scan = await services.documents.scanLibrary();
      expect(scan.auto_moved_docs).toEqual([]);
      const healed = readConceptFile(vault, concept.note_path);
      expect(healed).toBe(
        staleRaw.replace(`relative_path: ${OLD_REL}`, `relative_path: ${NEW_REL}`),
      );
      expect(services.store.getConceptById(concept.id)!.concept.evidence[0]?.relative_path).toBe(
        NEW_REL,
      );
      expect(auditRows(services, "concept.evidence_path_sync")).toHaveLength(1);
    } finally {
      closeApp(services, vault);
    }
  });

  it("follows a rename that changes the file name but not the content", async () => {
    const RENAMED_REL = "旧目录/renamed-interview.md";
    const vault = createTempVault("cheeses-concept-evidence-rename-");
    writeNote(vault, OLD_REL);
    const { services } = createApp({
      libraryRealDir: vault.realDir,
      authMode: "disabled_local_only",
      watcherEnabled: false,
    });
    try {
      await services.documents.scanLibrary();
      const doc = services.store.getDocumentByRelPath(OLD_REL)!;
      const { concept } = await createConceptWithEvidence(services, doc);

      moveNote(vault, OLD_REL, RENAMED_REL);
      const scan = await services.documents.scanLibrary();
      expect(scan.auto_moved_docs).toEqual([{ from_path: OLD_REL, to_path: RENAMED_REL }]);
      expect(readConceptFile(vault, concept.note_path)).toContain(`relative_path: ${RENAMED_REL}`);
    } finally {
      closeApp(services, vault);
    }
  });

  it("attaches pending evidence at its live path even while the candidate snapshot is still stale", async () => {
    const vault = createTempVault("cheeses-concept-evidence-attach-");
    writeNote(vault, NEW_REL);
    const { app, services } = createApp({
      libraryRealDir: vault.realDir,
      authMode: "disabled_local_only",
      watcherEnabled: false,
    });
    try {
      await services.documents.scanLibrary();
      const doc = services.store.getDocumentByRelPath(NEW_REL)!;
      const { concept } = await services.command.createConcept({
        name: NAME,
        summary: `${NAME}的简介。`,
        key_points: ["要点一"],
        aliases: [],
        tags: [],
        properties: {},
        allow_duplicate_name: true,
      });
      // 过期快照：文档现位置在新目录，候选证据里仍记着旧目录（尚未经过扫描对账）
      services.store.upsertPendingConcept(
        PendingConceptSchema.parse({
          pending_key: NAME,
          name: NAME,
          certification: "pending",
          origin: "llm_discovery",
          draft_summary: `${NAME}的草稿简介。`,
          evidence: [
            {
              document_id: doc.document.id,
              relative_path: OLD_REL,
              content_hash: doc.document.content_hash,
              locator: "L3",
              excerpt: EXCERPT,
            },
          ],
        }),
      );

      const res = await app.request(API_PATHS.ASSIST_DEDUPE_ACCEPT, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          left_ref_kind: "concept",
          left_ref_id: concept.id,
          right_ref_kind: "pending",
          right_ref_id: NAME,
        }),
      });
      expect(res.status).toBe(200);
      expect(((await res.json()) as { applied_action: string }).applied_action).toBe(
        "attach_pending_to_concept",
      );

      const markdown = readConceptFile(vault, concept.note_path);
      expect(markdown).toContain(`relative_path: ${NEW_REL}`);
      expect(markdown).not.toContain(OLD_REL);
      expect(services.store.getConceptById(concept.id)!.concept.evidence[0]).toMatchObject({
        document_id: doc.document.id,
        relative_path: NEW_REL,
      });
    } finally {
      closeApp(services, vault);
    }
  });

  it("refreshes existing stale evidence whenever the concept is saved", async () => {
    const vault = createTempVault("cheeses-concept-evidence-update-");
    writeNote(vault, NEW_REL);
    const { services } = createApp({
      libraryRealDir: vault.realDir,
      authMode: "disabled_local_only",
      watcherEnabled: false,
    });
    try {
      await services.documents.scanLibrary();
      const doc = services.store.getDocumentByRelPath(NEW_REL)!;
      const { concept } = await createConceptWithEvidence(services, doc);
      const staleRaw = injectStaleConceptPage(vault, services, concept.note_path);
      expect(services.store.getConceptById(concept.id)!.concept.evidence[0]?.relative_path).toBe(
        OLD_REL,
      );

      // 不经扫描对账，直接保存：真身里的存量证据随保存一并保鲜
      await services.command.updateConcept(concept.id, {
        name: concept.name,
        summary: concept.summary,
        key_points: concept.key_points,
        expected_file_sha256: sha256(staleRaw),
      });
      const healed = readConceptFile(vault, concept.note_path);
      expect(healed).toContain(`relative_path: ${NEW_REL}`);
      expect(healed).not.toContain(OLD_REL);
    } finally {
      closeApp(services, vault);
    }
  });

  it("leaves pages it cannot patch line-by-line untouched", async () => {
    const vault = createTempVault("cheeses-concept-evidence-guard-");
    writeNote(vault, OLD_REL);
    const { services } = createApp({
      libraryRealDir: vault.realDir,
      authMode: "disabled_local_only",
      watcherEnabled: false,
    });
    try {
      await services.documents.scanLibrary();
      const doc = services.store.getDocumentByRelPath(OLD_REL)!;
      const { concept } = await createConceptWithEvidence(services, doc);
      // 手写成流式 evidence 的概念页：路径过期，但无法逐行定点替换
      const flowRaw = readConceptFile(vault, concept.note_path).replace(
        /evidence:\n {2}- document_id: ([^\n]+)\n {4}relative_path: [^\n]+\n {4}content_hash: ([^\n]+)\n {4}locator: ([^\n]+)\n {4}excerpt: ([^\n]+)\n/,
        'evidence: [{document_id: $1, relative_path: "旧目录/interview.md", content_hash: "$2", locator: "$3", excerpt: "$4"}]\n',
      );
      expect(flowRaw).toContain("evidence: [{");
      fs.writeFileSync(path.join(vault.realDir, concept.note_path), flowRaw, "utf8");
      // 格式异常的概念页：只读禁写
      const brokenRaw = "---\nname: [未闭合\n---\n# 坏页\n";
      fs.writeFileSync(path.join(vault.realDir, "concepts", "broken-page.md"), brokenRaw, "utf8");

      moveNote(vault, OLD_REL, NEW_REL);
      const scan = await services.documents.scanLibrary();
      expect(scan.auto_moved_docs).toEqual([{ from_path: OLD_REL, to_path: NEW_REL }]);
      expect(services.store.getConceptById(concept.id)!.concept.format_status).toBe("valid");

      // 宁可保留过期路径，也不让系统静默重排用户手写内容
      expect(readConceptFile(vault, concept.note_path)).toBe(flowRaw);
      expect(readConceptFile(vault, "concepts/broken-page.md")).toBe(brokenRaw);
      expect(auditRows(services, "concept.evidence_path_sync")).toHaveLength(0);
    } finally {
      closeApp(services, vault);
    }
  });
});
