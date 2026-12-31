import { EvidenceSection } from "@/features/glossary/ConceptEvidenceSection";
// @vitest-environment happy-dom
import { ConceptCardExpansionBody } from "@/features/glossary/concept-card-expansion";
import type { ConceptCard, EvidenceWithStatus } from "@cheeses/shared";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createInteractiveQueryClient, setupDomShims } from "./helpers/ui-test-utils";

function makeEvidence(overrides: Partial<EvidenceWithStatus> = {}): EvidenceWithStatus {
  return {
    document_id: "doc-arch",
    relative_path: "arch.md",
    content_hash: "sha256:old",
    locator: "L3",
    excerpt: "所有正式知识落盘经单一串行队列原子执行。",
    source_exists: true,
    source_status: "drifted",
    can_open_source: true,
    freshness: "fresh",
    ...overrides,
  };
}

function makeCard(overrides: Partial<ConceptCard> = {}): ConceptCard {
  return {
    id: "c-1",
    aliases: [],
    name: "串行落盘",
    summary: "知识落盘经单一队列。",
    key_points_preview: [],
    tags: [],
    certification: "certified",
    format_status: "valid",
    note_path: "concepts/serial.md",
    properties_count: 0,
    relations_count: 0,
    evidence_count: 1,
    ...overrides,
  };
}

describe("v3.14 W2 (#274) concept evidence effective locator (UI-R5-01)", () => {
  beforeEach(() => {
    setupDomShims();
  });

  afterEach(() => {
    cleanup();
  });

  it("renders resolved line with initial-position hint and opens the document at the new line", async () => {
    const onOpenDocument = vi.fn();
    const user = userEvent.setup();
    render(
      <EvidenceSection
        evidence={[makeEvidence({ resolved_locator: "L5", freshness: "fresh" })]}
        allSourcesRemoved={false}
        onOpenDocument={onOpenDocument}
      />,
    );

    const row = screen.getByTestId("concept-evidence-item");
    expect(row.textContent).toContain("第 5 行（初始位置：第 3 行）");
    expect(row.getAttribute("data-line-no")).toBe("5");
    expect(row.getAttribute("data-locator")).toBe("L3");
    expect(screen.queryByText("L3")).toBeNull();

    await user.click(row);
    expect(onOpenDocument).toHaveBeenCalledWith("doc-arch", 5);
  });

  it("keeps original locator digits on remove while sorting by numeric line", () => {
    render(
      <EvidenceSection
        evidence={[makeEvidence({ locator: "L12" }), makeEvidence({ locator: " l007 " })]}
        allSourcesRemoved={false}
        onOpenDocument={vi.fn()}
        onRemoveEvidence={vi.fn()}
      />,
    );
    const actions = screen.getAllByTestId("btn-remove-evidence");
    expect(actions.map((button) => button.getAttribute("aria-label"))).toEqual([
      "移除出处 L007",
      "移除出处 L12",
    ]);
  });

  it("falls back to the initial position without a hint when the anchor is unresolved", async () => {
    const onOpenDocument = vi.fn();
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={createInteractiveQueryClient()}>
        <EvidenceSection
          evidence={[
            makeEvidence({ freshness: "source_changed", drift_diff: undefined }),
            makeEvidence({
              document_id: "doc-gone",
              relative_path: "gone.md",
              locator: "L7",
              excerpt: "已删除来源的句子。",
              source_exists: false,
              freshness: "source_deleted",
            }),
          ]}
          allSourcesRemoved={false}
          onOpenDocument={onOpenDocument}
          freshnessContext={
            {
              conceptId: "c-1",
              fileSha256: "sha256:f",
              concept: { id: "c-1", name: "串行落盘" },
            } as never
          }
        />
      </QueryClientProvider>,
    );

    const rows = screen.getAllByTestId("concept-evidence-item");
    expect(rows[0]?.textContent).toContain("第 3 行");
    expect(rows[0]?.textContent).not.toContain("初始位置");
    expect(rows[0]?.getAttribute("data-line-no")).toBe("3");

    await user.click(rows[0] as HTMLElement);
    expect(onOpenDocument).toHaveBeenCalledWith("doc-arch", 3);

    // 删除来源保留警示，且不可点击跳转
    expect(screen.getByTestId("evidence-source-removed")).toBeTruthy();
    expect(screen.getByText("已删除来源的句子。").closest("button")).toBeNull();
  });

  it("shows the server-projected effective first-evidence line on the concept card", () => {
    const { rerender } = render(
      <ConceptCardExpansionBody
        card={makeCard({
          first_evidence_locator: "L243",
          first_evidence_resolved_locator: "L244",
        })}
        paths={["notes/arch.md"]}
      />,
    );
    expect(screen.getByTestId("concept-card-first-evidence-line").textContent).toBe(
      "第 244 行（初始位置：第 243 行）",
    );

    rerender(<ConceptCardExpansionBody card={makeCard()} paths={["notes/arch.md"]} />);
    expect(screen.queryByTestId("concept-card-first-evidence-line")).toBeNull();
  });
});
