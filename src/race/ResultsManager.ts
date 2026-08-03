import type { RaceResult, VehicleState } from '../types/contracts';
import type { ProgressTracker } from './ProgressTracker';

/** Builds the allocation-heavy results snapshot only once the stage is over. */
export class ResultsManager {
  build(
    vehicles: readonly VehicleState[],
    progress: ProgressTracker,
    bestTime: number | null,
  ): RaceResult[] {
    const results: RaceResult[] = [];
    for (let index = 0; index < vehicles.length; index += 1) {
      const state = vehicles[index]!;
      const raceProgress = progress.getProgress(state.id);
      const finishTime = progress.getFinishTime(state.id);
      const crashCount = progress.getCrashCount(state.id);
      results.push({
        vehicleId: state.id,
        name: state.name,
        placement: raceProgress.racePosition,
        time: Number.isFinite(finishTime) ? finishTime : Number.POSITIVE_INFINITY,
        ...(state.isPlayer && bestTime !== null ? { bestTime } : {}),
        crashCount,
        cleanDriving: crashCount === 0 && state.damage < 0.12,
      });
    }
    results.sort((first, second) => first.placement - second.placement);
    return results;
  }
}

