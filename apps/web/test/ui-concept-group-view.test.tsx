import { computeModalPageSize } from "@/features/glossary/ConceptGroupModal";
// @vitest-environment happy-dom
import { ConceptsOverview } from "@/features/glossary/ConceptsOverview";
import {
  readConceptViewMemory,
  resetConceptViewMemory,
  writeConceptViewMemory,
} from "@/features/glossary/view-memory";
import { apiClient } from "@/lib/api-client";
import type { ConceptCard, ListConceptsResponse } from "@cheeses/shared";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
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
    listConcepts: vi.fn(),
    listOrgUsers: vi.fn(async () => ({ users: [], accounts: [] })),
    listPendingRelations: vi.fn(async () => ({ items: [], total: 0 })),
  },
}));

function makeCard(base: { id: string; name: string } & Partial<ConceptCard>): ConceptCard {
  const { id, name, ...overrides } = base;
  return {
    id,
    name,
    aliases: [],
    summary: `${name} 简介`,
    key_points_preview: ["要点甲", "要点乙"],
    tags: [],
    certification: "certified",
    format_status: "valid",
    properties_count: 0,
    relations_count: 0,
    evidence_count: 1,
    note_path: `concepts/${id}.md`,
    ...overrides,
  };
}

const CERT_A = makeCard({ id: "c-a", name: "概念甲", aliases: ["别名甲"], pii_tagged: true });
const CERT_B = makeCard({ id: "c-b", name: "概念乙" });
const CERT_C = makeCard({
  id: "c-c",
  name: "概念丙",
  evidence_doc_count: 2,
  has_drifted_source: true,
  evidence_paths: ["notes/安全/a.md", "notes/方法/b.md"],
});
const CERT_D = makeCard({ id: "c-d", name: "概念丁" });
const CERT_E = makeCard({ id: "c-e", name: "概念戊" });

const DOMAIN_GROUP: ListConceptsResponse["groups"][number] = {
  key: "d-default",
  label: "默认知识域",
  count: 5,
  items: [CERT_A, CERT_B, CERT_C, CERT_D, CERT_E],
  jump: { kind: "domain", domain_id: "d-1" },
};

const PENDING_1 = makeCard({
  id: "p-1",
  name: "数据编织",
  certification: "pending",
  pending_key: "pk-1",
  first_evidence_path: "notes/治理/data-fabric.md",
  first_evidence_excerpt: "数据编织是一种面向领域数据环境的架构思路",
});
const PENDING_2 = makeCard({
  id: "p-2",
  name: "数据血缘",
  certification: "pending",
  pending_key: "pk-2",
});

const ALL_LIST: ListConceptsResponse = {
  items: [CERT_A, CERT_B, CERT_C, CERT_D, CERT_E, PENDING_1, PENDING_2],
  groups: [
    DOMAIN_GROUP,
    {
      key: "__pending_unassigned__",
      label: "未归域",
      count: 2,
      items: [PENDING_1, PENDING_2],
    },
  ],
  counts: { all: 7, pending: 2, certified: 5, invalid: 0 },
  tags: [],
};

const PENDING_LIST: ListConceptsResponse = {
  items: [PENDING_1, PENDING_2],
  groups: [
    {
      key: "notes/治理",
      label: "notes/治理",
      count: 2,
      items: [PENDING_1, PENDING_2],
    },
  ],
  counts: { all: 2, pending: 2, certified: 0, invalid: 0 },
  tags: [],
};

function renderOverview(props?: Partial<ComponentProps<typeof ConceptsOverview>>): {
  onOpenCertified: ReturnType<typeof vi.fn>;
  onOpenPending: ReturnType<typeof vi.fn>;
  onJumpTarget: ReturnType<typeof vi.fn>;
} {
  const onOpenCertified = vi.fn();
  const onOpenPending = vi.fn();
  const onJumpTarget = vi.fn();
  const node: ReactNode = (
    <QueryClientProvider client={createInteractiveQueryClient()}>
      <ConceptsOverview
        onOpenCertified={onOpenCertified}
        onOpenPending={onOpenPending}
        onOpenCreateConcept={() => undefined}
        onJumpTarget={onJumpTarget}
        {...props}
      />
    </QueryClientProvider>
  );
  render(node);
  return { onOpenCertified, onOpenPending, onJumpTarget };
}

