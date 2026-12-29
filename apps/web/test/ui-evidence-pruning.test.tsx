// @vitest-environment happy-dom
import { CertifiedConceptDetail } from "@/features/glossary/CertifiedConceptDetail";
import { PendingConceptDetail } from "@/features/glossary/PendingConceptDetail";
import { apiClient } from "@/lib/api-client";
import { ToastApiBinding } from "@/lib/toast";
import type { ConceptDetailResponse, PendingConceptDetailResponse } from "@cheeses/shared";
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
    getConceptDetail: vi.fn(),
    getPendingConceptDetail: vi.fn(),
    listConcepts: vi.fn(),
    confirmConcept: vi.fn(),
    rejectConcept: vi.fn(),
    listDomains: vi.fn(),
    updateConcept: vi.fn(),
    deleteRelation: vi.fn(),
    listOrgUsers: vi.fn(async () => ({ users: [], accounts: [] })),
  },
}));

const PENDING_TWO_EVIDENCE: PendingConceptDetailResponse = {
  pending_key: "张三",
  name: "张三",
  certification: "pending",
  draft_summary: "文档库开发负责人",
  evidence: [
    {
      document_id: "doc-team",
      relative_path: "notes/team.md",
      content_hash: "sha256:team",
      locator: "L1",
      excerpt: "[文档库]-开发负责人[[张三]]",
      source_exists: true,
      source_status: "synced",
    },
    {
      document_id: "doc-team",
      relative_path: "notes/team.md",
      content_hash: "sha256:team",
      locator: "L5",
      excerpt: "[产品推广]-销售负责人[[张三]]",
      source_exists: true,
      source_status: "synced",
    },
  ],
};

function buildCertifiedTwoEvidence(): ConceptDetailResponse {
  const base = buildKafkaConceptDetail();
  return {
    ...base,
    concept: {
      ...base.concept,
      name: "张三",
      evidence: PENDING_TWO_EVIDENCE.evidence.map(
        ({ document_id, relative_path, content_hash, locator, excerpt }) => ({
          document_id,
          relative_path,
          content_hash,
          locator,
          excerpt,
        }),
      ),
    },
    evidence: PENDING_TWO_EVIDENCE.evidence,
    evidence_by_document: [
      {
        document_id: "doc-team",
        relative_path: "notes/team.md",
        source_exists: true,
        source_status: "synced",
        items: PENDING_TWO_EVIDENCE.evidence,
      },
    ],
  };
}

