import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { API_PATHS, ConceptFrontmatterSchema, ListConceptsResponseSchema } from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import { createTempVault } from "../../../../vitest.setup.js";
import { createApp } from "../../src/app.js";
import { splitMarkdownFrontmatter } from "../../src/core/block-patcher.js";
import { serializeConceptMarkdown } from "../../src/core/loader-concepts.js";
import { parseStrictYaml } from "../../src/core/loader-yaml.js";
import { SqliteFtsReadModelStore } from "../../src/core/sqlite-store.js";

/**
 * v3.0 M24 概念卡 updated_at 解析器接线镜像测试（契约 06 §一.2）：
 * - 经 Command 写入的概念（revision + activity 同刻落账）→ GET /api/concepts 卡片带
 *   `updated_at` 且等于协作记录最近时刻；
 * - 纯磁盘扫描入库的外部概念页（零 collab 行）→ 回落文件 mtime（ISO 容差比对）。
 */

function closeStore(store: ReturnType<typeof createApp>["services"]["store"]): void {
  if (store instanceof SqliteFtsReadModelStore) {
    store.close();
  }
}

async function conceptCards(
  app: ReturnType<typeof createApp>["app"],
): Promise<ReturnType<typeof ListConceptsResponseSchema.parse>["items"]> {
  const res = await app.request(API_PATHS.CONCEPTS);
  expect(res.status).toBe(200);
  return ListConceptsResponseSchema.parse(await res.json()).items;
}

describe("概念卡 updated_at（collab 协作记录优先 → 文件 mtime 兜底）", () => {
  it("Command 创建的概念带 updated_at，且等于 revision/activity 最近 created_at", async () => {
    const vault = createTempVault("cheeses-updated-at-collab-");
    const { app, services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    const created = await services.command.createConcept({
      name: "协作概念",
      summary: "经 Command 写入的简介。",
      key_points: ["要点一"],
      aliases: [],
      tags: [],
      properties: {},
      allow_duplicate_name: true,
    });

    // 与 observability-service 同一路径核验 collab 行真实存在（revision + activity 同刻）
    const revisionRow = services.collab.db
      .prepare(
        "SELECT created_at FROM concept_revisions WHERE concept_id = ? ORDER BY created_at DESC, rev_id DESC LIMIT 1",
      )
      .get(created.concept.id) as { created_at: string } | undefined;
    const activityRow = services.collab.db
      .prepare(
        "SELECT created_at FROM activity_events WHERE target_kind = 'concept' AND target_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1",
      )
      .get(created.concept.id) as { created_at: string } | undefined;
    expect(revisionRow).toBeDefined();
    expect(activityRow).toBeDefined();

    const cards = await conceptCards(app);
    const card = cards.find((item) => item.id === created.concept.id);
    expect(card).toBeDefined();
    expect(card!.updated_at).toBeDefined();
    const expectedMs = Math.max(
      Date.parse(revisionRow!.created_at),
      Date.parse(activityRow!.created_at),
    );
    expect(Math.abs(Date.parse(card!.updated_at!) - expectedMs)).toBeLessThanOrEqual(1);
    closeStore(services.store);
    vault.cleanup();
  });

  it("零 collab 行的外部概念页回落文件 mtime（ISO 容差比对）", async () => {
    const vault = createTempVault("cheeses-updated-at-mtime-");
    const { app, services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    const seeded = await services.command.createConcept({
      name: "母本概念",
      summary: "用于派生外部概念页的母本。",
      key_points: ["要点一"],
      aliases: [],
      tags: [],
      properties: {},
      allow_duplicate_name: true,
    });
    // 母本即含 collab 行 → 先确认其 updated_at 不走 mtime 兜底
    const sourceAbs = path.join(vault.realDir, seeded.concept.note_path);
    const diskRaw = fs.readFileSync(sourceAbs, "utf8");
    const split = splitMarkdownFrontmatter(diskRaw);
    const parsed = parseStrictYaml(
      split.frontmatterRaw,
      ConceptFrontmatterSchema,
      seeded.concept.note_path,
    );
    if (!parsed.ok) {
      throw new Error("母本 frontmatter 应合法");
    }
    // 派生全新外部概念页（新 id/name，直接写盘、不经 Command → 零 collab 行）
    const twinFrontmatter = { ...parsed.data, id: crypto.randomUUID(), name: "外部概念" };
    const twinRel = "concepts/external-twin.md";
    fs.writeFileSync(
      path.join(vault.realDir, twinRel),
      serializeConceptMarkdown(twinFrontmatter, split.bodyRaw),
      "utf8",
    );
    await services.documents.scanLibrary();

    const twinAbs = path.join(vault.realDir, twinRel);
    const mtimeMs = fs.statSync(twinAbs).mtimeMs;
    const cards = await conceptCards(app);
    const twinCard = cards.find((item) => item.name === "外部概念");
    expect(twinCard).toBeDefined();
    expect(twinCard!.updated_at).toBeDefined();
    expect(Math.abs(Date.parse(twinCard!.updated_at!) - mtimeMs)).toBeLessThan(2000);
    closeStore(services.store);
    vault.cleanup();
  });
});
