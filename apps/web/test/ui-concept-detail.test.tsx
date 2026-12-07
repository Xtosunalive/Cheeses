import { App } from "@/App";
import { CertifiedConceptDetail } from "@/features/concepts/CertifiedConceptDetail";
import { PendingConceptDetail } from "@/features/concepts/PendingConceptDetail";
import { queryKeys } from "@/lib/query-keys";
import type { PendingConceptDetailResponse } from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import {
  KAFKA_CONCEPT_ID,
  buildErrorStatus,
  buildKafkaConceptDetail,
  createStaticQueryClient,
  renderWithQueryClient,
} from "./helpers/ui-test-utils";

describe("SPEC concept detail contracts (button mutual exclusion, anti-fake-zero load_error)", () => {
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
    // 去掉陪衬图标后走 antd 原生双汉字按钮规则（「忽 略」），按空白容忍匹配
    expect(html).toMatch(/忽\s*略/);
    expect(html).not.toContain('data-testid="btn-save-concept"');
    expect(html).not.toContain("删除概念");
    expect(html).not.toContain("·");
    // ADR-084：待确认概念页去 Card 化、状态与主动作迁页头、右侧栏去静态说明句
    expect(html).not.toContain("尚未落盘");
    expect(html).not.toContain("落盘后才生成本地文件");
    expect(html).toContain('data-testid="detail-status-badge"');
    expect(html.indexOf('data-testid="btn-confirm-concept"')).toBeLessThan(
      html.indexOf('data-testid="side-panel"'),
    );
  });

  it("renders unified SidePanel section order on certified concept detail: actions → 所属知识域 → 标签 → 自由属性 (ADR-084)", () => {
    const client = createStaticQueryClient();
    const detail = buildKafkaConceptDetail();
    const domainId = detail.concept.domain_ids[0]!;
    client.setQueryData(queryKeys.conceptDetail(KAFKA_CONCEPT_ID), detail);
    client.setQueryData(queryKeys.domains, {
      domains: [
        {
          id: domainId,
          name: "工程笔记",
          description: "",
          color: "sky",
          match_tags: [],
          linked_doc_ids: [],
          linked_dir_prefixes: [],
        },
      ],
      ontology_version: 1,
    });

    const html = renderWithQueryClient(
      client,
      <CertifiedConceptDetail
        conceptId={KAFKA_CONCEPT_ID}
        libraryName="demo-vault"
        onOpenConcept={() => undefined}
        onOpenPendingConcept={() => undefined}
        onOpenDocument={() => undefined}
        onOpenInGraph={() => undefined}
        onOpenZone={() => undefined}
        onBackToOrigin={() => undefined}
      />,
    );

    const actionsIdx = html.indexOf('data-testid="btn-open-in-graph"');
    const domainsIdx = html.indexOf('data-testid="concept-resolved-domains"');
    const tagsIdx = html.indexOf(">标签<");
    const propsIdx = html.indexOf(">自由属性<");
    expect(actionsIdx).toBeGreaterThan(-1);
    expect(domainsIdx).toBeGreaterThan(actionsIdx);
    expect(tagsIdx).toBeGreaterThan(domainsIdx);
    expect(propsIdx).toBeGreaterThan(tagsIdx);
    expect(html).toContain("工程笔记");
  });

  it("certified detail defaults to the read frame: 编辑 shown, 保存 hidden, and 确认并落盘/忽略/删除概念 all absent", () => {
    const client = createStaticQueryClient();
    client.setQueryData(queryKeys.conceptDetail(KAFKA_CONCEPT_ID), buildKafkaConceptDetail());

    const html = renderWithQueryClient(
      client,
      <CertifiedConceptDetail
        conceptId={KAFKA_CONCEPT_ID}
        libraryName="demo-vault"
        onOpenConcept={() => undefined}
        onOpenPendingConcept={() => undefined}
        onOpenDocument={() => undefined}
        onOpenInGraph={() => undefined}
        onBackToOrigin={() => undefined}
      />,
    );

    // ADR-037 read/edit separation: read mode is the default and exposes only 编辑
    expect(html).toContain('data-mode="read"');
    expect(html).toContain('data-testid="btn-edit-concept"');
    // D-01: the accessible name lives inside the button element itself
    // (aria-hidden icon contributes nothing; the visible "编辑" text is the name).
    const editButtonHtml =
      html.match(/<button[^>]*data-testid="btn-edit-concept"[\s\S]*?<\/button>/)?.[0] ?? "";
    expect(editButtonHtml).not.toBe("");
    expect(editButtonHtml).toContain("编辑");
    expect(html).toContain('data-testid="btn-back-to-origin"');
    expect(html).not.toContain('data-testid="btn-save-concept"');
    expect(html).not.toContain('data-testid="btn-cancel-edit-concept"');
    expect(html).not.toContain('data-testid="btn-confirm-concept"');
    expect(html).not.toContain('data-testid="btn-reject-concept"');
    expect(html).not.toContain("确认并落盘");
    expect(html).not.toContain("删除概念");
    // save success moved to auto-dismiss Toast (ADR-037): no inline indicator element
    expect(html).not.toContain('data-testid="save-success-indicator"');
    expect(html).not.toContain("已保存");
    expect(html).not.toContain("·");
  });

  it("drawer mode in PendingConceptDetail and CertifiedConceptDetail preserves strict button mutual exclusion", () => {
    const client = createStaticQueryClient();
    const pendingKey = "死信队列";
    client.setQueryData(queryKeys.pendingConceptDetail(pendingKey), {
      pending_key: pendingKey,
      name: "死信队列",
      certification: "pending",
      evidence: [],
    } satisfies PendingConceptDetailResponse);

    const pendingDrawerHtml = renderWithQueryClient(
      client,
      <PendingConceptDetail
        mode="drawer"
        pendingKey={pendingKey}
        onConfirmed={() => undefined}
        onRejected={() => undefined}
        onOpenDocument={() => undefined}
      />,
    );
    expect(pendingDrawerHtml).toContain('data-testid="btn-confirm-concept"');
    expect(pendingDrawerHtml).toContain('data-testid="btn-reject-concept"');
    expect(pendingDrawerHtml).not.toContain('data-testid="btn-save-concept"');
    expect(pendingDrawerHtml).not.toContain('data-testid="side-panel"');

    client.setQueryData(
      queryKeys.conceptDetail(KAFKA_CONCEPT_ID),
      buildKafkaConceptDetail({ freeBodyMarkdown: "## 说明与思考\n自由正文只读预览。" }),
    );

    const certifiedDrawerHtml = renderWithQueryClient(
      client,
      <CertifiedConceptDetail
        mode="drawer"
        conceptId={KAFKA_CONCEPT_ID}
        libraryName="demo-vault"
        onOpenConcept={() => undefined}
        onOpenPendingConcept={() => undefined}
        onOpenDocument={() => undefined}
        onOpenInGraph={() => undefined}
        onBackToOrigin={() => undefined}
      />,
    );
    // Drawer quick view defaults to the read frame too: 编辑 only, save hidden
    expect(certifiedDrawerHtml).toContain('data-mode="read"');
    expect(certifiedDrawerHtml).toContain('data-testid="btn-edit-concept"');
    expect(certifiedDrawerHtml).not.toContain('data-testid="btn-save-concept"');
    expect(certifiedDrawerHtml).not.toContain('data-testid="btn-confirm-concept"');
    expect(certifiedDrawerHtml).not.toContain('data-testid="btn-reject-concept"');
    expect(certifiedDrawerHtml).not.toContain('data-testid="side-panel"');
  });

  it("never masquerades as an empty 0-item library when system status reports a non-empty load_error (AC-R7-01)", () => {
    const client = createStaticQueryClient();
    client.setQueryData(queryKeys.authStatus, {
      auth_mode: "disabled_local_only",
      authenticated: true,
      needs_bootstrap: false,
      oidc_enabled: false,
      account: null,
      user: null,
      steward_domain_ids: [],
    });
    client.setQueryData(
      queryKeys.systemStatus,
      buildErrorStatus("ontology.yaml 规范版本不受支持（仅支持 1.0）。"),
    );

    const errorHtml = renderWithQueryClient(client, <App />);
    expect(errorHtml).toContain('data-testid="load-error-state"');
    expect(errorHtml).toContain("知识库读取异常");
    expect(errorHtml).toContain("ontology.yaml 规范版本不受支持");
    expect(errorHtml).not.toContain('data-testid="empty-library-state"');
    expect(errorHtml).not.toContain("开始构建个人知识本体");
    // Full-width scan banners are retired (ADR-037); persistent error banner testid remains for blocking errors only
    expect(errorHtml).not.toContain('data-testid="cleanup-notice-banner"');

    // Contrast: when load_error is null and all counts are 0, render EmptyLibraryState cleanly
    const emptyClient = createStaticQueryClient();
    emptyClient.setQueryData(queryKeys.authStatus, {
      auth_mode: "disabled_local_only",
      authenticated: true,
      needs_bootstrap: false,
      oidc_enabled: false,
      account: null,
      user: null,
      steward_domain_ids: [],
    });
    emptyClient.setQueryData(queryKeys.systemStatus, {
      ...buildErrorStatus("ontology.yaml 规范版本不受支持（仅支持 1.0）。"),
      load_error: null,
    });
    const emptyHtml = renderWithQueryClient(emptyClient, <App />);
    expect(emptyHtml).toContain('data-testid="empty-library-state"');
    expect(emptyHtml).not.toContain('data-testid="load-error-state"');
  });
});
