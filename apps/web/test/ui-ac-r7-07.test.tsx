// @vitest-environment happy-dom
import { CertifiedConceptDetail } from "@/features/glossary/CertifiedConceptDetail";
import { PendingConceptDetail } from "@/features/glossary/PendingConceptDetail";
import { buildAppTheme } from "@/lib/antd-theme";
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
    deleteRelation: vi.fn(),
    rejectConcept: vi.fn(),
    listDomains: vi.fn(),
    updateConcept: vi.fn(),
    listOrgUsers: vi.fn(async () => ({ users: [], accounts: [] })),
  },
}));

const RELATION = {
  id: "r-1",
  source_id: KAFKA_CONCEPT_ID,
  target_id: "c-peer",
  relation_type: "DEPENDS_ON",
  rationale: "失败消息转入死信队列",
  evidence: [],
  assertion_origin: "explicit_human" as const,
  certification: "certified" as const,
  lifecycle: "active" as const,
  direction: "outgoing" as const,
  peer_id: "c-peer",
  peer_name: "死信队列",
  relation_display_name: "依赖",
  ontology_version: 2,
};

const DETAIL_WITH_RELATION: ConceptDetailResponse = {
  ...buildKafkaConceptDetail(),
  relations: [RELATION],
};

const PENDING_DETAIL: PendingConceptDetailResponse = {
  pending_key: "pk-1",
  name: "候选概念",
  certification: "pending",
  evidence: [],
};

function DetailHarness() {
  return (
    <AntApp>
      <ToastApiBinding />
      <QueryClientProvider client={createInteractiveQueryClient()}>
        <CertifiedConceptDetail
          conceptId={KAFKA_CONCEPT_ID}
          libraryName="demo-vault"
          onOpenConcept={() => undefined}
          onOpenPendingConcept={() => undefined}
          onOpenDocument={() => undefined}
          onOpenInGraph={() => undefined}
          onBackToOrigin={() => undefined}
        />
      </QueryClientProvider>
    </AntApp>
  );
}

function PendingHarness() {
  return (
    <AntApp>
      <ToastApiBinding />
      <QueryClientProvider client={createInteractiveQueryClient()}>
        <PendingConceptDetail
          pendingKey="pk-1"
          onConfirmed={() => undefined}
          onRejected={() => undefined}
          onOpenDocument={() => undefined}
        />
      </QueryClientProvider>
    </AntApp>
  );
}

describe("SPEC AC-R7-07 破坏性操作确认与反馈 + WCAG AA 校准锁定", () => {
  beforeEach(() => {
    setupDomShims();
    vi.mocked(apiClient.getConceptDetail).mockReset();
    vi.mocked(apiClient.getPendingConceptDetail).mockReset();
    vi.mocked(apiClient.listConcepts).mockReset();
    vi.mocked(apiClient.listConcepts).mockResolvedValue({
      items: [],
      groups: [],
      counts: { all: 0, pending: 0, certified: 0, invalid: 0 },
      tags: [],
    });
    vi.mocked(apiClient.deleteRelation).mockReset();
    vi.mocked(apiClient.rejectConcept).mockReset();
    vi.mocked(apiClient.rejectConcept).mockResolvedValue({ rejected: true });
  });

  afterEach(() => {
    cleanup();
    flushModalMotion();
  });

  it("deleting a relation gives an adjacent success toast (失败走 toast.error)", async () => {
    const user = userEvent.setup();
    vi.mocked(apiClient.getConceptDetail).mockResolvedValue(DETAIL_WITH_RELATION);
    vi.mocked(apiClient.deleteRelation).mockResolvedValue({ deleted: true, ontology_version: 3 });

    render(<DetailHarness />);
    await screen.findByTestId("concept-relations-section");
    expect(screen.getByTestId("concept-relation-item")).not.toBeNull();

    await user.click(screen.getByTestId("btn-delete-relation"));
    await waitFor(() => expect(vi.mocked(apiClient.deleteRelation).mock.calls[0]?.[0]).toBe("r-1"));
    // 就近成功 Toast（统一门面，带 app-toast 测试锚）
    const toastNode = await screen.findByTestId("app-toast");
    expect(toastNode.textContent).toContain("已删除该关联关系");
  });

  it("puts the permanent-ignore Popconfirm with 以后不会再出现 copy before rejecting a pending concept", async () => {
    const user = userEvent.setup();
    vi.mocked(apiClient.getPendingConceptDetail).mockResolvedValue(PENDING_DETAIL);

    render(<PendingHarness />);
    await screen.findByTestId("pending-concept-detail");

    await user.click(screen.getByTestId("btn-reject-concept"));
    expect(await screen.findByText(/以后不会再出现/)).not.toBeNull();

    await user.click(await screen.findByRole("button", { name: "永久忽略" }));
    await waitFor(() =>
      expect(vi.mocked(apiClient.rejectConcept).mock.calls[0]?.[0]).toEqual({
        pending_key: "pk-1",
      }),
    );
  });

  it("locks the WCAG AA calibrated 4-tier text tokens (亮 #5c6166 / 暗 tertiary 保持、quaternary 提亮)", () => {
    const light = buildAppTheme(false).token!;
    expect(light.colorTextTertiary).toBe("#5c6166");
    expect(light.colorTextQuaternary).toBe("#b3b4b7");
    expect(light.colorBgLayout).toBe("#F7F8FA");

    const dark = buildAppTheme(true).token!;
    expect(dark.colorTextTertiary).toBe("#a1a1aa");
    expect(dark.colorTextQuaternary).toBe("#8e8e99");
    expect(dark.colorBgLayout).toBe("#111214");
  });
});
