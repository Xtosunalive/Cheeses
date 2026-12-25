// @vitest-environment happy-dom
import { WikilinkMarkdownPreview } from "@/features/sources/WikilinkMarkdownPreview";
import { HOVER_OPEN_DELAY_MS } from "@/features/sources/useConceptHoverCard";
import { apiClient } from "@/lib/api-client";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { App as AntApp } from "antd";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  KAFKA_CONCEPT_ID,
  buildKafkaConceptDetail,
  createInteractiveQueryClient,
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
    listDomains: vi.fn(async () => ({ domains: [] })),
    listOrgUsers: vi.fn(async () => ({ users: [], accounts: [] })),
  },
}));

const RICH_MD = [
  "---",
  'title: "幂等设计"',
  "---",
  "# 排练厅出票策略",
  "## 重试矩阵",
  "### 参数明细",
  "本文包含 **加粗**、*斜体*、~~删除~~、`X-Key`、[手册](https://example.com/ops) 与 [脚本](javascript:alert(1)) 与 [[幂等键]]。",
  "",
  "> 普通引文段落",
  "",
  "> [!note] 队列去重说明",
  "> 同一排练批次内仅保留首个有效工单。",
  "",
  "> [!warning] 并发窗口边界",
  "> 超过窗口将触发二次出票。",
  "",
  "| 策略项 | 默认值 | 说明 |",
  "| --- | --- | --- |",
  "| 幂等窗口 | 300s | 同键返回首单 |",
  "| [[退避重试]] | 指数退避 | 上限三次重试 |",
  "",
  "- 校验工单头",
  "- [x] 写入去重缓存",
  "- [ ] 超时人工复核",
  "",
  "1. 计算摘要",
  "2. 命中跳过",
  "",
  "```ts",
  "const key = buildKey();",
  "```",
  "",
  "![架构图](https://example.com/arch.png)",
  "",
  "---",
].join("\n");

function mockDomSelection(node: Node, text: string) {
  const rect = {
    left: 80,
    top: 120,
    right: 160,
    bottom: 140,
    width: 80,
    height: 20,
    x: 80,
    y: 120,
    toJSON: () => ({}),
  };
  const range = {
    getBoundingClientRect: () => rect,
  } as unknown as Range;
  vi.spyOn(window, "getSelection").mockReturnValue({
    isCollapsed: false,
    rangeCount: 1,
    anchorNode: node,
    focusNode: node,
    toString: () => text,
    getRangeAt: () => range,
    removeAllRanges: vi.fn(),
  } as unknown as Selection);
}

