// @vitest-environment happy-dom
import { CertifiedConceptDetail } from "@/features/glossary/CertifiedConceptDetail";
import { ApiClientError, apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { ToastApiBinding } from "@/lib/toast";
import type { ConceptDetailResponse } from "@cheeses/shared";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App as AntApp } from "antd";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  KAFKA_CONCEPT_ID,
  buildKafkaConceptDetail,
  createInteractiveQueryClient,
  flushModalMotion,
  setupDomShims,
} from "./helpers/ui-test-utils";

vi.mock("@/lib/api-client", () => ({
  ApiClientError: class ApiClientError extends Error {
    constructor(
      public status: number,
      public code: string,
      message: string,
    ) {
      super(message);
    }
  },
  apiClient: {
    getSystemStatus: vi.fn(),
    scanLibrary: vi.fn(),
    rebuildIndex: vi.fn(),
    listConcepts: vi.fn(),
    getConceptDetail: vi.fn(),
    getPendingConceptDetail: vi.fn(),
    createConcept: vi.fn(),
    confirmConcept: vi.fn(),
    rejectConcept: vi.fn(),
    listDomains: vi.fn(),
    updateConcept: vi.fn(),
    search: vi.fn(),
    wakeup: vi.fn(),
    getDocumentDetail: vi.fn(),
    createRelation: vi.fn(),
    deleteRelation: vi.fn(),
    getDocumentsTree: vi.fn(),
    getSettings: vi.fn(),
    addIgnorePath: vi.fn(),
    removeIgnorePath: vi.fn(),
    updateWatcherEnabled: vi.fn(),
    listOrgUsers: vi.fn(async () => ({ users: [], accounts: [] })),
  },
}));

const DETAIL: ConceptDetailResponse = buildKafkaConceptDetail();

function DetailHarness() {
  return (
    <AntApp>
      <ToastApiBinding />
      <CertifiedConceptDetail
        conceptId={KAFKA_CONCEPT_ID}
        libraryName="demo-vault"
        onOpenConcept={() => undefined}
        onOpenPendingConcept={() => undefined}
        onOpenDocument={() => undefined}
        onOpenInGraph={() => undefined}
        onBackToOrigin={() => undefined}
      />
    </AntApp>
  );
}

function renderDetail(client = createInteractiveQueryClient()): void {
  render(
    <QueryClientProvider client={client}>
      <DetailHarness />
    </QueryClientProvider>,
  );
}

