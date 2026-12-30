import { describe, expect, it } from "vitest";
import { Gate, Rotation, seededRng, shuffled } from "../src/rotation";

describe("Rotation", () => {
  it("goes in order without shuffle", () => {
    const r = new Rotation(3, false);
    expect(Array.from({ length: 7 }, () => r.next())).toEqual([0, 1, 2, 0, 1, 2, 0]);
  });

  it("shuffles deterministically with a seeded RNG", () => {
    const a = new Rotation(6, true, seededRng(42));
    const b = new Rotation(6, true, seededRng(42));
    const seqA = Array.from({ length: 18 }, () => a.next());
    const seqB = Array.from({ length: 18 }, () => b.next());
    expect(seqA).toEqual(seqB);
    expect(seqA.slice(0, 6)).toMatchInlineSnapshot(`
      [
        1,
        0,
        4,
        5,
        2,
        3,
      ]
    `);
  });

  it("shows every photo once per round and never repeats across a round boundary", () => {
    for (let seed = 1; seed < 200; seed++) {
      const r = new Rotation(4, true, seededRng(seed));
      const seq = Array.from({ length: 40 }, () => r.next());
      for (let round = 0; round < 10; round++) {
        expect([...seq.slice(round * 4, round * 4 + 4)].sort()).toEqual([0, 1, 2, 3]);
      }
      for (let i = 1; i < seq.length; i++) expect(seq[i]).not.toBe(seq[i - 1]);
    }
  });

  it("handles 0 and 1 photos", () => {
    expect(new Rotation(0, true).next()).toBe(-1);
    const one = new Rotation(1, true, seededRng(1));
    expect([one.next(), one.next()]).toEqual([0, 0]);
  });

  it("shuffled is a permutation", () => {
    expect(shuffled(10, seededRng(7)).sort((x, y) => x - y)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });
});

describe("Gate", () => {
  it("spaces calls by the gap", () => {
    let t = 1000;
    const g = new Gate(3000, () => t);
    expect(g.waitMs()).toBe(0);
    g.mark();
    t += 1000;
    expect(g.waitMs()).toBe(2000);
    t += 2500;
    expect(g.waitMs()).toBe(0);
  });
});
