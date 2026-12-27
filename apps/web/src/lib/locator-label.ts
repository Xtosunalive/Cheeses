/**
 * 读时内容寻址锚定的行号展示纯函数（v3.14 ADR-134 / UI-R5-01）。
 * 旧 `locator` 保留为「初始位置」提示；`resolved_locator` 存在且不同时展示新行号。
 */

/** 从 `L<n>` / `<n>` 形态 locator 解析 1-based 行号（无法解析时回退 undefined）。 */
export function parseLocatorLine(locator: string | undefined): number | undefined {
  if (!locator) return undefined;
  const match = /^L?(\d+)$/i.exec(locator.trim());
  if (!match?.[1]) return undefined;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
}

export interface EffectiveLocatorInput {
  /** 概念文件里的初始位置（原样保留，不改写）。 */
  readonly locator: string;
  /** 读时唯一锚定出的新行号；未命中 / 重复 / 删除时缺省。 */
  readonly resolved_locator?: string;
}

export interface EffectiveLocator {
  /** 展示与跳转共用的行号：`resolved_locator ?? locator`。 */
  readonly lineNo: number | undefined;
  /** 签收文案：`第 N 行（初始位置：第 M 行）`；未平移时仅 `第 N 行`。 */
  readonly label: string;
  /** 仅当新旧行号都存在且不同时为 true（调用方据此决定是否加初始位置提示）。 */
  readonly shifted: boolean;
}

/**
 * 解析有效行号与签收文案。只要 `resolved_locator` 可解析就用它，否则回落初始位置；
 * 两者都可解析且不同才输出「（初始位置：第 M 行）」。无可解析行号时 `label` 为空串，
 * 由调用方保留原始 locator 文本，绝不编造行号。
 */
export function resolveEffectiveLocator(input: EffectiveLocatorInput): EffectiveLocator {
  const resolvedLine = parseLocatorLine(input.resolved_locator);
  const initialLine = parseLocatorLine(input.locator);
  const lineNo = resolvedLine ?? initialLine;
  const shifted =
    resolvedLine !== undefined && initialLine !== undefined && resolvedLine !== initialLine;
  if (lineNo === undefined) {
    return { lineNo: undefined, label: "", shifted: false };
  }
  return {
    lineNo,
    label: shifted ? `第 ${resolvedLine} 行（初始位置：第 ${initialLine} 行）` : `第 ${lineNo} 行`,
    shifted,
  };
}