describe("SPEC concept group view (v1.2 M12 / 契约 07 §三.8)", () => {
  beforeEach(() => {
    setupDomShims();
    resetConceptViewMemory();
    window.localStorage.removeItem("cheeses.glossary.groupBy");
    vi.mocked(apiClient.listConcepts).mockReset();
    vi.mocked(apiClient.listConcepts).mockImplementation(async (query) => {
      const status = query?.status ?? "all";
      return status === "pending" ? PENDING_LIST : ALL_LIST;
    });
    window.location.hash = "#/concepts";
  });

  afterEach(() => {
    cleanup();
    flushModalMotion();
    resetConceptViewMemory();
  });

  it("capsule keeps placeholder and the group switcher reflects the current view then queries with group_by", async () => {
    const user = userEvent.setup();
    renderOverview();

    const input = await screen.findByTestId("concept-search-input");
    expect(input.getAttribute("placeholder")).toBe("搜索名称、别名、简介、要点、标签或摘录");

    // v3.5 M32（ADR-110 ②）：默认值随作用域变化，触发器不再标「（默认）」；
    // 「分组」字样把分组视角与排序控件区分开
    const capsule = screen.getByTestId("concept-filter-capsule");
    expect(capsule.textContent).toContain("分组");
    expect(capsule.textContent).not.toContain("（默认）");
    const switcher = screen.getByTestId("concept-group-switcher");
    expect(switcher.textContent).toContain("按知识域");

    await user.click(switcher);
    const dirItem = await screen.findByRole("menuitem", { name: "按目录" });
    expect(screen.getByRole("menuitem", { name: "按知识域" })).toBeTruthy();
    await user.click(dirItem);

    await waitFor(() =>
      expect(vi.mocked(apiClient.listConcepts)).toHaveBeenCalledWith(
        expect.objectContaining({ group_by: "dir" }),
      ),
    );
    expect(screen.getByTestId("concept-group-switcher").textContent).toContain("按目录");
    // 手动选择记入浏览器本地偏好（刷新后保留）
    expect(window.localStorage.getItem("cheeses.glossary.groupBy")).toBe("dir");
  });

  it("group card renders count pill, at most 3 mini cards, no 更多, and jump only when present", async () => {
    renderOverview();

    const groupCard = (await screen.findAllByTestId("concept-group-card")).find(
      (node) => node.getAttribute("data-group-key") === "d-default",
    )!;
    // 计数药丸一律裸数字（用户裁决 2026-12-05：不写「N 个」）
    expect(within(groupCard).getByTestId("concept-group-count").textContent).toBe("5");
    // ≤3 张小卡：组内总量由计数药丸唯一承担，无「更多 N 个…」
    expect(within(groupCard).getAllByTestId("concept-card").length).toBe(3);
    expect(screen.queryByText(/更多/)).toBeNull();

    // 有 jump 的组才渲染跳转按钮（aria-label 按 kind）
    const jump = within(groupCard).getByTestId("concept-group-jump");
    expect(jump.getAttribute("aria-label")).toBe("打开知识域详情");

    const sunkCard = screen
      .getAllByTestId("concept-group-card")
      .find((node) => node.getAttribute("data-group-key") === "__pending_unassigned__");
    expect(sunkCard).toBeTruthy();
    expect(within(sunkCard!).queryByTestId("concept-group-jump")).toBeNull();
  });

  it("mini card is a single line by default and expands in place on hover with by-status content and no status text", async () => {
    const { onOpenCertified } = renderOverview();

    const groupCard = (await screen.findAllByTestId("concept-group-card")).find(
      (node) => node.getAttribute("data-group-key") === "d-default",
    )!;
    const mini = within(groupCard).getAllByTestId("concept-card")[0]!;
    expect(mini.getAttribute("data-concept-name")).toBe("概念甲");
    expect(mini.getAttribute("data-certification")).toBe("certified");
    expect(mini.getAttribute("data-format-status")).toBe("valid");
    expect(mini.getAttribute("aria-expanded")).toBe("false");
    // 无状态文字：仅状态灯 title/aria 承载文案；PII 点保留原 testid
    expect(within(mini).queryByText("已确认")).toBeNull();
    expect(within(mini).getByTestId("concept-card-status-dot").getAttribute("title")).toBe(
      "已确认",
    );
    expect(within(mini).getByTestId("concept-card-pii-tag")).toBeTruthy();

    // 鼠标扫过就地展开（motion AnimatePresence 高度过渡；兄弟卡补位由 layout 投影承担）；
    // 默认行已含别名，展开区给「简介 + 路径」（用户裁决 2026-12-05：不放要点 / 标签 / 跨篇与漂移提示）
    expect(within(mini).getByText("别名甲")).toBeTruthy();
    fireEvent.mouseEnter(mini);
    expect(mini.getAttribute("aria-expanded")).toBe("true");
    expect(within(mini).getByTestId("concept-card-expansion")).toBeTruthy();
    expect(within(mini).getByText(/简介/)).toBeTruthy();
    // 悬停清除收口在组卡小卡列表容器级（卡片级 mouseleave 会在兄弟卡 layout 动画时幽灵误清）；
    // jsdom 的 getBoundingClientRect 全零，须显式出界坐标才命中容器「真离开」判定
    fireEvent.mouseLeave(mini.parentElement!, { clientX: -100, clientY: -100 });
    expect(mini.getAttribute("aria-expanded")).toBe("false");
    await waitFor(() => expect(within(mini).queryByTestId("concept-card-expansion")).toBeNull());

    // 键盘 Enter 直进详情
    fireEvent.keyDown(mini, { key: "Enter" });
    await waitFor(() => expect(onOpenCertified).toHaveBeenCalledWith("c-a"));
  });

  it("group-card jump button routes via onJumpTarget without opening the modal", async () => {
    const user = userEvent.setup();
    const { onJumpTarget } = renderOverview();

    const groupCard = (await screen.findAllByTestId("concept-group-card")).find(
      (node) => node.getAttribute("data-group-key") === "d-default",
    )!;
    await user.click(within(groupCard).getByTestId("concept-group-jump"));

    expect(onJumpTarget).toHaveBeenCalledWith({ kind: "domain", domain_id: "d-1" });
    expect(screen.queryByTestId("concept-group-modal")).toBeNull();
  });

  it("clicking a group opens the near-fullscreen modal: header count, single-page footer, no jump entry, card click goes to detail", async () => {
    const user = userEvent.setup();
    const { onOpenCertified, onOpenPending } = renderOverview();

    const sunkCard = (await screen.findAllByTestId("concept-group-card")).find(
      (node) => node.getAttribute("data-group-key") === "__pending_unassigned__",
    )!;
    await user.click(sunkCard);

    const modal = await screen.findByTestId("concept-group-modal");
    expect(within(modal).getByTestId("concept-group-modal-count").textContent).toBe("2");
    // happy-dom 容器未测得尺寸 → 单页兜底展示全部，页脚显示「共 N」（裸数字）
    expect(within(modal).getByText("共 2")).toBeTruthy();
    const modalCards = within(modal).getAllByTestId("concept-modal-card");
    expect(modalCards.length).toBe(2);
    expect(within(modal).queryByTestId("concept-group-jump")).toBeNull();

    await user.click(modalCards[0]!);
    await waitFor(() => expect(onOpenPending).toHaveBeenCalledWith("pk-1"));

    // 关闭弹窗后清掉弹窗内存，仅保留组卡页码（happy-dom 需先让帧推进，再补
    // transitionend；antd removeOnLeave=false 关闭后面板保留但 display:none 隐藏）
    const closeButton = document.querySelector(".ant-modal-close");
    expect(closeButton).toBeTruthy();
    await user.click(closeButton as HTMLElement);
    await new Promise((resolve) => setTimeout(resolve, 0));
    flushModalMotion();
    await waitFor(() => {
      const panel = document.querySelector<HTMLElement>(
        '[data-testid="concept-group-modal"] .ant-modal',
      );
      expect(panel?.style.display).toBe("none");
    });
    expect(readConceptViewMemory().openGroupKey).toBeNull();
    expect(readConceptViewMemory().openGroupPage).toBe(1);
  });

  it("restores the open group modal from in-memory return state on remount and resets remembered page on filter change", async () => {
    const user = userEvent.setup();
    renderOverview();
    const groupCard = (await screen.findAllByTestId("concept-group-card")).find(
      (node) => node.getAttribute("data-group-key") === "d-default",
    )!;
    await user.click(groupCard);
    await screen.findByTestId("concept-group-modal");
    // 进详情前的内存快照：组卡页码 + 打开中的组 + 页码
    // v3.5 M32：分组视角改记入浏览器本地偏好（localStorage），返回态内存不再带分组字段
    expect(readConceptViewMemory()).toEqual({
      groupPage: 1,
      openGroupKey: "d-default",
      openGroupPage: 1,
    });

    cleanup();
    flushModalMotion();

    // 从概念详情返回：全新挂载应按内存自动重开弹窗（原组原页）
    renderOverview();
    const modal = await screen.findByTestId("concept-group-modal");
    expect(within(modal).getByTestId("concept-group-modal-count").textContent).toBe("5");
    expect(
      within(modal).getAllByTestId("concept-modal-card")[0]!.getAttribute("data-concept-name"),
    ).toBe("概念甲");

    cleanup();
    flushModalMotion();
    resetConceptViewMemory();

    // 筛选变更：内存页码重置为 1
    writeConceptViewMemory({ groupPage: 3 });
    renderOverview();
    await screen.findAllByTestId("concept-group-card");
    await user.type(screen.getByTestId("concept-search-input"), "k");
    await waitFor(() => expect(readConceptViewMemory().groupPage).toBe(1));
  });

  it("remembers the modal page while paging and restores that page on remount (AC-R12-05)", async () => {
    const user = userEvent.setup();
    // happy-dom 无布局：把元素量成 300×200 → 1 列 × 2 行 = 2/页，默认域 5 个概念分三页
    const widthSpy = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(300);
    const heightSpy = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(200);
    try {
      renderOverview();
      const groupCard = (await screen.findAllByTestId("concept-group-card")).find(
        (node) => node.getAttribute("data-group-key") === "d-default",
      )!;
      await user.click(groupCard);
      const modal = await screen.findByTestId("concept-group-modal");
      const modalFooterText = () =>
        within(modal).getByTestId("concept-group-modal-footer").textContent ?? "";
      await waitFor(() => expect(modalFooterText()).toContain("第 1 / 3 页"));

      await user.click(within(modal).getByRole("button", { name: "下一页" }));
      await waitFor(() => expect(modalFooterText()).toContain("第 2 / 3 页"));
      // 翻页实时写入返回态内存（此前弹窗页码从不回写，返回后总回到第 1 页）
      expect(readConceptViewMemory()).toMatchObject({
        openGroupKey: "d-default",
        openGroupPage: 2,
      });

      cleanup();
      flushModalMotion();

      // 从概念详情返回：全新挂载按内存重开弹窗并停在第 2 页
      renderOverview();
      const reopened = await screen.findByTestId("concept-group-modal");
      await waitFor(() =>
        expect(within(reopened).getByTestId("concept-group-modal-footer").textContent).toContain(
          "第 2 / 3 页",
        ),
      );
      const reopenedCards = within(reopened).getAllByTestId("concept-modal-card");
      expect(reopenedCards).toHaveLength(2);
      expect(reopenedCards[0]!.getAttribute("data-concept-name")).toBe("概念丙");
    } finally {
      widthSpy.mockRestore();
      heightSpy.mockRestore();
    }
  });

  it("pending tab renders the compact row list grouped by current view and rows open pending detail", async () => {
    const user = userEvent.setup();
    const { onOpenPending } = renderOverview({ initialFilters: { status: "pending" } });

    const rows = await screen.findAllByTestId("concept-row");
    expect(rows.length).toBe(2);
    expect(rows[0]!.getAttribute("data-concept-name")).toBe("数据编织");
    // 行尾摘录直接在行里
    expect(within(rows[0]!).getByText(/数据编织是一种面向领域数据环境的架构思路/)).toBeTruthy();
    // 分节标题 = 组名 + 可见数（同一 section 内取「2」，避免与页签计数混淆）
    const section = rows[0]!.closest("section");
    expect(section).toBeTruthy();
    expect(within(section as HTMLElement).getByText("notes/治理")).toBeTruthy();
    expect(within(section as HTMLElement).getByText("2")).toBeTruthy();

    await user.click(rows[1]!);
    await waitFor(() => expect(onOpenPending).toHaveBeenCalledWith("pk-2"));
  });

  it("modal page size = cols × rows adapting to modal height (pure helper contract)", () => {
    // 未测得尺寸（测试 / SSR）→ 单页兜底
    expect(computeModalPageSize(0, 0)).toBe(Number.POSITIVE_INFINITY);
    // 1440×900 视口实测弹窗体 1344×701：5 列 × floor((701+12)/(64+12))=9 行 = 45（行数不设上限）
    expect(computeModalPageSize(1344, 701)).toBe(45);
    // 矮视口（高 490）实测 1344×327：5 列 × 4 行 = 20
    expect(computeModalPageSize(1344, 327)).toBe(20);
    // 窄窗 1 列，行下限 2
    expect(computeModalPageSize(300, 200)).toBe(2);
  });
});
