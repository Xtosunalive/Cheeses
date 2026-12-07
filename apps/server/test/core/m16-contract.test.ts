import fs from "node:fs";
import path from "node:path";
import {
  type AuthContext,
  CheesesError,
  ConceptActivityResponseSchema,
  ConceptObservabilityResponseSchema,
  DomainAssetsTreeResponseSchema,
  ERROR_REGISTRY,
  EvidenceWithStatusSchema,
  MemberSourceDirSchema,
  PatchDocumentAuthorRequestSchema,
  PatchDocumentAuthorResponseSchema,
  PutDomainStewardsRequestSchema,
  PutDomainStewardsResponseSchema,
  SPEC_VERSION,
} from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import { createTempVault } from "../../../../vitest.setup.js";
import { createApp } from "../../src/app.js";
import {
  insertActivityEvent,
  listConceptActivityEvents,
} from "../../src/core/collab-sqlite-ops.js";
import { loadOntologyFile } from "../../src/core/loader-truth.js";
import { serializeYamlFile } from "../../src/core/loader-yaml.js";
import {
  normalizeMemberSourceDirPrefix,
  resolveDocumentAuthorFromDirs,
  validateMemberSourceDirs,
} from "../../src/core/validator-v2.js";

const aliceAuth: AuthContext = {
  kind: "user",
  account_id: "acc-alice",
  user_id: "u-alice",
  system_role: "contributor",
  steward_domain_ids: [],
};

const bobAuth: AuthContext = {
  kind: "user",
  account_id: "acc-bob",
  user_id: "u-bob",
  system_role: "contributor",
  steward_domain_ids: [],
};

const ownerAuth: AuthContext = {
  kind: "user",
  account_id: "acc-owner",
  user_id: "u-owner",
  system_role: "owner",
  steward_domain_ids: [],
};