describe("SPEC concept detail read/edit separation (ADR-037)", () => {
  beforeEach(() => {
    setupDomShims();
    vi.mocked(apiClient.getConceptDetail).mockReset();
    vi.mocked(apiClient.getConceptDetail).mockResolvedValue(DETAIL);
    vi.mocked(apiClient.listConcepts).mockReset();
    vi.mocked(apiClient.listConcepts).mockResolvedValue({
      items: [],
      groups: [],
      counts: { all: 0, pending: 0, certified: 0, invalid: 0 },
      tags: [],
      known_property_keys: ["通信协议", "保留期"],
    });
    vi.mocked(apiClient.updateConcept).mockReset();
    vi.mocked(apiClient.updateConcept).mockResolvedValue({
      concept: DETAIL.concept,
      file_sha256: "sha256:next",
      ontology_version: 3,
    });
  });

  afterEach(() => {
    cleanup();
    flushModalMotion();
  });

  it("read mode shows the flat document-flow sections (ADR-075) and only the 编辑 action", async () => {
    renderDetail();
    const root = await screen.findByTestId("certified-concept-detail");
    expect(root.getAttribute("data-mode")).toBe("read");

    expect(screen.getByTestId("btn-edit-concept")).not.toBeNull();
    expect(screen.queryByTestId("btn-save-concept")).toBeNull();
    expect(screen.queryByTestId("btn-cancel-edit-concept")).toBeNull();
    expect(screen.getByTestId("btn-back-to-origin")).not.toBeNull();
    // independent read frames with content from the query truth
    expect(screen.getByText("高吞吐分布式消息系统。")).not.toBeNull();
    expect(screen.getByTestId("read-key-points-list")).not.toBeNull();
    // save validation summary is not rendered while read-only
    expect(screen.queryByTestId("certified-form-error")).toBeNull();
  });

  it("clicking 编辑 enters the AntD form edit mode; save stays disabled until a real change", async () => {
    const user = userEvent.setup();
    renderDetail();
    await screen.findByTestId("certified-concept-detail");
    await user.click(screen.getByTestId("btn-edit-concept"));

    const root = screen.getByTestId("certified-concept-detail");
    expect(root.getAttribute("data-mode")).toBe("edit");
    const saveButton = screen.getByTestId("btn-save-concept") as HTMLButtonElement;
    expect(saveButton.disabled).toBe(true);
    expect(screen.getByTestId("btn-cancel-edit-concept")).not.toBeNull();

    // Touch a field but revert: dirty must go back to false (snapshot compare)
    const summary = screen.getByTestId("edit-summary-input");
    await user.type(summary, "x");
    expect((screen.getByTestId("btn-save-concept") as HTMLButtonElement).disabled).toBe(false);
    await user.type(summary, "{backspace}");
    await waitFor(() =>
      expect((screen.getByTestId("btn-save-concept") as HTMLButtonElement).disabled).toBe(true),
    );

    // A real difference enables 保存
    await user.type(summary, " 零拷贝传输优先。");
    expect((screen.getByTestId("btn-save-concept") as HTMLButtonElement).disabled).toBe(false);
  });

  it("saving PATCHes the concept with expected_file_sha256 and returns to a clean read frame with a toast", async () => {
    const user = userEvent.setup();
    renderDetail();
    await screen.findByTestId("certified-concept-detail");
    await user.click(screen.getByTestId("btn-edit-concept"));

    const summary = screen.getByTestId("edit-summary-input");
    await user.type(summary, " 追加说明。");
    await user.click(screen.getByTestId("btn-save-concept"));

    await waitFor(() => expect(apiClient.updateConcept).toHaveBeenCalledTimes(1));
    const payload = vi.mocked(apiClient.updateConcept).mock.calls[0]?.[1] as Record<
      string,
      unknown
    >;
    expect(vi.mocked(apiClient.updateConcept).mock.calls[0]?.[0]).toBe(KAFKA_CONCEPT_ID);
    expect(payload.expected_file_sha256).toBe("sha256:deadbeef");
    expect(payload.name).toBe("Apache Kafka");
    expect(payload.summary).toContain("追加说明。");
    expect(Array.isArray(payload.key_points)).toBe(true);
    expect(payload.append_evidence).toBeUndefined();

    // success: toast + back to read mode
    expect(await screen.findByTestId("app-toast")).not.toBeNull();
    expect(screen.getByTestId("app-toast").textContent).toContain("已保存");
    await waitFor(() =>
      expect(screen.getByTestId("certified-concept-detail").getAttribute("data-mode")).toBe("read"),
    );
    expect(screen.getByTestId("btn-edit-concept")).not.toBeNull();
    expect(screen.queryByTestId("btn-save-concept")).toBeNull();
  });

  it("cancel without changes exits directly; cancel with changes asks for discard confirmation", async () => {
    const user = userEvent.setup();
    renderDetail();
    await screen.findByTestId("certified-concept-detail");
    await user.click(screen.getByTestId("btn-edit-concept"));

    // No changes yet: cancel returns to read mode with no confirm dialog
    await user.click(screen.getByTestId("btn-cancel-edit-concept"));
    expect(screen.getByTestId("certified-concept-detail").getAttribute("data-mode")).toBe("read");
    expect(screen.queryAllByText("放弃未保存的修改？")).toHaveLength(0);

    // With changes: confirm dialog guards the discard (AntD renders the title in
    // both the modal shell and the confirm body, hence findAllByText)
    await user.click(screen.getByTestId("btn-edit-concept"));
    await user.type(screen.getByTestId("edit-summary-input"), " 又改了。");
    await user.click(screen.getByTestId("btn-cancel-edit-concept"));
    expect((await screen.findAllByText("放弃未保存的修改？")).length).toBeGreaterThan(0);
    expect(apiClient.updateConcept).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "放弃修改" }));
    flushModalMotion();
    await waitFor(() =>
      expect(screen.getByTestId("certified-concept-detail").getAttribute("data-mode")).toBe("read"),
    );
  });

  it("a 409 conflict keeps the existing reload-disk dialog instead of overwriting silently", async () => {
    vi.mocked(apiClient.updateConcept).mockRejectedValue(
      new (ApiClientError as new (s: number, c: string, m: string) => ApiClientError)(
        409,
        "CONFLICT",
        "概念已被外部修改",
      ),
    );
    const user = userEvent.setup();
    renderDetail();
    await screen.findByTestId("certified-concept-detail");
    await user.click(screen.getByTestId("btn-edit-concept"));
    await user.type(screen.getByTestId("edit-summary-input"), " 触发冲突。");
    await user.click(screen.getByTestId("btn-save-concept"));

    expect(await screen.findByTestId("conflict-409-dialog")).not.toBeNull();
    expect(screen.getByTestId("btn-conflict-reload")).not.toBeNull();
    // edit mode is kept so the user can decide; no silent overwrite
    expect(screen.getByTestId("certified-concept-detail").getAttribute("data-mode")).toBe("edit");
  });
});
