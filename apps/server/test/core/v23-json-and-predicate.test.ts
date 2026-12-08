import { isCertifiedValidConcept } from "@cheeses/shared";
import { describe, expect, it, vi } from "vitest";
import {
  parseJsonArrayRaw,
  parseJsonObject,
  parseJsonStringArray,
  parseJsonStringRecord,
} from "../../src/core/json-helpers.js";
import { logger } from "../../src/core/logger.js";

describe("v2.3 M21 shared predicate & logged JSON helpers", () => {
  it("isCertifiedValidConcept returns true only when certified and valid", () => {
    expect(isCertifiedValidConcept({ certification: "certified", format_status: "valid" })).toBe(
      true,
    );
    expect(isCertifiedValidConcept({ certification: "pending", format_status: "valid" })).toBe(
      false,
    );
    expect(isCertifiedValidConcept({ certification: "certified", format_status: "invalid" })).toBe(
      false,
    );
  });

  it("logs structured warning on malformed JSON while preserving empty fallback", () => {
    const warnSpy = vi.spyOn(logger, "warn").mockImplementation(() => {});
    try {
      expect(parseJsonStringArray("{bad-json", "test.arr")).toEqual([]);
      expect(parseJsonArrayRaw("123", "test.raw")).toEqual([]);
      expect(parseJsonObject("[1,2]", "test.obj")).toEqual({});
      expect(parseJsonStringRecord("{bad", "test.rec")).toEqual({});
      expect(warnSpy).toHaveBeenCalledTimes(4);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("parses valid JSON without warning and filters non-string entries", () => {
    const warnSpy = vi.spyOn(logger, "warn").mockImplementation(() => {});
    try {
      expect(parseJsonStringArray('["a", 1, "b"]', "test.arr")).toEqual(["a", "b"]);
      expect(parseJsonArrayRaw('[{"id":1}]', "test.raw")).toEqual([{ id: 1 }]);
      expect(parseJsonObject('{"x":1,"y":"ok"}', "test.obj")).toEqual({ x: 1, y: "ok" });
      expect(parseJsonStringRecord('{"k":"v","n":2}', "test.rec")).toEqual({ k: "v" });
      expect(warnSpy).not.toHaveBeenCalled();
    } finally {
      warnSpy.mockRestore();
    }
  });
});
