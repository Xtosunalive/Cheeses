// @vitest-environment happy-dom
import { ConceptPropertiesTab } from "@/features/glossary/ConceptPropertiesTab";
import { ConceptTermsTab } from "@/features/glossary/ConceptTermsTab";
import { PendingConceptDetail } from "@/features/glossary/PendingConceptDetail";
import { PendingRelationsSection } from "@/features/glossary/PendingRelationsSection";
import { CrossUserClusterCard, ProposalsInboxView } from "@/features/governance";
import { GlobalSearchModal } from "@/features/search/GlobalSearchModal";
import { SelectionMultiMatchList } from "@/features/sources/SelectionMultiMatchList";
import type { SelectionAnchor } from "@/features/sources/SelectionToolbar";
import { apiClient } from "@/lib/api-client";
import { AuthProvider } from "@/lib/auth-context";
import { ToastApiBinding } from "@/lib/toast";
import type {
  AuthStatusResponse,
  ChangeProposal,
  ListConceptsResponse,
  ListDomainsResponse,
  ListOrgUsersResponse,
  ListProposalsResponse,
  PendingConceptDetailResponse,
  PendingRelationReviewItem,
  SearchResponse,
} from "@cheeses/shared";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App as AntApp } from "antd";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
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
    getAuthStatus: vi.fn(),
    listOrgUsers: vi.fn(),
    getPendingConceptDetail: vi.fn(),
    confirmPendingRelation: vi.fn(),
    rejectPendingRelation: vi.fn(),
    listGovernanceProposals: vi.fn(),
    approveGovernanceProposal: vi.fn(),
    rejectGovernanceProposal: vi.fn(),
    withdrawGovernanceProposal: vi.fn(),
    listConcepts: vi.fn(),
    listDomains: vi.fn(),
    search: vi.fn(),
  },
}));

const AUTH_OWNER: AuthStatusResponse = {
  auth_mode: "required",
  authenticated: true,
  needs_bootstrap: false,
  oidc_enabled: false,
  account: {
    account_id: "acc-1",
    username: "owner",
    system_role: "owner",
  },
  user: {
    user_id: "u-owner",
    name: "王架构",
    department_id: "dept-0",
    department_name: "架构部",
    role_title: "Owner",
    email: "owner@example.com",
  },
  steward_domain_ids: [],
};

/** R18 消歧夹具：两个同名「李明」，部门与角色完全不同（剧本 21 ②）。 */
const ORG_USERS: ListOrgUsersResponse = {
  users: [
    {
      user_id: "u-liming-dev",
      external_ref: null,
      employee_code: "001",
      name: "李明",
      aliases: [],
      department_id: "dept-1",
      department_name: "研发部",
      role_title: "架构师",
      email: "liming-dev@example.com",
      phone: "",
      status: "active",
      source: "csv",
      updated_at: "2026-12-01T00:00:00Z",
    },
    {
      user_id: "u-liming-fin",
      external_ref: null,
      employee_code: "002",
      name: "李明",
      aliases: [],
      department_id: "dept-2",
      department_name: "财务部",
      role_title: "会计",
      email: "liming-fin@example.com",
      phone: "",
      status: "active",
      source: "csv",
      updated_at: "2026-12-01T00:00:00Z",
    },
  ],
  accounts: [],
};

const DOMAINS: ListDomainsResponse = {
  domains: [
    {
      id: "dom-eng",
      name: "工程笔记",
      color: "violet",
      match_tags: [],
      linked_doc_ids: [],
      linked_dir_prefixes: [],
    },
  ],
  ontology_version: 2,
};

const CONCEPTS: ListConceptsResponse = {
  groups: [],
  items: [
    {
      id: "c-kafka",
      name: "Kafka",
      aliases: [],
      summary: "消息系统",
      key_points_preview: [],
      tags: [],
      certification: "certified",
      format_status: "valid",
      note_path: "concepts/Kafka.md",
      properties_count: 0,
      relations_count: 0,
      evidence_count: 0,
    },
  ],
  counts: { all: 1, pending: 0, certified: 1, invalid: 0 },
  tags: [],
};

