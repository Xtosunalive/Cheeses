import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * v3.7 W5 / v3.8 W4 / v3.10 W1 守卫（ADR-117 & ADR-126 / 契约 01 §R24「MCP 不直接读取历史证据」）：
 * - ADR-126：MCP 仅允许通过 `SummaryProjectionService` 受控只读投影（v3.10 W1 已退役 `l1_gaps`），
 *   绝不直接触达历史证据存储；
 * - `domains/mcp/*` 仍严格禁止 import 任何历史证据模块或引用历史证据 8 表
 *   （SQL 与字符串零命中）。结构性扫描（新文件即生效），行为回归由既有
 *   MCP 契约测试覆盖（`get_source_excerpt` 只读确认快照）。
 */

const MCP_DIR = path.resolve(import.meta.dirname, "../../src/domains/mcp");

function collectTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectTsFiles(full));
    else if (entry.isFile() && /\.ts$/i.test(entry.name)) out.push(full);
  }
  return out;
}

/** 历史证据权威存储与读侧模块（v3.7 新增）——MCP 域零引用。 */
const FORBIDDEN_SPECIFIERS = [
  "collab-evidence-schema",
  "collab-evidence-ops",
  "collab-evidence-group-ops",
  "collab-evidence-group-tx",
  "collab-evidence-event-ops",
  "collab-evidence-event-state",
  "collab-evidence-event-invalidate",
  "collab-evidence-read-ops",
  "collab-evidence-sanitize",
  "evidence-knowledge-pack",
  "evidence-discovery-supplement",
  "evidence-capture",
  "evidence-recall",
  "evidence-analyze",
] as const;

/** 历史证据八表与水位表名——MCP 域零 SQL 引用。 */
const FORBIDDEN_TABLES = [
  "source_versions",
  "evidence_records",
  "evidence_groups",
  "evidence_group_members",
  "evidence_events",
  "evidence_watermarks",
  "evidence_history_starts",
  "source_sequence_counters",
] as const;

describe("v3.7/v3.8 MCP 零历史证据直读守卫（ADR-117 / ADR-126：仅允许经 SummaryProjectionService 受控投影 L1 缺口）", () => {
  it("domains/mcp 不 import 任何证据模块（新文件即生效）", () => {
    const violations: string[] = [];
    for (const file of collectTsFiles(MCP_DIR)) {
      const source = fs.readFileSync(file, "utf8");
      for (const specifier of FORBIDDEN_SPECIFIERS) {
        if (source.includes(`${specifier}.js`) || source.includes(`${specifier}"`)) {
          violations.push(`${path.relative(MCP_DIR, file)} -> ${specifier}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it("domains/mcp 不引用历史证据表名（SQL 与字符串零命中）", () => {
    const violations: string[] = [];
    for (const file of collectTsFiles(MCP_DIR)) {
      const source = fs.readFileSync(file, "utf8");
      for (const table of FORBIDDEN_TABLES) {
        if (new RegExp(`\\b${table}\\b`).test(source)) {
          violations.push(`${path.relative(MCP_DIR, file)} -> ${table}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });
});