describe("SPEC AC-R4-06 evidence pruning in pending confirm and certified edit UI", () => {
  beforeEach(() => {
    setupDomShims();
    vi.mocked(apiClient.getPendingConceptDetail).mockReset();
    vi.mocked(apiClient.getPendingConceptDetail).mockResolvedValue(PENDING_TWO_EVIDENCE);
    vi.mocked(apiClient.confirmConcept).mockReset();
    vi.mocked(apiClient.confirmConcept).mockResolvedValue({
      concept: buildCertifiedTwoEvidence().concept,
      file_sha256: "sha256:confirmed",
      ontology_version: 2,
    });
    vi.mocked(apiClient.getConceptDetail).mockReset();
    vi.mocked(apiClient.getConceptDetail).mockResolvedValue(buildCertifiedTwoEvidence());
    vi.mocked(apiClient.listConcepts).mockReset();
    vi.mocked(apiClient.listConcepts).mockResolvedValue({
      items: [],
      groups: [],
      counts: { all: 0, pending: 0, certified: 0, invalid: 0 },
      tags: [],
      known_property_keys: [],
    });
    vi.mocked(apiClient.updateConcept).mockReset();
    vi.mocked(apiClient.updateConcept).mockResolvedValue({
      concept: buildCertifiedTwoEvidence().concept,
      file_sha256: "sha256:updated",
      ontology_version: 3,
    });
  });

  afterEach(() => {
    cleanup();
    flushModalMotion();
  });

  it("pending confirm page allows removing mismatched evidence down to 1, restoring, and submits filtered evidence", async () => {
    const user = userEvent.setup();
    const client = createInteractiveQueryClient();
    render(
      <QueryClientProvider client={client}>
        <AntApp>
          <ToastApiBinding />
          <PendingConceptDetail
            pendingKey="张三"
            onConfirmed={() => undefined}
            onRejected={() => undefined}
            onOpenDocument={() => undefined}
          />
        </AntApp>
      </QueryClientProvider>,
    );

    await screen.findByTestId("pending-concept-detail");
    const removeButtons = screen.getAllByTestId("btn-remove-evidence") as HTMLButtonElement[];
    expect(removeButtons).toHaveLength(2);
    expect(removeButtons[0]?.disabled).toBe(false);
    expect(removeButtons[1]?.disabled).toBe(false);

    // Remove L5 -> only L1 remains, and its remove button becomes disabled (min 1)
    await user.click(removeButtons[1]!);
    const remainingButtons = screen.getAllByTestId("btn-remove-evidence") as HTMLButtonElement[];
    expect(remainingButtons).toHaveLength(1);
    expect(remainingButtons[0]?.disabled).toBe(true);
    expect(screen.getByTestId("btn-restore-pending-evidence").textContent).toContain("1");

    // Restore brings both back
    await user.click(screen.getByTestId("btn-restore-pending-evidence"));
    expect(screen.getAllByTestId("btn-remove-evidence")).toHaveLength(2);

    // Remove L5 again, fill key point, and confirm
    await user.click(screen.getAllByTestId("btn-remove-evidence")[1]!);
    await user.click(screen.getByTestId("pending-key-points-collapse"));
    await screen.findByTestId("keypoint-input-0");
    await user.type(screen.getByTestId("keypoint-input-0"), "负责文档库核心研发");
    await user.click(screen.getByTestId("btn-confirm-concept"));

    await waitFor(() => expect(apiClient.confirmConcept).toHaveBeenCalledTimes(1));
    const payload = vi.mocked(apiClient.confirmConcept).mock.calls[0]?.[0];
    expect(payload?.evidence).toEqual([
      {
        document_id: "doc-team",
        relative_path: "notes/team.md",
        content_hash: "sha256:team",
        locator: "L1",
        excerpt: "[文档库]-开发负责人[[张三]]",
      },
    ]);
  });

  it("certified edit mode exposes evidence removal, tracks dirty state, allows 0 evidences, and submits remove_evidence", async () => {
    const user = userEvent.setup();
    const client = createInteractiveQueryClient();
    render(
      <QueryClientProvider client={client}>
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
      </QueryClientProvider>,
    );

    await screen.findByTestId("certified-concept-detail");
    // Read mode must not show remove buttons
    expect(screen.queryByTestId("btn-remove-evidence")).toBeNull();

    // Enter edit mode -> remove buttons appear, save stays disabled before changes
    await user.click(screen.getByTestId("btn-edit-concept"));
    expect((screen.getByTestId("btn-save-concept") as HTMLButtonElement).disabled).toBe(true);
    const editRemoveBtns = screen.getAllByTestId("btn-remove-evidence") as HTMLButtonElement[];
    expect(editRemoveBtns).toHaveLength(2);

    // Removing L5 makes the form dirty and enables Save
    await user.click(editRemoveBtns[1]!);
    expect((screen.getByTestId("btn-save-concept") as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByTestId("btn-restore-edit-evidence").textContent).toContain("1");

    // Restoring returns dirty to false
    await user.click(screen.getByTestId("btn-restore-edit-evidence"));
    expect((screen.getByTestId("btn-save-concept") as HTMLButtonElement).disabled).toBe(true);

    // Certified edit allows removing all evidences (down to 0)
    await user.click(screen.getAllByTestId("btn-remove-evidence")[1]!);
    await user.click(screen.getAllByTestId("btn-remove-evidence")[0]!);
    expect(screen.queryAllByTestId("btn-remove-evidence")).toHaveLength(0);
    expect(screen.getByText("已移除全部来源证据（保存后将保留为独立概念）")).not.toBeNull();

    await user.click(screen.getByTestId("btn-save-concept"));
    await waitFor(() => expect(apiClient.updateConcept).toHaveBeenCalledTimes(1));
    const payload = vi.mocked(apiClient.updateConcept).mock.calls[0]?.[1];
    expect(payload?.remove_evidence).toEqual([
      {
        document_id: "doc-team",
        locator: "L1",
        excerpt: "[文档库]-开发负责人[[张三]]",
      },
      {
        document_id: "doc-team",
        locator: "L5",
        excerpt: "[产品推广]-销售负责人[[张三]]",
      },
    ]);
  });
});
