// @vitest-environment happy-dom
import { ConceptTypesDrawer } from "@/features/glossary/ConceptTypesDrawer";
import { GlossaryAssistEntry } from "@/features/glossary/GlossaryAssistEntry";
import { GlossaryDomainSidebar } from "@/features/glossary/GlossaryDomainSidebar";
import { ApiClientError, apiClient } from "@/lib/api-client";
import { AuthProvider } from "@/lib/auth-context";
import { ToastApiBinding } from "@/lib/toast";
import type { AuthStatusResponse, ConceptTypeDef, ConceptTypesResponse } from "@cheeses/shared";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App as AntApp } from "antd";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createInteractiveQueryClient, setupDomShims } from "../helpers/ui-test-utils";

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
    getAuthStatus: vi.fn(),
    listConceptTypes: vi.fn(),
    createConceptType: vi.fn(),
    updateConceptType: vi.fn(),
    deleteConceptType: vi.fn(),
    scanDedupeCandidates: vi.fn(),
    fetchRelationSuggestions: vi.fn(),
    fetchCleanupList: vi.fn(),
  },
}));

const OWNER_AUTH: AuthStatusResponse = {
  auth_mode: "required",
  authenticated: true,
  needs_bootstrap: false,
  oidc_enabled: false,
  account: { account_id: "acc-owner", username: "owner", system_role: "owner" },
  user: { user_id: "u-owner", name: "负责人", department_id: null, role_title: "Owner", email: "" },
  steward_domain_ids: [],
};

const CONTRIBUTOR_AUTH: AuthStatusResponse = {
  ...OWNER_AUTH,
  account: { account_id: "acc-contrib", username: "alice", system_role: "contributor" },
  user: { user_id: "u-alice", name: "成员甲", department_id: null, role_title: "Dev", email: "" },
};

const ALGO_TYPE: ConceptTypeDef = {
  key: "algorithm",
  label: "算法",
  description: "通用算法与数据结构",
  suggested_property_keys: ["时间复杂度", "空间复杂度"],
};

const TYPES_RESPONSE: ConceptTypesResponse = {
  items: [ALGO_TYPE],
  ontology_version: 3,
};

function renderWithAuth(node: ReactNode, withAuthProvider = false) {
  const qc = createInteractiveQueryClient();
  return render(
    <QueryClientProvider client={qc}>
      <AntApp>
        <ToastApiBinding />
        {withAuthProvider ? <AuthProvider>{node}</AuthProvider> : node}
      </AntApp>
    </QueryClientProvider>,
  );
}

