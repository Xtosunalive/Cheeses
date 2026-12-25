import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const WEB_SRC = path.resolve(import.meta.dirname, "../../../web/src");

/**
 * 存量彩底 `<Tag color=...>` 冻结白名单（ADR-080 / ADR-101 / docs/UI-CHECKLIST.md #4）：
 * 仅允许清债缩减、严禁新增；凡不在本表内的业务组件禁止使用 `<Tag color=...>`。
 */
const LEGACY_COLORED_TAG_ALLOWLIST = new Set<string>([
  "components/shell/ActiveExpansionCard.tsx",
  "components/shell/UserMenu.tsx",
  "components/shell/ZoneDocTreePicker.tsx",
  "features/glossary/ConceptActivityTab.tsx",
  "features/glossary/ConceptObservabilityTab.tsx",
  "features/glossary/WikiDraftSection.tsx",
  "features/governance/CrossUserClusterCard.tsx",
  "features/governance/MergeConflictDiffView.tsx",
  "features/governance/MyPendingTriageList.tsx",
  "features/governance/ProposalReviewDrawer.tsx",
  "features/governance/StewardReviewQueue.tsx",
  "features/settings/AiModelRow.tsx",
  "features/settings/McpCheckCard.tsx",
  "features/settings/OrgDirectoryPanel.tsx",
  "features/settings/OrgPiiReadonlyCard.tsx",
]);

function walkFiles(dir: string, extensions: readonly string[]): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(abs, extensions));
    } else if (entry.isFile() && extensions.some((ext) => entry.name.endsWith(ext))) {
      out.push(abs);
    }
  }
  return out.sort();
}

/**
 * UI 硬红线静态守卫（ADR-063 / ADR-080 / ADR-101 / docs/UI-CHECKLIST.md）：
 * 1. 禁止新增彩底状态 `<Tag color=...>`（存量白名单只减不增）；
 * 2. 禁止通用动词文字按钮（新建 / 添加 / 保存 / 删除 / 编辑 / 返回 / 吊销 必须纯图标 + Tooltip + aria-label）；
 * 3. 禁止将后端内部 `reason` 蛇形码裸传进 `toast.*(...)`（必须经中文映射函数转换）；
 * 4. 禁止在前端业务与样稿界面文本中泄露内部规划/方案代号与底层黑话（UI-CHECKLIST #15）。
 */
describe("UI hygiene static guard (ADR-063 / ADR-080 / ADR-101)", () => {
  it("blocks new colored <Tag color=...> usages outside frozen legacy allowlist", () => {
    const violations: string[] = [];
    const coloredTagRe = /<Tag\b[^>]*\bcolor=/;
    for (const file of walkFiles(WEB_SRC, [".tsx"])) {
      const rel = path.relative(WEB_SRC, file).split(path.sep).join("/");
      const content = fs.readFileSync(file, "utf8");
      if (coloredTagRe.test(content) && !LEGACY_COLORED_TAG_ALLOWLIST.has(rel)) {
        violations.push(rel);
      }
    }
    expect(violations).toEqual([]);
  });

  it("blocks generic verb text buttons (must use pure lucide icon + Tooltip + aria-label)", () => {
    const violations: string[] = [];
    const verbButtonRe = /<Button\b[^>]*>\s*(?:新建|添加|保存|删除|编辑|返回|吊销)\s*<\/Button>/gs;
    for (const file of walkFiles(WEB_SRC, [".tsx"])) {
      const rel = path.relative(WEB_SRC, file).split(path.sep).join("/");
      const content = fs.readFileSync(file, "utf8");
      for (const match of content.matchAll(verbButtonRe)) {
        const snippet = match[0].replace(/\s+/g, " ").slice(0, 80);
        violations.push(`${rel}: ${snippet}`);
      }
    }
    expect(violations).toEqual([]);
  });

  it("blocks raw backend reason codes passed directly to toast.*(...)", () => {
    const featuresDir = path.join(WEB_SRC, "features");
    const violations: string[] = [];
    const rawReasonToastRe =
      /\btoast\.(?:info|error|warning|success)\(\s*[a-zA-Z0-9_?.]+\.reason\b/g;
    for (const file of walkFiles(featuresDir, [".ts", ".tsx"])) {
      const rel = path.relative(WEB_SRC, file).split(path.sep).join("/");
      const content = fs.readFileSync(file, "utf8");
      for (const match of content.matchAll(rawReasonToastRe)) {
        const snippet = match[0].replace(/\s+/g, " ").slice(0, 80);
        violations.push(`${rel}: ${snippet}`);
      }
    }
    expect(violations).toEqual([]);
  });

  it("blocks internal planning codes and backend jargon in user-visible UI text", () => {
    const featuresDir = path.join(WEB_SRC, "features");
    const violations: string[] = [];
    const forbiddenUiJargonRe =
      /\b(?:ADR-\d+|AC-R\d+-\d+|UI-R\d+-\d+|ReadModel)\b|切线\s*\d|\b[12][AB]\s*(?:按需|黑名单|白名单|方案)/g;
    const stripComments = (src: string) =>
      src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    const visibleTextRe = />([^<>{}]+)<|(["'`])((?:\\.|(?!\2)[^\\])*)\2/g;
    for (const file of walkFiles(featuresDir, [".tsx"])) {
      const rel = path.relative(WEB_SRC, file).split(path.sep).join("/");
      const code = stripComments(fs.readFileSync(file, "utf8"))
        .split("\n")
        .filter((line) => !/^\s*import\s/.test(line))
        .join("\n");
      for (const seg of code.matchAll(visibleTextRe)) {
        const text = seg[1] ?? seg[3] ?? "";
        for (const match of text.matchAll(forbiddenUiJargonRe)) {
          violations.push(`${rel}: ${match[0]}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });
});
