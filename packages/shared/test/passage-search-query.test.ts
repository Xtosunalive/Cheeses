import { PassageSearchQuerySchema } from "@cheeses/shared";
import { describe, expect, it } from "vitest";

describe("PassageSearchQuerySchema tutorial_mode 显式布尔解析（F4）", () => {
  it("缺省、false、'false'、'0' 均解析为 false", () => {
    expect(PassageSearchQuerySchema.parse({ q: "故障" }).tutorial_mode).toBe(false);
    expect(PassageSearchQuerySchema.parse({ q: "故障", tutorial_mode: false }).tutorial_mode).toBe(
      false,
    );
    expect(
      PassageSearchQuerySchema.parse({ q: "故障", tutorial_mode: "false" }).tutorial_mode,
    ).toBe(false);
    expect(
      PassageSearchQuerySchema.parse({ q: "故障", tutorial_mode: "FALSE" }).tutorial_mode,
    ).toBe(false);
    expect(PassageSearchQuerySchema.parse({ q: "故障", tutorial_mode: "0" }).tutorial_mode).toBe(
      false,
    );
  });

  it("true、'true'、'1' 解析为 true", () => {
    expect(PassageSearchQuerySchema.parse({ q: "故障", tutorial_mode: true }).tutorial_mode).toBe(
      true,
    );
    expect(PassageSearchQuerySchema.parse({ q: "故障", tutorial_mode: "true" }).tutorial_mode).toBe(
      true,
    );
    expect(PassageSearchQuerySchema.parse({ q: "故障", tutorial_mode: "TRUE" }).tutorial_mode).toBe(
      true,
    );
    expect(PassageSearchQuerySchema.parse({ q: "故障", tutorial_mode: "1" }).tutorial_mode).toBe(
      true,
    );
  });

  it("非法字符串（如 'bad'、'yes'、空串）被显式拒绝", () => {
    expect(PassageSearchQuerySchema.safeParse({ q: "故障", tutorial_mode: "bad" }).success).toBe(
      false,
    );
    expect(PassageSearchQuerySchema.safeParse({ q: "故障", tutorial_mode: "yes" }).success).toBe(
      false,
    );
    expect(PassageSearchQuerySchema.safeParse({ q: "故障", tutorial_mode: "" }).success).toBe(
      false,
    );
  });
});
