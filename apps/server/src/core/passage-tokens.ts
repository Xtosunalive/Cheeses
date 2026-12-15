// 查询和索引共用完整边界。允许句末英文句号，排除长编号中缀与点分数字片段。
const EXACT_TOKEN_RE =
  /(?<![a-z0-9_.-])(?:v?\d+\.\d+(?:\.\d+)?|[a-z]+-?\d[a-z0-9]*(?:[_-][a-z0-9]+)*)(?![a-z0-9_-]|\.[a-z0-9])/gi;

export function exactPassageTokens(normalizedText: string): string[] {
  return normalizedText.match(EXACT_TOKEN_RE) ?? [];
}