const CLUSTER_PROPOSAL_ID = "prop-cross-1";
/**
 * 跨人归并提案出处定案形态（裁决 2026-12 补齐轮）：双端作者 id 与服务端预生成
 * display_label 均落 `base_snapshot`（`author_user_ids` 去重保序 + `cross_user_provenance`）。
 */
const CLUSTER_PROPOSAL: ChangeProposal = {
  proposal_id: CLUSTER_PROPOSAL_ID,
  target_kind: "cluster",
  target_id: "cluster-1",
  action_id: "cluster.accept",
  risk_tier: "L2",
  submitter_user_id: "u-owner",
  submitter_name: "王架构",
  assignee_steward_ids: ["u-owner"],
  base_file_sha256: "",
  base_snapshot: {
    mode: "merge_pending",
    primary_key: "pk-li-dev",
    author_user_ids: ["u-liming-dev", "u-liming-fin"],
    cross_user_provenance: {
      routed_by: "stage2_discovery",
      primary_name: "李明",
      member_names: ["李明"],
      authors: [
        { user_id: "u-liming-dev", display_label: "李明（研发部 · 架构师）" },
        { user_id: "u-liming-fin", display_label: "李明（财务部 · 会计）" },
      ],
    },
  },
  patch_payload: { mode: "merge_pending", primary_key: "pk-li-dev" },
  conflict_fields: [],
  status: "pending",
  reviewer_user_id: null,
  review_comment: "",
  created_at: "2026-12-08T10:00:00Z",
  resolved_at: null,
};

function renderWithAuth(ui: React.ReactElement) {
  return render(
    <AntApp>
      <ToastApiBinding />
      <QueryClientProvider client={createInteractiveQueryClient()}>
        <AuthProvider>{ui}</AuthProvider>
      </QueryClientProvider>
    </AntApp>,
  );
}

/** 消歧检索壳：⌘K 弹窗直挂（数据源与解析均由用例内 mock 承担）。 */
function SearchHarness() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        open-search
      </button>
      <GlobalSearchModal open={open} onClose={() => setOpen(false)} onNavigate={() => undefined} />
    </>
  );
}

const SEARCH_RESPONSE: SearchResponse = {
  concepts: [
    {
      id: "c-li-dev",
      pending_key: "pk-li-dev",
      name: "李明",
      aliases: [],
      certification: "pending",
      summary: "研发部同事的候选",
      snippet: "",
      match_field: "name",
      note_path: "pending/li-dev",
      owner_user_id: "u-liming-dev",
    },
    {
      id: "c-li-fin",
      name: "李明",
      aliases: [],
      certification: "certified",
      summary: "财务部同事的已确认概念",
      snippet: "",
      match_field: "name",
      note_path: "concepts/li-fin.md",
      owner_user_id: "u-liming-fin",
    },
  ],
  documents: [
    {
      id: "doc-1",
      source_root: "vault",
      relative_path: "notes/li-dev.md",
      title: "李明的架构笔记",
      snippet: "",
      locator: "L1",
      author_user_id: "u-liming-dev",
    },
  ],
};

/** 划词消歧夹具：≥2 同名候选（SelectionMultiMatchList）与划词锚点。 */
const SELECTION_ANCHOR: SelectionAnchor = {
  text: "李明",
  lineNo: 3,
  excerpt: "李明负责网关模块的稳定性",
  rect: { left: 0, top: 0, right: 40, bottom: 20, width: 40, height: 20 },
  containerRight: 800,
  containerLeft: 0,
};

const MULTI_MATCH_CANDIDATES = [
  {
    id: "c-li-dev",
    name: "李明",
    aliases: [],
    summary: "网关模块的确认概念",
    created_by_user_id: "u-liming-dev",
  },
  {
    id: "c-li-fin",
    name: "李明",
    aliases: [],
    summary: "费用报销的确认概念",
    created_by_user_id: "u-liming-fin",
  },
];

