export type GameEventMap = {
  checkpoint: { index: number; split: number };
  surface: { vehicleId: string; surface: string };
  impact: { vehicleId: string; force: number };
  landing: { vehicleId: string; force: number };
  raceStart: undefined;
  raceFinish: { vehicleId: string; time: number };
  uiConfirm: undefined;
  pause: { paused: boolean };
};

type Handler<T> = (payload: T) => void;

export class EventBus {
  private readonly handlers = new Map<keyof GameEventMap, Set<Handler<never>>>();

  on<K extends keyof GameEventMap>(event: K, handler: Handler<GameEventMap[K]>): () => void {
    let bucket = this.handlers.get(event);
    if (!bucket) {
      bucket = new Set();
      this.handlers.set(event, bucket);
    }
    bucket.add(handler as Handler<never>);
    return () => bucket?.delete(handler as Handler<never>);
  }

  emit<K extends keyof GameEventMap>(event: K, payload: GameEventMap[K]): void {
    const bucket = this.handlers.get(event);
    if (!bucket) return;
    for (const handler of bucket) handler(payload as never);
  }

  clear(): void {
    this.handlers.clear();
  }
}