describe("Rich Markdown preview (v3.9 W2 / #145)", () => {
  beforeEach(() => {
    setupDomShims();
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    cleanup();
  });

  it("renders all 8 block types, inline formatting, and degrades unsafe javascript: links", () => {
    const { container } = render(
      <WikilinkMarkdownPreview documentId="doc-rich-1" content={RICH_MD} />,
    );

    // Frontmatter L1-L3 hidden by default
    expect(container.querySelector('[data-line-no="1"]')).toBeNull();

    // Headings: h1 -> h2, h2 -> h3, h3 -> h4
    expect(container.querySelector('[data-line-no="4"] h2')?.textContent).toContain(
      "排练厅出票策略",
    );
    expect(container.querySelector('[data-line-no="5"] h3')?.textContent).toContain("重试矩阵");
    expect(container.querySelector('[data-line-no="6"] h4')?.textContent).toContain("参数明细");

    // Inline formatting & safe/unsafe links
    expect(container.querySelector("strong")?.textContent).toBe("加粗");
    expect(container.querySelector("em")?.textContent).toBe("斜体");
    expect(container.querySelector("del")?.textContent).toContain("删除");
    expect(container.querySelector("code")?.textContent).toBe("X-Key");
    const safeLink = screen.getByRole("link", { name: "手册" });
    expect(safeLink.getAttribute("href")).toBe("https://example.com/ops");
    expect(screen.queryByRole("link", { name: "脚本" })).toBeNull();
    expect(container.textContent).toContain("脚本");

    // Blockquote & Callout
    expect(container.textContent).toContain("普通引文段落");
    expect(container.querySelector('[data-line-no="11"]')?.textContent).toContain("队列去重说明");
    expect(container.querySelector('[data-line-no="12"]')?.textContent).toContain(
      "同一排练批次内仅保留首个有效工单。",
    );
    expect(container.querySelector('[data-line-no="14"]')?.textContent).toContain("并发窗口边界");

    // GFM table
    expect(container.querySelector("table")).not.toBeNull();
    expect(container.querySelector('tr[data-line-no="19"]')?.textContent).toContain("幂等窗口");
    expect(container.querySelector('tr[data-line-no="20"]')?.textContent).toContain("退避重试");

    // Lists & task checkboxes
    const checkboxes = container.querySelectorAll('input[type="checkbox"]');
    expect(checkboxes.length).toBe(2);
    expect((checkboxes[0] as HTMLInputElement).checked).toBe(true);
    expect((checkboxes[1] as HTMLInputElement).checked).toBe(false);
    expect(container.querySelector("ol")?.getAttribute("start")).toBe("1");

    // Code block, remote image click-to-load placeholder (0 auto-fetch img), thematic break
    expect(
      container.querySelector('[data-code-line="true"][data-line-no="30"]')?.textContent,
    ).toContain("const key = buildKey();");
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByTestId("rich-image-remote-placeholder").textContent).toContain("架构图");
    fireEvent.click(screen.getByTestId("rich-image-load-btn"));
    const img = container.querySelector("img");
    expect(img?.getAttribute("src")).toBe("https://example.com/arch.png");
    expect(img?.getAttribute("referrerpolicy")).toBe("no-referrer");
    expect(container.querySelector('[data-line-no="35"] .ant-divider')).not.toBeNull();
  });

  it("highlights focusedLine on GFM table row and Callout body line", () => {
    const { container, rerender } = render(
      <WikilinkMarkdownPreview documentId="doc-rich-2" content={RICH_MD} focusedLine={20} />,
    );
    expect(container.querySelector('tr[data-line-no="20"]')?.getAttribute("data-highlighted")).toBe(
      "true",
    );

    rerender(
      <WikilinkMarkdownPreview documentId="doc-rich-2" content={RICH_MD} focusedLine={15} />,
    );
    expect(container.querySelector('[data-line-no="15"]')?.getAttribute("data-highlighted")).toBe(
      "true",
    );
  });

  it("resolves exact lineNo for text selection inside GFM table cell and Callout body (toolbar & quickStash)", () => {
    const onCreate = vi.fn();
    const onStash = vi.fn();
    const { container, rerender } = render(
      <AntApp>
        <WikilinkMarkdownPreview
          documentId="doc-rich-3"
          content={RICH_MD}
          onCreateFromSelection={onCreate}
          onStashFromSelection={onStash}
        />
      </AntApp>,
    );

    const preview = screen.getByTestId("document-preview");

    // 1. Select inside GFM table cell (L19: "同键返回首单")
    const tableRow = container.querySelector('tr[data-line-no="19"]');
    const tableTextNode = tableRow?.querySelectorAll("td")[2]?.firstChild;
    expect(tableTextNode).toBeTruthy();
    mockDomSelection(tableTextNode!, "同键返回首单");
    fireEvent.mouseUp(preview);

    const createBtn = screen.getByTestId("selection-create-concept-btn");
    fireEvent.click(createBtn);
    expect(onCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        text: "同键返回首单",
        lineNo: 19,
      }),
    );

    // 2. Select inside Callout body (L15: "二次出票") in quickStashMode
    rerender(
      <AntApp>
        <WikilinkMarkdownPreview
          documentId="doc-rich-3"
          content={RICH_MD}
          quickStashMode
          onCreateFromSelection={onCreate}
          onStashFromSelection={onStash}
        />
      </AntApp>,
    );
    const calloutBody = container.querySelector('[data-line-no="15"] p, [data-line-no="15"]');
    const calloutTextNode = calloutBody?.firstChild;
    expect(calloutTextNode).toBeTruthy();
    mockDomSelection(calloutTextNode!, "二次出票");
    fireEvent.mouseUp(preview);

    expect(onStash).toHaveBeenCalledWith(
      expect.objectContaining({
        text: "二次出票",
        lineNo: 15,
      }),
    );
  });

  it("triggers concept hover card and auto-expands frontmatter when focusedLine is inside L1-LN", async () => {
    vi.useFakeTimers();
    vi.mocked(apiClient.getConceptDetail).mockResolvedValue(buildKafkaConceptDetail());
    const qc = createInteractiveQueryClient();
    const targetMap = new Map([
      [
        "幂等键",
        {
          entityKey: `certified::${KAFKA_CONCEPT_ID}`,
          kind: "certified" as const,
          name: "幂等键",
          colorIndex: 0,
        },
      ],
    ]);

    const { container } = render(
      <QueryClientProvider client={qc}>
        <AntApp>
          <WikilinkMarkdownPreview
            documentId="doc-rich-4"
            content={RICH_MD}
            focusedLine={2}
            targetConceptMap={targetMap}
            onSelectConcept={vi.fn()}
            onOpenCertifiedDrawer={vi.fn()}
            onOpenPendingDrawer={vi.fn()}
            onOpenInGraph={vi.fn()}
          />
        </AntApp>
      </QueryClientProvider>,
    );

    expect(container.querySelector('[data-line-no="2"]')?.textContent).toContain(
      'title: "幂等设计"',
    );
    const pill = screen.getAllByTestId("wikilink-highlight")[0]!;
    fireEvent.mouseMove(pill);
    await act(async () => {
      vi.advanceTimersByTime(HOVER_OPEN_DELAY_MS + 20);
    });
    expect(screen.getByTestId("concept-hover-card")).toBeTruthy();
  });

  it("renders resolved Markdown document links (including URI-encoded paths) as doc-link-inline and invokes onOpenDocument", () => {
    const onOpenDocument = vi.fn();
    const md =
      "参见 [回滚检查单](../ops/%E5%9B%9E%E6%BB%9A.md#步骤) 与外链 [官网](https://example.com)。";
    const { container } = render(
      <WikilinkMarkdownPreview
        documentId="doc-rich-5"
        content={md}
        documentLinks={[
          {
            link_kind: "markdown",
            raw_target: "../ops/回滚.md#步骤",
            display_text: "回滚检查单",
            line: 1,
            column: 4,
            offset: 3,
            status: "resolved",
            target_document_id: "doc-target-rollback",
            target_relative_path: "ops/回滚.md",
            target_title: "回滚检查单",
            subpath_kind: "heading",
            subpath: "步骤",
            target_line: 14,
            target_subpath_missing: false,
          },
        ]}
        onOpenDocument={onOpenDocument}
      />,
    );

    const docLink = screen.getByTestId("doc-link-inline");
    expect(docLink.textContent).toBe("回滚检查单");
    expect(container.querySelector('a[href*="ops/"]')).toBeNull();
    expect(container.querySelector('a[href="https://example.com"]')).toBeTruthy();

    fireEvent.click(docLink);
    expect(onOpenDocument).toHaveBeenCalledWith("doc-target-rollback", 14);
  });

  it("keeps local relative images as placeholders, renders GFM footnotes & ref images, and splits multiline bold/link line numbers", () => {
    const onCreate = vi.fn();
    const md = [
      "**第一行粗体",
      "第二行粗体** 与 [跨行",
      "链接说明](https://example.com/multi)[^1]",
      "",
      "![本地图](./assets/local.png) 与 ![引用图][ref-img]",
      "",
      "[ref-img]: https://example.com/ref.png",
      "",
      "[^1]: 脚注正文内容。",
    ].join("\n");

    const { container } = render(
      <WikilinkMarkdownPreview
        documentId="doc-rich-6"
        content={md}
        focusedLine={2}
        onCreateFromSelection={onCreate}
      />,
    );

    // A: 0 auto-loaded <img>, local & remote ref images render as safe placeholders
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByTestId("rich-image-local-placeholder").textContent).toContain("本地图");
    expect(screen.getByTestId("rich-image-remote-placeholder").textContent).toContain("引用图");

    // B: GFM footnote reference & definition rendered visibly
    expect(screen.getByTestId("rich-footnote-ref").textContent).toBe("[1]");
    expect(screen.getByTestId("rich-footnote-def").textContent).toContain("脚注正文内容。");

    // C: multiline bold/link have independent data-line-no anchors (L1, L2, L3)
    const line1 = container.querySelector('[data-line-no="1"]');
    const line2 = container.querySelector('[data-line-no="2"]');
    const line3 = container.querySelector('[data-line-no="3"]');
    expect(line1?.textContent).toContain("第一行粗体");
    expect(line2?.textContent).toContain("第二行粗体");
    expect(line2?.getAttribute("data-highlighted")).toBe("true");
    expect(line3?.textContent).toContain("链接说明");

    // Selecting text on L2 inside multiline bold resolves lineNo=2 (not L1)
    const bold2 = line2?.querySelector("strong")?.firstChild;
    expect(bold2).toBeTruthy();
    mockDomSelection(bold2!, "第二行粗体");
    fireEvent.mouseUp(screen.getByTestId("document-preview"));
    fireEvent.click(screen.getByTestId("selection-create-concept-btn"));
    expect(onCreate).toHaveBeenCalledWith(
      expect.objectContaining({ text: "第二行粗体", lineNo: 2 }),
    );
  });

  it("assigns independent data-line-no anchors and selection lineNo for multiline list item continuations", () => {
    const onCreate = vi.fn();
    const md = ["- 列表首行 **跨行", "列表续行粗体** 尾注"].join("\n");

    const { container } = render(
      <WikilinkMarkdownPreview
        documentId="doc-rich-7"
        content={md}
        focusedLine={2}
        onCreateFromSelection={onCreate}
      />,
    );

    const line1 = container.querySelector('[data-line-no="1"]');
    const line2 = container.querySelector('[data-line-no="2"]');
    expect(line1?.textContent).toContain("列表首行");
    expect(line2?.textContent).toContain("列表续行粗体");
    expect(line2?.getAttribute("data-highlighted")).toBe("true");

    const bold2 = line2?.querySelector("strong")?.firstChild;
    expect(bold2).toBeTruthy();
    mockDomSelection(bold2!, "列表续行粗体");
    fireEvent.mouseUp(screen.getByTestId("document-preview"));
    fireEvent.click(screen.getByTestId("selection-create-concept-btn"));
    expect(onCreate).toHaveBeenCalledWith(
      expect.objectContaining({ text: "列表续行粗体", lineNo: 2 }),
    );
  });
});