describe("M24 ConceptTypesDrawer", () => {
  beforeEach(() => {
    setupDomShims();
    vi.clearAllMocks();
    vi.mocked(apiClient.getAuthStatus).mockResolvedValue(OWNER_AUTH);
    vi.mocked(apiClient.listConceptTypes).mockResolvedValue(TYPES_RESPONSE);
  });

  afterEach(() => {
    cleanup();
  });

  it("owner sees registered types with suggested key chips and can register a new type", async () => {
    vi.mocked(apiClient.createConceptType).mockResolvedValue({
      items: [ALGO_TYPE, { key: "protocol", label: "协议", suggested_property_keys: ["端口"] }],
      ontology_version: 4,
    });

    const user = userEvent.setup();
    renderWithAuth(<ConceptTypesDrawer open onClose={vi.fn()} />);

    const row = await screen.findByTestId("concept-type-row");
    expect(within(row).getByText("算法")).not.toBeNull();
    expect(within(row).getByText("algorithm")).not.toBeNull();
    expect(within(row).getByText("通用算法与数据结构")).not.toBeNull();
    const keysContainer = screen.getByTestId("type-keys-algorithm");
    expect(within(keysContainer).getByText("时间复杂度")).not.toBeNull();
    expect(within(keysContainer).getByText("空间复杂度")).not.toBeNull();

    // 打开新增表单并核对预填提示文案
    await user.click(screen.getByTestId("btn-add-concept-type"));
    expect(screen.getByTestId("concept-type-create-form")).not.toBeNull();
    expect(screen.getByText("推荐属性键名（预填提示，留空不拦）")).not.toBeNull();

    await user.type(screen.getByTestId("concept-type-input-key"), "protocol");
    await user.type(screen.getByTestId("concept-type-input-label"), "协议");
    await user.type(screen.getByTestId("concept-type-suggested-key-input"), "端口");
    await user.click(screen.getByTestId("btn-add-concept-type-suggested-key"));
    await user.click(screen.getByTestId("btn-save-concept-type"));

    await waitFor(() => {
      expect(apiClient.createConceptType).toHaveBeenCalledWith({
        key: "protocol",
        label: "协议",
        suggested_property_keys: ["端口"],
      });
    });
    const toastNode = await screen.findByTestId("app-toast");
    expect(toastNode.textContent).toContain("已注册概念类型");
  });

  it("edits an existing concept type inline with immutable key and saves via PUT", async () => {
    vi.mocked(apiClient.updateConceptType).mockResolvedValue({
      items: [{ ...ALGO_TYPE, label: "基础算法" }],
      ontology_version: 4,
    });

    const user = userEvent.setup();
    renderWithAuth(<ConceptTypesDrawer open onClose={vi.fn()} />);

    await screen.findByTestId("concept-type-row");
    await user.click(screen.getByTestId("btn-edit-concept-type-algorithm"));
    expect(screen.getByTestId("concept-type-edit-form-algorithm")).not.toBeNull();
    expect((screen.getByTestId("concept-type-input-key") as HTMLInputElement).disabled).toBe(true);

    const labelInput = screen.getByTestId("concept-type-input-label");
    await user.clear(labelInput);
    await user.type(labelInput, "基础算法");
    await user.click(screen.getByTestId("btn-save-concept-type"));

    await waitFor(() => {
      expect(apiClient.updateConceptType).toHaveBeenCalledWith("algorithm", {
        label: "基础算法",
        description: "通用算法与数据结构",
        suggested_property_keys: ["时间复杂度", "空间复杂度"],
      });
    });
    const toastNode = await screen.findByTestId("app-toast");
    expect(toastNode.textContent).toContain("已更新概念类型");
  });

  it("requires Popconfirm with consequence before deleting a concept type", async () => {
    vi.mocked(apiClient.deleteConceptType).mockResolvedValue({
      items: [],
      ontology_version: 4,
    });

    const user = userEvent.setup();
    renderWithAuth(<ConceptTypesDrawer open onClose={vi.fn()} />);

    await screen.findByTestId("concept-type-row");
    await user.click(screen.getByTestId("btn-delete-concept-type-algorithm"));

    expect(apiClient.deleteConceptType).not.toHaveBeenCalled();
    expect(await screen.findByText("确认删除概念类型「算法」？")).not.toBeNull();
    expect(screen.getByText(/已有概念文件不会被改写/)).not.toBeNull();

    await user.click(await screen.findByRole("button", { name: "确认删除" }));
    await waitFor(() => {
      expect(apiClient.deleteConceptType).toHaveBeenCalledWith("algorithm");
    });
    const toastNode = await screen.findByTestId("app-toast");
    expect(toastNode.textContent).toContain("已删除概念类型");
  });

  it("surfaces write error once inline without duplicate external toast", async () => {
    vi.mocked(apiClient.createConceptType).mockRejectedValue(
      new (ApiClientError as new (s: number, c: string, m: string) => ApiClientError)(
        422,
        "VALIDATION_ERROR",
        "概念类型 key「tool」已存在",
      ),
    );

    const user = userEvent.setup();
    renderWithAuth(<ConceptTypesDrawer open onClose={vi.fn()} />);

    await screen.findByTestId("concept-type-row");
    await user.click(screen.getByTestId("btn-add-concept-type"));
    await user.type(screen.getByTestId("concept-type-input-key"), "tool");
    await user.type(screen.getByTestId("concept-type-input-label"), "工具");
    await user.click(screen.getByTestId("btn-save-concept-type"));

    const form = screen.getByTestId("concept-type-create-form");
    expect(await within(form).findByText("概念类型 key「tool」已存在")).not.toBeNull();
    expect(screen.queryByTestId("app-toast")).toBeNull();
  });

  it("shows the sidebar entry for non-Owner (v3.5: moved out of the toolbar) and renders drawer read-only", async () => {
    vi.mocked(apiClient.getAuthStatus).mockResolvedValue(CONTRIBUTOR_AUTH);

    renderWithAuth(<GlossaryAssistEntry />, true);
    await waitFor(() => {
      expect(apiClient.getAuthStatus).toHaveBeenCalled();
    });
    // v3.5 M32（ADR-110 ①）：概念类型属全库配置，入口自列表工具条下沉到左侧二级栏底部
    expect(screen.queryByTestId("btn-open-concept-types-drawer")).toBeNull();
    expect(screen.getByTestId("btn-open-governance-menu")).not.toBeNull();

    cleanup();
    renderWithAuth(
      <GlossaryDomainSidebar
        domains={[]}
        scope={{ kind: "pending" }}
        pendingCount={0}
        isOwner={false}
        onSelectScope={vi.fn()}
        onCreateDomain={vi.fn()}
        onOpenConceptTypes={vi.fn()}
        onOpenAliasGlossary={vi.fn()}
      />,
      false,
    );
    // 入口不区分角色（全员可看），写权限在抽屉内沿用 Owner 判定
    expect(screen.getByTestId("btn-open-concept-types-drawer")).not.toBeNull();

    cleanup();
    renderWithAuth(<ConceptTypesDrawer open onClose={vi.fn()} />, true);
    const row = await screen.findByTestId("concept-type-row");
    expect(within(row).getByText("算法")).not.toBeNull();
    expect(within(row).getByText("algorithm")).not.toBeNull();
    expect(apiClient.listConceptTypes).toHaveBeenCalled();
    expect(screen.queryByTestId("btn-add-concept-type")).toBeNull();
    expect(screen.queryByTestId("btn-edit-concept-type-algorithm")).toBeNull();
    expect(screen.queryByTestId("btn-delete-concept-type-algorithm")).toBeNull();
  });
});
