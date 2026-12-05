import type {
  ConceptDetailResponse,
  DocumentDetailResponse,
  DocumentsTreeResponse,
  GetSettingsResponse,
  SystemStatusResponse,
} from "@cheeses/shared";
import type { DocumentResolvedDomain } from "@cheeses/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect } from "vitest";

export function renderWithQueryClient(client: QueryClient, node: ReactNode): string {
  return renderToStaticMarkup(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

export function createStaticQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        staleTime: Number.POSITIVE_INFINITY,
      },
    },
  });
}

export function createInteractiveQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
      },
    },
  });
}

/**
 * Per-file compatibility shims for AntD 6 widgets under happy-dom (matchMedia,
 * ResizeObserver, scrollIntoView). Called from beforeAll inside the declaring
 * test file only; no global vitest config is touched.
 */
export function setupDomShims(): void {
  if (typeof window === "undefined") return;
  if (typeof window.matchMedia !== "function") {
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      value: (query: string): MediaQueryList =>
        ({
          matches: false,
          media: query,
          onchange: null,
          addListener: () => undefined,
          removeListener: () => undefined,
          addEventListener: () => undefined,
          removeEventListener: () => undefined,
          dispatchEvent: () => false,
        }) as MediaQueryList,
    });
  }
  if (typeof window.ResizeObserver !== "function") {
    class ResizeObserverStub {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
    Object.defineProperty(window, "ResizeObserver", {
      writable: true,
      value: ResizeObserverStub,
    });
  }
  if (typeof Element.prototype.scrollIntoView !== "function") {
    Object.defineProperty(Element.prototype, "scrollIntoView", {
      writable: true,
      value: () => undefined,
    });
  }
}

/**
 * happy-dom never fires real CSS transition events, so rc-motion leave transitions
 * of AntD Modals/Tooltips would hang forever. Dispatching a synthetic
 * `transitionend` on the motion nodes completes them (same file scope only).
 * antd 6 modal zoom-leave transitions live on `.ant-modal` AND its inner
 * `.ant-modal-container` panel, so both motion nodes get the synthetic event;
 * the mask fade-leave lives on `.ant-modal-mask` and equally must be completed
 * for the `ant-modal-root` (testid carrier) to fully unmount.
 * Tooltip zoom-leave lives on `.ant-tooltip` — completing it matters because an
 * unfinished tooltip portal stays on top of the portal stack and swallows Escape.
 */
export function flushModalMotion(): void {
  for (const node of document.querySelectorAll(
    ".ant-modal, .ant-modal-container, .ant-modal-mask, .ant-tooltip",
  )) {
    node.dispatchEvent(new Event("transitionend"));
  }
}

export const KAFKA_CONCEPT_ID = "c0000001-0000-4000-8000-000000000001";

export function buildKafkaConceptDetail(overrides?: {
  summary?: string;
  keyPoints?: string[];
  properties?: Record<string, string | number | boolean>;
  freeBodyMarkdown?: string;
  relations?: ConceptDetailResponse["relations"];
}): ConceptDetailResponse {
  return {
    concept: {
      id: KAFKA_CONCEPT_ID,
      domain_ids: ["d0000001-0000-4000-8000-000000000001"],
      name: "Apache Kafka",
      aliases: ["Kafka"],
      summary: overrides?.summary ?? "高吞吐分布式消息系统。",
      key_points: overrides?.keyPoints ?? ["顺序写盘与零拷贝"],
      properties: overrides?.properties ?? { 通信协议: "TCP" },
      tags: ["消息队列"],
      evidence: [],
      certification: "certified",
      format_status: "valid",
      note_path: "concepts/Apache-Kafka.md",
      lifecycle: "active",
      ontology_version: 2,
    },
    file_sha256: "sha256:deadbeef",
    free_body_markdown: overrides?.freeBodyMarkdown ?? "",
    relations: overrides?.relations ?? [],
    evidence: [],
    all_sources_removed: false,
  };
}

