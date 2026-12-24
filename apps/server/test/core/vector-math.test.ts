import { describe, expect, it } from "vitest";
import {
  dotProduct,
  fromVectorBlob,
  l2Normalize,
  toVectorBlob,
} from "../../src/core/vector-math.js";

describe("core/vector-math (pure, zero SQLite)", () => {
  it("normalizes vectors to unit length and preserves zero vectors", () => {
    const unit = l2Normalize(new Float32Array([3, 4]));
    expect(unit[0]).toBeCloseTo(0.6, 5);
    expect(unit[1]).toBeCloseTo(0.8, 5);
    expect(dotProduct(unit, unit)).toBeCloseTo(1.0, 5);

    const zero = l2Normalize(new Float32Array([0, 0, 0]));
    expect(Array.from(zero)).toEqual([0, 0, 0]);
  });

  it("computes cosine dot product and round-trips Float32Array via Buffer", () => {
    const a = l2Normalize(new Float32Array([1, 0, 0]));
    const b = l2Normalize(new Float32Array([0, 1, 0]));
    expect(dotProduct(a, b)).toBeCloseTo(0, 6);

    const original = new Float32Array([0.125, -0.5, 0.875]);
    const restored = fromVectorBlob(toVectorBlob(original));
    expect(restored.length).toBe(original.length);
    for (let i = 0; i < original.length; i++) {
      expect(restored[i]).toBeCloseTo(original[i]!, 6);
    }
  });
});
