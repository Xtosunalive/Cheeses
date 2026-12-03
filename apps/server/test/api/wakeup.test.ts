import fs from "node:fs";
import path from "node:path";
import {
  API_PATHS,
  ApiErrorEnvelopeSchema,
  ConceptDetailResponseSchema,
  ConceptWakeupResponseSchema,
  ConceptWriteResponseSchema,
  DocumentDetailResponseSchema,
  DocumentsTreeResponseSchema,
  ScanLibraryResponseSchema,
  apiPathHelpers,
  normalizeTerm,
} from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import { createTempVault } from "../../../../vitest.setup.js";
import { createApp } from "../../src/app.js";

function writeVaultFile(vaultDir: string, relPath: string, content: string): void {
  const abs = path.join(vaultDir, relPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, "utf8");
}

async function jsonRequest(
  app: ReturnType<typeof createApp>["app"],
  method: string,
  urlPath: string,
  body?: unknown,
): Promise<{ status: number; json: unknown }> {
  const init: RequestInit = { method };
  if (body !== undefined) {
    init.headers = { "content-type": "application/json" };
    init.body = JSON.stringify(body);
  }
  const res = await app.request(urlPath, init);
  return { status: res.status, json: await res.json() };
}

describe("SPEC wakeup.test.ts (GET /api/concepts/:id/wakeup FTS5 反向唤醒，AC-R4-05)", () => {
  it("suggests only unlinked historical documents (bound doc A excluded, unlinked alias doc B suggested), disappears after append_evidence adoption, 404 on unknown id, original .md zero byte changes", async () => {
    const vault = createTempVault();
    const docAContent = "# 文档甲\n概念甲的首次出处，见 [[概念甲]]。\n";
    const docBContent = "# 文档乙\n这里独立提到了别名甲的历史用法，没有双链。\n";
    writeVaultFile(vault.realDir, "notes/doc-a.md", docAContent);
    writeVaultFile(vault.realDir, "notes/doc-b.md", docBContent);

    // Byte snapshot of the original .md files — must stay identical through every step below.
    const originalBytes = new Map<string, Buffer>();
    for (const relPath of ["notes/doc-a.md", "notes/doc-b.md"]) {
      originalBytes.set(relPath, fs.readFileSync(path.join(vault.realDir, relPath)));
    }

    const { app, services } = createApp({ libraryRealDir: vault.realDir });
    await services.system.initializeOnBoot();

    const scan = ScanLibraryResponseSchema.parse(
      (await jsonRequest(app, "POST", API_PATHS.LIBRARY_SCAN)).json,
    );
    expect(scan.pending_count).toBe(1);

    const confirmed = ConceptWriteResponseSchema.parse(
      (
        await jsonRequest(app, "POST", API_PATHS.CONCEPTS_CONFIRM, {
          pending_key: normalizeTerm("概念甲"),
          name: "概念甲",
          aliases: ["别名甲"],
          summary: "用于验证反向唤醒的概念甲。",
          key_points: ["概念甲核心要点"],
        })
      ).json,
    );
    const conceptId = confirmed.concept.id;

    // 1. Wakeup suggests unlinked doc B (alias text, no wikilink) and NEVER bound doc A
    const wakeup1 = ConceptWakeupResponseSchema.strict().parse(
      (await jsonRequest(app, "GET", apiPathHelpers.conceptWakeupById(conceptId))).json,
    );
    expect(wakeup1.concept_id).toBe(conceptId);
    expect(wakeup1.name).toBe("概念甲");
    expect(wakeup1.suggestions).toHaveLength(1);
    const suggestionB = wakeup1.suggestions[0]!;
    expect(suggestionB.relative_path).toBe("notes/doc-b.md");
    expect(suggestionB.locator).toMatch(/^L\d+$/);
    expect(suggestionB.excerpt).toContain("别名甲");

    // 2. Adopt doc B via PATCH append_evidence (人工确认收录，绝不改原文)
    const docs = DocumentsTreeResponseSchema.parse(
      (await jsonRequest(app, "GET", API_PATHS.DOCUMENTS_TREE)).json,
    );
    const docBListItem = docs.items.find((item) => item.relative_path === "notes/doc-b.md");
    expect(docBListItem).toBeDefined();
    const docBDetail = DocumentDetailResponseSchema.parse(
      (await jsonRequest(app, "GET", apiPathHelpers.documentById(docBListItem!.id))).json,
    );

    const patchRes = await jsonRequest(app, "PATCH", apiPathHelpers.conceptById(conceptId), {
      name: "概念甲",
      summary: "用于验证反向唤醒的概念甲。",
      key_points: ["概念甲核心要点"],
      aliases: ["别名甲"],
      append_evidence: {
        document_id: docBListItem!.id,
        relative_path: "notes/doc-b.md",
        content_hash: docBDetail.document.content_hash,
        locator: "L2",
        excerpt: "这里独立提到了别名甲的历史用法，没有双链。",
      },
      expected_file_sha256: confirmed.file_sha256,
    });
    expect(patchRes.status).toBe(200);
    const patched = ConceptWriteResponseSchema.parse(patchRes.json);
    expect(patched.concept.evidence.some((ev) => ev.document_id === docBListItem!.id)).toBe(true);

    // 3. After adoption doc B is bound — wakeup no longer suggests it
    const wakeup2 = ConceptWakeupResponseSchema.strict().parse(
      (await jsonRequest(app, "GET", apiPathHelpers.conceptWakeupById(conceptId))).json,
    );
    expect(wakeup2.suggestions).toEqual([]);

    // 4. Concept detail shows both evidences alive (doc A via pending inheritance, doc B via adoption)
    const detail = ConceptDetailResponseSchema.parse(
      (await jsonRequest(app, "GET", apiPathHelpers.conceptById(conceptId))).json,
    );
    expect(detail.evidence.map((ev) => ev.relative_path).sort()).toEqual([
      "notes/doc-a.md",
      "notes/doc-b.md",
    ]);
    expect(detail.evidence.every((ev) => ev.source_exists)).toBe(true);

    // 5. Unknown concept id -> 404 NOT_FOUND envelope
    const unknownRes = await jsonRequest(
      app,
      "GET",
      apiPathHelpers.conceptWakeupById("00000000-0000-4000-8000-000000000000"),
    );
    expect(unknownRes.status).toBe(404);
    expect(ApiErrorEnvelopeSchema.parse(unknownRes.json).error.code).toBe("NOT_FOUND");

    // 6. Original .md files byte-identical across scan / confirm / wakeup / patch (AC-R1-02)
    for (const [relPath, bytes] of originalBytes) {
      expect(fs.readFileSync(path.join(vault.realDir, relPath)).equals(bytes)).toBe(true);
    }
  });
});
