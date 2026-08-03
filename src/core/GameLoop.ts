export class GameLoop {
  private readonly fixedStep = 1 / 60;
  private accumulator = 0;
  private lastTime = 0;
  private frameHandle = 0;
  private running = false;

  constructor(
    private readonly fixedUpdate: (dt: number) => void,
    private readonly render: (alpha: number, frameDt: number) => void,
  ) {}

  start(): void {
    if (this.running) return;
    this.running = true;
    this.lastTime = performance.now();
    this.frameHandle = requestAnimationFrame(this.tick);
  }

  stop(): void {
    this.running = false;
    cancelAnimationFrame(this.frameHandle);
  }

  resetAccumulator(): void {
    this.accumulator = 0;
    this.lastTime = performance.now();
  }

  private readonly tick = (now: number): void => {
    if (!this.running) return;
    // Keep wall-clock frame time intact for diagnostics and quality adaptation.
    // Only the simulation contribution is clamped so a stalled tab cannot cause
    // an unbounded fixed-step catch-up spiral.
    const wallFrameDt = Math.max(0, (now - this.lastTime) / 1000);
    const simulationFrameDt = Math.min(0.1, wallFrameDt);
    this.lastTime = now;
    this.accumulator += simulationFrameDt;
    let steps = 0;
    while (this.accumulator >= this.fixedStep && steps < 6) {
      this.fixedUpdate(this.fixedStep);
      this.accumulator -= this.fixedStep;
      steps += 1;
    }
    if (steps === 6) this.accumulator = 0;
    this.render(this.accumulator / this.fixedStep, wallFrameDt);
    this.frameHandle = requestAnimationFrame(this.tick);
  };
}
