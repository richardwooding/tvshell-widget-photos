// The order photos are shown in, and the pacing of image fetches.

export type Rng = () => number;

/** A small seeded PRNG (mulberry32), so shuffles can be tested. */
export function seededRng(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Fisher–Yates shuffle of 0..n-1. */
export function shuffled(n: number, rng: Rng): number[] {
  const a = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/**
 * Cycles through n items. In order, or shuffled afresh each round; a new
 * round never starts with the item that ended the last one.
 */
export class Rotation {
  private order: number[] = [];
  private pos = 0;
  private last = -1;

  constructor(
    readonly n: number,
    private readonly shuffle: boolean,
    private readonly rng: Rng = Math.random,
  ) {}

  next(): number {
    if (this.n <= 0) return -1;
    if (this.pos >= this.order.length) {
      this.order = this.shuffle
        ? shuffled(this.n, this.rng)
        : Array.from({ length: this.n }, (_, i) => i);
      if (this.shuffle && this.n > 1 && this.order[0] === this.last) {
        [this.order[0], this.order[this.n - 1]] = [this.order[this.n - 1], this.order[0]];
      }
      this.pos = 0;
    }
    this.last = this.order[this.pos++];
    return this.last;
  }
}

/** Spaces calls at least `gapMs` apart. */
export class Gate {
  private lastAt = -Infinity;

  constructor(
    private readonly gapMs: number,
    private readonly now: () => number = () => Date.now(),
  ) {}

  /** Milliseconds until the next call is allowed. */
  waitMs(): number {
    return Math.max(0, this.lastAt + this.gapMs - this.now());
  }

  mark(): void {
    this.lastAt = this.now();
  }
}
