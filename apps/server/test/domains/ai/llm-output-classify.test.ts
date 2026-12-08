import { describe, expect, it } from "vitest";
import {
  classifyLlmJsonOutput,
  repairUnclosedJson,
  splitChunkTextIntoHalves,
} from "../../../src/domains/ai/llm-output-classify.js";

/**
 * M18 / ADR-093 四分类单测（AC-R18-02）：完整 / 正常未闭合 / 截断 / 畸形的确定性判定
 * 与补闭合边界（绝不发明缺失值）、缩量拆半的绝对行号语义。
 */

describe("classifyLlmJsonOutput 四分类", () => {
  it("complete：零语法错直过（finish_reason=stop）", () => {
    const verdict = classifyLlmJsonOutput('{"concepts":[]}', "stop");
    expect(verdict.classification).toBe("complete");
    expect(verdict.repairedJson).toBeNull();
  });

  it("truncated 一票判截断：finish_reason=length 时即使残文碰巧可解析也绝不采纳", () => {
    const parseable = classifyLlmJsonOutput('{"concepts":[]}', "length");
    expect(parseable.classification).toBe("truncated");
    expect(parseable.repairedJson).toBeNull();

    const garbage = classifyLlmJsonOutput('{"concepts":[{"name":"未完', "length");
    expect(garbage.classification).toBe("truncated");
  });

  it("unclosed：字符串/容器未闭合可确定性补齐（引号配平 + 容器栈配平）", () => {
    // 截断在字符串内部
    const midString = classifyLlmJsonOutput('{"a":"文本被切', "stop");
    expect(midString.classification).toBe("unclosed");
    expect(midString.repairedJson).toBe('{"a":"文本被切"}');
    expect(JSON.parse(midString.repairedJson ?? "{}")).toEqual({ a: "文本被切" });

    const midObject = classifyLlmJsonOutput('{"concepts":[{"name":"JWT"}', "stop");
    expect(midObject.classification).toBe("unclosed");
    expect(JSON.parse(midObject.repairedJson ?? "{}")).toEqual({ concepts: [{ name: "JWT" }] });

    // 悬挂逗号：补闭合前先去逗号
    const danglingComma = classifyLlmJsonOutput('{"a":1,', "stop");
    expect(danglingComma.classification).toBe("unclosed");
    expect(JSON.parse(danglingComma.repairedJson ?? "{}")).toEqual({ a: 1 });
  });

  it("unclosed 不可补齐的边界：缺值（尾随冒号）与悬挂转义符一律按畸形处置", () => {
    const missingValue = classifyLlmJsonOutput('{"a":', "stop");
    expect(missingValue.classification).toBe("malformed");
    expect(missingValue.repairedJson).toBeNull();

    const danglingEscape = classifyLlmJsonOutput('{"a":"反斜杠悬挂\\', "stop");
    expect(danglingEscape.classification).toBe("malformed");

    // 尾随垃圾：栈已闭合但整体不可解析 → 畸形（不回喂）
    const trailingJunk = classifyLlmJsonOutput('{"a":1} 这是解释文字', "stop");
    expect(trailingJunk.classification).toBe("malformed");

    const plainProse = classifyLlmJsonOutput("这不是 JSON", "stop");
    expect(plainProse.classification).toBe("malformed");

    expect(classifyLlmJsonOutput("   ", "stop").classification).toBe("malformed");
  });

  it("repairUnclosedJson：补齐结果必须能通过 JSON.parse，失败返回 null", () => {
    expect(repairUnclosedJson('{"x":[1,2')).toBe('{"x":[1,2]}');
    expect(repairUnclosedJson('{"x":{"y":"z"')).toBe('{"x":{"y":"z"}}');
    expect(repairUnclosedJson("")).toBeNull();
    expect(repairUnclosedJson("{} 完整但带尾巴")).toBeNull();
  });

  it("splitChunkTextIntoHalves：按行均衡拆半且保持绝对行号语义；不可拆（<2 行或空半）返回空", () => {
    const halves = splitChunkTextIntoHalves("L1内容\nL2内容\nL3内容\nL4内容", 7);
    expect(halves).toHaveLength(2);
    expect(halves[0]).toEqual({ text: "L1内容\nL2内容", start_line: 7, end_line: 8 });
    expect(halves[1]).toEqual({ text: "L3内容\nL4内容", start_line: 9, end_line: 10 });

    expect(splitChunkTextIntoHalves("只有一行", 1)).toEqual([]);
    expect(splitChunkTextIntoHalves("有内容\n\n\n", 1)).toEqual([]); // 拆半出现空半 → 放弃
  });
});
