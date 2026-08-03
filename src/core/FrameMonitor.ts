import type { FrameMetrics } from '../types/contracts';

const CAPACITY = 600;

export class FrameMonitor {
  private readonly samples = new Float32Array(CAPACITY);
  private readonly sortedScratch = new Float32Array(CAPACITY);
  private count = 0;
  private cursor = 0;
  private cached: FrameMetrics = { fps: 60, averageFrameMs: 16.67, p95FrameMs: 16.67, maxFrameMs: 16.67, frameSamples: 0 };
  private refreshAccumulator = 0;

  push(frameSeconds: number): void {
    this.samples[this.cursor] = Math.max(0, frameSeconds * 1000);
    this.cursor = (this.cursor + 1) % CAPACITY;
    this.count = Math.min(CAPACITY, this.count + 1);
    this.refreshAccumulator += frameSeconds;
    if (this.refreshAccumulator >= 0.5) {
      this.recalculate();
      this.refreshAccumulator = 0;
    }
  }

  get metrics(): FrameMetrics {
    return this.cached;
  }

  private recalculate(): void {
    if (this.count === 0) return;
    let sum = 0;
    for (let index = 0; index < this.count; index += 1) {
      const value = this.samples[index] ?? 0;
      this.sortedScratch[index] = value;
      sum += value;
    }
    const values = this.sortedScratch.subarray(0, this.count);
    values.sort();
    const averageFrameMs = sum / this.count;
    this.cached = {
      fps: 1000 / Math.max(averageFrameMs, 0.001),
      averageFrameMs,
      p95FrameMs: values[Math.min(values.length - 1, Math.floor(values.length * 0.95))] ?? averageFrameMs,
      maxFrameMs: values[values.length - 1] ?? averageFrameMs,
      frameSamples: values.length,
    };
  }
}
