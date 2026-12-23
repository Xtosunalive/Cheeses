// @vitest-environment happy-dom
import { EvidenceOrganizeCard } from "@/features/settings/EvidenceOrganizeCard";
import { apiClient } from "@/lib/api-client";
import type { EvidenceOrganizeStatus } from "@cheeses/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setupDomShims } from "./helpers/ui-test-utils";

/**
 * v3.7 W5 自动整理设置接线回归（UI-R13-01 / AC-R13-07 / ADR-122）：
 * - 先显示本库、去向与已保存范围；默认关；
 * - 空范围不能开（开关禁用）；开启调真实 API 并回执状态；撤销回执置停用；
 * - 保存失败提示重试并回显服务端已保存值（invalidates 查询，绝不保留假成功态）。
 */

function renderWithQuery(ui: ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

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
    getEvidenceOrganizeStatus: vi.fn(),
    enableEvidenceOrganize: vi.fn(),
    disableEvidenceOrganize: vi.fn(),
    runOnceEvidenceOrganize: vi.fn(),
    getAccessPolicy: vi.fn(),
  },
}));
vi.mock("@/lib/toast", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

function statusOf(overrides: Partial<EvidenceOrganizeStatus>): EvidenceOrganizeStatus {
  return {
    enabled: false,
    valid: false,
    status_reason: "未开启自动整理",
    destination: "local_loopback",
    endpoint: "http://127.0.0.1:9/v1",
    model_digest: "digest",
    generation: null,
    granted_at: null,
    epoch: 0,
    consent_epoch: 0,
    local_dir_prefixes: [],
    cloud_dir_prefixes: [],
    cloud_doc_ids_count: 0,
    granted_by: null,
    ...overrides,
  };
}

const enabledStatus = (prefixes: string[]) =>
  statusOf({
    enabled: true,
    valid: true,
    status_reason: "",
    generation: 1,
    granted_at: "2026-12-23T00:00:00.000Z",
    granted_by: "owner",
    local_dir_prefixes: prefixes,
  });

const tree = [{ name: "东馆", path: "东馆", kind: "dir" as const }];

function card(props?: { destination?: "local_loopback" | "cloud_api" }) {
  return (
    <EvidenceOrganizeCard
      destination={props?.destination ?? "local_loopback"}
      directoryTree={tree}
      libraryName="场馆值班笔记"
    />
  );
}

describe("EvidenceOrganizeCard（v3.7 W5 真实接线）", () => {
  beforeEach(() => {
    setupDomShims();
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("默认关：显示本库与去向；空范围时开关禁用（先选并保存范围）", async () => {
    vi.mocked(apiClient.getEvidenceOrganizeStatus).mockResolvedValue({ status: statusOf({}) });
    renderWithQuery(card());
    await waitFor(() => {
      expect(screen.getByTestId("evidence-organize-card").textContent).toContain("场馆值班笔记");
    });
    expect(screen.getByTestId("evidence-organize-card").textContent).toContain("本机模型");
    const switchEl = screen.getByTestId("evidence-organize-switch");
    expect(switchEl.getAttribute("aria-checked")).toBe("false");
    expect(switchEl.hasAttribute("disabled")).toBe(true);
    expect(screen.getByTestId("evidence-organize-card").textContent).toContain(
      "请先选择并保存范围",
    );
  });

  it("开启与撤销走真实 API：成功回执置位/停用；云端范围展示", async () => {
    // 云端范围直接读「允许范围」的 ai_processing 快照（不依赖从未开启的许可）。
    vi.mocked(apiClient.getAccessPolicy).mockResolvedValue({
      access_policy: {
        ai_processing: { allowed_dir_prefixes: ["交接"], allowed_doc_ids: ["doc-9"] },
        mcp_exposure: { allowed_domain_ids: [] },
      },
      migrated_from_legacy: false,
    } as never);
    vi.mocked(apiClient.getEvidenceOrganizeStatus).mockResolvedValue({
      status: statusOf({ destination: "cloud_api" }),
    });
    renderWithQuery(card({ destination: "cloud_api" }));
    await waitFor(() => {
      expect(screen.getByTestId("evidence-organize-card").textContent).toContain("交接");
    });
    expect(screen.getByTestId("evidence-organize-card").textContent).toContain("单篇 ×1");
    const cloudSwitch = screen.getByTestId("evidence-organize-switch");
    expect(cloudSwitch.hasAttribute("disabled")).toBe(false);

    vi.mocked(apiClient.enableEvidenceOrganize).mockResolvedValue({
      status: enabledStatus([]),
    });
    await userEvent.click(screen.getByTestId("evidence-organize-switch"));
    await waitFor(() => {
      expect(apiClient.enableEvidenceOrganize).toHaveBeenCalledWith({
        destination: "cloud_api",
        local_dir_prefixes: [],
      });
    });

    // 已开启状态：撤销调真实 API。
    cleanup();
    vi.mocked(apiClient.getEvidenceOrganizeStatus).mockResolvedValue({
      status: enabledStatus([]),
    });
    vi.mocked(apiClient.disableEvidenceOrganize).mockResolvedValue({ status: statusOf({}) });
    const rerender = renderWithQuery(card({ destination: "cloud_api" }));
    await waitFor(() => {
      expect(rerender.getByTestId("evidence-organize-switch").getAttribute("aria-checked")).toBe(
        "true",
      );
    });
    await userEvent.click(rerender.getByTestId("evidence-organize-switch"));
    await waitFor(() => {
      expect(apiClient.disableEvidenceOrganize).toHaveBeenCalled();
    });
  });

  it("保存失败：提示重试并回显服务端已保存值（查询失效重取）", async () => {
    const { ApiClientError } = (await import("@/lib/api-client")) as unknown as {
      ApiClientError: new (
        status: number,
        code: string,
        message: string,
      ) => Error & { status: number };
    };
    const { toast } = (await import("@/lib/toast")) as unknown as {
      toast: { error: ReturnType<typeof vi.fn> };
    };
    vi.mocked(apiClient.getEvidenceOrganizeStatus).mockResolvedValue({
      status: enabledStatus(["东馆/"]),
    });
    vi.mocked(apiClient.disableEvidenceOrganize).mockRejectedValue(
      new ApiClientError(500, "INTERNAL_ERROR", "保存失败"),
    );
    let calls = 0;
    vi.mocked(apiClient.getEvidenceOrganizeStatus).mockImplementation(async () => {
      calls += 1;
      return { status: enabledStatus(["东馆/"]) };
    });
    renderWithQuery(card());
    await waitFor(() => {
      expect(screen.getByTestId("evidence-organize-switch").getAttribute("aria-checked")).toBe(
        "true",
      );
    });
    await userEvent.click(screen.getByTestId("evidence-organize-switch"));
    await waitFor(() => {
      expect(toast.error).toHaveBeenCalled();
    });
    // 服务端真值回显：状态查询被再次拉取，开关保持服务端已保存值（仍开）。
    await waitFor(() => {
      expect(calls).toBeGreaterThan(1);
    });
    await waitFor(() => {
      expect(screen.getByTestId("evidence-organize-switch").getAttribute("aria-checked")).toBe(
        "true",
      );
    });
  });

  it("已存范围（含手写尾斜杠）如实勾选显示；关闭持续许可时单次补跑入口仍可用", async () => {
    // 服务端存有手写尾斜杠条目「东馆/」：初始回显必须按实际已存范围勾选（UI-R13-01），
    // 且持续许可关闭时单次补跑入口仍可用（UI-R9-02：单次操作不建持续许可）。
    vi.mocked(apiClient.getEvidenceOrganizeStatus).mockResolvedValue({
      status: statusOf({ enabled: false, local_dir_prefixes: ["东馆/"] }),
    });
    vi.mocked(apiClient.runOnceEvidenceOrganize).mockResolvedValue({
      queued: 1,
      deduplicated: 0,
      reason: "",
    });
    renderWithQuery(card());
    const dirInput = () => screen.getByTestId("zone-dir-check-东馆") as HTMLInputElement;
    await waitFor(() => {
      expect(dirInput().checked).toBe(true);
    });
    // 开关保持关闭；单次补跑入口可见且可操作，完成后仍保持关闭。
    expect(screen.getByTestId("evidence-organize-switch").getAttribute("aria-checked")).toBe(
      "false",
    );
    await userEvent.click(screen.getByTestId("evidence-organize-run-once"));
    await waitFor(() => {
      expect(apiClient.runOnceEvidenceOrganize).toHaveBeenCalledWith({
        destination: "local_loopback",
        local_dir_prefixes: ["东馆"],
      });
    });
    expect(apiClient.enableEvidenceOrganize).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(screen.getByTestId("evidence-organize-switch").getAttribute("aria-checked")).toBe(
        "false",
      );
    });
  });

  it("保存失败：丢弃草稿回显服务端已存范围（勾选恢复为真值，绝不保留假范围）", async () => {
    const { ApiClientError } = (await import("@/lib/api-client")) as unknown as {
      ApiClientError: new (
        status: number,
        code: string,
        message: string,
      ) => Error & { status: number };
    };
    const { toast } = (await import("@/lib/toast")) as unknown as {
      toast: { error: ReturnType<typeof vi.fn> };
    };
    vi.mocked(apiClient.getEvidenceOrganizeStatus).mockResolvedValue({
      status: statusOf({ enabled: false, local_dir_prefixes: ["东馆/"] }),
    });
    // 真实路由口径：空范围开启 422。
    vi.mocked(apiClient.enableEvidenceOrganize).mockRejectedValue(
      new ApiClientError(422, "VALIDATION_ERROR", "空范围不能开启自动整理。"),
    );
    renderWithQuery(card());
    const dirInput = () => screen.getByTestId("zone-dir-check-东馆") as HTMLInputElement;
    await waitFor(() => {
      expect(dirInput().checked).toBe(true);
    });
    // 取消勾选目录（草稿变空）→ 保存并允许 → 路由 422。
    await userEvent.click(dirInput());
    await waitFor(() => {
      expect(dirInput().checked).toBe(false);
    });
    await userEvent.click(screen.getByTestId("evidence-organize-save-allow"));
    await waitFor(() => {
      expect(toast.error).toHaveBeenCalled();
    });
    // 失败后草稿被丢弃：勾选恢复为服务端已存真值（初始、失败都显示实际已存范围）。
    await waitFor(() => {
      expect(dirInput().checked).toBe(true);
    });
    expect(apiClient.getEvidenceOrganizeStatus).toHaveBeenCalledTimes(2);
  });
});
