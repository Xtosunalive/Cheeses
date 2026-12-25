import type { theme } from "antd";
import type { CSSProperties } from "react";

type SceneToken = ReturnType<typeof theme.useToken>["token"];

export interface DemoFilteredNoiseLink {
  readonly raw: string;
  readonly kind: string;
  readonly destination: string;
}

export interface DemoKeptConceptItem {
  readonly name: string;
  readonly excerpt: string;
  readonly lineNo: number;
  readonly hasL0: boolean;
  readonly l0: string | null;
}

const DEMO_DOC_TITLE = "排练厅出票幂等与退避策略";

export const DEMO_DOC_PATH = "运营规范/现场出票/排练厅出票幂等与退避策略.md";

export const DEMO_L0_PREFILL_SUMMARY =
  "记录排练厅打印队列去重机制与幂等键设计，说明重试窗口内如何避免重复出票。";

const DEMO_RAW_MARKDOWN = `# 排练厅出票幂等与退避策略

本文记录现场打印队列的 **去重机制** 与 [[幂等键]] 设计，关联文档见 [[打印队列#幂等键]] 与外链 [运维手册](https://example.com/ops)（安全降级示例：[危险脚本](javascript:alert(1))）。

## 重试窗口与策略矩阵

### 参数对照

| 策略项 | 默认值 | 说明 |
| --- | --- | --- |
| 幂等窗口 | 300s | 同键请求直接返回首单回执 |
| [[退避重试]] | 指数退避 | 间隔 2s → 4s → 8s，上限 3 次 |

> [!note] 队列去重说明
> 同一排练批次内仅保留首个有效工单，其余重复提交只追加审计计数。

> [!warning] 并发窗口边界
> 若超过 \`300s\` 窗口仍收到相同批次号，系统将视为新工单并触发二次出票。

### 执行清单

- 校验工单头 \`X-Idempotency-Key\`
- [x] 写入本地去重缓存（TTL = 300s）
- [ ] 超时工单转入人工复核

1. 计算批次摘要
2. 命中缓存则跳过打印

\`\`\`ts
const key = buildIdempotencyKey(ticket.batchId, ticket.seq);
if (cache.has(key)) return cache.get(key);
\`\`\``;

export const DEMO_PENDING_NOISE_FILTERED: DemoFilteredNoiseLink[] = [
  { raw: "[[#重试策略]]", kind: "页内标题锚点", destination: "当前文档 · 重试策略" },
  { raw: "[[打印队列#幂等键]]", kind: "跨文档章节引用", destination: "打印队列 · 幂等键" },
  { raw: "[[打印队列#^retry-01]]", kind: "跨文档块引用", destination: "打印队列 · ^retry-01" },
  { raw: "![[出票流程.md]]", kind: "嵌入文档引用", destination: "出票流程.md" },
  { raw: "[[打印队列]]", kind: "文档互链", destination: "打印队列.md" },
];

export const DEMO_PENDING_KEPT: DemoKeptConceptItem[] = [
  {
    name: "幂等键",
    excerpt: "本文记录现场打印队列的去重机制与幂等键设计",
    lineNo: 3,
    hasL0: true,
    l0: DEMO_L0_PREFILL_SUMMARY,
  },
  { name: "退避重试", excerpt: "间隔 2s → 4s → 8s，上限 3 次", lineNo: 12, hasL0: false, l0: null },
];

export const DEMO_NATURAL_REFERENCES = {
  outgoing: [
    { doc: "打印队列", target: "幂等键", lineNo: 3 },
    { doc: "出票流程", target: "全文嵌入", lineNo: 14 },
  ],
  incoming: [{ doc: "出票流程", excerpt: "异常重试遵循排练厅出票幂等与退避策略", lineNo: 9 }],
};

export const DEMO_RAW_LINES = DEMO_RAW_MARKDOWN.split("\n").map((text, idx) => ({
  lineNo: idx + 1,
  text,
}));

export const DEMO_LIST_ITEMS = [
  { lineNo: 22, kind: "bullet" as const, text: "校验工单头", code: "X-Idempotency-Key" },
  { lineNo: 23, kind: "task" as const, checked: true, text: "写入本地去重缓存（TTL = 300s）" },
  { lineNo: 24, kind: "task" as const, checked: false, text: "超时工单转入人工复核" },
];

export const DEMO_CODE_LINES = [
  { lineNo: 30, text: "const key = buildIdempotencyKey(ticket.batchId, ticket.seq);" },
  { lineNo: 31, text: "if (cache.has(key)) return cache.get(key);" },
];

export const DEMO_CALLOUTS = [
  {
    lineNo: 14,
    bodyLine: 15,
    kind: "note" as const,
    title: "Note · 队列去重说明",
    text: "同一排练批次内仅保留首个有效工单，其余重复提交只追加审计计数。",
  },
  {
    lineNo: 17,
    bodyLine: 18,
    kind: "warn" as const,
    title: "Warning · 并发窗口边界",
    text: "若超过 300s 窗口仍收到相同批次号，系统将视为新工单并触发二次出票。",
  },
];

