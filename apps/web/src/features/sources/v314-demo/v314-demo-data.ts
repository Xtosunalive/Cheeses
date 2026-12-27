import type { DocumentTreeNode, IgnorePathEntry } from "@cheeses/shared";

export type DemoScene = "confirm" | "result" | "diff";

export interface DemoPendingDoc {
  readonly id: string;
  readonly title: string;
  readonly relativePath: string;
  readonly directory: string;
  readonly conceptsCount: number;
}

export interface DemoPendingReviewItem {
  readonly id: string;
  readonly conceptId: string;
  readonly conceptName: string;
  readonly documentTitle: string;
  readonly relativePath: string;
  readonly lineNo: number;
  readonly reason: string;
  readonly excerpt: string;
}

export interface DemoFailedDocItem {
  readonly id: string;
  readonly documentTitle: string;
  readonly relativePath: string;
  readonly reason: string;
}

export interface DemoSyncedDocItem {
  readonly id: string;
  readonly documentTitle: string;
  readonly relativePath: string;
}

export interface DemoConceptEvidenceItem {
  readonly id: string;
  readonly documentTitle: string;
  readonly relativePath: string;
  readonly locator: string;
  readonly lineNo: number;
  readonly previousLineNo?: number;
  readonly excerpt: string;
  readonly updatedExcerpt?: string;
  readonly state: "synced" | "changed" | "steady";
  readonly duplicate?: boolean;
}

export const DEMO_TREE_NODES: DocumentTreeNode[] = [
  {
    name: "产品笔记",
    path: "产品笔记",
    kind: "dir",
    children: [
      {
        name: "发布排障记录.md",
        path: "产品笔记/发布排障记录.md",
        kind: "file",
        document_id: "doc-release-debug",
        status: "drifted",
      },
      {
        name: "检索策略笔记.md",
        path: "产品笔记/检索策略笔记.md",
        kind: "file",
        document_id: "doc-search-strategy",
        status: "drifted",
      },
      {
        name: "会议纪要-12月.md",
        path: "产品笔记/会议纪要-12月.md",
        kind: "file",
        document_id: "doc-meeting-dec",
        status: "synced",
      },
    ],
  },
  {
    name: "工程规范",
    path: "工程规范",
    kind: "dir",
    children: [
      {
        name: "权限边界说明.md",
        path: "工程规范/权限边界说明.md",
        kind: "file",
        document_id: "doc-permission-boundary",
        status: "drifted",
      },
      {
        name: "增量索引设计.md",
        path: "工程规范/增量索引设计.md",
        kind: "file",
        document_id: "doc-incremental-index",
        status: "synced",
      },
    ],
  },
  {
    name: "复盘归档",
    path: "复盘归档",
    kind: "dir",
    children: [
      {
        name: "灰度发布记录.md",
        path: "复盘归档/灰度发布记录.md",
        kind: "file",
        document_id: "doc-canary-log",
        status: "drifted",
      },
    ],
  },
];

export const DEMO_EXCLUDED_PATHS: IgnorePathEntry[] = [
  { source_root: "default", path_prefix: "个人草稿" },
];

export const DEMO_PENDING_DOCS: readonly DemoPendingDoc[] = [
  {
    id: "doc-release-debug",
    title: "发布排障记录",
    relativePath: "产品笔记/发布排障记录.md",
    directory: "产品笔记",
    conceptsCount: 4,
  },
  {
    id: "doc-search-strategy",
    title: "检索策略笔记",
    relativePath: "产品笔记/检索策略笔记.md",
    directory: "产品笔记",
    conceptsCount: 3,
  },
  {
    id: "doc-permission-boundary",
    title: "权限边界说明",
    relativePath: "工程规范/权限边界说明.md",
    directory: "工程规范",
    conceptsCount: 3,
  },
  {
    id: "doc-canary-log",
    title: "灰度发布记录",
    relativePath: "复盘归档/灰度发布记录.md",
    directory: "复盘归档",
    conceptsCount: 2,
  },
];

export const DEMO_SYNC_SUMMARY = {
  totalDocs: 4,
  syncedDocs: 3,
  pendingReviewRefs: 2,
  failedDocs: 1,
} as const;

export const DEMO_PENDING_REVIEW_ITEMS: readonly DemoPendingReviewItem[] = [
  {
    id: "rev-1",
    conceptId: "concept-incremental-validation",
    conceptName: "增量校验规则",
    documentTitle: "发布排障记录",
    relativePath: "产品笔记/发布排障记录.md",
    lineNo: 186,
    reason: "来源已变更",
    excerpt: "上线前先核对配置版本，避免旧配置流入新环境。",
  },
  {
    id: "rev-2",
    conceptId: "concept-incremental-validation",
    conceptName: "增量校验规则",
    documentTitle: "增量索引设计",
    relativePath: "工程规范/增量索引设计.md",
    lineNo: 42,
    reason: "原文重复，请核对位置",
    excerpt: "索引按段落增量更新，未变更段落不重复处理。",
  },
];

export const DEMO_FAILED_ITEMS: readonly DemoFailedDocItem[] = [
  {
    id: "doc-canary-log",
    documentTitle: "灰度发布记录",
    relativePath: "复盘归档/灰度发布记录.md",
    reason: "同步中断，请重试",
  },
];

export const DEMO_SYNCED_DOC_ITEMS: readonly DemoSyncedDocItem[] = [
  {
    id: "doc-release-debug",
    documentTitle: "发布排障记录",
    relativePath: "产品笔记/发布排障记录.md",
  },
  {
    id: "doc-search-strategy",
    documentTitle: "检索策略笔记",
    relativePath: "产品笔记/检索策略笔记.md",
  },
  {
    id: "doc-permission-boundary",
    documentTitle: "权限边界说明",
    relativePath: "工程规范/权限边界说明.md",
  },
];

export const DEMO_CONCEPT = {
  id: "concept-incremental-validation",
  name: "增量校验规则",
  domainName: "架构与工程",
  tags: ["文档同步", "数据一致性"],
  notePath: "concepts/增量校验规则.md",
  summary: "每次发布只检查本次改动的配置和受影响的服务。",
  keyPoints: ["发布前核对配置版本与构建号。", "先向 5% 的用户开放，观察 24 小时后再扩大范围。"],
  evidence: [
    {
      id: "ev-moved",
      documentTitle: "发布排障记录",
      relativePath: "产品笔记/发布排障记录.md",
      locator: "L243",
      lineNo: 244,
      previousLineNo: 243,
      excerpt: "发布流程中先执行增量校验，再进入灰度阶段。",
      state: "synced",
    },
    {
      id: "ev-changed",
      documentTitle: "发布排障记录",
      relativePath: "产品笔记/发布排障记录.md",
      locator: "L186",
      lineNo: 186,
      excerpt: "上线前先核对配置版本，避免旧配置流入新环境。",
      updatedExcerpt: "上线前先核对配置版本与构建号，避免旧配置流入新环境。",
      state: "changed",
    },
    {
      id: "ev-steady-1",
      documentTitle: "增量索引设计",
      relativePath: "工程规范/增量索引设计.md",
      locator: "L42",
      lineNo: 42,
      excerpt: "索引按段落增量更新，未变更段落不重复处理。",
      state: "changed",
      duplicate: true,
    },
    {
      id: "ev-steady-2",
      documentTitle: "增量索引设计",
      relativePath: "工程规范/增量索引设计.md",
      locator: "L98",
      lineNo: 98,
      excerpt: "同一概念的多次引用在同一次校验中合并处理，避免重复提示。",
      state: "steady",
    },
  ] satisfies readonly DemoConceptEvidenceItem[],
} as const;
