// @vitest-environment happy-dom
import {
  type UseMcpReturnFlowParams,
  useMcpReturnFlow,
} from "@/features/settings/useMcpReturnFlow";
import { DocumentDetailHeaderBar } from "@/features/sources/DocumentDetailHeaderBar";
import { DocumentDetailLoadError } from "@/features/sources/DocumentDetailStates";
import { ApiClientError } from "@/lib/api-client";
import type { AppRoute } from "@/lib/router";
import { act, cleanup, render, renderHook, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setupDomShims } from "./helpers/ui-test-utils";

let mockAccountId: string | null = "acc-1";

vi.mock("@/lib/auth-context", () => ({
  useOptionalAuth: () =>
    mockAccountId ? { status: { account: { account_id: mockAccountId } } } : null,
}));

const SAMPLE_TARGET = {
  queryInput: "分布式事务",
  submittedQuery: "分布式事务",
  detailLevel: "l1" as const,
  passageId: "p-1",
  documentId: "doc-1",
  startLine: 12,
  endLine: 20,
};

describe("v3.12 W2 (#244): 原文页与 404 错误态独立「返回检索测试」入口", () => {
  beforeEach(() => {
    setupDomShims();
    mockAccountId = "acc-1";
  });

  afterEach(() => {
    cleanup();
  });

  describe("DocumentDetailHeaderBar", () => {
    const baseProps = {
      docStatus: "synced" as const,
      onDismissActionError: vi.fn(),
      onAcknowledge: vi.fn(),
      isAcknowledging: false,
      onOpenCertifiedConcept: vi.fn(),
    };

    it("未传 onReturnToMcpTest 时不渲染 btn-return-mcp-test", () => {
      render(<DocumentDetailHeaderBar {...baseProps} />);
      expect(screen.queryByTestId("btn-return-mcp-test")).toBeNull();
    });

    it("传入 onReturnToMcpTest 时渲染纯文字返回检索测试按钮且点击触发回调", async () => {
      const user = userEvent.setup();
      const onReturnToMcpTest = vi.fn();
      render(<DocumentDetailHeaderBar {...baseProps} onReturnToMcpTest={onReturnToMcpTest} />);

      const btn = screen.getByTestId("btn-return-mcp-test");
      expect(btn.textContent).toBe("返回检索测试");
      expect(btn.querySelector("svg")).toBeNull();

      await user.click(btn);
      expect(onReturnToMcpTest).toHaveBeenCalledTimes(1);
    });
  });

  describe("DocumentDetailLoadError", () => {
    it("403 态说明当前可见范围并给出归属调整动作", () => {
      render(
        <DocumentDetailLoadError
          error={new ApiClientError(403, "ROLE_FORBIDDEN", "无权限查看该文档。")}
          onRetry={vi.fn()}
          onBackToOverview={vi.fn()}
        />,
      );

      expect(screen.getByText(/该文档不在你的可见范围内/)).toBeTruthy();
      expect(screen.getByText(/本人名下文档/)).toBeTruthy();
      expect(screen.getByText(/联系系统所有者调整归属/)).toBeTruthy();
    });

    it("404 态：未传 onReturnToMcpTest 时不渲染 btn-return-mcp-test 且保留返回文档总览", async () => {
      const user = userEvent.setup();
      const onBackToOverview = vi.fn();
      render(
        <DocumentDetailLoadError
          error={new ApiClientError(404, "NOT_FOUND", "文档不存在")}
          onRetry={vi.fn()}
          onBackToOverview={onBackToOverview}
        />,
      );

      expect(screen.queryByTestId("btn-return-mcp-test")).toBeNull();
      const backBtn = screen.getByRole("button", { name: "返回文档总览" });
      await user.click(backBtn);
      expect(onBackToOverview).toHaveBeenCalledTimes(1);
    });

    it("404 态：传入 onReturnToMcpTest 时渲染 btn-return-mcp-test 且点击触发回调，并保留返回文档总览", async () => {
      const user = userEvent.setup();
      const onReturnToMcpTest = vi.fn();
      const onBackToOverview = vi.fn();
      render(
        <DocumentDetailLoadError
          error={new ApiClientError(404, "NOT_FOUND", "文档不存在")}
          onRetry={vi.fn()}
          onBackToOverview={onBackToOverview}
          onReturnToMcpTest={onReturnToMcpTest}
        />,
      );

      const returnBtn = screen.getByTestId("btn-return-mcp-test");
      expect(returnBtn.textContent).toContain("返回检索测试");
      await user.click(returnBtn);
      expect(onReturnToMcpTest).toHaveBeenCalledTimes(1);

      const backBtn = screen.getByRole("button", { name: "返回文档总览" });
      await user.click(backBtn);
      expect(onBackToOverview).toHaveBeenCalledTimes(1);
    });

    it("一般错误态：未传 onReturnToMcpTest 时不渲染 btn-return-mcp-test 且保留返回文档总览与重试", async () => {
      const user = userEvent.setup();
      const onBackToOverview = vi.fn();
      const onRetry = vi.fn();
      render(
        <DocumentDetailLoadError
          error={new ApiClientError(500, "INTERNAL_ERROR", "服务异常")}
          onRetry={onRetry}
          onBackToOverview={onBackToOverview}
        />,
      );

      expect(screen.queryByTestId("btn-return-mcp-test")).toBeNull();
      await user.click(screen.getByRole("button", { name: "返回文档总览" }));
      expect(onBackToOverview).toHaveBeenCalledTimes(1);
      await user.click(screen.getByTestId("query-error-state-retry"));
      expect(onRetry).toHaveBeenCalledTimes(1);
    });

    it("一般错误态：传入 onReturnToMcpTest 时渲染 btn-return-mcp-test 且点击触发回调，并保留返回文档总览与重试", async () => {
      const user = userEvent.setup();
      const onReturnToMcpTest = vi.fn();
      const onBackToOverview = vi.fn();
      const onRetry = vi.fn();
      render(
        <DocumentDetailLoadError
          error={new ApiClientError(500, "INTERNAL_ERROR", "服务异常")}
          onRetry={onRetry}
          onBackToOverview={onBackToOverview}
          onReturnToMcpTest={onReturnToMcpTest}
        />,
      );

      const returnBtn = screen.getByTestId("btn-return-mcp-test");
      expect(returnBtn.textContent).toContain("返回检索测试");
      await user.click(returnBtn);
      expect(onReturnToMcpTest).toHaveBeenCalledTimes(1);

      await user.click(screen.getByRole("button", { name: "返回文档总览" }));
      expect(onBackToOverview).toHaveBeenCalledTimes(1);
      await user.click(screen.getByTestId("query-error-state-retry"));
      expect(onRetry).toHaveBeenCalledTimes(1);
    });
  });

  describe("useMcpReturnFlow 全路径行为", () => {
    function renderFlow(initialOverrides: Partial<UseMcpReturnFlowParams> = {}) {
      const rawNavigate = vi.fn<(next: AppRoute) => void>();
      const guardRoute = vi.fn(<R,>(navigate: (route: R) => void, nextRoute: R) => {
        navigate(nextRoute);
      });
      const initialProps: UseMcpReturnFlowParams = {
        route: { view: "settings", panel: "mcp" },
        libraryId: "lib-1",
        libraryGeneration: 0,
        guardRoute,
        rawNavigate,
        ...initialOverrides,
      };
      const hook = renderHook((props: UseMcpReturnFlowParams) => useMcpReturnFlow(props), {
        initialProps,
      });
      return { ...hook, initialProps, rawNavigate, guardRoute };
    }

    it("未保存守卫取消离开时零快照、零跳转", () => {
      const guardRoute = vi.fn();
      const { result, rawNavigate, rerender, initialProps } = renderFlow({ guardRoute });

      act(() => {
        result.current.openPassageDocument(SAMPLE_TARGET);
      });

      expect(guardRoute).toHaveBeenCalledTimes(1);
      expect(rawNavigate).not.toHaveBeenCalled();
      expect(result.current.canReturnToMcp).toBe(false);
      expect(result.current.pendingReturn).toBeNull();

      rerender({
        ...initialProps,
        route: { view: "source-detail", documentId: "doc-1", line: 12 },
      });
      expect(result.current.canReturnToMcp).toBe(false);
      expect(result.current.pendingReturn).toBeNull();
    });

    it("确认离开并进入目标文档后 canReturnToMcp === true", () => {
      const { result, rawNavigate, rerender, initialProps } = renderFlow();

      act(() => {
        result.current.openPassageDocument(SAMPLE_TARGET);
      });

      expect(rawNavigate).toHaveBeenCalledWith({
        view: "source-detail",
        documentId: "doc-1",
        line: 12,
      });

      rerender({
        ...initialProps,
        route: { view: "source-detail", documentId: "doc-1", line: 12 },
      });

      expect(result.current.canReturnToMcp).toBe(true);
      expect(result.current.pendingReturn).toBeNull();
    });

    it("页内 returnToMcp() 一次性消费快照进入 pendingReturn，再次前进回原文档不复活", () => {
      const { result, rawNavigate, rerender, initialProps } = renderFlow();

      act(() => {
        result.current.openPassageDocument(SAMPLE_TARGET);
      });
      rerender({
        ...initialProps,
        route: { view: "source-detail", documentId: "doc-1", line: 12 },
      });
      expect(result.current.canReturnToMcp).toBe(true);

      act(() => {
        result.current.returnToMcp();
      });
      expect(rawNavigate).toHaveBeenLastCalledWith({ view: "settings", panel: "mcp" });

      rerender({
        ...initialProps,
        route: { view: "settings", panel: "mcp" },
      });
      expect(result.current.canReturnToMcp).toBe(false);
      expect(result.current.pendingReturn).toMatchObject({
        queryInput: "分布式事务",
        submittedQuery: "分布式事务",
        detailLevel: "l1",
        targetPassageId: "p-1",
        documentId: "doc-1",
        startLine: 12,
      });

      // 再次前进回原文档：快照已被消费，不复活
      rerender({
        ...initialProps,
        route: { view: "source-detail", documentId: "doc-1", line: 12 },
      });
      expect(result.current.canReturnToMcp).toBe(false);
      expect(result.current.pendingReturn).toBeNull();
    });

    it("浏览器后退切回 settings/mcp 同样一次性消费快照进入 pendingReturn，再次前进不复活", () => {
      const { result, rerender, initialProps } = renderFlow();

      act(() => {
        result.current.openPassageDocument(SAMPLE_TARGET);
      });
      rerender({
        ...initialProps,
        route: { view: "source-detail", documentId: "doc-1", line: 12 },
      });
      expect(result.current.canReturnToMcp).toBe(true);

      // 模拟浏览器后退直接切回 MCP 面板
      rerender({
        ...initialProps,
        route: { view: "settings", panel: "mcp" },
      });
      expect(result.current.canReturnToMcp).toBe(false);
      expect(result.current.pendingReturn).toMatchObject({
        documentId: "doc-1",
        targetPassageId: "p-1",
      });

      // 再次前进回原文档：不复活
      rerender({
        ...initialProps,
        route: { view: "source-detail", documentId: "doc-1", line: 12 },
      });
      expect(result.current.canReturnToMcp).toBe(false);
      expect(result.current.pendingReturn).toBeNull();
    });

    it("改选其他文档立即清空快照与 pendingReturn", () => {
      const { result, rerender, initialProps } = renderFlow();

      act(() => {
        result.current.openPassageDocument(SAMPLE_TARGET);
      });
      rerender({
        ...initialProps,
        route: { view: "source-detail", documentId: "doc-1", line: 12 },
      });
      expect(result.current.canReturnToMcp).toBe(true);

      rerender({
        ...initialProps,
        route: { view: "source-detail", documentId: "doc-2" },
      });
      expect(result.current.canReturnToMcp).toBe(false);
      expect(result.current.pendingReturn).toBeNull();

      rerender({
        ...initialProps,
        route: { view: "settings", panel: "mcp" },
      });
      expect(result.current.pendingReturn).toBeNull();
    });

    it("切换到其他工作区（glossary）立即清空快照与 pendingReturn", () => {
      const { result, rerender, initialProps } = renderFlow();

      act(() => {
        result.current.openPassageDocument(SAMPLE_TARGET);
      });
      rerender({
        ...initialProps,
        route: { view: "source-detail", documentId: "doc-1", line: 12 },
      });
      rerender({
        ...initialProps,
        route: { view: "settings", panel: "mcp" },
      });
      expect(result.current.pendingReturn).not.toBeNull();

      rerender({
        ...initialProps,
        route: { view: "glossary" },
      });
      expect(result.current.canReturnToMcp).toBe(false);
      expect(result.current.pendingReturn).toBeNull();
    });

    it("切库（libraryId 或 libraryGeneration 变化）立即清空快照与 pendingReturn", () => {
      // libraryId 变化
      const flowA = renderFlow();
      act(() => {
        flowA.result.current.openPassageDocument(SAMPLE_TARGET);
      });
      flowA.rerender({
        ...flowA.initialProps,
        route: { view: "source-detail", documentId: "doc-1", line: 12 },
      });
      expect(flowA.result.current.canReturnToMcp).toBe(true);

      flowA.rerender({
        ...flowA.initialProps,
        route: { view: "source-detail", documentId: "doc-1", line: 12 },
        libraryId: "lib-2",
      });
      expect(flowA.result.current.canReturnToMcp).toBe(false);
      expect(flowA.result.current.pendingReturn).toBeNull();

      // libraryGeneration 变化（含 pendingReturn 态）
      const flowB = renderFlow();
      act(() => {
        flowB.result.current.openPassageDocument(SAMPLE_TARGET);
      });
      flowB.rerender({
        ...flowB.initialProps,
        route: { view: "source-detail", documentId: "doc-1", line: 12 },
      });
      flowB.rerender({
        ...flowB.initialProps,
        route: { view: "settings", panel: "mcp" },
      });
      expect(flowB.result.current.pendingReturn).not.toBeNull();

      flowB.rerender({
        ...flowB.initialProps,
        route: { view: "settings", panel: "mcp" },
        libraryGeneration: 1,
      });
      expect(flowB.result.current.canReturnToMcp).toBe(false);
      expect(flowB.result.current.pendingReturn).toBeNull();
    });

    it("换号或登出（accountId 变化）立即清空快照与 pendingReturn", () => {
      // 换号
      const flowA = renderFlow();
      act(() => {
        flowA.result.current.openPassageDocument(SAMPLE_TARGET);
      });
      flowA.rerender({
        ...flowA.initialProps,
        route: { view: "source-detail", documentId: "doc-1", line: 12 },
      });
      expect(flowA.result.current.canReturnToMcp).toBe(true);

      mockAccountId = "acc-2";
      flowA.rerender({
        ...flowA.initialProps,
        route: { view: "source-detail", documentId: "doc-1", line: 12 },
      });
      expect(flowA.result.current.canReturnToMcp).toBe(false);
      expect(flowA.result.current.pendingReturn).toBeNull();

      // 登出（含 pendingReturn 态）
      mockAccountId = "acc-1";
      const flowB = renderFlow();
      act(() => {
        flowB.result.current.openPassageDocument(SAMPLE_TARGET);
      });
      flowB.rerender({
        ...flowB.initialProps,
        route: { view: "source-detail", documentId: "doc-1", line: 12 },
      });
      flowB.rerender({
        ...flowB.initialProps,
        route: { view: "settings", panel: "mcp" },
      });
      expect(flowB.result.current.pendingReturn).not.toBeNull();

      mockAccountId = null;
      flowB.rerender({
        ...flowB.initialProps,
        route: { view: "settings", panel: "mcp" },
      });
      expect(flowB.result.current.canReturnToMcp).toBe(false);
      expect(flowB.result.current.pendingReturn).toBeNull();
    });
  });
});