export const DEMO_TABLE_ROWS = [
  {
    lineNo: 11,
    col1: "幂等窗口",
    isConcept: false,
    col2: "300s",
    col3: "同键请求直接返回首单回执",
  },
  {
    lineNo: 12,
    col1: "退避重试",
    isConcept: true,
    col2: "指数退避",
    col3: "间隔 2s → 4s → 8s，上限 3 次",
  },
];

export function buildSceneStyles(token: SceneToken): Record<string, CSSProperties> {
  return {
    pill: {
      display: "inline-flex",
      alignItems: "center",
      gap: 4,
      padding: "0 6px",
      borderRadius: token.borderRadiusSM,
      backgroundColor: token.colorPrimaryBg,
      border: `1px solid ${token.colorPrimaryBorder}`,
      color: token.colorPrimaryText,
      cursor: "pointer",
    },
    docPill: {
      padding: "0 6px",
      borderRadius: token.borderRadiusSM,
      backgroundColor: token.colorFillTertiary,
      border: `1px solid ${token.colorBorderSecondary}`,
    },
    cell: { padding: "6px 10px", borderBottom: `1px solid ${token.colorBorderSecondary}` },
    th: {
      padding: "6px 10px",
      textAlign: "left",
      backgroundColor: token.colorBgLayout,
      borderBottom: `1px solid ${token.colorBorderSecondary}`,
    },
    note: {
      padding: "8px 12px",
      borderRadius: token.borderRadius,
      backgroundColor: token.colorInfoBg,
      border: `1px solid ${token.colorInfoBorder}`,
      borderLeft: `4px solid ${token.colorInfo}`,
    },
    warn: {
      padding: "8px 12px",
      borderRadius: token.borderRadius,
      backgroundColor: token.colorWarningBg,
      border: `1px solid ${token.colorWarningBorder}`,
      borderLeft: `4px solid ${token.colorWarning}`,
    },
    pre: {
      margin: 0,
      padding: 12,
      borderRadius: token.borderRadius,
      backgroundColor: token.colorBgLayout,
      border: `1px solid ${token.colorBorderSecondary}`,
      overflowX: "auto",
    },
    docBox: {
      flex: 1,
      minWidth: 0,
      padding: 20,
      borderRadius: token.borderRadiusLG,
      backgroundColor: token.colorBgContainer,
      border: `1px solid ${token.colorBorderSecondary}`,
    },
    side: {
      width: 280,
      flexShrink: 0,
      borderColor: token.colorBorderSecondary,
      backgroundColor: token.colorBgLayout,
    },
    sideItem: {
      marginTop: 6,
      padding: 8,
      borderRadius: token.borderRadiusSM,
      backgroundColor: token.colorBgContainer,
      border: `1px solid ${token.colorBorderSecondary}`,
    },
    card: {
      borderColor: token.colorBorderSecondary,
      backgroundColor: token.colorBgContainer,
    },
    row: {
      display: "flex",
      flexWrap: "wrap",
      alignItems: "center",
      justifyContent: "space-between",
      gap: 12,
    },
    table: {
      width: "100%",
      borderCollapse: "collapse",
      border: `1px solid ${token.colorBorderSecondary}`,
    },
    full: { width: "100%" },
    m0: { margin: 0 },
    col8: { display: "flex", flexDirection: "column", gap: 8 },
    col12: { display: "flex", flexDirection: "column", gap: 12 },
    flexTop: { display: "flex", gap: 16, alignItems: "flex-start" },
    pop: { maxWidth: 260, display: "flex", flexDirection: "column", gap: 4 },
    block: { display: "block" },
    dotOk: {
      width: 6,
      height: 6,
      borderRadius: token.borderRadiusSM,
      backgroundColor: token.colorSuccess,
      display: "inline-block",
    },
    dotWarn: {
      width: 6,
      height: 6,
      borderRadius: token.borderRadiusSM,
      backgroundColor: token.colorWarning,
      display: "inline-block",
    },
    rowHi: {
      display: "flex",
      alignItems: "baseline",
      gap: 10,
      padding: "2px 6px",
      borderRadius: token.borderRadiusSM,
      backgroundColor: token.colorWarningBg,
      borderLeft: `3px solid ${token.colorWarning}`,
    },
    rowPlain: {
      display: "flex",
      alignItems: "baseline",
      gap: 10,
      padding: "2px 6px",
      borderRadius: token.borderRadiusSM,
      backgroundColor: "transparent",
      borderLeft: "3px solid transparent",
    },
  };
}

export function extractSelectionDraft(
  sel: Selection | null,
): { text: string; lineNo: number } | null {
  const raw = sel?.toString().trim() ?? "";
  if (!raw || !sel?.anchorNode) return null;
  const el = sel.anchorNode instanceof HTMLElement ? sel.anchorNode : sel.anchorNode.parentElement;
  const attr = el?.closest("[data-line-no]")?.getAttribute("data-line-no");
  const lineNo = attr ? Number.parseInt(attr, 10) : 1;
  return { text: raw.slice(0, 24), lineNo: Number.isNaN(lineNo) ? 1 : lineNo };
}
