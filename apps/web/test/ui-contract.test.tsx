import { App } from "@/App";
import { CleanupNoticeBanner } from "@/components/shell/CleanupNoticeBanner";
import { CertifiedConceptDetail } from "@/features/concepts/CertifiedConceptDetail";
import { PendingConceptDetail } from "@/features/concepts/PendingConceptDetail";
import { queryKeys } from "@/lib/query-keys";
import type {
  ConceptDetailResponse,
  PendingConceptDetailResponse,
  SystemStatusResponse,
} from "@cheeses/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

function renderWithQueryClient(client: QueryClient, node: ReactNode): string {
  return renderToStaticMarkup(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

function createStaticQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        staleTime: Number.POSITIVE_INFINITY,
      },
    },
  });
}

describe("SPEC ui-contract.test.tsx (button mutual exclusion, anti-fake-zero load_error, concept vs ordinary doc banner)", () => {
  it("pending detail view hides 保存 and renders only 确认并落盘 + 忽略", () => {
    const client = createStaticQueryClient();
    const pendingKey = "死信队列";
    const pendingDetail: PendingConceptDetailResponse = {
      pending_key: pendingKey,
      name: "死信队列",
      certification: "pending",
      evidence: [
        {
          document_id: "doc-1",
          relative_path: "notes/kafka.md",
          content_hash: "sha256:abc",
          locator: "L12",
          excerpt: "生产环境搭配 [[死信队列]] 隔离消费失败消息。",
          source_exists: true,
          source_status: "synced",
        },
      ],
    };
    client.setQueryData(queryKeys.pendingConceptDetail(pendingKey), pendingDetail);

    const html = renderWithQueryClient(
      client,
      <PendingConceptDetail
        pendingKey={pendingKey}
        onConfirmed={() => undefined}
        onRejected={() => undefined}
        onOpenDocument={() => undefined}
      />,
    );

    expect(html).toContain('data-testid="btn-confirm-concept"');
    expect(html).toContain("确认并落盘");
    expect(html).toContain('data-testid="btn-reject-concept"');
    expect(html).toContain("忽略");
    expect(html).not.toContain('data-testid="btn-save-concept"');
    expect(html).not.toContain("删除概念");
    expect(html).not.toContain("·");
  });

  it("certified detail view shows 保存 and hides 确认并落盘, 忽略, and 删除概念", () => {
    const client = createStaticQueryClient();
    const conceptId = "c0000001-0000-4000-8000-000000000001";
    const detail: ConceptDetailResponse = {
      concept: {
        id: conceptId,
        domain_ids: ["d0000001-0000-4000-8000-000000000001"],
        name: "Apache Kafka",
        aliases: ["Kafka"],
        summary: "高吞吐分布式消息系统。",
        key_points: ["顺序写盘与零拷贝"],
        properties: { 通信协议: "TCP" },
        tags: ["消息队列"],
        evidence: [],
        certification: "certified",
        format_status: "valid",
        note_path: "concepts/Apache-Kafka.md",
        lifecycle: "active",
        ontology_version: 2,
      },
      file_sha256: "sha256:deadbeef",
      free_body_markdown: "## 说明与思考\n自由正文只读预览。",
      relations: [],
      evidence: [],
      all_sources_removed: false,
    };
    client.setQueryData(queryKeys.conceptDetail(conceptId), detail);

    const html = renderWithQueryClient(
      client,
      <CertifiedConceptDetail
        conceptId={conceptId}
        libraryName="demo-vault"
        onOpenConcept={() => undefined}
        onOpenDocument={() => undefined}
        onOpenInGraph={() => undefined}
        onBackToList={() => undefined}
      />,
    );

    expect(html).toContain('data-testid="btn-save-concept"');
    expect(html).toContain("保存");
    expect(html).not.toContain('data-testid="btn-confirm-concept"');
    expect(html).not.toContain('data-testid="btn-reject-concept"');
    expect(html).not.toContain("确认并落盘");
    expect(html).not.toContain("删除概念");
    expect(html).not.toContain("·");
  });

  it("never masquerades as an empty 0-item library when system status reports a non-empty load_error (AC-R7-01)", () => {
    const client = createStaticQueryClient();
    const errorStatus: SystemStatusResponse = {
      library_name: "broken-vault",
      ontology_version: 1,
      last_scanned_at: null,
      counts: {
        docs: 0,
        drifted_docs: 0,
        concepts: 0,
        pending_concepts: 0,
        invalid_concepts: 0,
        relations: 0,
      },
      load_error: "ontology.yaml 规范版本不受支持（仅支持 1.0）。",
    };
    client.setQueryData(queryKeys.systemStatus, errorStatus);

    const errorHtml = renderWithQueryClient(client, <App />);
    expect(errorHtml).toContain('data-testid="load-error-state"');
    expect(errorHtml).toContain("知识库读取异常");
    expect(errorHtml).toContain("ontology.yaml 规范版本不受支持");
    expect(errorHtml).not.toContain('data-testid="empty-library-state"');
    expect(errorHtml).not.toContain("开始构建个人知识本体");

    // Contrast: when load_error is null and all counts are 0, render EmptyLibraryState cleanly
    const emptyClient = createStaticQueryClient();
    emptyClient.setQueryData(queryKeys.systemStatus, {
      ...errorStatus,
      load_error: null,
    } satisfies SystemStatusResponse);
    const emptyHtml = renderWithQueryClient(emptyClient, <App />);
    expect(emptyHtml).toContain('data-testid="empty-library-state"');
    expect(emptyHtml).not.toContain('data-testid="load-error-state"');
  });

  it("CleanupNoticeBanner clearly distinguishes ordinary documents, concept documents, moved documents, and dangling relations", () => {
    const combinedHtml = renderToStaticMarkup(
      <CleanupNoticeBanner
        notice={{
          autoRemovedDocs: ["notes/removed.md"],
          autoRemovedConcepts: ["concepts/死信队列.md"],
          autoMovedDocs: [
            {
              from_path: "原语卡.md",
              to_path: "软件工程管理/原语卡.md",
            },
          ],
          autoCleanedRelations: [
            {
              id: "r1",
              source_id: "c1",
              target_id: "c2",
              relation_type: "DEPENDS_ON",
              reason: "关联概念页已删除",
            },
          ],
        }}
        onDismiss={() => undefined}
      />,
    );

    expect(combinedHtml).toContain("已自动移除 1 篇普通文档（notes/removed.md）");
    expect(combinedHtml).toContain("已同步移除 1 份概念文档（concepts/死信队列.md）");
    expect(combinedHtml).toContain(
      "已同步更新 1 篇移动的普通文档路径（原语卡.md → 软件工程管理/原语卡.md）",
    );
    expect(combinedHtml).toContain("已自动清理 1 条悬空关系");
    expect(combinedHtml).not.toContain("·");

    // Concept-only deletion notice still displays clearly even with 0 ordinary docs & 0 relations
    const conceptOnlyHtml = renderToStaticMarkup(
      <CleanupNoticeBanner
        notice={{
          autoRemovedDocs: [],
          autoRemovedConcepts: ["concepts/Apache-Kafka.md"],
          autoCleanedRelations: [],
        }}
        onDismiss={() => undefined}
      />,
    );
    expect(conceptOnlyHtml).toContain("已同步移除 1 份概念文档（concepts/Apache-Kafka.md）");
    expect(conceptOnlyHtml).not.toContain("普通文档");
  });
});
