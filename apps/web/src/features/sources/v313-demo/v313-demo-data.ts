export {
  V313_EXCLUDED_DIRS,
  V313_GLOSSARY_ITEMS,
  V313_GRAPH_EDGES,
  V313_GRAPH_NODES,
  V313_PROPOSALS,
  V313_SEARCH_HITS,
} from "./v313-demo-workspaces-data";

export type V313PreviewScene = "reader" | "sources" | "search" | "glossary" | "graph" | "proposals";

export interface V313DocTreeItem {
  id: string;
  title: string;
  dir: string;
  changed?: boolean;
  updatedAt: string;
}

export interface V313ConceptMention {
  id: string;
  name: string;
  status: "certified" | "pending";
  summary: string;
  relations: Array<{ target: string; type: string }>;
  lines: number[];
  paletteIndex: number;
}

export interface V313ReaderLine {
  lineNo: number;
  kind: "h2" | "p";
  text: string;
  highlightTerm?: string;
  conceptId?: string;
}

export interface V313SearchHit {
  id: string;
  kind: "passage" | "document" | "concept";
  title: string;
  docTitle: string;
  dir: string;
  lineRange: string;
  matchLabel: "精准匹配" | "语义匹配";
  snippet: string;
  context: string;
  summaryL0: string;
  summaryL1: string[];
  updatedAt: string;
}

export interface V313GlossaryItem {
  id: string;
  name: string;
  type: string;
  domain: string;
  relationsCount: number;
  relations: Array<{ target: string; type: string }>;
  evidenceCount: number;
  updatedAt: string;
  freshness: "fresh" | "changed" | "deleted";
  summary: string;
  sourceQuote: string;
  currentQuote: string;
}

export interface V313ExcludedDirItem {
  id: string;
  path: string;
  reason: string;
  docCount: number;
}

export interface V313GraphNode {
  id: string;
  label: string;
  domain: string;
  x: number;
  y: number;
  summary: string;
  evidenceCount: number;
}

export interface V313GraphEdge {
  from: string;
  to: string;
  label: string;
  dashed?: boolean;
}

export interface V313ProposalItem {
  id: string;
  bucket: "incoming" | "mine";
  title: string;
  targetConcept: string;
  domain: string;
  applicant: string;
  department: string;
  risk: "高风险" | "中风险";
  status: "待审批" | "已通过";
  updatedAt: string;
  beforeText: string;
  afterText: string;
}

export const V313_DOC_DIRS = [
  {
    name: "检索系统",
    docs: [
      {
        id: "doc-hybrid",
        title: "混合召回与片段重排设计",
        dir: "检索系统",
        changed: true,
        updatedAt: "12/26 14:28",
      },
      {
        id: "doc-bm25",
        title: "BM25 词法索引调优",
        dir: "检索系统",
        updatedAt: "12/25 18:10",
      },
      {
        id: "doc-eval",
        title: "离线评测集构建",
        dir: "检索系统",
        updatedAt: "12/24 11:05",
      },
    ],
  },
  {
    name: "知识建模",
    docs: [
      {
        id: "doc-domain",
        title: "知识域权限边界约定",
        dir: "知识建模",
        updatedAt: "12/23 16:40",
      },
    ],
  },
  {
    name: "工程实践",
    docs: [
      {
        id: "doc-sync",
        title: "本地目录增量监听记录",
        dir: "工程实践",
        changed: true,
        updatedAt: "12/26 09:15",
      },
    ],
  },
] as const;

export const V313_DOMAINS = [
  { id: "all", name: "全部知识域", count: 5 },
  { id: "retrieval", name: "检索系统", count: 3 },
  { id: "modeling", name: "知识建模", count: 1 },
  { id: "security", name: "权限与安全", count: 1 },
] as const;

export const V313_READER_MENTIONS: V313ConceptMention[] = [
  {
    id: "c-hybrid",
    name: "混合召回管道",
    status: "certified",
    summary: "并行执行语义检索与词法检索，合并两路候选片段，再按相关性重排。",
    relations: [
      { target: "BM25 词法索引", type: "依赖" },
      { target: "RRF 倒数排名融合", type: "依赖" },
      { target: "知识域权限边界", type: "关联" },
    ],
    lines: [4, 8],
    paletteIndex: 2,
  },
  {
    id: "c-semantic",
    name: "语义检索",
    status: "pending",
    summary: "基于向量相似度召回表述不同但含义相近的文档片段。",
    relations: [{ target: "混合召回管道", type: "关联" }],
    lines: [4],
    paletteIndex: 1,
  },
  {
    id: "c-rrf",
    name: "RRF 倒数排名融合",
    status: "certified",
    summary: "按候选片段在各路召回列表中的排名倒数计算综合得分，避免量纲差异。",
    relations: [{ target: "混合召回管道", type: "被依赖" }],
    lines: [12],
    paletteIndex: 0,
  },
  {
    id: "c-scope",
    name: "知识域权限边界",
    status: "certified",
    summary: "所有召回与摘要生成前均按知识域与排除目录过滤，防止越权可见。",
    relations: [{ target: "混合召回管道", type: "关联" }],
    lines: [16],
    paletteIndex: 3,
  },
];

export const V313_READER_LINES: V313ReaderLine[] = [
  {
    lineNo: 4,
    kind: "p",
    text: "向量召回能找到表述不同但含义相近的段落，词法检索则保留对代码标识符和专有名词的精确匹配。混合召回管道并行执行语义检索与词法检索，再合并候选片段。",
    highlightTerm: "混合召回管道",
    conceptId: "c-hybrid",
  },
  { lineNo: 7, kind: "h2", text: "混合召回管道" },
  {
    lineNo: 8,
    kind: "p",
    text: "并行执行语义检索与词法检索，合并两路候选片段，再按相关性重排。",
    highlightTerm: "语义检索",
    conceptId: "c-semantic",
  },
  { lineNo: 11, kind: "h2", text: "排名融合" },
  {
    lineNo: 12,
    kind: "p",
    text: "两路结果的打分尺度不同。采用 RRF 倒数排名融合后，以候选片段在各列表中的位置计算综合得分，再交给重排模型。",
    highlightTerm: "RRF 倒数排名融合",
    conceptId: "c-rrf",
  },
  { lineNo: 15, kind: "h2", text: "可见范围" },
  {
    lineNo: 16,
    kind: "p",
    text: "所有召回结果在进入摘要生成前，先按知识域权限边界检查访问权限，避免在引用中暴露协作者的私有内容。",
    highlightTerm: "知识域权限边界",
    conceptId: "c-scope",
  },
];

export const V313_PROBLEM_FILES = [
  {
    id: "pf-1",
    path: "工程实践/发布凭据排查.md",
    issueType: "敏感信息",
    detail: "第 18 行命中令牌样式文本",
    lineNo: 18,
    updatedAt: "12/26 10:12",
  },
  {
    id: "pf-2",
    path: "检索系统/旧版配置草稿.md",
    issueType: "收录失败",
    detail: "文档头部属性格式不完整",
    lineNo: 1,
    updatedAt: "12/25 17:44",
  },
];
