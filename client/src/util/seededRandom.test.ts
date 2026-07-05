import { describe, it, expect } from "vitest";
import { SeededRandom } from "./seededRandom";

describe("SeededRandom", () => {
  it("produces deterministic sequences for the same seed", () => {
    const a = new SeededRandom(42);
    const b = new SeededRandom(42);
    const seqA = [a.next(), a.next(), a.next()];
    const seqB = [b.next(), b.next(), b.next()];
    expect(seqA).toEqual(seqB);
  });

  it("produces different sequences for different seeds", () => {
    const a = new SeededRandom(1);
    const b = new SeededRandom(2);
    expect(a.next()).not.toEqual(b.next());
  });

  it("returns values in the [0, 1) range from next()", () => {
    const rng = new SeededRandom(12345);
    for (let i = 0; i < 1000; i++) {
      const v = rng.next();
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });

  it("maps nextRange() into the requested [min, max) interval", () => {
    const rng = new SeededRandom(999);
    for (let i = 0; i < 1000; i++) {
      const v = rng.nextRange(-5, 10);
      expect(v).toBeGreaterThanOrEqual(-5);
      expect(v).toBeLessThan(10);
    }
  });

  it("nextRange(min, max) is consistent with next() scaled into the interval", () => {
    const min = 3;
    const max = 7;
    const direct = new SeededRandom(7);
    const viaRange = new SeededRandom(7);
    for (let i = 0; i < 10; i++) {
      expect(viaRange.nextRange(min, max)).toBeCloseTo(min + direct.next() * (max - min), 10);
    }
  });

  it("returns min when min === max", () => {
    const rng = new SeededRandom(5);
    expect(rng.nextRange(4, 4)).toBe(4);
  });
});
