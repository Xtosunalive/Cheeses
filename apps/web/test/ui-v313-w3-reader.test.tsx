// @vitest-environment happy-dom
import { ConceptHoverCard } from "@/features/sources/ConceptHoverCard";
import { DocumentMentionedConceptsPanel } from "@/features/sources/DocumentMentionedConceptsPanel";
import type { DocumentMentionEntry } from "@/features/sources/document-mentions";
import { apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { ToastApiBinding } from "@/lib/toast";
import type { ConceptDetailResponse, PendingConceptDetailResponse } from "@cheeses/shared";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App as AntApp, theme } from "antd";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  KAFKA_CONCEPT_ID,
  buildDocumentDetail,
  buildKafkaConceptDetail,
  createInteractiveQueryClient,
  createStaticQueryClient,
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
    getDocumentDetail: vi.fn(),
    updateConcept: vi.fn(),
    confirmConcept: vi.fn(),
    rejectConcept: vi.fn(),
  },
}));

function buildMentionEntries(): {
  pending: DocumentMentionEntry[];
  certified: DocumentMentionEntry[];
  all: DocumentMentionEntry[];
} {
  const pendingEntry: DocumentMentionEntry = {
    entityKey: "pending::背压机制",
    colorIndex: 0,
    lines: [4, 8],
    item: {
      kind: "pending",
      pending_key: "背压机制",
      name: "背压机制",
      locator: "L4",
      excerpt: "使用 [[背压机制]] 限流",
      lines: [4, 8],
      matched_targets: ["背压机制"],
    },
  };
  const certifiedEntry: DocumentMentionEntry = {
    entityKey: `certified::${KAFKA_CONCEPT_ID}`,
    colorIndex: 1,
    lines: [12],
    item: {
      kind: "certified",
      id: KAFKA_CONCEPT_ID,
      name: "Apache Kafka",
      locator: "L12",
      excerpt: "通过 [[Apache Kafka]] 解耦",
      lines: [12],
      matched_targets: ["Apache Kafka"],
    },
  };
  return {
    pending: [pendingEntry],
    certified: [certifiedEntry],
    all: [pendingEntry, certifiedEntry],
  };
}

