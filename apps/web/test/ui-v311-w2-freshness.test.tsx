// @vitest-environment happy-dom
import { EvidenceDriftDiffBox } from "@/features/glossary/EvidenceDriftDiffBox";
import { FreshnessDot } from "@/features/glossary/FreshnessDot";
import * as freshnessApi from "@/lib/api-client-freshness";
import type { ConceptDetailResponse, EvidenceWithStatus } from "@cheeses/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { App as AntdApp } from "antd";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function renderWithProviders(ui: ReactNode) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={qc}>
      <AntdApp>{ui}</AntdApp>
    </QueryClientProvider>,
  );
}

const BASE_CONCEPT: ConceptDetailResponse["concept"] = {
  id: "concept-1",
  name: "串行写队列",
  aliases: [],
  summary: "正式知识落盘经单一串行队列原子执行。",
  key_points: ["原子落盘"],
  tags: [],
  domain_ids: ["dom-1"],
  certification: "certified",
  lifecycle: "active",
  format_status: "valid",
  ontology_version: 1,
  note_path: "ontology/concepts/concept-1.md",
  properties: {},
  evidence: [],
};

describe("v3.11 W2 FreshnessDot & EvidenceDriftDiffBox", () => {
  it("renders nothing for fresh or undefined status (zero noise), and renders dot for changed/deleted", () => {
    const { container, rerender } = renderWithProviders(<FreshnessDot freshness="fresh" />);
    expect(container.querySelector('[data-testid="concept-freshness-dot"]')).toBeNull();

    rerender(
      <AntdApp>
        <FreshnessDot freshness={undefined} />
      </AntdApp>,
    );
    expect(container.querySelector('[data-testid="concept-freshness-dot"]')).toBeNull();

    rerender(
      <AntdApp>
        <FreshnessDot freshness="source_changed" showLabel />
      </AntdApp>,
    );
    expect(screen.getByTestId("concept-freshness-dot").getAttribute("data-freshness")).toBe(
      "source_changed",
    );
    expect(screen.getByText("来源已变更")).toBeTruthy();

    rerender(
      <AntdApp>
        <FreshnessDot freshness="source_deleted" showLabel />
      </AntdApp>,
    );
    expect(screen.getByTestId("concept-freshness-dot").getAttribute("data-freshness")).toBe(
      "source_deleted",
    );
    expect(screen.getByText("来源已删除")).toBeTruthy();
  });

  it("shows side-by-side stored/current excerpt and invokes refreshConceptEvidence; retains state on failure", async () => {
    const refreshSpy = vi
      .spyOn(freshnessApi, "refreshConceptEvidence")
      .mockRejectedValueOnce(new Error("网络异常"))
      .mockResolvedValueOnce({
        concept: BASE_CONCEPT,
        file_sha256: "sha-new",
        ontology_version: 2,
      });

    const ev: EvidenceWithStatus = {
      document_id: "doc-1",
      relative_path: "queue.md",
      content_hash: "old-hash",
      locator: "L3",
      excerpt: "旧摘录内容",
      source_exists: true,
      freshness: "source_changed",
      drift_diff: {
        document_id: "doc-1",
        relative_path: "queue.md",
        locator: "L3",
        status: "source_changed",
        stored_excerpt: "旧摘录内容",
        current_excerpt: "新原文内容",
        current_locator: "L5",
        current_content_hash: "new-hash",
      },
    };

    renderWithProviders(
      <EvidenceDriftDiffBox
        evidence={ev}
        context={{
          conceptId: BASE_CONCEPT.id,
          fileSha256: "sha-1",
          concept: BASE_CONCEPT,
        }}
      />,
    );

    expect(screen.getByTestId("evidence-drift-stored").textContent).toBe("旧摘录内容");
    expect(screen.getByTestId("evidence-drift-current").textContent).toBe("新原文内容");

    // 1. Failure preserves diff box in place
    fireEvent.click(screen.getByTestId("btn-sync-evidence"));
    await waitFor(() => expect(refreshSpy).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(screen.getByTestId("btn-sync-evidence").className).not.toContain("ant-btn-loading"),
    );
    expect(screen.getByTestId("evidence-drift-diff-box")).toBeTruthy();

    // 2. Retry succeeds with shifted new_locator payload
    fireEvent.click(screen.getByTestId("btn-sync-evidence"));
    await waitFor(() => expect(refreshSpy).toHaveBeenCalledTimes(2));
    expect(refreshSpy).toHaveBeenLastCalledWith("concept-1", {
      document_id: "doc-1",
      locator: "L3",
      new_locator: "L5",
      expected_file_sha256: "sha-1",
    });
  });

  it("renders source_deleted guidance with edit entry and hides sync button", () => {
    const onEnterEdit = vi.fn();
    const ev: EvidenceWithStatus = {
      document_id: "doc-2",
      relative_path: "deleted.md",
      content_hash: "old-hash",
      locator: "L1",
      excerpt: "已删除文档内容",
      source_exists: false,
      freshness: "source_deleted",
    };

    renderWithProviders(
      <EvidenceDriftDiffBox
        evidence={ev}
        context={{
          conceptId: BASE_CONCEPT.id,
          fileSha256: "sha-1",
          concept: BASE_CONCEPT,
          onEnterEdit,
        }}
      />,
    );

    expect(screen.getByTestId("evidence-source-deleted-box")).toBeTruthy();
    expect(screen.queryByTestId("btn-sync-evidence")).toBeNull();
    fireEvent.click(screen.getByTestId("btn-enter-edit-remove-deleted"));
    expect(onEnterEdit).toHaveBeenCalledTimes(1);
  });
});
