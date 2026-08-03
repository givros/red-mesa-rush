export interface BestTimeStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** Safe localStorage wrapper with an in-memory fallback for tests/privacy modes. */
export class BestTimeStore {
  private memoryValue: number | null = null;
  private readonly key: string;

  constructor(stageId = 'red-mesa-rush', private readonly storage?: BestTimeStorage) {
    this.key = `red-mesa-rush.best-time.${stageId}`;
  }

  load(): number | null {
    try {
      const raw = this.resolveStorage()?.getItem(this.key);
      if (raw !== null && raw !== undefined) {
        const value = Number(raw);
        if (Number.isFinite(value) && value > 0) return value;
      }
    } catch {
      // Storage may be disabled; the race remains functional in memory.
    }
    return this.memoryValue;
  }

  saveIfBetter(timeSeconds: number): number | null {
    if (!Number.isFinite(timeSeconds) || timeSeconds <= 0) return this.load();
    const current = this.load();
    if (current !== null && current <= timeSeconds) return current;
    this.memoryValue = timeSeconds;
    try {
      this.resolveStorage()?.setItem(this.key, String(timeSeconds));
    } catch {
      // Keep the in-memory best when persistent storage is unavailable.
    }
    return timeSeconds;
  }

  clear(): void {
    this.memoryValue = null;
    try {
      this.resolveStorage()?.removeItem(this.key);
    } catch {
      // Clearing persistence is best-effort.
    }
  }

  private resolveStorage(): BestTimeStorage | undefined {
    if (this.storage) return this.storage;
    if (typeof window !== 'undefined') return window.localStorage;
    return undefined;
  }
}