describe("v2.0 M16 Wave 1 contracts, member_source_dirs, author isolation & activity_events", () => {
  it("validates M16 shared schemas and ERROR_REGISTRY entries", () => {
    expect(ERROR_REGISTRY.AUTHOR_LOCKED_BY_MEMBER_DIR.status).toBe(409);

    expect(
      MemberSourceDirSchema.parse({
        user_id: "u-alice",
        path_prefix: "members/alice/",
      }).user_id,
    ).toBe("u-alice");
    expect(
      PutDomainStewardsRequestSchema.parse({ steward_user_ids: ["u-alice"] }).steward_user_ids,
    ).toEqual(["u-alice"]);
    expect(
      PutDomainStewardsResponseSchema.parse({
        domain: {
          id: "d-1",
          name: "架构域",
          color: "sky",
          match_tags: [],
          linked_doc_ids: [],
          linked_dir_prefixes: [],
          steward_user_ids: ["u-alice"],
        },
        ontology_version: 2,
      }).ontology_version,
    ).toBe(2);
    expect(
      DomainAssetsTreeResponseSchema.parse({
        domain_id: "d-1",
        tree: [],
        items: [],
        total: 0,
      }).total,
    ).toBe(0);
    expect(
      ConceptObservabilityResponseSchema.parse({
        concept_id: "c-1",
        drift_status: "synced",
        drifted_doc_count: 0,
        pii_tagged: false,
        mcp_accessible: false,
        evidence_doc_count: 1,
        updated_at: null,
        created_by_user_id: "u-alice",
        updated_by_user_id: "u-alice",
        created_by_display: "Alice",
        updated_by_display: "Alice",
      }).drift_status,
    ).toBe("synced");
    expect(
      ConceptActivityResponseSchema.parse({
        events: [
          {
            event_id: "ev-1",
            target_kind: "concept",
            target_id: "c-1",
            actor_user_id: "u-alice",
            event_type: "concept.create",
            summary: "新建概念",
            payload: {},
            created_at: "2026-12-07T00:00:00Z",
          },
        ],
      }).events,
    ).toHaveLength(1);
    expect(
      PatchDocumentAuthorRequestSchema.parse({ author_user_id: null }).author_user_id,
    ).toBeNull();
    expect(
      PatchDocumentAuthorResponseSchema.parse({
        document: {
          id: "doc-1",
          relative_path: "notes/a.md",
          title: "A",
          content_hash: "sha256:1",
          acknowledged_hash: "sha256:1",
          status: "synced",
          ingested_at: "2026-12-07T00:00:00Z",
          acknowledged_at: "2026-12-07T00:00:00Z",
          author_user_id: "u-alice",
          author_locked: false,
        },
      }).document.author_locked,
    ).toBe(false);
    expect(
      EvidenceWithStatusSchema.parse({
        document_id: "doc-1",
        relative_path: "",
        content_hash: "sha256:1",
        locator: "L1",
        excerpt: "摘录",
        source_exists: true,
        document_title: "他人文档标题",
        can_open_source: false,
      }).can_open_source,
    ).toBe(false);
  });

  it("normalizes and validates member_source_dirs[] and rejects traversal/absolute/system dirs", () => {
    expect(normalizeMemberSourceDirPrefix("./members\\liming")).toBe("members/liming/");
    expect(normalizeMemberSourceDirPrefix("team/sub/")).toBe("team/sub/");

    for (const bad of [
      "",
      "   ",
      "/abs/dir",
      "C:/abs/dir",
      "../escape",
      "members/../escape",
      ".git/hooks",
      "notes/.hidden",
      "concepts/sub",
      "ontology/sub",
      ".obsidian",
      ".cheeses",
    ]) {
      expect(() => normalizeMemberSourceDirPrefix(bad)).toThrowError(CheesesError);
    }

    expect(() =>
      validateMemberSourceDirs([
        { user_id: "u-1", path_prefix: "./members/a" },
        { user_id: "u-2", path_prefix: "members/a/" },
      ]),
    ).toThrowError(CheesesError);

    const resolved = resolveDocumentAuthorFromDirs(
      "members/alice/private/note.md",
      [
        { user_id: "u-team", path_prefix: "members/" },
        { user_id: "u-alice", path_prefix: "members/alice/" },
      ],
      "u-fallback",
    );
    expect(resolved).toEqual({ author_user_id: "u-alice", author_locked: true });

    const unmatched = resolveDocumentAuthorFromDirs(
      "shared/public.md",
      [{ user_id: "u-alice", path_prefix: "members/alice/" }],
      "u-fallback",
    );
    expect(unmatched).toEqual({ author_user_id: "u-fallback", author_locked: false });
  });

  it("derives author_user_id & author_locked on load/scan and enforces 409 lock on updateSourceDocumentAuthor", async () => {
    const vault = createTempVault("cheeses-m16-author-");
    const ontology = loadOntologyFile(vault.realDir).file;
    ontology.member_source_dirs = [
      { user_id: "u-alice", path_prefix: "members/alice/", added_at: "2026-12-07T00:00:00Z" },
    ];
    fs.mkdirSync(path.join(vault.realDir, "ontology"), { recursive: true });
    fs.writeFileSync(
      path.join(vault.realDir, "ontology/ontology.yaml"),
      serializeYamlFile(ontology),
      "utf8",
    );
    fs.mkdirSync(path.join(vault.realDir, "members/alice"), { recursive: true });
    fs.mkdirSync(path.join(vault.realDir, "shared"), { recursive: true });
    fs.writeFileSync(
      path.join(vault.realDir, "members/alice/a.md"),
      "# Alice Note\n\n[[术语A]]",
      "utf8",
    );
    fs.writeFileSync(path.join(vault.realDir, "shared/b.md"), "# Shared Note\n\n[[术语B]]", "utf8");

    const now = "2026-12-07T00:00:00Z";
    fs.writeFileSync(
      path.join(vault.realDir, "ontology/sources.yaml"),
      serializeYamlFile({
        spec_version: SPEC_VERSION,
        documents: [
          {
            id: "doc-alice",
            relative_path: "members/alice/a.md",
            title: "Alice Note",
            acknowledged_hash: "sha256:1",
            ingested_at: now,
            acknowledged_at: now,
          },
          {
            id: "doc-shared",
            relative_path: "shared/b.md",
            title: "Shared Note",
            acknowledged_hash: "sha256:2",
            ingested_at: now,
            acknowledged_at: now,
            author_user_id: null,
          },
        ],
      }),
      "utf8",
    );

    const { services } = createApp({
      libraryRealDir: vault.realDir,
      authMode: "disabled_local_only",
    });
    try {
      await services.store.rebuildFromDisk();
      const aliceDoc = services.store.getDocumentById("doc-alice");
      const sharedDoc = services.store.getDocumentById("doc-shared");
      expect(aliceDoc?.document.author_user_id).toBe("u-alice");
      expect(aliceDoc?.document.author_locked).toBe(true);
      expect(sharedDoc?.document.author_user_id).toBeNull();
      expect(sharedDoc?.document.author_locked).toBe(false);

      // Locked doc rejects manual author change with 409
      await expect(
        services.command.updateSourceDocumentAuthor("doc-alice", "u-bob", ownerAuth),
      ).rejects.toMatchObject({ status: 409, code: "AUTHOR_LOCKED_BY_MEMBER_DIR" });

      // Unlocked doc allows manual author assignment and persists to sources.yaml
      const updated = await services.command.updateSourceDocumentAuthor(
        "doc-shared",
        "u-bob",
        ownerAuth,
      );
      expect(updated.author_user_id).toBe("u-bob");
      expect(updated.author_locked).toBe(false);
    } finally {
      services.collab.close();
    }
  });

  it("isolates documents, pending_concepts, synonym_clusters, pending_relations, search & wakeup by actor", async () => {
    const vault = createTempVault("cheeses-m16-iso-");
    const { services } = createApp({
      libraryRealDir: vault.realDir,
      authMode: "disabled_local_only",
    });
    try {
      const now = "2026-12-07T00:00:00Z";
      fs.mkdirSync(path.join(vault.realDir, "notes"), { recursive: true });
      fs.writeFileSync(
        path.join(vault.realDir, "notes/alice.md"),
        "# Alice\n\n领域驱动设计",
        "utf8",
      );
      fs.writeFileSync(path.join(vault.realDir, "notes/bob.md"), "# Bob\n\n领域驱动设计", "utf8");

      await services.command.upsertSourceDocument(
        {
          id: "doc-a",
          relative_path: "notes/alice.md",
          title: "Alice Doc",
          acknowledged_hash: "sha256:a",
          ingested_at: now,
          acknowledged_at: now,
          author_user_id: "u-alice",
        },
        { content_hash: "sha256:a", status: "synced", content_markdown: "# Alice\n\n领域驱动设计" },
      );
      await services.command.upsertSourceDocument(
        {
          id: "doc-b",
          relative_path: "notes/bob.md",
          title: "Bob Doc",
          acknowledged_hash: "sha256:b",
          ingested_at: now,
          acknowledged_at: now,
          author_user_id: "u-bob",
        },
        { content_hash: "sha256:b", status: "synced", content_markdown: "# Bob\n\n领域驱动设计" },
      );

      // Pending concepts auto-derive owner_user_id from document when omitted
      services.store.upsertPendingConcept({
        pending_key: "alice-term",
        name: "AliceTerm",
        certification: "pending",
        evidence: [
          {
            document_id: "doc-a",
            relative_path: "notes/alice.md",
            content_hash: "sha256:a",
            locator: "L3",
            excerpt: "领域驱动设计",
          },
        ],
      });
      services.store.upsertPendingConcept({
        pending_key: "bob-term",
        name: "BobTerm",
        certification: "pending",
        evidence: [
          {
            document_id: "doc-b",
            relative_path: "notes/bob.md",
            content_hash: "sha256:b",
            locator: "L3",
            excerpt: "领域驱动设计",
          },
        ],
      });

      services.store.insertSynonymCluster({
        cluster_id: "cl-bob",
        run_id: "run-1",
        target_mode: "merge_pending",
        primary_key: "bob-term",
        member_pending_keys: ["bob-term"],
        rationale: "test",
        created_at: now,
      });
      services.store.insertPendingRelation({
        pending_rel_id: "pr-bob",
        run_id: "run-1",
        source_ref_kind: "pending",
        source_ref: "bob-term",
        source_name: "BobTerm",
        target_ref_kind: "pending",
        target_ref: "alice-term",
        target_name: "AliceTerm",
        relation_type: "RELATED_TO",
        rationale: "test",
        evidence: [],
        created_at: now,
      });

      expect(services.store.listDocuments({ actor: aliceAuth }).map((d) => d.document.id)).toEqual([
        "doc-a",
      ]);
      expect(services.store.listDocuments({ actor: ownerAuth }).length).toBe(2);

      expect(services.store.listPendingConcepts(aliceAuth).map((p) => p.pending_key)).toEqual([
        "alice-term",
      ]);
      expect(services.store.listConcepts({ actor: aliceAuth }).counts.pending).toBe(1);
      expect(services.store.listConcepts({ actor: ownerAuth }).counts.pending).toBe(2);

      expect(services.store.listSynonymClusters(aliceAuth)).toHaveLength(0);
      expect(services.store.listSynonymClusters(bobAuth)).toHaveLength(1);
      expect(services.store.listPendingRelations(aliceAuth)).toHaveLength(0);
      expect(services.store.listPendingRelations(ownerAuth)).toHaveLength(1);

      const aliceSearch = services.store.search({ q: "领域驱动设计", limit: 10 }, aliceAuth);
      expect(aliceSearch.documents.map((d) => d.id)).toEqual(["doc-a"]);

      const createdConcept = await services.command.createConcept(
        {
          name: "领域驱动设计",
          aliases: [],
          summary: "一种软件建模方法论",
          key_points: ["以通用语言为核心"],
          tags: [],
          properties: {},
        },
        aliceAuth,
      );
      const wakeupAlice = services.store.wakeup(createdConcept.concept.id, aliceAuth);
      expect(wakeupAlice.suggestions.map((s) => s.document_id)).toEqual(["doc-a"]);
    } finally {
      services.collab.close();
    }
  });

  it("persists and lists concept activity_events on create, update, and manual insert", async () => {
    const vault = createTempVault("cheeses-m16-activity-");
    const { services } = createApp({
      libraryRealDir: vault.realDir,
      authMode: "disabled_local_only",
    });
    try {
      const now = new Date().toISOString();
      services.collab.db
        .prepare(
          "INSERT INTO org_users (user_id, name, department_id, role_title, email, status, source, updated_at) VALUES (?, ?, NULL, ?, ?, 'active', 'local', ?)",
        )
        .run("u-alice", "Alice", "架构师", "alice@example.com", now);

      const created = await services.command.createConcept(
        {
          name: "聚合根",
          aliases: [],
          summary: "DDD 中的一致性边界实体",
          key_points: ["外部只能引用聚合根"],
          tags: [],
          properties: {},
        },
        aliceAuth,
      );
      expect(created.concept.created_by_user_id).toBe("u-alice");

      await services.command.updateConcept(
        created.concept.id,
        {
          name: "聚合根",
          summary: "DDD 中的一致性边界根实体",
          key_points: ["外部只能引用聚合根", "内部保证事务一致性"],
          expected_file_sha256: created.file_sha256,
        },
        aliceAuth,
      );

      insertActivityEvent(services.collab, {
        targetKind: "concept",
        targetId: created.concept.id,
        actorUserId: "u-alice",
        eventType: "custom.note",
        summary: "手动记录测试事件",
        payloadJson: JSON.stringify({ note: "ok" }),
        createdAt: new Date(Date.now() + 1000).toISOString(),
      });

      const events = listConceptActivityEvents(services.collab, created.concept.id);
      expect(events.map((e) => e.event_type)).toEqual([
        "custom.note",
        "concept.update",
        "concept.create",
      ]);
      expect(events[0]?.actor_display).toBe("Alice");
      expect(events[0]?.payload).toEqual({ note: "ok" });
    } finally {
      services.collab.close();
    }
  });
});
