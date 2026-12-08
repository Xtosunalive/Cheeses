// @vitest-environment happy-dom
import { App } from "@/App";
import { CertifiedConceptDetail } from "@/features/glossary/CertifiedConceptDetail";
import { apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { ToastApiBinding } from "@/lib/toast";
import { clearDirtySession, setDirtySession } from "@/lib/unsaved-guard";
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

function AppHarness() {
  return (
    <AntApp>
      <ToastApiBinding />
      <QueryClientProvider client={createInteractiveQueryClient()}>
        <App />
      </QueryClientProvider>
    </AntApp>
  );
}

function DetailHarness({ conceptId }: { conceptId: string }) {
  return (
    <AntApp>
      <ToastApiBinding />
      <QueryClientProvider client={createInteractiveQueryClient()}>
        <CertifiedConceptDetail
          key={conceptId}
          conceptId={conceptId}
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

const CONCEPT_A = buildKafkaConceptDetail();
const CONCEPT_B = {
  ...buildKafkaConceptDetail(),
  concept: {
    ...buildKafkaConceptDetail().concept,
    id: "c0000002-0000-4000-8000-000000000002",
    name: "Rust 所有权",
    summary: "Rust 的内存所有权模型。",
    aliases: ["Ownership"],
    tags: ["Rust"],
  },
};

describe("SPEC AC-R7-07 全出口未保存离开守卫（ADR-054③ / 契约 07 §三.3）", () => {
  beforeEach(() => {
    setupDomShims();
    window.location.hash = "";
    vi.mocked(apiClient.getSystemStatus).mockReset();
    vi.mocked(apiClient.getSystemStatus).mockResolvedValue({
      library_name: "demo-vault",
      ontology_version: 1,
      last_synced_at: null,
      watcher_enabled: true,
      git_available: false,
      counts: {
        docs: 2,
        drifted_docs: 0,
        concepts: 2,
        pending_concepts: 0,
        invalid_concepts: 0,
        relations: 0,
      },
      recent_sync_events: [],
      load_error: null,
    });
  });

  afterEach(() => {
    // 注册表是模块级单例，逐条清场防止串场
    clearDirtySession("test-edit");
    cleanup();
    flushModalMotion();
  });

  it("blocks side-nav switching while a dirty session exists: cancel keeps the page, confirm releases a single navigation with 未保存 copy", async () => {
    const user = userEvent.setup();
    window.location.hash = "#/sources";
    render(<AppHarness />);
    await screen.findByTestId("documents-view");

    setDirtySession("test-edit", "测试草稿内容");
    await user.click(screen.getByTestId("nav-glossary"));

    // 确认弹窗明确列出将丢失的修改并含「未保存」字样（QA 断言锚点）
    const copies = await screen.findAllByText(/尚未保存/);
    expect(copies.length).toBeGreaterThanOrEqual(1);
    expect(copies[0]!.textContent).toContain("测试草稿内容");
    expect(copies[0]!.textContent).toContain("未保存");

    // 取消 → 留在本页（hash 不变即守卫生效）
    await user.click((await screen.findAllByRole("button", { name: "留在本页继续编辑" }))[0]!);
    flushModalMotion();
    await waitFor(() => {
      expect(window.location.hash).toBe("#/sources");
    });

    // 确认 → 放行单次跳转（若首个弹窗退场动画在 happy-dom 挂起，取最后一个弹窗的确认键）
    await user.click(screen.getByTestId("nav-glossary"));
    const leaveButtons = await screen.findAllByRole("button", { name: "放弃修改并离开" });
    await user.click(leaveButtons[leaveButtons.length - 1]!);
    await waitFor(() => expect(window.location.hash).toBe("#/glossary"));
  });

  it("does not block navigation when no dirty session is registered", async () => {
    const user = userEvent.setup();
    window.location.hash = "#/sources";
    render(<AppHarness />);
    await screen.findByTestId("documents-view");

    await user.click(screen.getByTestId("nav-glossary"));
    await waitFor(() => expect(window.location.hash).toBe("#/glossary"));
    expect(screen.queryByText("存在未保存的修改")).toBeNull();
  });

  it("QA P0 回归：App 层守卫在裸渲染（仅 QueryClientProvider，仿 main.tsx 无外层 AntApp）下触发出口时 modal.confirm 真实弹出且不抛错", async () => {
    const user = userEvent.setup();
    window.location.hash = "#/sources";
    // 刻意不加外层 <AntApp>（与 main.tsx 一致）：App 层守卫消费点必须位于 App 自身渲染的
    // <AntApp> 上下文内。旧缺陷（hook 在 AntApp 外调用）在此形态下抛
    // "modal.confirm is not a function"，无弹窗且导航被静默吞掉——本用例防其回归。
    render(
      <QueryClientProvider client={createInteractiveQueryClient()}>
        <App />
      </QueryClientProvider>,
    );
    await screen.findByTestId("documents-view");

    setDirtySession("test-edit", "测试草稿内容");
    await user.click(screen.getByTestId("nav-glossary"));

    // modal.confirm 真实弹出（含「未保存」与将丢失内容清单），事件链未抛错
    const copies = await screen.findAllByText(/尚未保存/);
    expect(copies.length).toBeGreaterThanOrEqual(1);
    expect(copies[0]!.textContent).toContain("测试草稿内容");

    // 确认 → 放行单次跳转，证明守卫链路完整可用
    const leaveButtons = await screen.findAllByRole("button", { name: "放弃修改并离开" });
    await user.click(leaveButtons[leaveButtons.length - 1]!);
    await waitFor(() => expect(window.location.hash).toBe("#/glossary"));
  });

  it("preventDefaults window.beforeunload only while dirty sessions exist", () => {
    render(<AppHarness />);

    const dispatchBeforeUnload = (): boolean => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };

    expect(dispatchBeforeUnload()).toBe(false);

    setDirtySession("test-edit", "测试草稿内容");
    expect(dispatchBeforeUnload()).toBe(true);

    clearDirtySession("test-edit");
    expect(dispatchBeforeUnload()).toBe(false);
  });
});

describe("SPEC AC-R7-07 跨概念编辑防串态（key={conceptId} 重建）", () => {
  beforeEach(() => {
    setupDomShims();
    vi.mocked(apiClient.getConceptDetail).mockReset();
    vi.mocked(apiClient.listConcepts).mockReset();
    vi.mocked(apiClient.listConcepts).mockResolvedValue({
      items: [],
      groups: [],
      counts: { all: 0, pending: 0, certified: 0, invalid: 0 },
      tags: [],
      known_property_keys: [],
    });
    vi.mocked(apiClient.updateConcept).mockReset();
  });

  afterEach(() => {
    clearDirtySession(`concept-edit-${KAFKA_CONCEPT_ID}`);
    clearDirtySession("c0000002-0000-4000-8000-000000000002");
    cleanup();
    flushModalMotion();
  });

  it("editing concept A then switching to concept B rebuilds the detail: form resets to B data with zero A residue (UI 层断言保存目标互不污染)", async () => {
    const user = userEvent.setup();
    vi.mocked(apiClient.getConceptDetail).mockImplementation(async (id: string) =>
      id === KAFKA_CONCEPT_ID ? CONCEPT_A : CONCEPT_B,
    );

    const { rerender } = render(<DetailHarness conceptId={KAFKA_CONCEPT_ID} />);
    await screen.findByTestId("certified-concept-detail");
    // sr-only h1 与可见标题都含概念名，用 findAll 断言存在
    expect((await screen.findAllByText("Apache Kafka")).length).toBeGreaterThanOrEqual(1);

    // A 进入编辑态并改动名称（产生脏会话）
    await user.click(screen.getByTestId("btn-edit-concept"));
    const nameA = (await screen.findByTestId("edit-name-input")) as HTMLInputElement;
    expect(nameA.value).toBe("Apache Kafka");
    await user.clear(nameA);
    await user.type(nameA, "Kafka A 的本地改动");

    // 切 B：key 变化触发彻底重建（表单/脏态/冲突弹窗全部重置）
    rerender(<DetailHarness conceptId={CONCEPT_B.concept.id} />);
    await screen.findAllByText("Rust 所有权");
    await waitFor(() => {
      expect(screen.queryByText("Kafka A 的本地改动")).toBeNull();
    });

    // B 进入编辑态：表单数据来自 B（保存目标互不污染）
    await user.click(screen.getByTestId("btn-edit-concept"));
    const nameB = (await screen.findByTestId("edit-name-input")) as HTMLInputElement;
    expect(nameB.value).toBe("Rust 所有权");

    // 保存受 isDirty 控制：B 上产生一次真实改动后保存发往 B 的接口
    await user.type(nameB, "!");
    vi.mocked(apiClient.updateConcept).mockResolvedValue({
      concept: CONCEPT_B.concept,
      file_sha256: "sha256:next",
      ontology_version: 3,
    });
    await user.click(screen.getByTestId("btn-save-concept"));
    await waitFor(() => expect(apiClient.updateConcept).toHaveBeenCalledTimes(1));
    expect(vi.mocked(apiClient.updateConcept).mock.calls[0]?.[0]).toBe(CONCEPT_B.concept.id);
    expect(vi.mocked(apiClient.updateConcept).mock.calls[0]?.[1]?.name).toBe("Rust 所有权!");
  });
});
