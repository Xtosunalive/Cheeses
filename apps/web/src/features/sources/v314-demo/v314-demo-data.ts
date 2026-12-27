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

export interface DemoAutoFixedItem {
  readonly id: string;
  readonly documentTitle: string;
  readonly relativePath: string;
  readonly updatedCount: number;
  readonly detail: string;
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
  readonly justSynced?: boolean;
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
  autoFixedRefs: 12,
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
    reason: "原文已变更",
    excerpt: "发布前先校验文档版本并更新引用行号。",
  },
  {
    id: "rev-2",
    conceptId: "concept-permission-isolation",
    conceptName: "权限隔离边界",
    documentTitle: "权限边界说明",
    relativePath: "工程规范/权限边界说明.md",
    lineNo: 74,
    reason: "存在多处匹配",
    excerpt: "仅对当前知识库内有权查看的目录执行校验与更新。",
  },
];

export const DEMO_FAILED_ITEMS: readonly DemoFailedDocItem[] = [
  {
    id: "doc-canary-log",
    documentTitle: "灰度发布记录",
    relativePath: "复盘归档/灰度发布记录.md",
    reason: "内容已变更，请刷新后重试",
  },
];

export const DEMO_AUTO_FIXED_ITEMS: readonly DemoAutoFixedItem[] = [
  {
    id: "fix-1",
    documentTitle: "发布排障记录",
    relativePath: "产品笔记/发布排障记录.md",
    updatedCount: 5,
    detail: "文首新增行，引用行号 243 → 244",
  },
  {
    id: "fix-2",
    documentTitle: "检索策略笔记",
    relativePath: "产品笔记/检索策略笔记.md",
    updatedCount: 4,
    detail: "分段调整，引用行号已更新",
  },
  {
    id: "fix-3",
    documentTitle: "权限边界说明",
    relativePath: "工程规范/权限边界说明.md",
    updatedCount: 3,
    detail: "章节前移，引用行号已更新",
  },
];

export const DEMO_CONCEPT = {
  id: "concept-incremental-validation",
  name: "增量校验规则",
  domainName: "架构与工程",
  tags: ["文档同步", "数据一致性"],
  notePath: "concepts/增量校验规则.md",
  summary:
    "在文档发生位移或局部编辑后，仅当原句在当前文档中逐字一致且位置唯一时自动更新引用行号；若原句被改写、截断或出现重复，则保留原引用由人工核对确认。",
  keyPoints: [
    "单篇同步按文档最新状态逐一校验并合并写入关联概念。",
    "无法唯一匹配的引用保持原状，不覆盖既有判断。",
  ],
  evidence: [
    {
      id: "ev-moved",
      documentTitle: "发布排障记录",
      relativePath: "产品笔记/发布排障记录.md",
      locator: "L244",
      lineNo: 244,
      previousLineNo: 243,
      excerpt: "同步前记录当前文档状态与引用位置，仅在唯一匹配时平移行号。",
      state: "synced",
      justSynced: true,
    },
    {
      id: "ev-changed",
      documentTitle: "发布排障记录",
      relativePath: "产品笔记/发布排障记录.md",
      locator: "L186",
      lineNo: 186,
      excerpt: "发布前先校验文档版本并更新引用行号。",
      updatedExcerpt: "发布前先校验文档版本，仅对唯一原句自动修正引用行号。",
      state: "changed",
    },
    {
      id: "ev-steady-1",
      documentTitle: "增量索引设计",
      relativePath: "工程规范/增量索引设计.md",
      locator: "L42",
      lineNo: 42,
      excerpt: "行号索引由服务端派生维护，原始文档保持只读。",
      state: "steady",
    },
    {
      id: "ev-steady-2",
      documentTitle: "增量索引设计",
      relativePath: "工程规范/增量索引设计.md",
      locator: "L98",
      lineNo: 98,
      excerpt: "同一概念在同一篇文档的多次引用在单次提交内合并落盘。",
      state: "steady",
    },
  ] satisfies readonly DemoConceptEvidenceItem[],
} as const;