describe("v3.13 W3: 阅读概念浮卡与文档右栏「本文概念」收敛", () => {
  beforeEach(() => {
    setupDomShims();
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it("右栏「本文概念」仅待确认亮琥珀灯、已确认无灯，点击展开真实行定位并触发回调，无红灯或段号", async () => {
    const { pending, certified, all } = buildMentionEntries();
    const onLocateConcept = vi.fn();
    const onRejectPending = vi.fn();
    const onOpenEditDrawer = vi.fn();
    const user = userEvent.setup();

    const { container } = render(
      <AntApp>
        <DocumentMentionedConceptsPanel
          enrichedMentions={all}
          pendingMentions={pending}
          certifiedMentions={certified}
          activeEntityKey={null}
          onClearHighlight={vi.fn()}
          onRejectPending={onRejectPending}
          isRejecting={false}
          onOpenEditDrawer={onOpenEditDrawer}
          onLocateConcept={onLocateConcept}
        />
      </AntApp>,
    );

    const rows = screen.getAllByTestId("mentioned-concept-row");
    expect(rows).toHaveLength(2);
    const pendingRow = rows[0]!;
    const certifiedRow = rows[1]!;

    // 待确认行渲染 8px 琥珀灯；已确认行不渲染状态灯
    const pendingDot = pendingRow.querySelector('[aria-label="待确认"]');
    expect(pendingDot).toBeTruthy();
    expect(pendingDot?.className).toContain("h-2");
    expect(pendingDot?.className).toContain("w-2");
    expect(certifiedRow.querySelector('[role="img"]')).toBeNull();
    expect(certifiedRow.querySelector(".rounded-full")).toBeNull();
    expect(container.querySelector('[aria-label="已确认"]')).toBeNull();
    expect(container.querySelector('[aria-label="格式异常"]')).toBeNull();
    expect(container.textContent).not.toContain("第几段");
    expect(container.textContent).not.toMatch(/第\s*\d+\s*段/);

    // 未展开时行尾展示简洁位置摘要
    const locatorsBefore = screen.getAllByTestId("mentioned-concept-locator");
    expect(locatorsBefore.map((el) => el.textContent)).toEqual(["2 处", "L12"]);

    // 点击待确认概念条目：首次展开定位到第 4 行，隐藏行尾位置摘要，显示「第 4 行」「第 8 行」
    const pendingBtn = pendingRow.querySelector('[data-testid="btn-locate-mentioned-concept"]')!;
    await user.click(pendingBtn);
    expect(onLocateConcept).toHaveBeenCalledTimes(1);
    expect(onLocateConcept).toHaveBeenLastCalledWith("pending::背压机制", 4);
    expect(pendingRow.querySelector('[data-testid="mentioned-concept-locator"]')).toBeNull();
    expect(screen.getByRole("button", { name: "第 4 行" })).toBeTruthy();
    const line8Btn = screen.getByRole("button", { name: "第 8 行" });
    expect(line8Btn).toBeTruthy();

    // 点击「第 8 行」触发对应行定位
    await user.click(line8Btn);
    expect(onLocateConcept).toHaveBeenCalledTimes(2);
    expect(onLocateConcept).toHaveBeenLastCalledWith("pending::背压机制", 8);

    // 再次点击概念条目收起行定位列表，恢复行尾位置摘要
    await user.click(pendingBtn);
    expect(screen.queryByTestId("mentioned-concept-lines")).toBeNull();
    expect(pendingRow.querySelector('[data-testid="mentioned-concept-locator"]')?.textContent).toBe(
      "2 处",
    );

    // 待确认行保留「确认 / 忽略（Popconfirm）」动作
    await user.click(screen.getByTestId("btn-confirm-mentioned-concept"));
    expect(onOpenEditDrawer).toHaveBeenCalledWith({
      kind: "pending",
      entityKey: "pending::背压机制",
      pendingKey: "背压机制",
      name: "背压机制",
      lineNo: 4,
    });
    await user.click(screen.getByTestId("btn-reject-mentioned-concept"));
    await user.click(await screen.findByRole("button", { name: "永久忽略" }));
    expect(onRejectPending).toHaveBeenCalledWith("背压机制");
  });

  it("ConceptHoverCard 顶部 4 个圆形细边框动作均带 aria-label、无关闭按钮、展示简介与圆润关系胶囊并支持移除此处关联", async () => {
    const qc = createInteractiveQueryClient();
    const baseDetail = buildKafkaConceptDetail({
      relations: [
        {
          id: "rel-1",
          source_id: KAFKA_CONCEPT_ID,
          target_id: "c-mq",
          relation_type: "BROADER",
          rationale: "Kafka 属于消息中间件",
          evidence: [],
          assertion_origin: "explicit_human",
          certification: "certified",
          lifecycle: "active",
          relation_display_name: "上位概念",
          peer_id: "c-mq",
          peer_name: "消息中间件",
          direction: "outgoing",
        },
      ],
    });
    const detail: ConceptDetailResponse = {
      ...baseDetail,
      evidence: [
        {
          document_id: "doc-1",
          relative_path: "notes/kafka.md",
          content_hash: "sha256:doc-1",
          locator: "L12",
          excerpt: "通过 [[Apache Kafka]] 解耦",
          source_exists: true,
          source_status: "synced",
        },
      ],
    };
    qc.setQueryData(queryKeys.conceptDetail(KAFKA_CONCEPT_ID), detail);
    vi.mocked(apiClient.getConceptDetail).mockResolvedValue(detail);
    vi.mocked(apiClient.getDocumentDetail).mockResolvedValueOnce({
      ...buildDocumentDetail({
        documentId: "doc-1",
        contentMarkdown: `${"\n".repeat(11)}通过 [[Apache Kafka]] 解耦`,
      }),
      document: {
        ...buildDocumentDetail({ documentId: "doc-1" }).document,
        content_hash: "sha256:doc-1",
        acknowledged_hash: "sha256:doc-1",
      },
    });
    vi.mocked(apiClient.updateConcept).mockResolvedValue({} as never);

    const onClose = vi.fn();
    const onOpenCertifiedDrawer = vi.fn();
    const onOpenInGraph = vi.fn();
    const onOpenCertifiedConcept = vi.fn();
    const user = userEvent.setup();

    render(
      <QueryClientProvider client={qc}>
        <AntApp>
          <ToastApiBinding />
          <ConceptHoverCard
            target={{
              entityKey: `certified::${KAFKA_CONCEPT_ID}`,
              kind: "certified",
              ref: KAFKA_CONCEPT_ID,
              lineNo: 12,
              rect: { left: 100, top: 120, right: 180, bottom: 140 },
              pinned: true,
            }}
            documentId="doc-1"
            documentHash="sha256:doc-1"
            line="通过 [[Apache Kafka]] 解耦"
            concepts={[
              {
                id: KAFKA_CONCEPT_ID,
                name: "Apache Kafka",
                aliases: ["Kafka"],
                summary: "高吞吐分布式消息系统。",
              },
            ]}
            onMouseEnter={vi.fn()}
            onMouseLeave={vi.fn()}
            onClose={onClose}
            onOpenCertifiedDrawer={onOpenCertifiedDrawer}
            onOpenPendingDrawer={vi.fn()}
            onOpenInGraph={onOpenInGraph}
            onOpenCertifiedConcept={onOpenCertifiedConcept}
          />
        </AntApp>
      </QueryClientProvider>,
    );

    const card = await screen.findByTestId("concept-hover-card");
    expect(card.textContent).toContain("Apache Kafka");
    expect(card.textContent).toContain("高吞吐分布式消息系统。");
    // 不再显示别名行、核心要点列表与 × 关闭按钮
    expect(card.textContent).not.toContain("别名：");
    expect(card.textContent).not.toContain("×");
    expect(screen.queryByTestId("hover-card-close-btn")).toBeNull();
    expect(screen.queryByTestId("hover-card-key-points")).toBeNull();
    // 严禁彩底 <Tag color=...>
    expect(card.querySelector(".ant-tag")).toBeNull();

    // 关系胶囊为「概念名 + 关系类型」圆润胶囊
    const relationsBox = screen.getByTestId("hover-card-relations");
    const capsule = relationsBox.querySelector("span.rounded-full");
    expect(capsule).toBeTruthy();
    const capsuleSpans = capsule?.querySelectorAll("span");
    expect(capsuleSpans?.[0]?.textContent).toBe("消息中间件");
    expect(capsuleSpans?.[1]?.textContent).toBe("上位概念");

    const editBtn = screen.getByTestId("hover-card-edit-btn");
    const detailBtn = screen.getByTestId("hover-card-detail-btn");
    const graphBtn = screen.getByTestId("hover-card-graph-btn");
    const removeBtn = screen.getByTestId("hover-card-remove-evidence-btn");

    for (const btn of [editBtn, detailBtn, graphBtn, removeBtn]) {
      expect(btn.getAttribute("aria-label")).toBeTruthy();
      expect(btn.className).toContain("ant-btn-circle");
      expect((btn as HTMLElement).style.border).toContain("1px solid");
    }

    await user.click(editBtn);
    expect(onOpenCertifiedDrawer).toHaveBeenCalledWith(KAFKA_CONCEPT_ID, "Apache Kafka", 12);

    await user.click(detailBtn);
    expect(onOpenCertifiedConcept).toHaveBeenCalledWith(KAFKA_CONCEPT_ID);

    await user.click(graphBtn);
    expect(onOpenInGraph).toHaveBeenCalledWith(KAFKA_CONCEPT_ID);

    await user.click(removeBtn);
    await screen.findByText("确认移除此处关联？");
    expect(screen.getByText("仅移除本文该处关联，不影响概念库词条。")).toBeTruthy();
    expect(apiClient.getDocumentDetail).not.toHaveBeenCalled();
    expect(apiClient.updateConcept).not.toHaveBeenCalled();

    // 点「取消」：零写入且浮卡保持
    await user.click(screen.getByRole("button", { name: /^取\s*消$/ }));
    expect(apiClient.getDocumentDetail).not.toHaveBeenCalled();
    expect(apiClient.updateConcept).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(3);
    expect(screen.getByTestId("concept-hover-card")).toBeTruthy();

    // 再点移除按钮并点「移除」：才触发 1 次 getDocumentDetail + updateConcept(remove_evidence)
    await user.click(removeBtn);
    await user.click(await screen.findByRole("button", { name: /^移\s*除$/ }));
    await waitFor(() => {
      expect(apiClient.getDocumentDetail).toHaveBeenCalledTimes(1);
      expect(apiClient.getDocumentDetail).toHaveBeenCalledWith("doc-1", {
        ifMatch: "sha256:doc-1",
      });
      expect(apiClient.updateConcept).toHaveBeenCalledTimes(1);
      expect(apiClient.updateConcept).toHaveBeenCalledWith(
        KAFKA_CONCEPT_ID,
        expect.objectContaining({
          remove_evidence: [
            {
              document_id: "doc-1",
              locator: "L12",
              excerpt: "通过 [[Apache Kafka]] 解耦",
            },
          ],
          expected_file_sha256: "sha256:deadbeef",
        }),
      );
      expect(onClose).toHaveBeenCalledTimes(4);
    });
  });

  it("ConceptHoverCard 待确认态支持补全并确认与忽略 Popconfirm", async () => {
    const qc = createInteractiveQueryClient();
    const pendingDetail: PendingConceptDetailResponse = {
      pending_key: "背压机制",
      name: "背压机制",
      certification: "pending",
      draft_summary: "",
      draft_key_points: [],
      draft_properties: {},
      ready_to_confirm: false,
      evidence: [
        {
          document_id: "doc-1",
          relative_path: "notes/stream.md",
          content_hash: "sha256:stream",
          locator: "L4",
          excerpt: "通过 [[背压机制]] 限流",
          source_exists: true,
          source_status: "synced",
        },
      ],
    };
    qc.setQueryData(queryKeys.pendingConceptDetail("背压机制"), pendingDetail);
    vi.mocked(apiClient.getPendingConceptDetail).mockResolvedValue(pendingDetail);
    vi.mocked(apiClient.rejectConcept).mockResolvedValue({
      rejected: true,
    });

    const onClose = vi.fn();
    const onOpenPendingDrawer = vi.fn();

    render(
      <QueryClientProvider client={qc}>
        <AntApp>
          <ToastApiBinding />
          <ConceptHoverCard
            target={{
              entityKey: "pending::背压机制",
              kind: "pending",
              ref: "背压机制",
              lineNo: 4,
              rect: { left: 100, top: 120, right: 180, bottom: 140 },
              pinned: true,
            }}
            documentId="doc-1"
            line="通过 [[背压机制]] 限流"
            concepts={[]}
            onMouseEnter={vi.fn()}
            onMouseLeave={vi.fn()}
            onClose={onClose}
            onOpenCertifiedDrawer={vi.fn()}
            onOpenPendingDrawer={onOpenPendingDrawer}
            onOpenInGraph={vi.fn()}
          />
        </AntApp>
      </QueryClientProvider>,
    );

    const card = await screen.findByTestId("concept-hover-card");
    expect(card.textContent).toContain("摘录：通过 [[背压机制]] 限流");

    fireEvent.click(screen.getByTestId("hover-card-complete-btn"));
    expect(onOpenPendingDrawer).toHaveBeenCalledWith("背压机制", "背压机制", 4);

    fireEvent.click(screen.getByTestId("hover-card-reject-btn"));
    const confirmReject = await screen.findByRole("button", { name: "永久忽略" });
    fireEvent.click(confirmReject);
    await waitFor(() => {
      expect(apiClient.rejectConcept).toHaveBeenCalledWith({ pending_key: "背压机制" });
    });
  });

  it("ConceptHoverCard 忽略 Popconfirm 点取消零副作用", async () => {
    const qc = createInteractiveQueryClient();
    const pendingDetail: PendingConceptDetailResponse = {
      pending_key: "背压机制",
      name: "背压机制",
      certification: "pending",
      draft_summary: "",
      draft_key_points: [],
      draft_properties: {},
      ready_to_confirm: false,
      evidence: [],
    };
    qc.setQueryData(queryKeys.pendingConceptDetail("背压机制"), pendingDetail);
    vi.mocked(apiClient.getPendingConceptDetail).mockResolvedValue(pendingDetail);

    const onClose = vi.fn();
    const user = userEvent.setup();

    render(
      <QueryClientProvider client={qc}>
        <AntApp>
          <ToastApiBinding />
          <ConceptHoverCard
            target={{
              entityKey: "pending::背压机制",
              kind: "pending",
              ref: "背压机制",
              lineNo: 4,
              rect: { left: 100, top: 120, right: 180, bottom: 140 },
              pinned: true,
            }}
            documentId="doc-1"
            line="通过 [[背压机制]] 限流"
            concepts={[]}
            onMouseEnter={vi.fn()}
            onMouseLeave={vi.fn()}
            onClose={onClose}
            onOpenCertifiedDrawer={vi.fn()}
            onOpenPendingDrawer={vi.fn()}
            onOpenInGraph={vi.fn()}
          />
        </AntApp>
      </QueryClientProvider>,
    );

    await screen.findByTestId("concept-hover-card");
    await user.click(screen.getByTestId("hover-card-reject-btn"));
    const cancelBtn = await screen.findByRole("button", { name: /取\s*消/ });
    await user.click(cancelBtn);

    expect(apiClient.rejectConcept).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByTestId("concept-hover-card")).toBeTruthy();
  });

  it("ConceptHoverCard ready_to_confirm=true 时支持直接确认并落盘", async () => {
    const qc = createInteractiveQueryClient();
    const pendingDetail: PendingConceptDetailResponse = {
      pending_key: "背压机制",
      name: "背压机制",
      certification: "pending",
      draft_summary: "用有界队列限制上游速率",
      draft_key_points: ["防止下游过载", "  "],
      suggested_aliases: ["Backpressure"],
      draft_properties: { category: "flow-control" },
      ready_to_confirm: true,
      evidence: [],
    };
    qc.setQueryData(queryKeys.pendingConceptDetail("背压机制"), pendingDetail);
    vi.mocked(apiClient.getPendingConceptDetail).mockResolvedValue(pendingDetail);
    vi.mocked(apiClient.confirmConcept).mockResolvedValue({} as never);

    const onClose = vi.fn();
    const user = userEvent.setup();

    render(
      <QueryClientProvider client={qc}>
        <AntApp>
          <ToastApiBinding />
          <ConceptHoverCard
            target={{
              entityKey: "pending::背压机制",
              kind: "pending",
              ref: "背压机制",
              lineNo: 4,
              rect: { left: 100, top: 120, right: 180, bottom: 140 },
              pinned: true,
            }}
            documentId="doc-1"
            line="通过 [[背压机制]] 限流"
            concepts={[]}
            onMouseEnter={vi.fn()}
            onMouseLeave={vi.fn()}
            onClose={onClose}
            onOpenCertifiedDrawer={vi.fn()}
            onOpenPendingDrawer={vi.fn()}
            onOpenInGraph={vi.fn()}
          />
        </AntApp>
      </QueryClientProvider>,
    );

    await screen.findByTestId("concept-hover-card");
    expect(screen.queryByTestId("hover-card-complete-btn")).toBeNull();
    await user.click(screen.getByTestId("hover-card-confirm-btn"));

    await waitFor(() => {
      expect(apiClient.confirmConcept).toHaveBeenCalledWith({
        pending_key: "背压机制",
        name: "背压机制",
        summary: "用有界队列限制上游速率",
        key_points: ["防止下游过载"],
        aliases: ["Backpressure"],
        tags: [],
        properties: { category: "flow-control" },
      });
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });

  it("Popconfirm 打开态下切词或关闭浮卡后，悬停移出新浮卡仍可正常触发 onMouseLeave", async () => {
    const qc = createInteractiveQueryClient();
    const detailA: PendingConceptDetailResponse = {
      pending_key: "背压机制",
      name: "背压机制",
      certification: "pending",
      draft_summary: "限制上游速率",
      draft_key_points: [],
      draft_properties: {},
      ready_to_confirm: false,
      evidence: [],
    };
    const detailB: PendingConceptDetailResponse = {
      pending_key: "幂等性",
      name: "幂等性",
      certification: "pending",
      draft_summary: "重复执行结果一致",
      draft_key_points: [],
      draft_properties: {},
      ready_to_confirm: false,
      evidence: [],
    };
    qc.setQueryData(queryKeys.pendingConceptDetail("背压机制"), detailA);
    qc.setQueryData(queryKeys.pendingConceptDetail("幂等性"), detailB);
    vi.mocked(apiClient.getPendingConceptDetail).mockImplementation(async (key) =>
      key === "幂等性" ? detailB : detailA,
    );

    const onMouseLeave = vi.fn();
    const user = userEvent.setup();
    const targetA = {
      entityKey: "pending::背压机制",
      kind: "pending" as const,
      ref: "背压机制",
      lineNo: 4,
      rect: { left: 100, top: 120, right: 180, bottom: 140 },
      pinned: false,
    };
    const targetB = {
      entityKey: "pending::幂等性",
      kind: "pending" as const,
      ref: "幂等性",
      lineNo: 8,
      rect: { left: 200, top: 160, right: 280, bottom: 180 },
      pinned: false,
    };

    const { rerender } = render(
      <QueryClientProvider client={qc}>
        <AntApp>
          <ToastApiBinding />
          <ConceptHoverCard
            target={targetA}
            documentId="doc-1"
            line="通过 [[背压机制]] 限流"
            concepts={[]}
            onMouseEnter={vi.fn()}
            onMouseLeave={onMouseLeave}
            onClose={vi.fn()}
            onOpenCertifiedDrawer={vi.fn()}
            onOpenPendingDrawer={vi.fn()}
            onOpenInGraph={vi.fn()}
          />
        </AntApp>
      </QueryClientProvider>,
    );

    const cardA = await screen.findByTestId("concept-hover-card");
    await user.click(screen.getByTestId("hover-card-reject-btn"));
    await screen.findByRole("button", { name: "永久忽略" });

    // Popconfirm 打开态下，移出旧浮卡暂不触发 onMouseLeave
    fireEvent.mouseLeave(cardA);
    expect(onMouseLeave).not.toHaveBeenCalled();

    // 切词到概念 B 后，rejectConfirmOpen 重置，移出新浮卡应正常触发 onMouseLeave
    rerender(
      <QueryClientProvider client={qc}>
        <AntApp>
          <ToastApiBinding />
          <ConceptHoverCard
            target={targetB}
            documentId="doc-1"
            line="保证 [[幂等性]]"
            concepts={[]}
            onMouseEnter={vi.fn()}
            onMouseLeave={onMouseLeave}
            onClose={vi.fn()}
            onOpenCertifiedDrawer={vi.fn()}
            onOpenPendingDrawer={vi.fn()}
            onOpenInGraph={vi.fn()}
          />
        </AntApp>
      </QueryClientProvider>,
    );

    const cardB = await screen.findByTestId("concept-hover-card");
    await waitFor(() => {
      expect(cardB.textContent).toContain("幂等性");
    });
    fireEvent.mouseLeave(cardB);
    expect(onMouseLeave).toHaveBeenCalledTimes(1);

    // 再次打开 Popconfirm 后关闭浮卡（target=null），再打开新浮卡，移出仍正常触发 onMouseLeave
    await user.click(screen.getByTestId("hover-card-reject-btn"));
    await screen.findByRole("button", { name: "永久忽略" });
    rerender(
      <QueryClientProvider client={qc}>
        <AntApp>
          <ToastApiBinding />
          <ConceptHoverCard
            target={null}
            documentId="doc-1"
            line="保证 [[幂等性]]"
            concepts={[]}
            onMouseEnter={vi.fn()}
            onMouseLeave={onMouseLeave}
            onClose={vi.fn()}
            onOpenCertifiedDrawer={vi.fn()}
            onOpenPendingDrawer={vi.fn()}
            onOpenInGraph={vi.fn()}
          />
        </AntApp>
      </QueryClientProvider>,
    );
    expect(screen.queryByTestId("concept-hover-card")).toBeNull();

    rerender(
      <QueryClientProvider client={qc}>
        <AntApp>
          <ToastApiBinding />
          <ConceptHoverCard
            target={targetA}
            documentId="doc-1"
            line="通过 [[背压机制]] 限流"
            concepts={[]}
            onMouseEnter={vi.fn()}
            onMouseLeave={onMouseLeave}
            onClose={vi.fn()}
            onOpenCertifiedDrawer={vi.fn()}
            onOpenPendingDrawer={vi.fn()}
            onOpenInGraph={vi.fn()}
          />
        </AntApp>
      </QueryClientProvider>,
    );
    const reopenedCard = await screen.findByTestId("concept-hover-card");
    fireEvent.mouseLeave(reopenedCard);
    expect(onMouseLeave).toHaveBeenCalledTimes(2);
  });

  it("ConceptHoverCard 已确认态不展示核心要点或底部摘录，无匹配出处时不渲染移除按钮与空分隔线", async () => {
    const qc = createStaticQueryClient();
    const detailNoEvidence = buildKafkaConceptDetail({
      keyPoints: ["超过重试上限转入", "顺序写盘与零拷贝"],
    });
    const detailMutedEvidence: ConceptDetailResponse = {
      ...detailNoEvidence,
      evidence: [
        {
          document_id: "doc-1",
          relative_path: "notes/kafka.md",
          content_hash: "sha256:other",
          locator: "L12",
          excerpt: "通过 [[Apache Kafka]] 解耦",
          source_exists: true,
          source_status: "synced",
        },
      ],
    };
    const detailValidEvidence: ConceptDetailResponse = {
      ...detailNoEvidence,
      evidence: [
        {
          document_id: "doc-1",
          relative_path: "notes/kafka.md",
          content_hash: "sha256:doc-1",
          locator: "L12",
          excerpt: "通过 [[Apache Kafka]] 解耦",
          source_exists: true,
          source_status: "synced",
        },
      ],
    };

    const target = {
      entityKey: `certified::${KAFKA_CONCEPT_ID}`,
      kind: "certified" as const,
      ref: KAFKA_CONCEPT_ID,
      lineNo: 12,
      rect: { left: 100, top: 120, right: 180, bottom: 140 },
      pinned: true,
    };

    // 1) 无出处时仅展示简介，不渲染 hover-card-key-points、hover-card-remove-evidence-btn 与空 borderTop 分隔线
    qc.setQueryData(queryKeys.conceptDetail(KAFKA_CONCEPT_ID), detailNoEvidence);
    const { rerender } = render(
      <QueryClientProvider client={qc}>
        <AntApp>
          <ToastApiBinding />
          <ConceptHoverCard
            target={target}
            documentId="doc-1"
            documentHash="sha256:doc-1"
            line="通过 [[Apache Kafka]] 解耦"
            concepts={[]}
            onMouseEnter={vi.fn()}
            onMouseLeave={vi.fn()}
            onClose={vi.fn()}
            onOpenCertifiedDrawer={vi.fn()}
            onOpenPendingDrawer={vi.fn()}
            onOpenInGraph={vi.fn()}
          />
        </AntApp>
      </QueryClientProvider>,
    );

    const card = await screen.findByTestId("concept-hover-card");
    expect(card.textContent).toContain("高吞吐分布式消息系统。");
    expect(screen.queryByTestId("hover-card-key-points")).toBeNull();
    expect(card.textContent).not.toContain("超过重试上限转入");
    expect(card.querySelector(".ant-tag")).toBeNull();
    expect(screen.queryByTestId("hover-card-remove-evidence-btn")).toBeNull();
    expect(screen.queryByTestId("hover-evidence-container")).toBeNull();
    expect(card.innerHTML).not.toContain("border-top");

    // 2) 有同文档同位置出处但 hash 不一致：不渲染移除按钮；无 onManageEvidence 时不渲染空 borderTop 分隔线
    qc.setQueryData(queryKeys.conceptDetail(KAFKA_CONCEPT_ID), detailMutedEvidence);
    rerender(
      <QueryClientProvider client={qc}>
        <AntApp>
          <ToastApiBinding />
          <ConceptHoverCard
            target={target}
            documentId="doc-1"
            documentHash="sha256:doc-1"
            line="通过 [[Apache Kafka]] 解耦"
            concepts={[]}
            onMouseEnter={vi.fn()}
            onMouseLeave={vi.fn()}
            onClose={vi.fn()}
            onOpenCertifiedDrawer={vi.fn()}
            onOpenPendingDrawer={vi.fn()}
            onOpenInGraph={vi.fn()}
          />
        </AntApp>
      </QueryClientProvider>,
    );
    await waitFor(() => {
      expect(screen.queryByTestId("hover-card-remove-evidence-btn")).toBeNull();
      expect(screen.queryByTestId("hover-evidence-container")).toBeNull();
      expect(screen.getByTestId("concept-hover-card").innerHTML).not.toContain("border-top");
    });

    // 3) 同上异常出处且提供 onManageEvidence 时渲染「核对出处」兜底按钮，仍无顶部移除按钮
    const onManageEvidence = vi.fn();
    rerender(
      <QueryClientProvider client={qc}>
        <AntApp>
          <ToastApiBinding />
          <ConceptHoverCard
            target={target}
            documentId="doc-1"
            documentHash="sha256:doc-1"
            line="通过 [[Apache Kafka]] 解耦"
            concepts={[]}
            onManageEvidence={onManageEvidence}
            onMouseEnter={vi.fn()}
            onMouseLeave={vi.fn()}
            onClose={vi.fn()}
            onOpenCertifiedDrawer={vi.fn()}
            onOpenPendingDrawer={vi.fn()}
            onOpenInGraph={vi.fn()}
          />
        </AntApp>
      </QueryClientProvider>,
    );
    expect(await screen.findByTestId("hover-card-manage-evidence-btn")).toBeTruthy();
    expect(screen.queryByTestId("hover-card-remove-evidence-btn")).toBeNull();

    // 4) 有效出处时仅在顶部渲染 Unlink 图标按钮，底部不渲染摘录与空分隔线
    qc.setQueryData(queryKeys.conceptDetail(KAFKA_CONCEPT_ID), detailValidEvidence);
    rerender(
      <QueryClientProvider client={qc}>
        <AntApp>
          <ToastApiBinding />
          <ConceptHoverCard
            target={target}
            documentId="doc-1"
            documentHash="sha256:doc-1"
            line="通过 [[Apache Kafka]] 解耦"
            concepts={[
              {
                id: KAFKA_CONCEPT_ID,
                name: "Apache Kafka",
                aliases: ["Kafka"],
                summary: "高吞吐分布式消息系统。",
              },
            ]}
            onManageEvidence={onManageEvidence}
            onMouseEnter={vi.fn()}
            onMouseLeave={vi.fn()}
            onClose={vi.fn()}
            onOpenCertifiedDrawer={vi.fn()}
            onOpenPendingDrawer={vi.fn()}
            onOpenInGraph={vi.fn()}
          />
        </AntApp>
      </QueryClientProvider>,
    );
    expect(await screen.findByTestId("hover-card-remove-evidence-btn")).toBeTruthy();
    expect(screen.queryByTestId("hover-evidence-container")).toBeNull();
    expect(screen.queryByTestId("hover-evidence-excerpt")).toBeNull();
    expect(screen.getByTestId("concept-hover-card").textContent).not.toContain("移除此条出处");
  });

  it("DocumentMentionedConceptsPanel 在 activeEntityKey 切换时重置展开态，且待确认悬停动作条底色与所在行一致", async () => {
    const { pending, certified, all } = buildMentionEntries();
    const token = theme.getDesignToken();
    const user = userEvent.setup();

    function normalizeColor(value: string): string {
      const probe = document.createElement("div");
      probe.style.backgroundColor = value;
      return probe.style.backgroundColor;
    }

    const { rerender } = render(
      <AntApp>
        <DocumentMentionedConceptsPanel
          enrichedMentions={all}
          pendingMentions={pending}
          certifiedMentions={certified}
          activeEntityKey={null}
          onClearHighlight={vi.fn()}
          onRejectPending={vi.fn()}
          isRejecting={false}
          onOpenEditDrawer={vi.fn()}
          onLocateConcept={vi.fn()}
        />
      </AntApp>,
    );

    const actionBar = screen.getByTestId("mentioned-concept-pending-actions");
    expect(actionBar.style.backgroundColor).toBe(normalizeColor(token.colorBgContainer));

    // 点击待确认条目展开，展开态底色切为 token.colorFillTertiary
    await user.click(
      screen
        .getAllByTestId("mentioned-concept-row")[0]!
        .querySelector('[data-testid="btn-locate-mentioned-concept"]')!,
    );
    expect(screen.getByTestId("mentioned-concept-lines")).toBeTruthy();
    expect(actionBar.style.backgroundColor).toBe(normalizeColor(token.colorFillTertiary));

    // 外部切换 activeEntityKey 到另一概念后，旧展开态收起，待确认动作条底色回到 colorBgContainer
    rerender(
      <AntApp>
        <DocumentMentionedConceptsPanel
          enrichedMentions={all}
          pendingMentions={pending}
          certifiedMentions={certified}
          activeEntityKey={`certified::${KAFKA_CONCEPT_ID}`}
          onClearHighlight={vi.fn()}
          onRejectPending={vi.fn()}
          isRejecting={false}
          onOpenEditDrawer={vi.fn()}
          onLocateConcept={vi.fn()}
        />
      </AntApp>,
    );
    expect(screen.queryByTestId("mentioned-concept-lines")).toBeNull();
    expect(actionBar.style.backgroundColor).toBe(normalizeColor(token.colorBgContainer));

    // 当待确认行自身成为 activeEntityKey 时，动作条底色也为 token.colorFillTertiary
    rerender(
      <AntApp>
        <DocumentMentionedConceptsPanel
          enrichedMentions={all}
          pendingMentions={pending}
          certifiedMentions={certified}
          activeEntityKey="pending::背压机制"
          onClearHighlight={vi.fn()}
          onRejectPending={vi.fn()}
          isRejecting={false}
          onOpenEditDrawer={vi.fn()}
          onLocateConcept={vi.fn()}
        />
      </AntApp>,
    );
    expect(actionBar.style.backgroundColor).toBe(normalizeColor(token.colorFillTertiary));
  });

  it("已确认态移除出处 Popconfirm 打开时移出浮卡不误关，切词或关闭后重置", async () => {
    const qc = createInteractiveQueryClient();
    const detail: ConceptDetailResponse = {
      ...buildKafkaConceptDetail(),
      evidence: [
        {
          document_id: "doc-1",
          relative_path: "notes/kafka.md",
          content_hash: "sha256:doc-1",
          locator: "L12",
          excerpt: "通过 [[Apache Kafka]] 解耦",
          source_exists: true,
          source_status: "synced",
        },
      ],
    };
    const otherId = "00000000-0000-4000-8000-000000000099";
    const otherDetail: ConceptDetailResponse = {
      ...buildKafkaConceptDetail(),
      concept: {
        ...buildKafkaConceptDetail().concept,
        id: otherId,
        name: "消息队列",
      },
      evidence: [],
    };
    qc.setQueryData(queryKeys.conceptDetail(KAFKA_CONCEPT_ID), detail);
    qc.setQueryData(queryKeys.conceptDetail(otherId), otherDetail);
    vi.mocked(apiClient.getConceptDetail).mockImplementation(async (id) =>
      id === otherId ? otherDetail : detail,
    );

    const onMouseLeave = vi.fn();
    const user = userEvent.setup();
    const targetA = {
      entityKey: `certified::${KAFKA_CONCEPT_ID}`,
      kind: "certified" as const,
      ref: KAFKA_CONCEPT_ID,
      lineNo: 12,
      rect: { left: 100, top: 120, right: 180, bottom: 140 },
      pinned: false,
    };
    const targetB = {
      entityKey: `certified::${otherId}`,
      kind: "certified" as const,
      ref: otherId,
      lineNo: 15,
      rect: { left: 180, top: 140, right: 260, bottom: 160 },
      pinned: false,
    };
    const concepts = [
      {
        id: KAFKA_CONCEPT_ID,
        name: "Apache Kafka",
        aliases: ["Kafka"],
        summary: "高吞吐分布式消息系统。",
      },
      {
        id: otherId,
        name: "消息队列",
        aliases: [],
        summary: "异步解耦组件。",
      },
    ];

    const { rerender } = render(
      <QueryClientProvider client={qc}>
        <AntApp>
          <ToastApiBinding />
          <ConceptHoverCard
            target={targetA}
            documentId="doc-1"
            documentHash="sha256:doc-1"
            line="通过 [[Apache Kafka]] 解耦"
            concepts={concepts}
            onMouseEnter={vi.fn()}
            onMouseLeave={onMouseLeave}
            onClose={vi.fn()}
            onOpenCertifiedDrawer={vi.fn()}
            onOpenPendingDrawer={vi.fn()}
            onOpenInGraph={vi.fn()}
          />
        </AntApp>
      </QueryClientProvider>,
    );

    const cardA = await screen.findByTestId("concept-hover-card");
    await user.click(screen.getByTestId("hover-card-remove-evidence-btn"));
    await screen.findByText("确认移除此处关联？");

    // 确认弹窗打开时移出浮卡不触发 onMouseLeave
    fireEvent.mouseLeave(cardA);
    expect(onMouseLeave).not.toHaveBeenCalled();
    expect(apiClient.getDocumentDetail).not.toHaveBeenCalled();
    expect(apiClient.updateConcept).not.toHaveBeenCalled();

    // 切词后 confirmOpen 重置，移出新浮卡恢复触发 onMouseLeave
    rerender(
      <QueryClientProvider client={qc}>
        <AntApp>
          <ToastApiBinding />
          <ConceptHoverCard
            target={targetB}
            documentId="doc-1"
            documentHash="sha256:doc-1"
            line="使用 [[消息队列]] 缓冲"
            concepts={concepts}
            onMouseEnter={vi.fn()}
            onMouseLeave={onMouseLeave}
            onClose={vi.fn()}
            onOpenCertifiedDrawer={vi.fn()}
            onOpenPendingDrawer={vi.fn()}
            onOpenInGraph={vi.fn()}
          />
        </AntApp>
      </QueryClientProvider>,
    );

    const cardB = await screen.findByTestId("concept-hover-card");
    await waitFor(() => {
      expect(cardB.textContent).toContain("消息队列");
    });
    fireEvent.mouseLeave(cardB);
    expect(onMouseLeave).toHaveBeenCalledTimes(1);
    expect(apiClient.updateConcept).not.toHaveBeenCalled();
  });
});
