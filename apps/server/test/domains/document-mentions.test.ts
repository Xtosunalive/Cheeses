import type { Concept, PendingConcept } from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import { buildDocumentMentionsProjection } from "../../src/domains/documents/document-mentions.js";

describe("domains/documents/document-mentions（无数据库纯单测）", () => {
  it("合并已确认证据行绑定与待确认候选并过滤黑名单隔离证据", () => {
    const certified: Concept = {
      id: "c1",
      name: "打印队列",
      aliases: ["出票队列"],
      summary: "出票顺序处理队列",
      key_points: [],
      tags: [],
      domain_ids: ["d0000001-0000-4000-8000-000000000001"],
      certification: "certified",
      ontology_version: 1,
      properties: {},
      evidence: [
        {
          document_id: "doc-1",
          relative_path: "票务/现场.md",
          content_hash: "h1",
          locator: "L3",
          excerpt: "检查打印队列",
        },
      ],
      lifecycle: "active",
      format_status: "valid",
      note_path: "concepts/c1.md",
      created_by_user_id: "u1",
    };
    const pending: PendingConcept = {
      pending_key: "pk-1",
      origin: "wikilink",
      run_id: "",
      name: "排练厅",
      certification: "pending",
      draft_summary: "",
      draft_key_points: [],
      draft_aliases: [],
      draft_properties: {},
      evidence: [
        {
          document_id: "doc-1",
          relative_path: "票务/现场.md",
          content_hash: "h1",
          locator: "L1",
          excerpt: "排练厅打了两张票",
        },
      ],
      owner_user_id: null,
    };

    const res = buildDocumentMentionsProjection({
      documentId: "doc-1",
      discoveredMentions: [],
      certifiedConcepts: [certified],
      pendingConcepts: [pending],
      ignorePaths: [],
      resolveDoc: () => ({ relative_path: "票务/现场.md" }),
    });

    expect(res.mentioned_concepts.map((m) => m.name)).toEqual(["打印队列", "排练厅"]);
    expect(res.line_bindings.L3?.[0]?.concept_id).toBe("c1");
    expect(res.line_bindings.L1?.[0]?.pending_key).toBe("pk-1");
  });
});