/** 候选关系区消歧夹具（`PendingRelation.owner_user_id`，core 按 evidence 首个有归属文档推导）。 */
const PENDING_RELATION: PendingRelationReviewItem = {
  pending_rel_id: "prel-1",
  run_id: "run-1",
  source_ref_kind: "concept",
  source_ref: "c-kafka",
  source_name: "Kafka",
  target_ref_kind: "pending",
  target_ref: "pk-li-dev",
  target_name: "李明",
  relation_type: "RELATED",
  rationale: "两端证据指向同一主题的候选关系。",
  evidence: [],
  owner_user_id: "u-liming-dev",
  created_at: "2026-12-08T10:00:00Z",
  source_ready_to_confirm: true,
  target_ready_to_confirm: true,
};

describe("SPEC v2.0 M18 跨人网络效应与部门+角色消歧（R18 / AC-R18-01 / 剧本 21）", () => {
  beforeEach(() => {
    setupDomShims();
    vi.clearAllMocks();
    vi.mocked(apiClient.getAuthStatus).mockResolvedValue(AUTH_OWNER);
    vi.mocked(apiClient.listOrgUsers).mockResolvedValue(ORG_USERS);
    vi.mocked(apiClient.listDomains).mockResolvedValue(DOMAINS);
    vi.mocked(apiClient.listConcepts).mockResolvedValue(CONCEPTS);
    vi.mocked(apiClient.approveGovernanceProposal).mockResolvedValue({
      proposal: { ...CLUSTER_PROPOSAL, status: "approved" },
    });
    vi.mocked(apiClient.rejectGovernanceProposal).mockResolvedValue({
      proposal: { ...CLUSTER_PROPOSAL, status: "rejected" },
    });
  });

  afterEach(async () => {
    await flushModalMotion();
    cleanup();
  });

  it("CrossUserClusterCard prefers cross_user_provenance.display_label for both ends and distinguishes the two same-named 李明", async () => {
    renderWithAuth(
      <CrossUserClusterCard
        proposals={[CLUSTER_PROPOSAL]}
        conceptNameById={new Map([["c-kafka", "Kafka"]])}
        onReviewProposal={() => undefined}
      />,
    );

    const authors = await screen.findByTestId(`cross-user-cluster-authors-${CLUSTER_PROPOSAL_ID}`);
    expect(authors.textContent).toContain("双端作者");
    // 槽位 id 唯一读 base_snapshot.author_user_ids；display_label（服务端按 OrgUser 预生成）
    // 直接优先呈现——无需等待组织联表即可就位
    const slotA = screen.getByTestId(`cross-user-author-0-${CLUSTER_PROPOSAL_ID}`);
    const slotB = screen.getByTestId(`cross-user-author-1-${CLUSTER_PROPOSAL_ID}`);
    expect(slotA.textContent).toBe("李明（研发部 · 架构师）");
    expect(slotB.textContent).toBe("李明（财务部 · 会计）");
    // 两个同名李明并列出现，各自携带各自的部门 · 角色标签（消歧命中率 100%）
    expect(slotA.textContent).not.toBe(slotB.textContent);
  });

  it("CrossUserClusterCard falls back to the org join when base_snapshot carries ids without cross_user_provenance labels", async () => {
    const idsOnly: ChangeProposal = {
      ...CLUSTER_PROPOSAL,
      base_snapshot: {
        mode: "merge_pending",
        author_user_ids: ["u-liming-dev", "u-liming-fin"],
      },
    };
    renderWithAuth(
      <CrossUserClusterCard proposals={[idsOnly]} onReviewProposal={() => undefined} />,
    );

    const slotA = screen.getByTestId(`cross-user-author-0-${CLUSTER_PROPOSAL_ID}`);
    const slotB = screen.getByTestId(`cross-user-author-1-${CLUSTER_PROPOSAL_ID}`);
    // 缺 display_label → 回退组织通讯录客户端联表（第二优先级）
    await waitFor(() => expect(slotA.textContent).toBe("李明（研发部 · 架构师）"));
    await waitFor(() => expect(slotB.textContent).toBe("李明（财务部 · 会计）"));
  });

  it("CrossUserClusterCard leaves an honest 待数据 gap instead of faking authors when the provenance field is absent", async () => {
    const noAuthors: ChangeProposal = {
      ...CLUSTER_PROPOSAL,
      base_snapshot: {},
      patch_payload: { mode: "merge_pending" },
    };
    renderWithAuth(
      <CrossUserClusterCard proposals={[noAuthors]} onReviewProposal={() => undefined} />,
    );

    await screen.findByTestId(`cross-user-cluster-item-${CLUSTER_PROPOSAL_ID}`);
    const slotA = screen.getByTestId(`cross-user-author-0-${CLUSTER_PROPOSAL_ID}`);
    const slotB = screen.getByTestId(`cross-user-author-1-${CLUSTER_PROPOSAL_ID}`);
    expect(slotA.textContent).toBe("待数据");
    expect(slotB.textContent).toBe("待数据");
    expect(slotA.getAttribute("data-pending")).toBe("true");
    // 绝不伪造：整个卡片不出现任何编造的部门/角色文本
    expect(screen.queryByText(/（研发部/)).toBeNull();
  });

  it("CrossUserClusterCard review action reuses the existing proposal drawer approval channel (never a new one)", async () => {
    vi.mocked(apiClient.listGovernanceProposals).mockImplementation(async (query) => {
      const res: ListProposalsResponse = {
        items: query?.scope === "steward_queue" ? [CLUSTER_PROPOSAL] : [],
        pending_mine_count: 0,
        pending_steward_count: 1,
      };
      return res;
    });
    const user = userEvent.setup();
    renderWithAuth(<ProposalsInboxView />);

    // 跨人卡片融入既有治理工作台「待我审批」Tab，导航与 M17 保持一致
    await user.click(await screen.findByTestId("tab-steward-queue"));
    const card = await screen.findByTestId("cross-user-cluster-card");
    expect(card.textContent).toContain("跨人同义归并");

    await user.click(screen.getByTestId(`btn-review-cross-user-${CLUSTER_PROPOSAL_ID}`));
    // 审批复用 M17 既有提案抽屉（同一审批通道）
    const drawer = await screen.findByTestId("proposal-review-drawer");
    expect(drawer.textContent).toContain("跨作者同义归并");
    await user.click(screen.getByTestId("btn-approve-proposal"));
    await waitFor(() =>
      expect(apiClient.approveGovernanceProposal).toHaveBeenCalledWith(CLUSTER_PROPOSAL_ID, {}),
    );
  });

  it("disambiguates same-named hits per row in the global search (concept and document alike) via the org join", async () => {
    vi.mocked(apiClient.search).mockResolvedValue(SEARCH_RESPONSE);
    const user = userEvent.setup();
    renderWithAuth(<SearchHarness />);

    await user.click(screen.getByText("open-search"));
    await user.type(await screen.findByTestId("global-search-input"), "李明");

    const items = await screen.findAllByTestId("global-search-item");
    expect(items).toHaveLength(3);
    const authorLabels = await screen.findAllByTestId("global-search-item-author");
    // 概念 hit ①：李明（研发部 · 架构师）；概念 hit ②：李明（财务部 · 会计）；文档 hit：作者同名消歧
    expect(authorLabels).toHaveLength(3);
    expect(authorLabels[0]!.textContent).toBe("李明（研发部 · 架构师）");
    expect(authorLabels[1]!.textContent).toBe("李明（财务部 · 会计）");
    expect(authorLabels[2]!.textContent).toBe("李明（研发部 · 架构师）");
    // 同名不同人必须能并列区分
    expect(authorLabels[0]!.textContent).not.toBe(authorLabels[1]!.textContent);
    expect(within(items[0]!).getByText("李明")).not.toBeNull();
  });

  it("degrades to the existing display (no author labels, no fake data) when org data is unavailable", async () => {
    vi.mocked(apiClient.listOrgUsers).mockRejectedValue(new Error("org directory unavailable"));
    vi.mocked(apiClient.search).mockResolvedValue(SEARCH_RESPONSE);
    const user = userEvent.setup();
    renderWithAuth(<SearchHarness />);

    await user.click(screen.getByText("open-search"));
    await user.type(await screen.findByTestId("global-search-input"), "李明");

    // 组织数据缺失 → 退化为既有展示：命中行照常渲染，但绝不出现编造的部门/角色标签
    const items = await screen.findAllByTestId("global-search-item");
    expect(items).toHaveLength(3);
    await waitFor(() => {
      expect(screen.queryByTestId("global-search-item-author")).toBeNull();
      expect(screen.queryByText("李明（研发部 · 架构师）")).toBeNull();
      expect(screen.queryByText("李明（财务部 · 会计）")).toBeNull();
    });
  });

  it("shows 归属作者 with 姓名（部门 · 角色） on the pending candidate detail via the org join", async () => {
    const pendingDetail: PendingConceptDetailResponse = {
      pending_key: "pk-li-dev",
      name: "李明",
      certification: "pending",
      draft_summary: "研发部同事的候选",
      evidence: [
        {
          document_id: "doc-1",
          relative_path: "notes/li-dev.md",
          content_hash: "sha256:li",
          locator: "L1",
          excerpt: "李明负责网关模块。",
          source_exists: true,
          source_status: "synced",
        },
      ],
      owner_user_id: "u-liming-dev",
    };
    vi.mocked(apiClient.getPendingConceptDetail).mockResolvedValue(pendingDetail);
    renderWithAuth(
      <PendingConceptDetail
        pendingKey="pk-li-dev"
        onConfirmed={() => undefined}
        onRejected={() => undefined}
        onOpenDocument={() => undefined}
      />,
    );

    const owner = await screen.findByTestId("pending-owner-display");
    await waitFor(() => expect(owner.textContent).toBe("归属作者：李明（研发部 · 架构师）"));
  });

  it("shows 创建者 with 姓名（部门 · 角色） on the concept properties tab via the org join", async () => {
    const base = buildKafkaConceptDetail();
    renderWithAuth(
      <ConceptPropertiesTab
        data={{
          ...base,
          concept: { ...base.concept, created_by_user_id: "u-liming-fin" },
        }}
        disabled={false}
        onConflict={() => undefined}
      />,
    );

    const creator = await screen.findByTestId("properties-creator");
    await waitFor(() => expect(creator.textContent).toBe("创建者：李明（财务部 · 会计）"));
  });

  it("labels the pending relation owner in the concept-detail candidate-relation review area via the org join", async () => {
    renderWithAuth(
      <PendingRelationsSection
        pendingRelations={[PENDING_RELATION]}
        onOpenPending={() => undefined}
        onOpenConcept={() => undefined}
      />,
    );

    await screen.findByTestId("pending-relation-item");
    const owner = await screen.findByTestId("pending-relation-owner");
    await waitFor(() => expect(owner.textContent).toBe("归属作者：李明（研发部 · 架构师）"));
  });

  it("disambiguates ≥2 same-named selection-link candidates per row and degrades without author ids", async () => {
    const { rerender } = renderWithAuth(
      <SelectionMultiMatchList
        anchor={SELECTION_ANCHOR}
        matchedConcepts={MULTI_MATCH_CANDIDATES}
        isLinking={false}
        linkError={null}
        onClose={() => undefined}
        onInspectExistingConcept={() => undefined}
        onLinkExistingConcept={() => undefined}
      />,
    );

    const items = screen.getAllByTestId("selection-multi-candidate-item");
    expect(items).toHaveLength(2);
    // 两个同名「李明」候选并列，各自携带各自部门 · 角色标签（等组织联表就绪）
    const authorLabels = await screen.findAllByTestId("selection-candidate-author");
    expect(authorLabels).toHaveLength(2);
    await waitFor(() => {
      expect(authorLabels[0]!.textContent).toBe("李明（研发部 · 架构师）");
      expect(authorLabels[1]!.textContent).toBe("李明（财务部 · 会计）");
    });
    expect(authorLabels[0]!.textContent).not.toBe(authorLabels[1]!.textContent);

    // 锚点缺失（created_by_user_id null）→ 退化既有展示：不渲染标签、不伪造部门角色
    rerender(
      <AntApp>
        <ToastApiBinding />
        <QueryClientProvider client={createInteractiveQueryClient()}>
          <AuthProvider>
            <SelectionMultiMatchList
              anchor={SELECTION_ANCHOR}
              matchedConcepts={MULTI_MATCH_CANDIDATES.map((candidate) => ({
                ...candidate,
                created_by_user_id: null,
              }))}
              isLinking={false}
              linkError={null}
              onClose={() => undefined}
              onInspectExistingConcept={() => undefined}
              onLinkExistingConcept={() => undefined}
            />
          </AuthProvider>
        </QueryClientProvider>
      </AntApp>,
    );
    await waitFor(() => {
      expect(screen.queryByTestId("selection-candidate-author")).toBeNull();
      expect(screen.getAllByTestId("selection-multi-candidate-item")).toHaveLength(2);
    });
    expect(screen.queryByText(/研发部/)).toBeNull();
    expect(screen.queryByText(/财务部/)).toBeNull();
  });

  it("renders cross-author synonym clusters in ConceptTermsTab with author disambiguation and approval status", async () => {
    const detail = {
      ...buildKafkaConceptDetail(),
      synonym_clusters: [
        {
          cluster_id: "cluster-cross-1",
          target_mode: "attach_certified" as const,
          primary_key: "c-kafka",
          member_names: ["消息总线"],
          rationale: "研发与财务材料指同一消息中间件。",
          author_user_ids: ["u-liming-dev", "u-liming-fin"],
          cross_author: true,
          proposal_id: "prop-cross-1",
          created_at: "2026-12-08T00:00:00.000Z",
        },
      ],
    };
    renderWithAuth(
      <ConceptTermsTab
        data={detail}
        disabled={false}
        onOpenConcept={() => undefined}
        onConflict={() => undefined}
      />,
    );

    expect(screen.getByTestId("concept-terms-clusters-section")).toBeTruthy();
    expect(screen.getByTestId("term-cluster-cross-badge").textContent).toBe("跨人归并");
    expect(screen.getByTestId("term-cluster-pending-proposal").textContent).toBe("已提交审批");
    const authorsEl = await screen.findByTestId("term-cluster-authors");
    await waitFor(() => {
      expect(authorsEl.textContent).toContain("李明（研发部 · 架构师）");
      expect(authorsEl.textContent).toContain("李明（财务部 · 会计）");
    });
  });

  it("renders dual-endpoint author disambiguation on cross-author pending relations", async () => {
    const crossRel: PendingRelationReviewItem = {
      pending_rel_id: "rel-cross-1",
      run_id: "run-1",
      source_ref_kind: "concept",
      source_ref: "c-kafka",
      source_name: "Apache Kafka",
      target_ref_kind: "concept",
      target_ref: "c-billing",
      target_name: "对账流水",
      relation_type: "RELATED_TO",
      rationale: "研发侧事件流向财务侧对账。",
      evidence: [],
      owner_user_id: "u-liming-dev",
      source_author_user_id: "u-liming-dev",
      target_author_user_id: "u-liming-fin",
      source_ready_to_confirm: true,
      target_ready_to_confirm: true,
      created_at: "2026-12-08T00:00:00.000Z",
    };
    renderWithAuth(
      <PendingRelationsSection
        pendingRelations={[crossRel]}
        onOpenPending={() => undefined}
        onOpenConcept={() => undefined}
      />,
    );

    const crossTag = await screen.findByTestId("pending-relation-cross");
    expect(crossTag.textContent).toBe("跨人关联");
    const prov = await screen.findByTestId("pending-relation-provenance");
    await waitFor(() => {
      expect(prov.textContent).toContain("Apache Kafka（李明（研发部 · 架构师））");
      expect(prov.textContent).toContain("对账流水（李明（财务部 · 会计））");
    });
  });
});
