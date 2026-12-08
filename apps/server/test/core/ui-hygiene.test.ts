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
  "features/glossary/GlossaryDomainHeader.tsx",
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

function walkTsxFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkTsxFiles(abs));
    } else if (entry.isFile() && entry.name.endsWith(".tsx")) {
      out.push(abs);
    }
  }
  return out.sort();
}

/**
 * UI 硬红线静态守卫（ADR-063 / ADR-080 / ADR-101 / docs/UI-CHECKLIST.md）：
 * 1. 禁止新增彩底状态 `<Tag color=...>`（存量白名单只减不增）；
 * 2. 禁止通用动词文字按钮（新建 / 添加 / 保存 / 删除 / 编辑 / 返回 / 吊销 必须纯图标 + Tooltip + aria-label）。
 */
describe("UI hygiene static guard (ADR-063 / ADR-080 / ADR-101)", () => {
  it("blocks new colored <Tag color=...> usages outside frozen legacy allowlist", () => {
    const violations: string[] = [];
    const coloredTagRe = /<Tag\b[^>]*\bcolor=/;
    for (const file of walkTsxFiles(WEB_SRC)) {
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
    for (const file of walkTsxFiles(WEB_SRC)) {
      const rel = path.relative(WEB_SRC, file).split(path.sep).join("/");
      const content = fs.readFileSync(file, "utf8");
      for (const match of content.matchAll(verbButtonRe)) {
        const snippet = match[0].replace(/\s+/g, " ").slice(0, 80);
        violations.push(`${rel}: ${snippet}`);
      }
    }
    expect(violations).toEqual([]);
  });
});
