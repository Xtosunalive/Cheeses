/**
 * LLM 单块输出四分类处置（v2.0 M18 / ADR-093 / AC-R18-02，T2/T3 裁决）：
 * 按 `finish_reason` + JSON 前缀扫描把每次模型输出分为四类，供 discovery-llm-call 与
 * wiki 链路统一消费（本模块零 I/O 纯函数，绝不回喂残文）：
 * - `complete`：零语法错 → 直过全量 Zod + VAL-08 硬门（既有链路不变）；
 * - `unclosed`：正常结束但未闭合 → 仅做确定性补闭合符（括号/引号配平），补齐结果
 *   必须重过全量硬门（绝不禁跳校验；补不齐按 malformed 处置）；
 * - `truncated`：`finish_reason=length` 截断 → 不回喂残文，由调用方走缩量重试 1 次
 *   （缩小批量规模重发）；仍截断则诚实判块失败、不推进文档完成水位；
 * - `malformed`：畸形（非截断且无法确定性补齐）→ 整批作废，严禁静默采纳半截结果。
 */

type LlmOutputClass = "complete" | "unclosed" | "truncated" | "malformed";

export interface LlmOutputVerdict {
  readonly classification: LlmOutputClass;
  /** 仅 `unclosed` 且确定性补齐成功时非 null：补闭合后的 JSON 文本（调用方仍须重过硬门）。 */
  readonly repairedJson: string | null;
  /** 审计可见的脱敏摘要（绝不携带输出正文）。 */
  readonly detail: string;
}

/**
 * 四分类入口：`finish_reason === "length"` 一票判截断（即使残文碰巧可解析也绝不采纳，
 * 防半截降级）；其余按 JSON 语法前缀扫描区分完整 / 正常未闭合 / 畸形。
 */
export function classifyLlmJsonOutput(rawContent: string, finishReason: string): LlmOutputVerdict {
  if (finishReason.trim().toLowerCase() === "length") {
    return {
      classification: "truncated",
      repairedJson: null,
      detail: "finish_reason=length，输出被端点截断，禁止采纳残文",
    };
  }
  try {
    JSON.parse(rawContent);
    return { classification: "complete", repairedJson: null, detail: "输出完整且 JSON 合法" };
  } catch {
    // 落入未闭合/畸形判定
  }
  const repaired = repairUnclosedJson(rawContent);
  if (repaired !== null) {
    return {
      classification: "unclosed",
      repairedJson: repaired,
      detail: "正常结束但输出未闭合，已确定性补齐闭合符（将重过全量硬门）",
    };
  }
  return {
    classification: "malformed",
    repairedJson: null,
    detail: "输出畸形（非截断且无法确定性补齐），整批作废",
  };
}

interface JsonScanState {
  readonly inString: boolean;
  readonly stack: readonly ("{" | "[")[];
}

/** 逐字符扫描 JSON 前缀：跟踪字符串态（含转义）与容器栈，供确定性补闭合。 */
function scanJsonPrefix(text: string): JsonScanState {
  let inString = false;
  let escaped = false;
  const stack: ("{" | "[")[] = [];
  for (const ch of text) {
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === "{" || ch === "[") {
      stack.push(ch);
    } else if (ch === "}" || ch === "]") {
      stack.pop();
    }
  }
  return { inString, stack };
}

/**
 * 确定性补闭合（ADR-093 T2）：仅允许「引号配平 + 容器栈配平 + 去悬挂逗号」三步，
 * 不发明任何缺失值；补齐后必须能通过 `JSON.parse`（失败返回 null → 调用方按畸形处置）。
 */
export function repairUnclosedJson(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return null;
  }
  const { inString, stack } = scanJsonPrefix(trimmed);
  let repaired = trimmed;
  if (inString) {
    // 尾部悬挂转义符（如 \" 的反斜杠悬空）无法确定性配平
    if (repaired.endsWith("\\")) {
      return null;
    }
    repaired = `${repaired}"`;
  }
  repaired = repaired.trimEnd();
  if (repaired.endsWith(":")) {
    // 缺值（`"key":` 后被切）无法在不发明内容的前提下补齐
    return null;
  }
  if (repaired.endsWith(",")) {
    repaired = repaired.slice(0, -1);
  }
  repaired += [...stack]
    .reverse()
    .map((brace) => (brace === "{" ? "}" : "]"))
    .join("");
  try {
    JSON.parse(repaired);
  } catch {
    return null;
  }
  return repaired;
}

/** 确定性把块文本按行均衡拆成两个非空子块（缩量重试用；保持绝对行号语义）。 */
export function splitChunkTextIntoHalves(
  text: string,
  startLine: number,
): Array<{ readonly text: string; readonly start_line: number; readonly end_line: number }> {
  const lines = text.split(/\r?\n/);
  if (lines.length < 2) {
    return [];
  }
  const mid = Math.floor(lines.length / 2);
  const halves: Array<{ text: string; start_line: number; end_line: number }> = [];
  for (const [idx, half] of [lines.slice(0, mid), lines.slice(mid)].entries()) {
    if (half.length === 0 || half.every((line) => line.trim().length === 0)) {
      return [];
    }
    halves.push({
      text: half.join("\n"),
      start_line: idx === 0 ? startLine : startLine + mid,
      end_line: (idx === 0 ? startLine : startLine + mid) + half.length - 1,
    });
  }
  return halves;
}
