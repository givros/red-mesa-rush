/** Deterministic Mulberry32 random stream. */
export class SeededRandom {
  private readonly initialState: number;
  private state: number;

  constructor(seed: number) {
    this.initialState = seed >>> 0;
    this.state = this.initialState;
  }

  reset(): void {
    this.state = this.initialState;
  }

  next(): number {
    let value = (this.state += 0x6d2b79f5);
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  }

  range(min: number, max: number): number {
    return min + (max - min) * this.next();
  }

  signed(magnitude = 1): number {
    return (this.next() * 2 - 1) * magnitude;
  }

  pick<T>(items: readonly T[]): T {
    return items[Math.floor(this.next() * items.length)]!;
  }

  fork(salt: number): SeededRandom {
    return new SeededRandom((this.state ^ Math.imul(salt, 0x9e3779b1)) >>> 0);
  }
}
