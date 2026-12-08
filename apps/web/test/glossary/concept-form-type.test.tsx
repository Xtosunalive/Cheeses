// @vitest-environment happy-dom
import {
  ConceptDetailEditForm,
  type ConceptEditFormValues,
} from "@/features/glossary/ConceptDetailEditForm";
import { CreateConceptDialog } from "@/features/glossary/CreateConceptDialog";
import { PendingConceptDetail } from "@/features/glossary/PendingConceptDetail";
import { validateAndBuildConceptInput } from "@/features/glossary/conceptFormLogic";
import { QuickCreateConceptForm } from "@/features/sources/QuickCreateConceptForm";
import { apiClient } from "@/lib/api-client";
import { ToastApiBinding } from "@/lib/toast";
import type { ConceptTypeDef } from "@cheeses/shared";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App as AntApp, Form } from "antd";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createInteractiveQueryClient,
  flushModalMotion,
  setupDomShims,
} from "../helpers/ui-test-utils";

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
    listDomains: vi.fn(),
    listConceptTypes: vi.fn(),
    listConcepts: vi.fn(),
    createConcept: vi.fn(),
    getPendingConceptDetail: vi.fn(),
    confirmConcept: vi.fn(),
    rejectConcept: vi.fn(),
    listOrgUsers: vi.fn(async () => ({ users: [], accounts: [] })),
  },
}));

const CONCEPT_TYPES: ConceptTypeDef[] = [
  {
    key: "algorithm",
    label: "算法",
    suggested_property_keys: ["时间复杂度", "空间复杂度"],
  },
];

