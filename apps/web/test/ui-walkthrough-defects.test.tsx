// @vitest-environment happy-dom
import { ProposalReviewDrawer } from "@/features/governance";
import { annotateDuplicateGraphNodeNames } from "@/features/graph/graph-canvas-helpers";
import { buildBackupRestoreRiskText } from "@/features/settings/BackupRestoreCheckResult";
import { renderUnresolvedWikilinkPill } from "@/features/sources/wikilink-pill-primitives";
import type { ChangeProposal, DocumentResolvedLink, GraphNode } from "@cheeses/shared";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { App as AntApp } from "antd";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  annotateDuplicateConceptGroups,
  annotateDuplicateConceptNames,
  conceptDisplayName,
} from "../src/lib/concept-identity";
import { createInteractiveQueryClient, setupDomShims } from "./helpers/ui-test-utils";

function makeNode(id: string, name: string, notePath: string): GraphNode {
  return {
    id,
    name,
    aliases: [],
    summary: "",
    key_points: [],
    properties: {},
    tags: [],
    note_path: notePath,
    evidence_count: 0,
  };
}

const UNCHANGED_PROPOSAL: ChangeProposal = {
  proposal_id: "prop-unchanged",
  target_kind: "concept",
  target_id: "c-kafka",
  action_id: "concept.update",
  risk_tier: "L2",
  submitter_user_id: "u-alice",
  submitter_name: "Alice",
  assignee_steward_ids: [],
  base_file_sha256: "a1b2c3d4e5f67890",
  base_snapshot: { name: "Kafka", summary: "旧简介" },
  patch_payload: { name: "Kafka", summary: "新简介" },
  conflict_fields: [],
  status: "pending",
  reviewer_user_id: null,
  review_comment: "",
  created_at: "2026-12-29T00:00:00Z",
  resolved_at: null,
};

function makeUnresolvedLink(rawTarget: string): DocumentResolvedLink {
  return {
    link_kind: "wikilink",
    line: 1,
    column: 1,
    offset: 0,
    raw_target: rawTarget,
    display_text: null,
    status: "unresolved",
    target_document_id: null,
    target_relative_path: null,
    target_title: null,
    target_line: null,
    subpath_kind: null,
    subpath: null,
    target_subpath_missing: false,
  };
}

describe("walkthrough display defects", () => {
  beforeEach(() => {
    setupDomShims();
  });

  afterEach(() => {
    cleanup();
  });
  it("marks duplicate graph nodes with the file short ID", () => {
    const nodes = [
      makeNode("a", "灰度发布", "concepts/灰度发布-de226261.md"),
      makeNode("b", "灰度发布", "concepts/灰度发布-1234ab.md"),
      makeNode("c", "Kafka", "concepts/Kafka.md"),
    ];

    expect(annotateDuplicateGraphNodeNames(nodes).map((node) => node.name)).toEqual([
      "灰度发布·de226261",
      "灰度发布·1234ab",
      "Kafka",
    ]);
  });

  it("disambiguates duplicate concept cards and concept details with the same short ID", () => {
    const items = [
      { id: "a", name: "灰度发布", note_path: "concepts/灰度发布-de226261.md" },
      { id: "b", name: "灰度发布", note_path: "concepts/灰度发布-1234ab.md" },
    ];

    expect(annotateDuplicateConceptNames(items).map((item) => item.name)).toEqual([
      "灰度发布·de226261",
      "灰度发布·1234ab",
    ]);
    expect(conceptDisplayName(items[0]!, 2)).toBe("灰度发布·de226261");
    expect(conceptDisplayName({ name: "Kafka", note_path: "concepts/Kafka-1a2b3c.md" }, 1)).toBe(
      "Kafka",
    );
  });

  it("counts duplicate concept names across grouped views", () => {
    const groups = [
      {
        key: "type-a",
        label: "流程",
        count: 1,
        items: [{ id: "a", name: "灰度发布", note_path: "concepts/灰度发布-de226261.md" }],
      },
      {
        key: "type-b",
        label: "发布",
        count: 1,
        items: [{ id: "b", name: "灰度发布", note_path: "concepts/灰度发布-1234ab.md" }],
      },
    ];

    expect(annotateDuplicateConceptGroups(groups).map((group) => group.items[0]?.name)).toEqual([
      "灰度发布·de226261",
      "灰度发布·1234ab",
    ]);
  });

  it("renders unresolved wikilinks as an explicit missing-target state", () => {
    render(<AntApp>{renderUnresolvedWikilinkPill("unresolved", "[[灰度发布手册]]")}</AntApp>);
    const pill = screen.getByTestId("unresolved-wikilink-highlight");
    expect(pill.textContent).toContain("[[灰度发布手册]]");
    expect(pill.getAttribute("data-unresolved")).toBe("true");
  });

  it("explains that backup differences are version drift rather than corruption", () => {
    const summary = {
      source_docs_to_restore: 0,
      source_docs_skipped_existing: 35,
      files_to_replace: 3,
      files_to_add: 7,
      files_to_remove: 7,
      empty_dirs_count: 0,
    };
    const text = buildBackupRestoreRiskText(summary);

    expect(text).toContain("不代表备份包与当前库完全一致");
    expect(text).toContain("替换 3 个、新增 7 个、移除 7 个");
    expect(text).toContain("现有新增和修改会保留");
  });

  it("hides unchanged proposal fields and shows change source plus impact", () => {
    render(
      <QueryClientProvider client={createInteractiveQueryClient()}>
        <AntApp>
          <ProposalReviewDrawer proposal={UNCHANGED_PROPOSAL} mode="steward" onClose={() => {}} />
        </AntApp>
      </QueryClientProvider>,
    );

    const drawer = screen.getByTestId("proposal-review-drawer");
    expect(screen.getByTestId("proposal-change-summary").textContent).toContain(
      "提交时已核对内容基线",
    );
    expect(screen.getByTestId("proposal-change-summary").textContent).toContain("字段：简介");
    expect(screen.queryByTestId("proposal-no-field-changes")).toBeNull();
    expect(drawer.textContent).toContain("新简介");
    expect(drawer.textContent).not.toContain("概念名");
  });
});
