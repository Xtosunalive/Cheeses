type ProblemFileKind = "ingest_failed" | "pii_flagged" | "link_mismatch";

interface MismatchCandidatePassage {
  id: string;
  lineStart: number;
  lineEnd: number;
  matchHint: string;
  excerpt: string;
}

export interface MockProblemFileItem {
  id: string;
  documentId: string;
  documentTitle: string;
  relativePath: string;
  kind: ProblemFileKind;
  kindLabel: string;
  reason: string;
  lineNo?: number;
  passageLabel: string;
  externalStatus: string;
  anchorQuote?: string;
  linkedTargetTitle?: string;
  candidates?: MismatchCandidatePassage[];
}

export const MOCK_PROBLEM_FILES: MockProblemFileItem[] = [
  {
    id: "pf-1",
    documentId: "doc-cache-postmortem",
    documentTitle: "缓存雪崩复盘",
    relativePath: "工程实践/缓存雪崩复盘.md",
    kind: "link_mismatch",
    kindLabel: "引用失效",
    reason: "原段内容已改写并下移，现有锚点无法自动匹配到唯一段落",
    lineNo: 28,
    passageLabel: "查看第 28 行",
    externalStatus: "对外可见",
    anchorQuote:
      "大促零点前批量预热的商品详情键在次日凌晨同时到期，事后在过期时间上叠加随机抖动并接入单飞合并。",
    linkedTargetTitle: "网关限流与降级演练（L54 关联记录）",
    candidates: [
      {
        id: "cand-1",
        lineStart: 28,
        lineEnd: 34,
        matchHint: "内容高度相似",
        excerpt:
          "大促零点前批量预热的商品详情键在次日凌晨同时到期，引发数据库读连接打满。事后我们在所有预热键的过期时间上叠加了 15 分钟随机抖动，并在回源入口接入单飞合并。",
      },
      {
        id: "cand-2",
        lineStart: 36,
        lineEnd: 41,
        matchHint: "同小节相邻段落",
        excerpt:
          "此外，我们在本地进程内保留了 30 秒只读兜底快照，即便远端缓存集群抖动也能维持基本可用。",
      },
      {
        id: "cand-3",
        lineStart: 52,
        lineEnd: 56,
        matchHint: "关键词相近",
        excerpt: "后续压测验证表明，相同并发下数据库连接池水位稳定在 35% 以下，未再出现集中穿透。",
      },
    ],
  },
  {
    id: "pf-2",
    documentId: "doc-gateway-upgrade",
    documentTitle: "网关限流与降级演练",
    relativePath: "工程实践/网关限流与降级演练.md",
    kind: "pii_flagged",
    kindLabel: "敏感信息",
    reason: "检测到手机号与个人邮箱信息，对外摘录已自动屏蔽该段落",
    lineNo: 42,
    passageLabel: "查看第 42 行",
    externalStatus: "仅限摘录",
  },
  {
    id: "pf-3",
    documentId: "doc-q4-review",
    documentTitle: "2026-Q4 复盘草稿",
    relativePath: "个人随笔/2026-Q4 复盘草稿.md",
    kind: "ingest_failed",
    kindLabel: "索引失败",
    reason: "文档头属性格式异常（缩进不匹配），未能建立原段索引",
    lineNo: 3,
    passageLabel: "查看第 3 行",
    externalStatus: "已隐藏",
  },
  {
    id: "pf-4",
    documentId: "doc-auth-migration",
    documentTitle: "接口鉴权改造记录",
    relativePath: "团队规范/接口鉴权改造记录.md",
    kind: "link_mismatch",
    kindLabel: "引用失效",
    reason: "整段被拆分到不同小节，存在多个相似候选段落等待人工确认",
    lineNo: 64,
    passageLabel: "查看第 64 行",
    externalStatus: "对外可见",
    anchorQuote: "旧版签名校验逻辑在网关升级后统一迁移至统一鉴权中间件，保留 7 天双轨兼容窗口。",
    linkedTargetTitle: "零信任接入清单（L19 更正记录）",
    candidates: [
      {
        id: "cand-4",
        lineStart: 64,
        lineEnd: 70,
        matchHint: "内容高度相似",
        excerpt:
          "旧版签名校验逻辑在网关升级后统一收口到统一鉴权中间件，灰度期间保留 7 天双轨兼容窗口并记录告警日志。",
      },
      {
        id: "cand-5",
        lineStart: 88,
        lineEnd: 92,
        matchHint: "同主题结论段",
        excerpt: "双轨兼容窗口结束后，所有遗留调用方均已切换为短时效令牌校验模式。",
      },
    ],
  },
];