export function buildDocumentDetail(overrides?: {
  documentId?: string;
  contentMarkdown?: string;
  mentionedConcepts?: DocumentDetailResponse["mentioned_concepts"];
  sourceTags?: string[];
  status?: "synced" | "drifted";
  relativePath?: string;
  /** v1.3：逐域命中来源明细（缺省空数组 = 显「未归类」）。 */
  resolvedDomains?: DocumentResolvedDomain[];
  /** v1.3：统一策略裁决投影（缺省 allow = 免确认直通）。 */
  aiPolicyDecision?: DocumentDetailResponse["ai_policy_decision"];
}): DocumentDetailResponse {
  return {
    document: {
      id: overrides?.documentId ?? "doc-1",
      relative_path: overrides?.relativePath ?? "notes/kafka.md",
      title: "Kafka 实践笔记",
      acknowledged_hash: "sha256:111",
      content_hash: "sha256:111",
      status: overrides?.status ?? "synced",
      source_root: "default",
      mount_status: "mounted",
      excluded_by_blacklist: false,
      ingested_at: "2026-12-02T00:00:00Z",
      acknowledged_at: "2026-12-02T00:00:00Z",
    },
    content_markdown: overrides?.contentMarkdown ?? "",
    wikilinks: [],
    mentioned_concepts: overrides?.mentionedConcepts ?? [],
    resolved_domains: overrides?.resolvedDomains ?? [],
    ai_policy_decision: overrides?.aiPolicyDecision ?? { decision: "allow", reasons: [] },
    ...(overrides?.sourceTags ? { source_tags: overrides.sourceTags } : {}),
  };
}

export function buildErrorStatus(loadError: string): SystemStatusResponse {
  return {
    library_name: "broken-vault",
    ontology_version: 1,
    last_synced_at: null,
    watcher_enabled: true,
    git_available: false,
    counts: {
      docs: 0,
      drifted_docs: 0,
      concepts: 0,
      pending_concepts: 0,
      invalid_concepts: 0,
      relations: 0,
    },
    recent_sync_events: [],
    load_error: loadError,
  };
}

/** GET /api/documents/tree fixture（M5 文档库三层树 + 同构汇总表）。 */
export function buildDocumentsTree(overrides?: {
  tree?: DocumentsTreeResponse["tree"];
  items?: DocumentsTreeResponse["items"];
  driftedCount?: number;
}): DocumentsTreeResponse {
  return {
    tree: overrides?.tree ?? [],
    items: overrides?.items ?? [],
    total: overrides?.items?.length ?? 0,
    drifted_count: overrides?.driftedCount ?? 0,
  };
}

/** GET /api/settings fixture（M5 治理配置总览）。 */
export function buildSettings(overrides?: {
  ignorePaths?: GetSettingsResponse["ignore_paths"];
  watcherEnabled?: boolean;
}): GetSettingsResponse {
  return {
    ontology_version: 2,
    ignore_paths: overrides?.ignorePaths ?? [],
    watcher_enabled: overrides?.watcherEnabled ?? true,
  };
}

/**
 * 设置页「一卡一类」卡序卡名守卫（ADR-064）：面板根节点的直接子节点应恰为给定序列
 * （页顶警示条等非卡节点一并列出），且每个节点的开头文本等于给定卡名——
 * antd Card 的头部先于正文渲染，故卡文本以卡名开头；不依赖 antd 类名。
 */
export function expectSettingsPanelBlocks(
  panel: HTMLElement,
  expected: ReadonlyArray<readonly [testId: string, leadingText: string]>,
): void {
  const blocks = Array.from(panel.children);
  expect(blocks.map((node) => node.getAttribute("data-testid"))).toEqual(
    expected.map(([testId]) => testId),
  );
  blocks.forEach((node, index) => {
    const leadingText = expected[index]![1];
    expect(node.textContent?.slice(0, leadingText.length)).toBe(leadingText);
  });
}