describe("M24 Concept form optional type + suggested property key hints", () => {
  beforeEach(() => {
    setupDomShims();
    vi.clearAllMocks();
    vi.mocked(apiClient.listDomains).mockResolvedValue({ domains: [], ontology_version: 1 });
    vi.mocked(apiClient.listConceptTypes).mockResolvedValue({
      items: CONCEPT_TYPES,
      ontology_version: 2,
    });
    vi.mocked(apiClient.listConcepts).mockResolvedValue({
      items: [],
      groups: [],
      counts: { all: 0, pending: 0, certified: 0, invalid: 0 },
      tags: [],
    });
    vi.mocked(apiClient.createConcept).mockResolvedValue({
      concept: {
        id: "c-new",
        domain_ids: ["d0000001-0000-4000-8000-000000000001"],
        name: "快速排序",
        type: "algorithm",
        aliases: [],
        summary: "分治排序算法",
        key_points: [],
        properties: {},
        tags: [],
        evidence: [],
        certification: "certified",
        format_status: "valid",
        note_path: "concepts/quicksort.md",
        lifecycle: "active",
        ontology_version: 2,
      },
      file_sha256: "sha256:abc",
      ontology_version: 2,
    });
  });

  afterEach(() => {
    cleanup();
    flushModalMotion();
  });

  it("selecting a type in CreateConceptDialog prefills suggested keys as hints & AutoComplete options, and saving with 0 properties succeeds", async () => {
    const user = userEvent.setup();
    const onCreated = vi.fn();
    render(
      <QueryClientProvider client={createInteractiveQueryClient()}>
        <AntApp>
          <ToastApiBinding />
          <CreateConceptDialog open onClose={vi.fn()} onCreated={onCreated} />
        </AntApp>
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(apiClient.listConceptTypes).toHaveBeenCalledTimes(1);
    });

    await user.type(screen.getByTestId("create-concept-name-input"), "快速排序");
    await user.type(screen.getByTestId("create-concept-summary-input"), "分治排序算法");

    const typeSelect = screen.getByTestId("create-concept-type-select");
    await user.click(typeSelect.querySelector(".ant-select-selector") ?? typeSelect);
    await user.click(await screen.findByTitle("算法"));

    // 推荐属性键名作为预填提示出现（可选，不拦零属性保存）
    const suggestions = await screen.findByTestId("create-property-suggestions");
    expect(within(suggestions).getByText("时间复杂度")).not.toBeNull();
    expect(within(suggestions).getByText("空间复杂度")).not.toBeNull();

    // 不填任何属性直接保存仍须成功（VAL-13）
    await user.click(screen.getByTestId("btn-submit-create-concept"));
    await waitFor(() => {
      expect(apiClient.createConcept).toHaveBeenCalledTimes(1);
    });
    expect(vi.mocked(apiClient.createConcept).mock.calls[0]?.[0]).toEqual({
      name: "快速排序",
      type: "algorithm",
      summary: "分治排序算法",
      key_points: [],
      aliases: [],
      tags: [],
      properties: {},
    });
    expect(onCreated).toHaveBeenCalledWith("c-new");
  });

  it("CreateConceptDialog fails soft when listConceptTypes rejects and still creates unclassified concept", async () => {
    vi.mocked(apiClient.listConceptTypes).mockRejectedValueOnce(new Error("旧库无此接口"));
    const user = userEvent.setup();
    const onCreated = vi.fn();
    render(
      <QueryClientProvider client={createInteractiveQueryClient()}>
        <AntApp>
          <ToastApiBinding />
          <CreateConceptDialog open onClose={vi.fn()} onCreated={onCreated} />
        </AntApp>
      </QueryClientProvider>,
    );

    await user.type(screen.getByTestId("create-concept-name-input"), "旧库概念");
    await user.type(screen.getByTestId("create-concept-summary-input"), "无需分类直接保存");
    await user.click(screen.getByTestId("btn-submit-create-concept"));

    await waitFor(() => {
      expect(apiClient.createConcept).toHaveBeenCalledTimes(1);
    });
    expect(vi.mocked(apiClient.createConcept).mock.calls[0]?.[0]).toEqual({
      name: "旧库概念",
      summary: "无需分类直接保存",
      key_points: [],
      aliases: [],
      tags: [],
      properties: {},
    });
    expect(onCreated).toHaveBeenCalledWith("c-new");
  });

  it("ConceptDetailEditForm merges selected type suggested keys into AutoComplete options without blocking save", async () => {
    const user = userEvent.setup();
    function Harness() {
      const [form] = Form.useForm<ConceptEditFormValues>();
      return (
        <ConceptDetailEditForm
          form={form}
          conceptId="c-1"
          knownPropertyKeys={["通信协议"]}
          onValuesChange={vi.fn()}
        />
      );
    }

    render(
      <QueryClientProvider client={createInteractiveQueryClient()}>
        <Harness />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(apiClient.listConceptTypes).toHaveBeenCalled();
    });

    const typeSelect = screen.getByTestId("edit-type-select");
    await user.click(typeSelect.querySelector(".ant-select-selector") ?? typeSelect);
    await user.click(await screen.findByTitle("算法"));

    // 新增一行属性并展开 AutoComplete，确认同时出现类型推荐键名与已有属性键名
    await user.click(screen.getByTestId("btn-add-edit-property"));
    const keyField = screen.getByTestId("edit-property-key-0");
    const keyInput = keyField.querySelector("input") ?? keyField;
    await user.click(keyInput);

    expect(await screen.findByTitle("时间复杂度")).not.toBeNull();
    expect(screen.getByTitle("空间复杂度")).not.toBeNull();
    expect(screen.getByTitle("通信协议")).not.toBeNull();
  });

  it("validateAndBuildConceptInput threads optional type and null clear without adding blocking rules", () => {
    const withType = validateAndBuildConceptInput({
      name: "快速排序",
      type: "algorithm",
      summary: "分治算法",
      keyPoints: [],
      aliases: [],
      tags: [],
      propertyRows: [],
    });
    expect(withType.ok).toBe(true);
    if (withType.ok) {
      expect(withType.data.type).toBe("algorithm");
      expect(withType.data.properties).toEqual({});
    }

    const cleared = validateAndBuildConceptInput({
      name: "快速排序",
      type: null,
      summary: "分治算法",
      keyPoints: [],
      aliases: [],
      tags: [],
      propertyRows: [],
    });
    expect(cleared.ok).toBe(true);
    if (cleared.ok) {
      expect(cleared.data.type).toBeNull();
    }
  });

  it("QuickCreateConceptForm supports selecting concept type with suggested property hints and submits type", async () => {
    const user = userEvent.setup();
    const onCreated = vi.fn();
    render(
      <QueryClientProvider client={createInteractiveQueryClient()}>
        <AntApp>
          <ToastApiBinding />
          <QuickCreateConceptForm
            initialName="快速排序"
            documentId="doc-1"
            relativePath="notes/algo.md"
            contentHash="sha256:doc1"
            lineNo={12}
            excerpt="快速排序是一种分治排序算法。"
            onCreated={onCreated}
            onCancel={vi.fn()}
          />
        </AntApp>
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(apiClient.listConceptTypes).toHaveBeenCalled();
    });

    await user.type(screen.getByTestId("quick-create-summary-input"), "分治排序算法");
    const typeSelect = screen.getByTestId("quick-create-type-select");
    await user.click(typeSelect.querySelector(".ant-select-selector") ?? typeSelect);
    await user.click(await screen.findByTitle("算法"));

    const suggestions = await screen.findByTestId("quick-property-suggestions");
    expect(within(suggestions).getByText("时间复杂度")).not.toBeNull();
    expect(within(suggestions).getByText("空间复杂度")).not.toBeNull();

    await user.click(screen.getByTestId("btn-submit-quick-create-concept"));
    await waitFor(() => {
      expect(apiClient.createConcept).toHaveBeenCalledTimes(1);
    });
    expect(vi.mocked(apiClient.createConcept).mock.calls[0]?.[0]).toMatchObject({
      name: "快速排序",
      type: "algorithm",
      summary: "分治排序算法",
      properties: {},
    });
    expect(onCreated).toHaveBeenCalledWith("c-new", "快速排序");
  });

  it("PendingConceptDetail in drawer mode supports selecting concept type with suggested property hints and confirms with type", async () => {
    vi.mocked(apiClient.getPendingConceptDetail).mockResolvedValue({
      pending_key: "快速排序",
      name: "快速排序",
      certification: "pending",
      draft_summary: "分治排序算法",
      draft_key_points: ["平均时间复杂度 O(n log n)"],
      draft_properties: {},
      suggested_aliases: [],
      suggested_domain_ids: [],
      ready_to_confirm: true,
      evidence: [
        {
          document_id: "doc-1",
          relative_path: "notes/algo.md",
          content_hash: "sha256:doc1",
          locator: "L12",
          excerpt: "快速排序是一种分治排序算法。",
          source_exists: true,
          source_status: "synced",
        },
      ],
      evidence_by_document: [],
    });
    vi.mocked(apiClient.confirmConcept).mockResolvedValue({
      concept: {
        id: "c-confirmed",
        domain_ids: ["d0000001-0000-4000-8000-000000000001"],
        name: "快速排序",
        type: "algorithm",
        aliases: [],
        summary: "分治排序算法",
        key_points: ["平均时间复杂度 O(n log n)"],
        properties: {},
        tags: [],
        evidence: [],
        certification: "certified",
        format_status: "valid",
        note_path: "concepts/quicksort.md",
        lifecycle: "active",
        ontology_version: 2,
      },
      file_sha256: "sha256:abc",
      ontology_version: 2,
    });

    const user = userEvent.setup();
    const onConfirmed = vi.fn();
    render(
      <QueryClientProvider client={createInteractiveQueryClient()}>
        <AntApp>
          <ToastApiBinding />
          <PendingConceptDetail
            mode="drawer"
            pendingKey="快速排序"
            onConfirmed={onConfirmed}
            onRejected={vi.fn()}
            onOpenDocument={vi.fn()}
          />
        </AntApp>
      </QueryClientProvider>,
    );

    const typeSelect = await screen.findByTestId("pending-type-select");
    await user.click(typeSelect.querySelector(".ant-select-selector") ?? typeSelect);
    await user.click(await screen.findByTitle("算法"));

    const suggestions = await screen.findByTestId("property-suggestions");
    expect(within(suggestions).getByText("时间复杂度")).not.toBeNull();
    expect(within(suggestions).getByText("空间复杂度")).not.toBeNull();

    await user.click(screen.getByTestId("btn-confirm-concept"));
    await waitFor(() => {
      expect(apiClient.confirmConcept).toHaveBeenCalledTimes(1);
    });
    expect(vi.mocked(apiClient.confirmConcept).mock.calls[0]?.[0]).toMatchObject({
      pending_key: "快速排序",
      name: "快速排序",
      type: "algorithm",
      properties: {},
    });
    expect(onConfirmed).toHaveBeenCalledWith("c-confirmed");
  });
});
